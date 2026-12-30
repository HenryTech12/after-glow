"""Takedown notice drafts per platform (D-125). Prefilled from the case, the title and its
licence; every draft is marked for the lawyer's review and nothing here is sent by the system.
Staff copy the text into the platform's own copyright form or email it themselves."""

from datetime import datetime

from app.core.config import Settings
from app.modules.catalogue.models import Licence, Title
from app.modules.protection.models import TakedownCase
from app.modules.protection.schemas import NoticeOut

REVIEW = "DRAFT: to be reviewed by counsel before it is used. Not legal advice."

# Where each platform takes notices. Addresses and forms change: check the platform's help
# centre before sending, and update this table when they move.
WHERE = {
    "youtube": "YouTube's copyright removal webform (YouTube Help → Policies → Copyright → "
    "Submit a copyright removal request), signed in to the rights owner's Google account.",
    "telegram": "Email dmca@telegram.org (the copyright address in Telegram's FAQ) with the "
    "link to the channel post.",
    "facebook": "Meta's copyright report form (Facebook Help Centre → Intellectual property → "
    "Copyright → Report a violation).",
    "tiktok": "TikTok's intellectual property infringement report form (TikTok Support → "
    "Report a problem → Intellectual property).",
    "website": "The site's abuse or copyright contact, or its hosting provider's abuse "
    "address (find it with a WHOIS look-up on the domain).",
}


def _placeholder(value: str, label: str) -> str:
    return value.strip() or f"[{label}]"


def render(
    settings: Settings,
    case: TakedownCase,
    title: Title,
    licence: Licence | None,
    at: datetime,
) -> NoticeOut:
    owner = _placeholder(licence.owner if licence else "", "Rights owner's legal name")
    contact = _placeholder(settings.takedown_contact_name, "Name of the person sending this")
    email = _placeholder(settings.takedown_contact_email, "Contact email")
    work = f"{title.title} ({title.year})"
    official = f"{settings.public_web_url.rstrip('/')}/title/{title.slug}"
    subject = f"Copyright infringement notice: {work}"
    body = "\n".join(
        [
            REVIEW,
            "",
            f"Date: {at.strftime('%-d %B %Y')}",
            f"To: {case.platform.capitalize() if case.platform != 'website' else 'Site operator'}",
            "",
            f"I write on behalf of {owner}, the owner of the copyright in the "
            f'{"series" if title.kind == "series" else "film"} "{work}", which is licensed '
            f"for streaming on {settings.brand_name} ({official}).",
            "",
            "The following material copies the work without permission:",
            f"  {case.url}",
            "",
            "Please remove it or disable access to it.",
            "",
            "I have a good-faith belief that this use is not authorised by the copyright "
            "owner, its agent or the law. The information in this notice is accurate, and I "
            "am authorised to act on behalf of the owner.",
            "",
            f"{contact}",
            f"For {owner}",
            f"{email}",
            "",
            "Signature: [signature]",
        ]
    )
    return NoticeOut(
        platform=case.platform,
        subject=subject,
        body=body,
        where_to_send=WHERE[case.platform],
        review_note=REVIEW,
    )
