"""Untrusted media tools (ffprobe and FFmpeg) run only in a sandbox container (D-070, D-071).
An uploaded file is attacker-controlled input to a large C parser, so:

- no network: the container runs with `--network none`. Its only way out is a Unix socket to a
  relay in the worker, which serves exactly one object (GET/HEAD with ranges, one path, a byte
  budget) by forwarding to that object's short-lived signed URL. Inside, `socat` turns the
  socket into 127.0.0.1:8080 for ffprobe's HTTP reader;
- read-only root filesystem, a small noexec /tmp, a non-root user (65534), every capability
  dropped, no-new-privileges;
- CPU, memory (no swap), process-count and wall-clock limits; the container is killed when
  the time is up;
- speech-to-text (D-073) runs the same way, with its model baked into the image, never
  downloaded;
- FFmpeg writes only to one scratch directory mounted at /out (a fresh one per run), with a
  per-file size limit, and a watchdog kills the container when the directory grows past what
  the rendition can legitimately need. ffprobe can write nothing at all.

The image is built from infra/sandbox/Dockerfile (`afterglow-media-sandbox`).
"""

import json
import logging
import os
import secrets
import shutil
import socketserver
import subprocess
import tempfile
import threading
import time
from collections import deque
from collections.abc import Callable
from dataclasses import dataclass
from http.server import BaseHTTPRequestHandler
from pathlib import Path
from typing import Any

import httpx

from app.core.config import Settings

RELAY_PATH = "/media"
logger = logging.getLogger(__name__)

# Headers passed between storage and the sandbox (nothing else, in either direction).
FORWARD_REQUEST = ("range",)
FORWARD_RESPONSE = ("content-length", "content-range", "accept-ranges", "content-type")
MAX_OUTPUT_BYTES = 1024 * 1024
# A transcript is a few MB for a long film (every word with its timing).
MAX_TRANSCRIPT_BYTES = 64 * 1024 * 1024


class SandboxError(Exception):
    """The sandbox could not run the tool, or the tool failed on the input."""


class SandboxTimeout(SandboxError):
    """The tool ran past its time limit and was killed."""


class SandboxOutputTooLarge(SandboxError):
    """The tool wrote more than the run allows and was killed."""


@dataclass(frozen=True)
class Limits:
    """Resources for one container run."""

    seconds: float
    memory: str
    cpus: str
    pids: int = 64
    # Largest single file the tool may write (bytes); 0 for none.
    file_bytes: int = 0


@dataclass
class _Budget:
    left: int
    lock: threading.Lock


class _RelayServer(socketserver.ThreadingMixIn, socketserver.UnixStreamServer):
    daemon_threads = True
    url: str
    budget: _Budget
    http: httpx.Client


class _RelayHandler(BaseHTTPRequestHandler):
    server: _RelayServer
    protocol_version = "HTTP/1.1"

    def log_message(self, format: str, *args: Any) -> None:
        return

    def address_string(self) -> str:
        return "sandbox"

    def do_HEAD(self) -> None:
        self._forward(send_body=False)

    def do_GET(self) -> None:
        self._forward(send_body=True)

    def _refuse(self, status: int) -> None:
        self.send_response(status)
        self.send_header("content-length", "0")
        self.send_header("connection", "close")
        self.end_headers()

    def _forward(self, send_body: bool) -> None:
        if self.path != RELAY_PATH:
            self._refuse(404)
            return
        headers = {k: v for k, v in self.headers.items() if k.lower() in FORWARD_REQUEST}
        method = "GET" if send_body else "HEAD"
        try:
            with self.server.http.stream(method, self.server.url, headers=headers) as upstream:
                self.send_response(upstream.status_code)
                for name in FORWARD_RESPONSE:
                    if name in upstream.headers:
                        self.send_header(name, upstream.headers[name])
                self.end_headers()
                if not send_body:
                    return
                for chunk in upstream.iter_bytes(64 * 1024):
                    with self.server.budget.lock:
                        if self.server.budget.left < len(chunk):
                            self.close_connection = True
                            return
                        self.server.budget.left -= len(chunk)
                    self.wfile.write(chunk)
        except (httpx.HTTPError, BrokenPipeError, ConnectionResetError):
            self.close_connection = True


class Relay:
    """Serves one signed URL on a Unix socket in a fresh private directory."""

    def __init__(self, url: str, socket_dir: str, max_bytes: int) -> None:
        Path(socket_dir).mkdir(parents=True, exist_ok=True)
        self.dir = Path(tempfile.mkdtemp(prefix="relay-", dir=socket_dir))
        # The sandbox user (65534) must reach the socket: the directory holds nothing else.
        self.dir.chmod(0o755)
        self.socket = self.dir / "relay.sock"
        self._server = _RelayServer(str(self.socket), _RelayHandler)
        self.socket.chmod(0o666)
        self._server.url = url
        self._server.budget = _Budget(max_bytes, threading.Lock())
        self._server.http = httpx.Client(timeout=httpx.Timeout(30.0, connect=5.0))
        self._thread = threading.Thread(target=self._server.serve_forever, daemon=True)

    def __enter__(self) -> "Relay":
        self._thread.start()
        return self

    def __exit__(self, *exc: object) -> None:
        self._server.shutdown()
        self._server.server_close()
        self._server.http.close()
        shutil.rmtree(self.dir, ignore_errors=True)


class Sandbox:
    def __init__(self, settings: Settings) -> None:
        self.settings = settings

    def _command(
        self, name: str, relay: Relay, tool: list[str], limits: Limits, scratch: Path | None
    ) -> list[str]:
        s = self.settings
        command = [
            s.sandbox_docker,
            "run",
            "--rm",
            "--name",
            name,
            "--network",
            "none",
            "--read-only",
            "--tmpfs",
            "/tmp:rw,noexec,nosuid,nodev,size=16m",  # noqa: S108 (inside the container)
            "--user",
            "65534:65534",
            "--cap-drop",
            "ALL",
            "--security-opt",
            "no-new-privileges",
            "--pids-limit",
            str(limits.pids),
            "--cpus",
            limits.cpus,
            "--memory",
            limits.memory,
            "--memory-swap",
            limits.memory,
            "--ulimit",
            f"fsize={limits.file_bytes}",
            "-v",
            f"{relay.dir}:/relay:ro",
        ]
        if scratch is not None:
            command += ["-v", f"{scratch}:/out:rw"]
        return [*command, s.sandbox_image, *tool]

    def _kill(self, name: str) -> None:
        subprocess.run(  # noqa: S603 (fixed argument list, no shell)
            [self.settings.sandbox_docker, "kill", name], capture_output=True, check=False
        )

    def probe(self, url: str) -> dict[str, Any]:
        """ffprobe's JSON (format and streams) for the object at `url`."""
        s = self.settings
        name = f"ag-probe-{secrets.token_hex(6)}"
        limits = Limits(
            seconds=s.sandbox_probe_seconds, memory=s.sandbox_memory, cpus=s.sandbox_cpus
        )
        with Relay(url, s.sandbox_socket_dir, s.sandbox_probe_max_bytes) as relay:
            command = self._command(name, relay, ["probe"], limits, None)
            try:
                done = subprocess.run(  # noqa: S603 (fixed argument list, no shell)
                    command,
                    capture_output=True,
                    timeout=limits.seconds,
                    check=False,
                    env={"PATH": os.environ.get("PATH", "/usr/bin:/bin")},
                )
            except subprocess.TimeoutExpired as err:
                self._kill(name)
                raise SandboxTimeout(f"ffprobe ran past {s.sandbox_probe_seconds} s") from err
            except FileNotFoundError as err:
                raise SandboxError(f"{s.sandbox_docker} is not installed on this worker") from err
        if done.returncode == 125:
            # Docker itself failed (no daemon, no image): not the file's fault.
            raise SandboxError(done.stderr.decode(errors="replace")[:500])
        if done.returncode != 0:
            raise SandboxError(_tool_message(done.stderr))
        if len(done.stdout) > MAX_OUTPUT_BYTES:
            raise SandboxError("ffprobe's output was too large")
        try:
            result = json.loads(done.stdout)
        except json.JSONDecodeError as err:
            raise SandboxError("ffprobe's output was not JSON") from err
        if not isinstance(result, dict):
            raise SandboxError("ffprobe's output was not an object")
        return result

    def scratch(self, label: str) -> Path:
        """A fresh, empty directory for one run's output. The sandbox user (65534) writes to it
        and the worker reads and deletes the files: the tool writes no subdirectories."""
        base = Path(self.settings.sandbox_scratch_dir)
        base.mkdir(parents=True, exist_ok=True)
        base.chmod(0o711)  # nobody else can list the runs
        path = Path(tempfile.mkdtemp(prefix=f"{label}-", dir=base))
        path.chmod(0o777)
        return path

    def ffmpeg(
        self,
        url: str,
        args: list[str],
        *,
        scratch: Path,
        limits: Limits,
        max_input_bytes: int,
        max_output_bytes: int,
        on_progress: Callable[[float], None] | None = None,
    ) -> str:
        """Runs FFmpeg on the object at `url` (read as http://127.0.0.1:8080/media inside), writing
        to `scratch` (/out inside). Calls `on_progress` with the seconds of media done. Returns
        the tail of FFmpeg's log (loudness measurements are read from it)."""
        return self._tool(
            "encode",
            "FFmpeg",
            url,
            args,
            scratch=scratch,
            limits=limits,
            max_input_bytes=max_input_bytes,
            max_output_bytes=max_output_bytes,
            on_progress=on_progress,
        )

    def transcribe(
        self,
        url: str,
        args: list[str],
        *,
        scratch: Path,
        limits: Limits,
        max_input_bytes: int,
        on_progress: Callable[[float], None] | None = None,
    ) -> bytes:
        """Speech-to-text on one audio track of the object at `url` (D-073): faster-whisper with
        a model baked into the image, no network. Calls `on_progress` with the seconds of audio
        done. Returns the raw transcript JSON the tool wrote, unchecked: the caller validates
        it."""
        self._tool(
            "transcribe",
            "Speech-to-text",
            url,
            args,
            scratch=scratch,
            limits=limits,
            max_input_bytes=max_input_bytes,
            max_output_bytes=MAX_TRANSCRIPT_BYTES,
            on_progress=on_progress,
        )
        path = scratch / "transcript.json"
        if not path.is_file() or path.is_symlink():
            raise SandboxError("speech-to-text wrote no transcript")
        if path.stat().st_size > MAX_TRANSCRIPT_BYTES:
            raise SandboxOutputTooLarge("the transcript was too large")
        return path.read_bytes()

    def stt_models(self) -> list[dict[str, str]]:
        """The speech-to-text models baked into the image, with their pinned revisions."""
        s = self.settings
        command = [
            s.sandbox_docker,
            "run",
            "--rm",
            "--network",
            "none",
            "--read-only",
            "--user",
            "65534:65534",
            "--cap-drop",
            "ALL",
            "--security-opt",
            "no-new-privileges",
            s.sandbox_image,
            "transcribe",
            "--list-models",
        ]
        try:
            done = subprocess.run(  # noqa: S603 (fixed argument list, no shell)
                command, capture_output=True, check=False, timeout=120
            )
        except FileNotFoundError as err:
            raise SandboxError(f"{s.sandbox_docker} is not installed on this machine") from err
        if done.returncode != 0:
            raise SandboxError(done.stderr.decode(errors="replace")[-500:] or "no model list")
        try:
            listed = json.loads(done.stdout)
        except ValueError as err:
            raise SandboxError("the image gave no model list") from err
        if not isinstance(listed, list):
            raise SandboxError("the image gave no model list")
        return [
            {"model": str(m["model"]), "revision": str(m["revision"])}
            for m in listed
            if isinstance(m, dict) and "model" in m and "revision" in m
        ]

    def _tool(
        self,
        tool: str,
        label: str,
        url: str,
        args: list[str],
        *,
        scratch: Path,
        limits: Limits,
        max_input_bytes: int,
        max_output_bytes: int,
        on_progress: Callable[[float], None] | None = None,
    ) -> str:
        s = self.settings
        name = f"ag-{tool}-{secrets.token_hex(6)}"
        tail: deque[bytes] = deque(maxlen=400)
        stopped: list[str] = []
        with Relay(url, s.sandbox_socket_dir, max_input_bytes) as relay:
            command = self._command(name, relay, [tool, *args], limits, scratch)
            try:
                proc = subprocess.Popen(  # noqa: S603 (fixed argument list, no shell)
                    command,
                    stdout=subprocess.PIPE,
                    stderr=subprocess.PIPE,
                    env={"PATH": os.environ.get("PATH", "/usr/bin:/bin")},
                )
            except FileNotFoundError as err:
                raise SandboxError(f"{s.sandbox_docker} is not installed on this worker") from err
            if proc.stdout is None or proc.stderr is None:
                raise SandboxError("could not read the sandbox's output")
            out, err_pipe = proc.stdout, proc.stderr

            def read_progress() -> None:
                for raw in out:
                    line = raw.decode(errors="replace").strip()
                    # FFmpeg's out_time_us (and the misnamed out_time_ms) are microseconds.
                    if line.startswith(("out_time_us=", "out_time_ms=")) and on_progress:
                        try:
                            on_progress(max(0.0, int(line.split("=", 1)[1]) / 1_000_000))
                        except ValueError:
                            continue

            def read_log() -> None:
                for raw in err_pipe:
                    tail.append(raw[:2000])

            readers = [
                threading.Thread(target=read_progress, daemon=True),
                threading.Thread(target=read_log, daemon=True),
            ]
            for t in readers:
                t.start()
            started = time.monotonic()
            while proc.poll() is None:
                time.sleep(1)
                if time.monotonic() - started > limits.seconds:
                    stopped.append("time")
                elif _size(scratch) > max_output_bytes:
                    stopped.append("size")
                if stopped:
                    self._kill(name)
                    proc.wait(timeout=60)
                    break
            for t in readers:
                t.join(timeout=10)
        log = b"".join(tail).decode(errors="replace")
        if stopped == ["time"]:
            raise SandboxTimeout(f"{label} ran past {round(limits.seconds)} s")
        if stopped == ["size"]:
            raise SandboxOutputTooLarge(f"{label} wrote more than this run can need")
        if proc.returncode == 125:
            raise SandboxError(log[-500:] or "docker could not start the sandbox")
        if proc.returncode == 137:
            # Killed, and not by the watchdog: the kernel's out-of-memory killer.
            raise SandboxError(f"{label} ran out of memory (limit {limits.memory})")
        if proc.returncode != 0:
            log_tail = "\n".join(log.splitlines()[-30:])
            logger.warning("%s exited %s; log tail:\n%s", label, proc.returncode, log_tail)
            fallback = f"{label} could not {'encode' if tool == 'encode' else 'read'} the file"
            raise SandboxError(_tool_message(log.encode(), fallback))
        return log


def _size(path: Path) -> int:
    total = 0
    try:
        with os.scandir(path) as entries:
            for e in entries:
                try:
                    total += e.stat(follow_symlinks=False).st_size
                except OSError:
                    continue
    except OSError:
        return 0
    return total


def _tool_message(stderr: bytes, fallback: str = "ffprobe could not read the file") -> str:
    """The tool's last word: its final log line, skipping the relay bridge's (socat logs a
    reset each time FFmpeg drops a connection to seek, which is not the failure)."""
    text = [
        line
        for line in stderr.decode(errors="replace").strip().splitlines()
        if line.strip() and " socat[" not in line
    ]
    return (text[-1] if text else fallback)[:300]
