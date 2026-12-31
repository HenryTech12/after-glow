"""Email providers behind one interface (D-063): Brevo's HTTP API, or SMTP (Mailpit in dev).

Providers are synchronous: they run in Celery workers, never in a request.
"""

import smtplib
from dataclasses import dataclass, field
from email.message import EmailMessage as MimeMessage
from email.utils import formataddr, make_msgid
from typing import Protocol

import httpx

from app.core.config import Settings

BREVO_URL = "https://api.brevo.com/v3/smtp/email"


@dataclass(frozen=True)
class OutgoingEmail:
    to: str
    to_name: str
    subject: str
    text: str
    html: str
    tag: str
    # Extra headers (List-Unsubscribe and List-Unsubscribe-Post on non-security email).
    headers: dict[str, str] = field(default_factory=dict)


class ProviderUnavailable(Exception):
    """A temporary failure (network, 5xx, 429, quota): try again later."""


class ProviderRejected(Exception):
    """A permanent refusal for this message (bad address, invalid request): do not retry."""


class EmailProvider(Protocol):
    def send(self, message: OutgoingEmail) -> str:
        """Sends one email; returns the provider's message id."""
        ...


class BrevoProvider:
    def __init__(
        self,
        api_key: str,
        sender_email: str,
        sender_name: str,
        client: httpx.Client | None = None,
    ) -> None:
        self._api_key = api_key
        self._sender = {"email": sender_email, "name": sender_name}
        self._client = client or httpx.Client(timeout=httpx.Timeout(10.0, connect=5.0))

    def send(self, message: OutgoingEmail) -> str:
        payload = {
            "sender": self._sender,
            "to": [{"email": message.to, "name": message.to_name}],
            "subject": message.subject,
            "textContent": message.text,
            "htmlContent": message.html,
            "tags": [message.tag],
        }
        if message.headers:
            payload["headers"] = message.headers
        try:
            response = self._client.post(
                BREVO_URL,
                json=payload,
                headers={"api-key": self._api_key, "accept": "application/json"},
            )
        except httpx.HTTPError as exc:
            raise ProviderUnavailable(f"Brevo unreachable: {type(exc).__name__}") from exc
        if response.status_code in (200, 201, 202):
            return str(response.json().get("messageId", ""))
        if response.status_code == 429 or response.status_code >= 500:
            raise ProviderUnavailable(f"Brevo answered {response.status_code}")
        if response.status_code in (401, 402, 403):
            # A bad key, no credits left or an unverified sender is our account, not this
            # message: retry
            # after it is fixed rather than losing the email.
            raise ProviderUnavailable(
                f"Brevo refused the API key or sender ({response.status_code})"
            )
        raise ProviderRejected(f"Brevo answered {response.status_code}: {response.text[:200]}")


class SmtpProvider:
    def __init__(self, host: str, port: int, sender_email: str, sender_name: str) -> None:
        self._host = host
        self._port = port
        self._sender_email = sender_email
        self._sender = formataddr((sender_name, sender_email))

    def send(self, message: OutgoingEmail) -> str:
        mime = MimeMessage()
        mime["From"] = self._sender
        mime["To"] = formataddr((message.to_name, message.to))
        mime["Subject"] = message.subject
        message_id = make_msgid(domain=self._sender_email.rpartition("@")[2] or None)
        mime["Message-ID"] = message_id
        for name, value in message.headers.items():
            mime[name] = value
        mime.set_content(message.text)
        mime.add_alternative(message.html, subtype="html")
        try:
            with smtplib.SMTP(self._host, self._port, timeout=10) as smtp:
                smtp.send_message(mime)
        except smtplib.SMTPRecipientsRefused as exc:
            raise ProviderRejected("SMTP server refused the recipient") from exc
        except (OSError, smtplib.SMTPException) as exc:
            raise ProviderUnavailable(f"SMTP failed: {type(exc).__name__}") from exc
        return message_id


def provider_from_settings(settings: Settings) -> EmailProvider:
    if settings.email_provider == "brevo":
        if not settings.brevo_api_key:
            raise RuntimeError("BREVO_API_KEY is not set")
        return BrevoProvider(
            settings.brevo_api_key, settings.email_from_address, settings.email_from_name
        )
    return SmtpProvider(
        settings.smtp_host,
        settings.smtp_port,
        settings.email_from_address,
        settings.email_from_name,
    )
