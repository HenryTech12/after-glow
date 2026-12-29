"""The online non-exclusive licence a producer accepts for each title (P1, D-102).

PLACEHOLDER: the wording below is not the lawyer's version and must be replaced by it before
any producer relies on it. Every screen that shows it says so (`PLACEHOLDER`), and every
acceptance records the version, whether it was the placeholder, the exact text shown and its
SHA-256. To replace it: add the lawyer's text as a new version, set `CURRENT` to it with
`placeholder=False`, and keep the old versions here so earlier acceptances still name their
text. Producers who accepted the placeholder are asked to accept the new version on their next
visit to the title (the Studio shows the title as needing a fresh acceptance).
"""

import hashlib
from dataclasses import dataclass
from datetime import datetime


def percent(basis_points: int) -> str:
    """6000 -> "60%", 6250 -> "62.5%"."""
    return f"{basis_points / 100:g}%"


@dataclass(frozen=True)
class Agreement:
    version: str
    placeholder: bool
    heading: str
    body: str


PLACEHOLDER_NOTICE = (
    "PLACEHOLDER TEXT: to be replaced by the lawyer's version. This wording is a draft for "
    "testing the process and is not legal advice."
)

_PLACEHOLDER_BODY = """\
1. Grant. The Licensor grants {brand} a non-exclusive licence to stream the Work, and the
   artwork, stills, synopsis, trailer and credits supplied with it, to viewers in the
   Territory during the Term, on {brand}'s websites and apps.

2. Non-exclusive. The Licensor keeps every other right in the Work and may license it to
   anyone else, on any terms, at any time.

3. Optional rights. {brand} may also offer the rights the Licensor ticks in the Schedule
   (offline downloads, short clips, playback without an account, subtitle translation), and
   no others.

4. What the Licensor confirms. The Licensor owns the Work or holds every right needed to grant
   this licence; the music in the Work is cleared for streaming in the Territory as declared
   in the Schedule; every identifiable performer agreed in writing to appear and to the
   Work's distribution, with a parent's or guardian's written consent for anyone under 18;
   and the Work does not infringe anyone's rights. The Licensor will show the releases and
   music licences to {brand} on request.

5. Takedown. {brand} may stop showing the Work at any time, for any reason. The Licensor may
   ask {brand} to stop showing it, and {brand} will do so within 30 days.

6. Payment. Revenue sharing, if any, is set out separately when {brand} offers it. This
   licence gives no right to payment by itself.

7. Term. The licence starts when the Licensor accepts it and lasts for the Term in the
   Schedule, unless ended under clause 5.

8. Acceptance. Typing a full name and accepting below is the Licensor's signature. The person
   accepting confirms they are the Licensor or are authorised to act for the Licensor.
"""

PLACEHOLDER_2026_12 = Agreement(
    version="placeholder-2026-12",
    placeholder=True,
    heading="Non-exclusive streaming licence",
    body=_PLACEHOLDER_BODY,
)

# The same, with the revenue share in the Schedule (D-105).
PLACEHOLDER_2026_12B = Agreement(
    version="placeholder-2026-12b",
    placeholder=True,
    heading="Non-exclusive streaming licence",
    body=_PLACEHOLDER_BODY.replace(
        """6. Payment. Revenue sharing, if any, is set out separately when {brand} offers it. This
   licence gives no right to payment by itself.""",
        """6. Payment. {brand} pays the Licensor the Revenue share in the Schedule: that percentage
   of the net revenue {brand} attributes to the Work under its published revenue rules, from
   the Effective date in the Schedule, for as long as this licence lasts.""",
    ),
)

VERSIONS = {a.version: a for a in (PLACEHOLDER_2026_12, PLACEHOLDER_2026_12B)}
CURRENT = PLACEHOLDER_2026_12B


@dataclass(frozen=True)
class Schedule:
    """The per-title terms filled in by the producer: part of the text they accept."""

    title: str
    licensor: str
    signer_name: str
    signer_capacity: str
    territory: str
    term_years: int
    downloads: bool
    clips: bool
    guest_playback: bool
    translation: bool
    music: str
    cast: str
    revenue_share: str
    effective_from: str


def _yes(value: bool) -> str:
    return "yes" if value else "no"


def render(agreement: Agreement, brand: str, schedule: Schedule, at: datetime) -> str:
    """The whole text the producer accepts: notice, clauses and the Schedule, as plain text.
    Stored with each acceptance, so the record shows exactly what was agreed."""
    lines = []
    if agreement.placeholder:
        lines += [PLACEHOLDER_NOTICE, ""]
    lines += [
        f"{agreement.heading} ({agreement.version})",
        "",
        agreement.body.format(brand=brand).rstrip(),
        "",
        "Schedule",
        f"- Work: {schedule.title}",
        f"- Licensor: {schedule.licensor}",
        f"- Accepted by: {schedule.signer_name}, {schedule.signer_capacity}",
        f"- Territory: {schedule.territory}",
        f"- Term: {schedule.term_years} year{'s' if schedule.term_years != 1 else ''}",
        f"- Offline downloads: {_yes(schedule.downloads)}",
        f"- Short clips: {_yes(schedule.clips)}",
        f"- Playback without an account: {_yes(schedule.guest_playback)}",
        f"- Subtitle translation: {_yes(schedule.translation)}",
        f"- Music: {schedule.music}",
        f"- Cast: {schedule.cast}",
        f"- Revenue share: {schedule.revenue_share} of the net revenue attributed to the Work",
        f"- Effective date: {schedule.effective_from}",
        f"- Accepted at: {at.isoformat(timespec='seconds')}",
    ]
    return "\n".join(lines) + "\n"


def digest(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()
