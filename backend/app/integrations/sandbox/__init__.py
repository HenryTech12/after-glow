"""Untrusted media tools (ffprobe now, FFmpeg in Increment 7) run only in a sandbox container
(D-070). An uploaded file is attacker-controlled input to a large C parser, so:

- no network: the container runs with `--network none`. Its only way out is a Unix socket to a
  relay in the worker, which serves exactly one object (GET/HEAD with ranges, one path, a byte
  budget) by forwarding to that object's short-lived signed URL. Inside, `socat` turns the
  socket into 127.0.0.1:8080 for ffprobe's HTTP reader;
- read-only root filesystem, a small noexec /tmp, a non-root user (65534), every capability
  dropped, no-new-privileges;
- CPU, memory (no swap), process-count and wall-clock limits; the container is killed when
  the time is up.

The image is built from infra/sandbox/Dockerfile (`afterglow-media-sandbox`).
"""

import json
import os
import secrets
import shutil
import socketserver
import subprocess
import tempfile
import threading
from dataclasses import dataclass
from http.server import BaseHTTPRequestHandler
from pathlib import Path
from typing import Any

import httpx

from app.core.config import Settings

RELAY_PATH = "/media"
# Headers passed between storage and the sandbox (nothing else, in either direction).
FORWARD_REQUEST = ("range",)
FORWARD_RESPONSE = ("content-length", "content-range", "accept-ranges", "content-type")
MAX_OUTPUT_BYTES = 1024 * 1024


class SandboxError(Exception):
    """The sandbox could not run the tool, or the tool failed on the input."""


class SandboxTimeout(SandboxError):
    """The tool ran past its time limit and was killed."""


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

    def _command(self, name: str, relay: Relay, tool: list[str]) -> list[str]:
        s = self.settings
        return [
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
            "64",
            "--cpus",
            s.sandbox_cpus,
            "--memory",
            s.sandbox_memory,
            "--memory-swap",
            s.sandbox_memory,
            "--ulimit",
            "fsize=0",
            "-v",
            f"{relay.dir}:/relay:ro",
            s.sandbox_image,
            *tool,
        ]

    def probe(self, url: str) -> dict[str, Any]:
        """ffprobe's JSON (format and streams) for the object at `url`."""
        s = self.settings
        name = f"ag-probe-{secrets.token_hex(6)}"
        with Relay(url, s.sandbox_socket_dir, s.sandbox_probe_max_bytes) as relay:
            command = self._command(name, relay, ["probe"])
            try:
                done = subprocess.run(  # noqa: S603 (fixed argument list, no shell)
                    command,
                    capture_output=True,
                    timeout=s.sandbox_probe_seconds,
                    check=False,
                    env={"PATH": os.environ.get("PATH", "/usr/bin:/bin")},
                )
            except subprocess.TimeoutExpired as err:
                subprocess.run(  # noqa: S603
                    [s.sandbox_docker, "kill", name], capture_output=True, check=False
                )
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


def _tool_message(stderr: bytes) -> str:
    text = stderr.decode(errors="replace").strip().splitlines()
    return (text[-1] if text else "ffprobe could not read the file")[:300]
