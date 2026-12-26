"""Request and response bodies for accounts (spec 8.1, 8.2), as the web app's types define."""

from datetime import datetime
from typing import Annotated, Any, Literal

from pydantic import BaseModel, BeforeValidator, ConfigDict, Field

from app.core import validation

Email = Annotated[str, BeforeValidator(validation.email)]
NewPassword = Annotated[str, BeforeValidator(validation.new_password)]
DisplayName = Annotated[str, BeforeValidator(validation.display_name)]

AvatarKey = Literal["ember", "gold", "ivory", "sea", "leaf", "night"]
DataMode = Literal["auto", "saver", "standard", "high", "best"]
AVATARS = ("ember", "gold", "ivory", "sea", "leaf", "night")
DATA_MODES = ("auto", "saver", "standard", "high", "best")


def _one_of(options: tuple[str, ...], message: str) -> BeforeValidator:
    def check(value: object) -> object:
        if value not in options:
            raise validation.fail(message)
        return value

    return BeforeValidator(check)


AvatarIn = Annotated[AvatarKey, _one_of(AVATARS, "Pick one of the avatars.")]
DataModeIn = Annotated[DataMode, _one_of(DATA_MODES, "Unknown data mode.")]


def _strings(value: object) -> list[str]:
    """Keeps the strings of a list, at most 30 of up to 64 characters (as the web app sends)."""
    if not isinstance(value, list):
        return []
    return [v[:64] for v in value if isinstance(v, str)][:30]


StringList = Annotated[list[str], BeforeValidator(_strings)]


class Strict(BaseModel):
    model_config = ConfigDict(extra="ignore")


class UserOut(BaseModel):
    id: str
    email: str
    display_name: str
    email_verified: bool
    providers: list[Literal["password", "google"]]
    created_at: datetime


class Preferences(BaseModel):
    genres: StringList = Field(default_factory=list)
    countries: StringList = Field(default_factory=list)
    languages: StringList = Field(default_factory=list)


class ProfileOut(BaseModel):
    id: str
    name: str
    avatar: AvatarKey
    kids: bool
    max_age: int | None
    data_mode: DataMode
    preferences: Preferences
    onboarded: bool
    # Movie Circles on this profile: off by default for kids profiles (D-077).
    circles: bool


class SessionInfo(BaseModel):
    user: UserOut | None
    profile: ProfileOut | None
    profiles_count: int


class SignupIn(Strict):
    email: Email
    password: NewPassword
    display_name: DisplayName
    # Where the email link returns to once the account exists (a path on the web app).
    next: Annotated[str, Field(max_length=200)] = "/home"


class SignupAccepted(BaseModel):
    """The same answer whether or not the address already has an account (no enumeration)."""

    status: Literal["check_email"] = "check_email"
    email: str


class LoginIn(Strict):
    email: Email
    password: Annotated[str, Field(max_length=128)]
    # A Turnstile answer, needed after repeated failures (CHALLENGE_REQUIRED).
    challenge: Annotated[str, Field(max_length=2048)] = ""


class TokenIn(Strict):
    token: Annotated[str, Field(min_length=10, max_length=200)]


class ForgotIn(Strict):
    email: Email


class ResetIn(Strict):
    token: Annotated[str, Field(min_length=10, max_length=200)]
    password: NewPassword


class ChangePasswordIn(Strict):
    current: Annotated[str, Field(max_length=128)]
    password: NewPassword


class DeviceSession(BaseModel):
    id: str
    label: str
    created_at: datetime
    current: bool


class DeviceSessions(BaseModel):
    items: list[DeviceSession]


class TotpSetup(BaseModel):
    secret: str
    otpauth_uri: str


class CodeIn(Strict):
    """A code from the authenticator app."""

    code: Annotated[str, Field(min_length=6, max_length=6, pattern=r"^\d{6}$")]


class CheckCodeIn(Strict):
    """An authenticator code, or one of the backup codes (XXXX-XXXX, dash and case optional)."""

    code: Annotated[
        str, Field(min_length=6, max_length=9, pattern=r"^(\d{6}|[A-Za-z0-9]{4}-?[A-Za-z0-9]{4})$")
    ]


class BackupCodes(BaseModel):
    """Shown once: only their HMACs are stored."""

    backup_codes: list[str]


class DeletionScheduled(BaseModel):
    delete_after: datetime


class Problem(BaseModel):
    """The error envelope, for the OpenAPI documentation."""

    error: dict[str, Any]
