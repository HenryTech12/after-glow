#!/usr/bin/env python3
"""Checks that every setting a deployed environment needs is present and well formed (D-097).

Run before each deploy; the deploy workflow and release.sh do. Reads deploy/env-manifest.json.

    python3 deploy/check_env.py server --env production --env-file /etc/afterglow/production.env
    python3 deploy/check_env.py backup                 # values from the process environment
    python3 deploy/check_env.py names --store github   # list what to create, with help text

Values are never printed: a failure names the variable and the rule it breaks.
Standard library only, so it runs on the server, in CI and on a laptop alike.
"""

from __future__ import annotations

import argparse
import base64
import json
import os
import re
import sys
from collections.abc import Mapping
from pathlib import Path

MANIFEST = Path(__file__).with_name("env-manifest.json")
PLACEHOLDER = re.compile(
    r"(change[-_ ]?me|replace[-_ ]?me|example\.(com|org)|<[^>]+>|^x+$|^todo$)", re.I
)


def load_manifest(path: Path = MANIFEST) -> dict:
    with path.open(encoding="utf-8") as f:
        return json.load(f)


def parse_env_file(text: str) -> dict[str, str]:
    """KEY=value lines, as Docker Compose's env_file reads them (no shell expansion)."""
    values: dict[str, str] = {}
    for raw in text.splitlines():
        line = raw.strip()
        if not line or line.startswith("#"):
            continue
        key, sep, value = line.partition("=")
        if not sep:
            raise ValueError(f"not KEY=value: {key[:40]!r}")
        values[key.strip()] = value
    return values


def _kid_secrets(value: str) -> bool:
    pairs = [p.strip() for p in value.split(",") if p.strip()]
    if not pairs:
        return False
    for pair in pairs:
        kid, sep, secret = pair.partition(":")
        if not sep or not re.fullmatch(r"[A-Za-z0-9_-]{1,16}", kid) or len(secret) < 32:
            return False
    return True


def _b64key32(value: str) -> bool:
    try:
        return len(base64.urlsafe_b64decode(value)) == 32
    except (ValueError, TypeError):
        return False


def rule_problem(rule: str, value: str) -> str | None:
    """Why `value` breaks `rule`, or None when it passes."""
    if rule == "empty":
        return None if value == "" else "must be empty"
    if rule == "optional-number":
        return None if value == "" else rule_problem("number", value)
    if rule == "optional-bool":
        return None if value in ("", "true", "false") else 'must be "true" or "false"'
    if rule == "optional-set":
        return None if value == "" else rule_problem("set", value)
    if rule == "optional-email":
        return None if value == "" else rule_problem("email", value)
    if value == "":
        return "is missing"
    if not rule.startswith(("equals:", "oneof:")) and PLACEHOLDER.search(value):
        return "still holds a placeholder"
    if rule == "set":
        return None
    if rule == "number":
        return None if re.fullmatch(r"\d+(\.\d+)?", value) else "must be a number"
    if rule == "secret":
        return None if len(value) >= 32 else "must be 32+ random characters"
    if rule == "https":
        return None if re.fullmatch(r"https://[^\s/]+(/\S*)?", value) else "must be an https:// URL"
    if rule == "wss":
        return None if re.fullmatch(r"wss://[^\s/]+(/\S*)?", value) else "must be a wss:// URL"
    if rule == "email":
        return (
            None
            if re.fullmatch(r"[^@\s]+@[^@\s]+\.[a-z]{2,}", value, re.I)
            else "must be an email address"
        )
    if rule == "b64key32":
        return None if _b64key32(value) else "must be 32 bytes, URL-safe base64"
    if rule == "kidsecrets":
        return (
            None if _kid_secrets(value) else "must be kid:secret pairs with 32+ character secrets"
        )
    if rule == "postgres":
        ok = re.fullmatch(r"postgresql\+asyncpg://[^:\s]+:[^@\s]+@[^/\s]+/\S+", value)
        if not ok:
            return "must be postgresql+asyncpg://user:password@host/database"
        if "-pooler." in value:
            return "must use the direct host, not the -pooler one (asyncpg prepared statements)"
        return None
    if rule.startswith("equals:"):
        expected = rule.removeprefix("equals:")
        return None if value == expected else f'must be "{expected}"'
    if rule.startswith("oneof:"):
        options = rule.removeprefix("oneof:").split("|")
        return None if value in options else f"must be one of {', '.join(options)}"
    raise ValueError(f"unknown rule {rule}")


def _required(var: dict, values: Mapping[str, str]) -> bool:
    when = var.get("when")
    if not when:
        return True
    name, _, expected = when.partition("=")
    return values.get(name, "") == expected


def check(
    group: str, values: Mapping[str, str], manifest: dict, environment: str | None
) -> list[str]:
    """Problems with `values` for one group of the manifest (server, backup), as text."""
    by_name = {v["name"]: v for v in manifest["variables"] if v["store"] == "github"}
    problems: list[str] = []
    for name in manifest["groups"][group]:
        var = by_name[name]
        if not _required(var, values):
            continue
        problem = rule_problem(var["rule"], values.get(name, ""))
        if problem:
            problems.append(f"{name} {problem}. {var['help']}")
    if environment and group == "server":
        stated = values.get("ENVIRONMENT", "")
        if stated and stated != environment:
            problems.append(f'ENVIRONMENT is "{stated}" but this deploy is for "{environment}"')
        bucket = values.get("S3_BUCKET_MEDIA", "")
        if environment == "staging" and bucket and "staging" not in bucket:
            problems.append(
                "S3_BUCKET_MEDIA must be a staging bucket (its name contains 'staging')"
            )
        if environment == "production" and "staging" in bucket:
            problems.append("S3_BUCKET_MEDIA names a staging bucket in production")
        # Staging shares the production cookie domain (staging.<domain>, api-staging.<domain>),
        # so browsers send each environment both cookies: the names keep the sessions apart.
        cookie = values.get("SESSION_COOKIE_NAME", "")
        if environment == "staging" and cookie == "ag_session":
            problems.append(
                "SESSION_COOKIE_NAME must differ from production's in staging (ag_staging_session)"
            )
        if environment == "production" and cookie != "ag_session":
            problems.append("SESSION_COOKIE_NAME must be ag_session in production")
    return problems


TUNNEL_ONLY = ("TUNNEL_TOKEN",)


def github_values(environ: Mapping[str, str]) -> dict[str, str]:
    """Values from a workflow's vars and secrets contexts; a secret wins over a variable."""
    values: dict[str, str] = {}
    for key in ("GITHUB_VARS", "GITHUB_SECRETS"):
        raw = environ.get(key, "") or "{}"
        values.update({k: v for k, v in json.loads(raw).items() if isinstance(v, str)})
    return values


def write_env_files(
    directory: Path, environment: str, values: Mapping[str, str], manifest: dict
) -> list[Path]:
    """The server's env file (the app's settings) and the tunnel's (its token only), mode 600.

    Only the manifest's server names are written, so no other secret of the GitHub environment
    (deploy keys, the Vercel token) reaches the server.
    """
    names = [n for n in manifest["groups"]["server"] if values.get(n)]
    for name in names:
        if "\n" in values[name] or "\r" in values[name]:
            raise SystemExit(f"{name} holds a line break, which an env file cannot carry")
    directory.mkdir(parents=True, exist_ok=True)
    app = directory / f"{environment}.env"
    tunnel = directory / f"{environment}.tunnel.env"
    for path, chosen in (
        (app, [n for n in names if n not in TUNNEL_ONLY]),
        (tunnel, [n for n in names if n in TUNNEL_ONLY]),
    ):
        path.touch(mode=0o600, exist_ok=True)
        path.chmod(0o600)
        path.write_text("".join(f"{n}={values[n]}\n" for n in chosen), encoding="utf-8")
    return [app, tunnel]


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    parser.add_argument("group", choices=["server", "backup", "names"])
    parser.add_argument("--env", choices=["staging", "production"], help="the deploy target")
    parser.add_argument(
        "--env-file", type=Path, help="read values from this file, not the environment"
    )
    parser.add_argument(
        "--store", choices=["vercel", "github", "edge"], help="for names: which store"
    )
    parser.add_argument(
        "--from-github",
        action="store_true",
        help="read values from GITHUB_VARS and GITHUB_SECRETS (toJSON(vars), toJSON(secrets))",
    )
    parser.add_argument(
        "--write-dir",
        type=Path,
        help="for server: once every check passes, write <env>.env and <env>.tunnel.env here",
    )
    parser.add_argument("--manifest", type=Path, default=MANIFEST)
    args = parser.parse_args(argv)
    if args.write_dir and (args.group != "server" or not args.env):
        parser.error("--write-dir needs the server group and --env")
    manifest = load_manifest(args.manifest)

    if args.group == "names":
        for var in manifest["variables"]:
            if args.store and var["store"] != args.store:
                continue
            kind = "secret  " if var["secret"] else "variable"
            when = f" (only if {var['when']})" if var.get("when") else ""
            print(f"{var['store']:7} {kind} {var['name']}{when}: {var['help']}")
        return 0

    if args.env_file:
        values = parse_env_file(args.env_file.read_text(encoding="utf-8"))
    elif args.from_github:
        values = github_values(os.environ)
    else:
        values = dict(os.environ)
    problems = check(args.group, values, manifest, args.env)
    if problems:
        print(
            f"✗ {len(problems)} setting(s) not ready for {args.env or args.group}:", file=sys.stderr
        )
        for p in problems:
            print(f"  - {p}", file=sys.stderr)
        return 1
    print(f"✓ {args.group} settings complete" + (f" for {args.env}" if args.env else ""))
    if args.write_dir:
        written = write_env_files(args.write_dir, args.env, values, manifest)
        print(f"✓ wrote {', '.join(p.name for p in written)} (values not shown)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
