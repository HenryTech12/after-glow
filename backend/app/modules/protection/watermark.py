"""Session watermarks (D-122).

While a title's premiere runs, or always for a title whose producer asked for it, each playback
session gets a random code that the player draws faintly over the picture, moving slowly. The
code is random: by itself it says nothing about the viewer. Only this table maps it back to the
session, account and time, for an admin tracing a leaked recording.

It is a deterrent and a trace, not protection: an overlay can be cropped, blurred or painted out
of a recording. Watermarks built into the video segments are the stronger option (D-127).
"""

import re
import secrets
import uuid
from datetime import datetime, timedelta

from sqlalchemy import delete
from sqlalchemy.ext.asyncio import AsyncSession

from app.modules.protection.models import TitleProtection, WatermarkCode

# No 0/O/1/I/L, like party codes: a code read off a phone recording is easy to type back.
ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"
LENGTH = 8
_ATTEMPTS = 5


def new_code() -> str:
    return "".join(secrets.choice(ALPHABET) for _ in range(LENGTH))


def display(code: str) -> str:
    return f"{code[:4]}-{code[4:]}"


def normalise(raw: str) -> str | None:
    """A code as typed back from a recording: any case, with or without the dash or spaces.
    None if it can't be one (wrong length, or 0/O/1/I/L, which codes never hold)."""
    text = re.sub(r"[\s\-_.]", "", raw.upper())
    if len(text) != LENGTH or any(c not in ALPHABET for c in text):
        return None
    return text


async def reason_for(db: AsyncSession, title_id: str, premiere_live: bool) -> str | None:
    if premiere_live:
        return "premiere"
    choice = await db.get(TitleProtection, title_id)
    return "producer" if choice is not None and choice.watermark_always else None


async def issue(
    db: AsyncSession,
    *,
    reason: str,
    session_id: str,
    user_id: uuid.UUID | None,
    profile_id: uuid.UUID | None,
    title_id: str,
    episode_id: str | None,
    device: str,
    territory: str,
    network_hash: str | None,
    party_id: str | None,
) -> str:
    """Records a fresh code for the session (flushed, not committed) and returns it."""
    for _ in range(_ATTEMPTS):
        code = new_code()
        if await db.get(WatermarkCode, code) is None:
            break
    else:  # pragma: no cover - 31^8 codes; five collisions in a row don't happen
        raise RuntimeError("could not find a free watermark code")
    db.add(
        WatermarkCode(
            code=code,
            session_id=session_id,
            user_id=user_id,
            profile_id=profile_id,
            title_id=title_id,
            episode_id=episode_id,
            reason=reason,
            device=device,
            territory=territory,
            network_hash=network_hash,
            party_id=party_id,
        )
    )
    await db.flush()
    return code


async def purge(db: AsyncSession, at: datetime, retention_days: int) -> int:
    """Forgets codes past their retention (D-122). Commits."""
    result = await db.execute(
        delete(WatermarkCode).where(WatermarkCode.issued_at < at - timedelta(days=retention_days))
    )
    await db.commit()
    return int(getattr(result, "rowcount", 0) or 0)
