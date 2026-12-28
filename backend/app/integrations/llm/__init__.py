"""Language models behind one interface (D-087). Groq first; the provider can be swapped.

`complete` sends chat messages and returns the model's text. Glow asks for a JSON object and
checks every field of the answer itself, so nothing here trusts the model.

- **Groq:** the OpenAI-compatible chat completions endpoint, JSON mode, low temperature. The
  caller sets a hard timeout; a slow or failed call raises `LLMError`, and Glow answers from
  the catalogue instead.
- **Stand-in:** development and tests only (refused in staging and production by Settings). It
  needs no network and no key: it reads the candidate list Glow sends and answers from it, in
  the same JSON shape, so the whole Glow flow can be exercised locally.
- **None:** no model. Glow answers from the catalogue search alone.
"""

import json
import logging
from collections.abc import Sequence
from typing import Any, Literal, Protocol, TypedDict

import httpx

from app.core.config import Settings

logger = logging.getLogger("afterglow.llm")

GROQ_CHAT_URL = "https://api.groq.com/openai/v1/chat/completions"


class Message(TypedDict):
    role: Literal["system", "user", "assistant"]
    content: str


class LLMError(Exception):
    """The model did not answer usably: timeout, HTTP error, or an empty answer."""


class LLM(Protocol):
    name: str

    async def complete(
        self, messages: Sequence[Message], *, max_tokens: int, seconds: float
    ) -> str: ...


class Groq:
    name = "groq"

    def __init__(self, api_key: str, model: str, http: httpx.AsyncClient) -> None:
        self._key = api_key
        self._model = model
        self._http = http

    async def complete(
        self, messages: Sequence[Message], *, max_tokens: int, seconds: float
    ) -> str:
        try:
            response = await self._http.post(
                GROQ_CHAT_URL,
                headers={"authorization": f"Bearer {self._key}"},
                json={
                    "model": self._model,
                    "messages": list(messages),
                    "temperature": 0.3,
                    "max_tokens": max_tokens,
                    "response_format": {"type": "json_object"},
                },
                timeout=httpx.Timeout(seconds, connect=min(seconds, 1.0)),
            )
            response.raise_for_status()
            body: Any = response.json()
            text = body["choices"][0]["message"]["content"]
        except (httpx.HTTPError, ValueError, KeyError, IndexError, TypeError) as exc:
            # Never log the prompt or the answer: they can hold what the person typed.
            logger.warning(
                "llm_unavailable", extra={"provider": "groq", "error": type(exc).__name__}
            )
            raise LLMError(type(exc).__name__) from exc
        if not isinstance(text, str) or not text.strip():
            raise LLMError("empty")
        return text


class StandIn:
    """Answers from the candidates Glow sends, deterministically (development and tests)."""

    name = "standin"

    async def complete(
        self, messages: Sequence[Message], *, max_tokens: int, seconds: float
    ) -> str:
        data = _last_data_block(messages)
        candidates = data.get("catalogue", []) if isinstance(data, dict) else []
        style = data.get("style", "en") if isinstance(data, dict) else "en"
        picks = []
        for c in candidates[:3]:
            if isinstance(c, dict) and isinstance(c.get("id"), str):
                genre = (c.get("genres") or ["film"])[0]
                why = (
                    f"Na {str(genre).lower()} wey go sweet you."
                    if style == "pcm"
                    else f"A {str(genre).lower()} pick that fits what you asked for."
                )
                picks.append({"id": c["id"], "why": why})
        reply = "See wetin I find for you." if style == "pcm" else "Here’s what I found for you."
        return json.dumps({"off_topic": False, "reply": reply, "picks": picks})


def _last_data_block(messages: Sequence[Message]) -> Any:
    for m in reversed(messages):
        if m["role"] == "user":
            try:
                return json.loads(m["content"])
            except ValueError:
                return {}
    return {}


def llm_from_settings(settings: Settings, http: httpx.AsyncClient) -> LLM | None:
    if settings.llm_provider == "groq" and settings.groq_api_key:
        return Groq(settings.groq_api_key, settings.groq_model, http)
    if settings.llm_provider == "standin":
        return StandIn()
    return None
