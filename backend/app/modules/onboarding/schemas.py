"""Producer onboarding contract (frontend/lib/api/types.ts: ProducerApplication,
LicenceAgreement, TitleAgreement)."""

import re
from datetime import date, datetime
from typing import Annotated, Literal

from pydantic import AfterValidator, BaseModel, Field, model_validator

from app.core.validation import fail
from app.modules.catalogue.studio_schemas import Country

ApplicationStatus = Literal["pending", "approved", "declined", "withdrawn"]
ApplicantRole = Literal["producer", "director", "distributor", "rights_holder"]
MusicBasis = Literal["original", "licensed", "mixed", "none"]

_URL = re.compile(r"^https://[^\s/$.?#][^\s]*$", re.IGNORECASE)
_PHONE = re.compile(r"^\+?[0-9 ()-]{6,32}$")


def _hundredths(value: float) -> float:
    if abs(value * 100 - round(value * 100)) > 1e-6:
        raise fail("Use at most two decimal places for the share.")
    return round(value, 2)


SharePct = Annotated[float, Field(ge=0, le=100), AfterValidator(_hundredths)]


def _text(value: str) -> str:
    return " ".join(value.split())


def _https(value: str) -> str:
    text = value.strip()
    if text and not _URL.match(text):
        raise fail("Enter a link that starts with https://")
    return text


def _phone(value: str) -> str:
    text = value.strip()
    if text and not _PHONE.match(text):
        raise fail("Enter a phone number with its country code, like +234 803 000 0000.")
    return text


Name = Annotated[str, AfterValidator(_text), Field(min_length=2, max_length=120)]
Link = Annotated[str, Field(max_length=300), AfterValidator(_https)]


class ApplicationIn(BaseModel):
    legal_name: Name
    company: Annotated[str, AfterValidator(_text), Field(max_length=120)] = ""
    applicant_role: ApplicantRole
    country: Country
    phone: Annotated[str, Field(max_length=32), AfterValidator(_phone)] = ""
    website: Link = ""
    film_title: Name
    film_kind: Literal["movie", "series"]
    film_year: Annotated[int, Field(ge=1900, le=2100)]
    film_language: Annotated[str, Field(min_length=2, max_length=8)]
    synopsis: Annotated[str, Field(min_length=20, max_length=1000)]
    screener_url: Link = ""
    rights_statement: Literal["own_all", "licensed"]
    note: Annotated[str, Field(max_length=1000)] = ""
    # The applicant confirms what they wrote is true: required.
    confirmed: bool


class ApplicationOut(BaseModel):
    id: str
    status: ApplicationStatus
    legal_name: str
    company: str
    applicant_role: ApplicantRole
    country: str
    phone: str
    website: str
    film_title: str
    film_kind: Literal["movie", "series"]
    film_year: int
    film_language: str
    synopsis: str
    screener_url: str
    rights_statement: Literal["own_all", "licensed"]
    note: str
    created_at: datetime
    decided_at: datetime | None
    decline_reason: str


class MyApplication(BaseModel):
    """The applicant's own view: their latest application, and whether they can apply."""

    application: ApplicationOut | None
    is_creator: bool
    can_apply: bool


class QueuedApplication(ApplicationOut):
    # Staff only: the account's email and display name, to reply if needed.
    account_email: str
    account_name: str
    earlier: int


class ApplicationQueue(BaseModel):
    items: list[QueuedApplication]
    pending: int


class DeclineIn(BaseModel):
    reason: Annotated[str, Field(min_length=2, max_length=300)]


class AgreementOut(BaseModel):
    version: str
    placeholder: bool
    notice: str
    heading: str
    body: str


class MusicTrack(BaseModel):
    title: Annotated[str, AfterValidator(_text), Field(min_length=1, max_length=120)]
    rights_holder: Annotated[str, AfterValidator(_text), Field(min_length=1, max_length=120)]
    licence: Annotated[str, AfterValidator(_text), Field(max_length=200)] = ""


class RevenueTermsIn(BaseModel):
    """What an editor offers for a producer's title (D-105)."""

    share_pct: SharePct
    # None: from the day the producer accepts.
    effective_from: date | None = None


class RevenueTermsOut(BaseModel):
    share_pct: float
    effective_from: date | None
    # True when no editor has set terms: the default share.
    default: bool
    # Whether the caller may change them now (editors, while the title is not out).
    can_edit: bool


class AcceptanceIn(BaseModel):
    agreement_version: Annotated[str, Field(max_length=40)]
    # The revenue terms the producer was shown, sent back unchanged: if an editor changed them
    # meanwhile, the acceptance is refused (AGREEMENT_CHANGED).
    revenue_share_pct: SharePct
    effective_from: date | None = None
    licensor: Annotated[str, AfterValidator(_text), Field(min_length=2, max_length=160)]
    signer_name: Name
    signer_capacity: Annotated[str, AfterValidator(_text), Field(min_length=2, max_length=120)]
    territory_mode: Literal["worldwide", "countries"]
    territories: Annotated[list[Country], Field(max_length=250)] = []
    term_years: Annotated[int, Field(ge=1, le=10)]
    downloads: bool
    clips: bool
    guest_playback: bool
    translation: bool
    music_basis: MusicBasis
    music_tracks: Annotated[list[MusicTrack], Field(max_length=100)] = []
    music_confirmed: bool
    cast_consent: bool
    minors: bool
    guardian_consent: bool
    authorised: bool

    @model_validator(mode="after")
    def _complete(self) -> "AcceptanceIn":
        if self.territory_mode == "countries" and not self.territories:
            raise fail("Choose at least one country, or worldwide.")
        if self.music_basis in ("licensed", "mixed") and not self.music_tracks:
            raise fail("List each licensed track: its title and who holds its rights.")
        if not self.music_confirmed:
            raise fail("Confirm the music is cleared for streaming.")
        if not self.cast_consent:
            raise fail("Every identifiable performer must have agreed in writing.")
        if self.minors and not self.guardian_consent:
            raise fail("Performers under 18 need a parent's or guardian's written consent.")
        if not self.authorised:
            raise fail("Confirm you are the licensor or authorised to act for them.")
        return self


class AcceptanceOut(BaseModel):
    id: str
    agreement_version: str
    placeholder: bool
    text: str
    text_sha256: str
    licensor: str
    signer_name: str
    signer_capacity: str
    territory_mode: Literal["worldwide", "countries"]
    territories: list[str]
    term_years: int
    downloads: bool
    clips: bool
    guest_playback: bool
    translation: bool
    music_basis: MusicBasis
    music_tracks: list[MusicTrack]
    cast_consent: bool
    minors: bool
    guardian_consent: bool
    revenue_share_pct: float
    revenue_effective_from: date
    accepted_at: datetime
    ends_at: datetime


class TitleAgreement(BaseModel):
    """A title's online licence: none yet, the current version, or an older one that must be
    accepted again (the agreement text or the offered revenue terms changed)."""

    status: Literal["none", "current", "outdated"]
    # Creators must accept before sending to review; staff-made titles use offline licences.
    required: bool
    agreement: AgreementOut
    acceptance: AcceptanceOut | None
    terms: RevenueTermsOut
