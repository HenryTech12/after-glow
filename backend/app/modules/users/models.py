"""Accounts (spec 11: users, oauth_accounts) and account-wide settings."""

import uuid
from datetime import datetime

from sqlalchemy import Boolean, DateTime, ForeignKey, String, Text, UniqueConstraint
from sqlalchemy.dialects.postgresql import CITEXT, UUID
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.core.db import Base
from app.core.models import now_column, uuid_pk


class User(Base):
    __tablename__ = "users"

    id: Mapped[uuid.UUID] = uuid_pk()
    email: Mapped[str] = mapped_column(CITEXT, unique=True, nullable=False)
    display_name: Mapped[str] = mapped_column(String(40), nullable=False)
    password_hash: Mapped[str | None] = mapped_column(Text)
    email_verified_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # TOTP secret, AES-GCM encrypted (core.security); set once MFA is enabled.
    mfa_secret_enc: Mapped[str | None] = mapped_column(Text)
    mfa_pending_enc: Mapped[str | None] = mapped_column(Text)
    # Last accepted TOTP step: a code is never accepted twice.
    mfa_last_counter: Mapped[int | None] = mapped_column()
    # Set when the owner asks to delete the account: it is erased after this time unless they
    # use the link in the email to keep it.
    delete_after: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), index=True)
    # Suspended by an admin (D-123, e.g. a traced leak): signed out everywhere and can't sign in
    # until reinstated. The reason is for staff; the email to the owner doesn't quote it.
    suspended_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    suspended_reason: Mapped[str | None] = mapped_column(String(300))
    created_at: Mapped[datetime] = now_column()

    oauth_accounts: Mapped[list["OAuthAccount"]] = relationship(
        back_populates="user", cascade="all, delete-orphan", passive_deletes=True
    )

    @property
    def email_verified(self) -> bool:
        return self.email_verified_at is not None

    @property
    def mfa_enabled(self) -> bool:
        return self.mfa_secret_enc is not None


class OAuthAccount(Base):
    __tablename__ = "oauth_accounts"
    __table_args__ = (UniqueConstraint("provider", "subject"),)

    id: Mapped[uuid.UUID] = uuid_pk()
    user_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True
    )
    provider: Mapped[str] = mapped_column(String(20), nullable=False)
    subject: Mapped[str] = mapped_column(String(255), nullable=False)
    created_at: Mapped[datetime] = now_column()

    user: Mapped[User] = relationship(back_populates="oauth_accounts")


class UserSettings(Base):
    """Quiet hours and privacy (spec 8.15). Notification choices live in notification_prefs."""

    __tablename__ = "user_settings"

    user_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="CASCADE"), primary_key=True
    )
    quiet_enabled: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    quiet_start: Mapped[str] = mapped_column(String(5), default="22:00", nullable=False)
    quiet_end: Mapped[str] = mapped_column(String(5), default="07:00", nullable=False)
    timezone: Mapped[str] = mapped_column(String(64), default="Africa/Lagos", nullable=False)
    circle_mode: Mapped[str] = mapped_column(String(10), default="private", nullable=False)
    who_can_invite: Mapped[str] = mapped_column(String(10), default="following", nullable=False)
    party_requests: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    history_visibility: Mapped[str] = mapped_column(String(10), default="only_me", nullable=False)


class NotificationPref(Base):
    """One row per category x channel the user changed from the default (spec 10)."""

    __tablename__ = "notification_prefs"

    user_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="CASCADE"), primary_key=True
    )
    category: Mapped[str] = mapped_column(String(32), primary_key=True)
    channel: Mapped[str] = mapped_column(String(10), primary_key=True)
    enabled: Mapped[bool] = mapped_column(Boolean, nullable=False)
