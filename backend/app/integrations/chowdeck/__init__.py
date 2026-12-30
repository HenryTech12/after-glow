"""Chowdeck over its MCP server (P5): Streamable HTTP, OAuth 2.1 with PKCE, one customer at a
time (each Afterglow account links its own Chowdeck account; we never see Chowdeck passwords).

What the code knows comes from the server itself, never from a hard-coded list:
- OAuth endpoints, scopes and the issuer come from the protected-resource metadata the MCP
  server names in its 401 (`/.well-known/oauth-protected-resource/mcp`), then the authorization
  server's metadata (RFC 8414).
- Chowdeck has no client registration endpoint; it accepts a client ID metadata document: our
  `client_id` is the HTTPS URL of a JSON document we serve, naming our redirect URI.
- Tools come from `tools/list`, cached, and are called by the names it returned.
"""

import base64
import hashlib
import json
import secrets
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from typing import Any
from urllib.parse import urlencode, urlsplit

import httpx

PROTOCOL_VERSION = "2025-06-18"
TIMEOUT = httpx.Timeout(15.0, connect=5.0)


class ChowdeckError(Exception):
    """Chowdeck refused or could not be reached; `message` is safe to show."""

    def __init__(self, message: str, *, status: int | None = None) -> None:
        super().__init__(message)
        self.message = message
        self.status = status


class TokenRejected(ChowdeckError):
    """The access token was refused: refresh it, or the customer links again."""


class SessionGone(ChowdeckError):
    """The server forgot our MCP session (404 on a session ID): initialize again."""


class ToolFailed(ChowdeckError):
    """The tool ran and reported an error (`isError`), with its own explanation."""


@dataclass(frozen=True)
class AuthServer:
    issuer: str
    authorization_endpoint: str
    token_endpoint: str
    scopes: tuple[str, ...]
    resource: str


@dataclass(frozen=True)
class Tokens:
    access_token: str
    refresh_token: str | None
    expires_at: datetime | None
    scope: str


@dataclass(frozen=True)
class Tool:
    name: str
    description: str
    input_schema: dict[str, Any] = field(default_factory=dict)


def pkce_pair() -> tuple[str, str]:
    """(verifier, S256 challenge), RFC 7636."""
    verifier = secrets.token_urlsafe(48)
    digest = hashlib.sha256(verifier.encode()).digest()
    return verifier, base64.urlsafe_b64encode(digest).decode().rstrip("=")


def _origin(url: str) -> str:
    parts = urlsplit(url)
    return f"{parts.scheme}://{parts.netloc}"


async def _json(http: httpx.AsyncClient, url: str) -> dict[str, Any]:
    try:
        r = await http.get(url, timeout=TIMEOUT, headers={"Accept": "application/json"})
    except httpx.HTTPError as exc:
        raise ChowdeckError("We couldn't reach Chowdeck. Try again shortly.") from exc
    if r.status_code != 200:
        raise ChowdeckError("Chowdeck isn't available right now.", status=r.status_code)
    body = r.json()
    if not isinstance(body, dict):
        raise ChowdeckError("Chowdeck answered in a way we don't understand.")
    return body


async def discover(http: httpx.AsyncClient, mcp_url: str) -> AuthServer:
    """The MCP server's protected-resource metadata, then its authorization server's."""
    path = urlsplit(mcp_url).path.rstrip("/")
    resource = await _json(http, f"{_origin(mcp_url)}/.well-known/oauth-protected-resource{path}")
    servers = resource.get("authorization_servers") or []
    if not servers or not isinstance(servers[0], str):
        raise ChowdeckError("Chowdeck didn't say where to sign in.")
    issuer = servers[0].rstrip("/")
    meta = await _json(http, f"{issuer}/.well-known/oauth-authorization-server")
    if str(meta.get("issuer", "")).rstrip("/") != issuer:
        raise ChowdeckError("Chowdeck's sign-in details don't match.")
    if "S256" not in (meta.get("code_challenge_methods_supported") or []):
        raise ChowdeckError("Chowdeck's sign-in doesn't support PKCE.")
    scopes = resource.get("scopes_supported") or meta.get("scopes_supported") or []
    return AuthServer(
        issuer=issuer,
        authorization_endpoint=str(meta["authorization_endpoint"]),
        token_endpoint=str(meta["token_endpoint"]),
        scopes=tuple(str(s) for s in scopes),
        resource=str(resource.get("resource") or mcp_url),
    )


def authorize_url(
    server: AuthServer, *, client_id: str, redirect_uri: str, state: str, challenge: str
) -> str:
    query = {
        "response_type": "code",
        "client_id": client_id,
        "redirect_uri": redirect_uri,
        "state": state,
        "code_challenge": challenge,
        "code_challenge_method": "S256",
        "scope": " ".join(server.scopes),
        # RFC 8707: the token is for this MCP server only.
        "resource": server.resource,
    }
    return f"{server.authorization_endpoint}?{urlencode(query)}"


def _tokens(body: dict[str, Any], previous_refresh: str | None = None) -> Tokens:
    access = body.get("access_token")
    if not isinstance(access, str) or not access:
        raise ChowdeckError("Chowdeck didn't give us access.")
    expires = body.get("expires_in")
    return Tokens(
        access_token=access,
        # A refresh answer may leave the refresh token out: keep the one we had.
        refresh_token=body.get("refresh_token") or previous_refresh,
        expires_at=(
            datetime.now(UTC) + timedelta(seconds=int(expires))
            if isinstance(expires, int | float)
            else None
        ),
        scope=str(body.get("scope") or ""),
    )


async def _token_call(
    http: httpx.AsyncClient, server: AuthServer, form: dict[str, str]
) -> dict[str, Any]:
    try:
        r = await http.post(
            server.token_endpoint,
            data={**form, "resource": server.resource},
            timeout=TIMEOUT,
            headers={"Accept": "application/json"},
        )
    except httpx.HTTPError as exc:
        raise ChowdeckError("We couldn't reach Chowdeck. Try again shortly.") from exc
    try:
        body = r.json()
    except ValueError:
        body = {}
    if r.status_code != 200 or not isinstance(body, dict):
        if isinstance(body, dict) and body.get("error") == "invalid_grant":
            raise TokenRejected("Your Chowdeck link has expired. Link it again.", status=400)
        raise ChowdeckError("Chowdeck refused the sign-in.", status=r.status_code)
    return body


async def exchange(
    http: httpx.AsyncClient,
    server: AuthServer,
    *,
    code: str,
    verifier: str,
    client_id: str,
    redirect_uri: str,
) -> Tokens:
    body = await _token_call(
        http,
        server,
        {
            "grant_type": "authorization_code",
            "code": code,
            "code_verifier": verifier,
            "client_id": client_id,
            "redirect_uri": redirect_uri,
        },
    )
    return _tokens(body)


async def refresh(
    http: httpx.AsyncClient, server: AuthServer, *, refresh_token: str, client_id: str
) -> Tokens:
    body = await _token_call(
        http,
        server,
        {"grant_type": "refresh_token", "refresh_token": refresh_token, "client_id": client_id},
    )
    return _tokens(body, previous_refresh=refresh_token)


def _sse_messages(text: str) -> list[dict[str, Any]]:
    """JSON-RPC messages from a `text/event-stream` body (one per `data:` event)."""
    out: list[dict[str, Any]] = []
    data: list[str] = []
    for line in [*text.splitlines(), ""]:
        if line.startswith("data:"):
            data.append(line[5:].lstrip())
        elif not line.strip() and data:
            try:
                message = json.loads("\n".join(data))
            except ValueError:
                message = None
            if isinstance(message, dict):
                out.append(message)
            data = []
    return out


class McpSession:
    """One customer's conversation with the MCP server: initialize once, then call."""

    def __init__(
        self,
        http: httpx.AsyncClient,
        url: str,
        access_token: str,
        session_id: str | None = None,
    ) -> None:
        self._http = http
        self._url = url
        self._token = access_token
        # A session ID from an earlier request can be reused; a 404 means start again.
        self._session_id = session_id
        self._next_id = 0
        self._ready = session_id is not None

    @property
    def session_id(self) -> str | None:
        return self._session_id

    async def _send(
        self, method: str, params: dict[str, Any] | None, *, notify: bool = False
    ) -> Any:
        message: dict[str, Any] = {"jsonrpc": "2.0", "method": method}
        if params is not None:
            message["params"] = params
        if not notify:
            self._next_id += 1
            message["id"] = self._next_id
        headers = {
            "Authorization": f"Bearer {self._token}",
            "Content-Type": "application/json",
            "Accept": "application/json, text/event-stream",
            "MCP-Protocol-Version": PROTOCOL_VERSION,
        }
        if self._session_id:
            headers["Mcp-Session-Id"] = self._session_id
        try:
            r = await self._http.post(self._url, json=message, headers=headers, timeout=TIMEOUT)
        except httpx.HTTPError as exc:
            raise ChowdeckError("We couldn't reach Chowdeck. Try again shortly.") from exc
        if r.status_code == 401:
            raise TokenRejected("Your Chowdeck link has expired. Link it again.", status=401)
        if r.status_code == 404 and self._session_id and method != "initialize":
            raise SessionGone("Chowdeck restarted our conversation.", status=404)
        if r.status_code == 403:
            raise ChowdeckError("Chowdeck didn't allow that for your account.", status=403)
        if r.status_code >= 400:
            raise ChowdeckError("Chowdeck isn't available right now.", status=r.status_code)
        if "Mcp-Session-Id" in r.headers:
            self._session_id = r.headers["Mcp-Session-Id"]
        if notify:
            return None
        if r.headers.get("content-type", "").startswith("text/event-stream"):
            replies = _sse_messages(r.text)
        else:
            body = r.json()
            replies = body if isinstance(body, list) else [body]
        reply = next((m for m in replies if m.get("id") == message["id"]), None)
        if reply is None:
            raise ChowdeckError("Chowdeck didn't answer.")
        if "error" in reply:
            error = reply["error"] if isinstance(reply["error"], dict) else {}
            raise ChowdeckError(str(error.get("message") or "Chowdeck refused that."))
        return reply.get("result")

    async def _ensure(self) -> None:
        if self._ready:
            return
        await self._send(
            "initialize",
            {
                "protocolVersion": PROTOCOL_VERSION,
                "capabilities": {},
                "clientInfo": {"name": "afterglow", "version": "1"},
            },
        )
        await self._send("notifications/initialized", None, notify=True)
        self._ready = True

    async def _retrying(self, method: str, params: dict[str, Any]) -> Any:
        await self._ensure()
        try:
            return await self._send(method, params)
        except SessionGone:
            self._session_id, self._ready = None, False
            await self._ensure()
            return await self._send(method, params)

    async def list_tools(self) -> list[Tool]:
        tools: list[Tool] = []
        cursor: str | None = None
        for _ in range(20):  # a bound, in case a server keeps paging
            result = await self._retrying("tools/list", {"cursor": cursor} if cursor else {})
            for item in (result or {}).get("tools") or []:
                if isinstance(item, dict) and isinstance(item.get("name"), str):
                    tools.append(
                        Tool(
                            name=item["name"],
                            description=str(item.get("description") or ""),
                            input_schema=item.get("inputSchema") or {},
                        )
                    )
            cursor = (result or {}).get("nextCursor")
            if not cursor:
                break
        return tools

    async def call(self, name: str, arguments: dict[str, Any]) -> Any:
        """The tool's structured result when it gives one, else its text parsed as JSON when it
        is JSON, else the text."""
        result = await self._retrying("tools/call", {"name": name, "arguments": arguments}) or {}
        texts = [
            c.get("text", "")
            for c in result.get("content") or []
            if isinstance(c, dict) and c.get("type") == "text"
        ]
        if result.get("isError"):
            raise ToolFailed(" ".join(t for t in texts if t) or "Chowdeck couldn't do that.")
        if "structuredContent" in result:
            return result["structuredContent"]
        text = "\n".join(texts)
        try:
            return json.loads(text)
        except ValueError:
            return text
