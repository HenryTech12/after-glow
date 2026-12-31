"""Community (spec 8.10, Increment 11, D-135 to D-140): groups and their posts, polls,
debates, the shared watchlist, follows, mutes, ratings, reviews and reports.

Blocks are the Movie Circles table (`user_blocks`): one block covers circles, parties and
groups."""

import uuid
from datetime import datetime
from typing import Any

from sqlalchemy import (
    Boolean,
    CheckConstraint,
    DateTime,
    ForeignKey,
    Index,
    LargeBinary,
    PrimaryKeyConstraint,
    SmallInteger,
    String,
    Text,
    UniqueConstraint,
)
from sqlalchemy.dialects.postgresql import JSONB, UUID
from sqlalchemy.orm import Mapped, mapped_column

from app.core.db import Base
from app.core.models import now_column

VISIBILITIES = ("public", "private")
ROLES = ("owner", "admin", "member")
KINDS = ("message", "title", "poll", "debate")
SIDES = ("agree", "disagree")
TARGETS = ("post", "reply", "review", "person")
REASONS = ("spoiler", "harassment", "hate", "spam", "other")
REPORT_STATUSES = ("open", "removed", "dismissed")


def _in(column: str, values: tuple[str, ...]) -> str:
    return f"{column} IN ({', '.join(repr(v) for v in values)})"


def _user(ondelete: str = "CASCADE", **kw: Any) -> Mapped[Any]:
    return mapped_column(UUID(as_uuid=True), ForeignKey("users.id", ondelete=ondelete), **kw)


class CommunityGroup(Base):
    """A group. Public groups can be found and read by any account; private ones only by their
    members, and joined only with the invite link. The invite token is kept as a keyed hash
    (looked up) and sealed (shown to owners and admins), like party codes."""

    __tablename__ = "community_groups"
    __table_args__ = (
        CheckConstraint(_in("visibility", VISIBILITIES), name="visibility"),
        Index("ix_community_groups_discover", "visibility", "created_at"),
    )

    id: Mapped[str] = mapped_column(String(24), primary_key=True)
    name: Mapped[str] = mapped_column(String(60), nullable=False)
    description: Mapped[str] = mapped_column(String(280), nullable=False, default="")
    visibility: Mapped[str] = mapped_column(String(10), nullable=False)
    cover_title_id: Mapped[str | None] = mapped_column(
        String(64), ForeignKey("titles.id", ondelete="SET NULL")
    )
    invite_hash: Mapped[bytes] = mapped_column(LargeBinary(32), nullable=False, unique=True)
    invite_sealed: Mapped[str] = mapped_column(Text, nullable=False)
    created_by: Mapped[uuid.UUID | None] = _user("SET NULL")
    created_at: Mapped[datetime] = now_column()


class GroupMember(Base):
    """An account in a group, shown with the profile it joined as."""

    __tablename__ = "group_members"
    __table_args__ = (
        PrimaryKeyConstraint("group_id", "user_id"),
        CheckConstraint(_in("role", ROLES), name="role"),
    )

    group_id: Mapped[str] = mapped_column(
        String(24), ForeignKey("community_groups.id", ondelete="CASCADE"), nullable=False
    )
    user_id: Mapped[uuid.UUID] = _user(nullable=False, index=True)
    profile_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("profiles.id", ondelete="SET NULL")
    )
    name: Mapped[str] = mapped_column(String(20), nullable=False)
    avatar: Mapped[str] = mapped_column(String(10), nullable=False)
    role: Mapped[str] = mapped_column(String(10), nullable=False)
    joined_at: Mapped[datetime] = now_column()


class GroupPost(Base):
    """A message, a movie card, a poll or a debate's hot take in a group's chat."""

    __tablename__ = "group_posts"
    __table_args__ = (
        CheckConstraint(_in("kind", KINDS), name="kind"),
        Index("ix_group_posts_group", "group_id", "created_at"),
    )

    id: Mapped[str] = mapped_column(String(24), primary_key=True)
    group_id: Mapped[str] = mapped_column(
        String(24), ForeignKey("community_groups.id", ondelete="CASCADE"), nullable=False
    )
    user_id: Mapped[uuid.UUID] = _user(nullable=False, index=True)
    profile_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("profiles.id", ondelete="SET NULL")
    )
    author_name: Mapped[str] = mapped_column(String(20), nullable=False)
    author_avatar: Mapped[str] = mapped_column(String(10), nullable=False)
    kind: Mapped[str] = mapped_column(String(10), nullable=False)
    text: Mapped[str] = mapped_column(String(1000), nullable=False, default="")
    spoiler: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    title_id: Mapped[str | None] = mapped_column(
        String(64), ForeignKey("titles.id", ondelete="SET NULL")
    )
    poll_question: Mapped[str | None] = mapped_column(String(200))
    # [{"id": "a", "label": "…"}, …]
    poll_options: Mapped[list[dict[str, str]] | None] = mapped_column(JSONB)
    debate_take: Mapped[str | None] = mapped_column(String(280))
    removed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    removed_by: Mapped[uuid.UUID | None] = _user("SET NULL")
    created_at: Mapped[datetime] = now_column()


class GroupPollVote(Base):
    __tablename__ = "group_poll_votes"
    __table_args__ = (PrimaryKeyConstraint("post_id", "user_id"),)

    post_id: Mapped[str] = mapped_column(
        String(24), ForeignKey("group_posts.id", ondelete="CASCADE"), nullable=False
    )
    user_id: Mapped[uuid.UUID] = _user(nullable=False, index=True)
    option: Mapped[str] = mapped_column(String(1), nullable=False)
    voted_at: Mapped[datetime] = now_column()


class GroupDebateVote(Base):
    __tablename__ = "group_debate_votes"
    __table_args__ = (
        PrimaryKeyConstraint("post_id", "user_id"),
        CheckConstraint(_in("side", SIDES), name="side"),
    )

    post_id: Mapped[str] = mapped_column(
        String(24), ForeignKey("group_posts.id", ondelete="CASCADE"), nullable=False
    )
    user_id: Mapped[uuid.UUID] = _user(nullable=False, index=True)
    side: Mapped[str] = mapped_column(String(10), nullable=False)
    voted_at: Mapped[datetime] = now_column()


class GroupDebateReply(Base):
    """A reply on one side of a debate."""

    __tablename__ = "group_debate_replies"
    __table_args__ = (
        CheckConstraint(_in("side", SIDES), name="side"),
        Index("ix_group_debate_replies_post", "post_id", "created_at"),
    )

    id: Mapped[str] = mapped_column(String(24), primary_key=True)
    post_id: Mapped[str] = mapped_column(
        String(24), ForeignKey("group_posts.id", ondelete="CASCADE"), nullable=False
    )
    user_id: Mapped[uuid.UUID] = _user(nullable=False, index=True)
    profile_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("profiles.id", ondelete="SET NULL")
    )
    author_name: Mapped[str] = mapped_column(String(20), nullable=False)
    author_avatar: Mapped[str] = mapped_column(String(10), nullable=False)
    side: Mapped[str] = mapped_column(String(10), nullable=False)
    text: Mapped[str] = mapped_column(String(500), nullable=False)
    removed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    removed_by: Mapped[uuid.UUID | None] = _user("SET NULL")
    created_at: Mapped[datetime] = now_column()


class GroupWatchItem(Base):
    """A title on the group's shared watchlist, and who added it."""

    __tablename__ = "group_watchlist"
    __table_args__ = (PrimaryKeyConstraint("group_id", "title_id"),)

    group_id: Mapped[str] = mapped_column(
        String(24), ForeignKey("community_groups.id", ondelete="CASCADE"), nullable=False
    )
    title_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("titles.id", ondelete="CASCADE"), nullable=False
    )
    user_id: Mapped[uuid.UUID | None] = _user("SET NULL", index=True)
    added_by_name: Mapped[str] = mapped_column(String(20), nullable=False)
    added_at: Mapped[datetime] = now_column()


class Follow(Base):
    """One account follows another. `label` is the name they were followed under."""

    __tablename__ = "follows"
    __table_args__ = (PrimaryKeyConstraint("follower_id", "followed_id"),)

    follower_id: Mapped[uuid.UUID] = _user(nullable=False)
    followed_id: Mapped[uuid.UUID] = _user(nullable=False, index=True)
    label: Mapped[str] = mapped_column(String(20), nullable=False)
    avatar: Mapped[str] = mapped_column(String(10), nullable=False)
    created_at: Mapped[datetime] = now_column()


class UserMute(Base):
    """The muter sees the muted account's group posts folded (they are not told)."""

    __tablename__ = "user_mutes"
    __table_args__ = (PrimaryKeyConstraint("muter_id", "muted_id"),)

    muter_id: Mapped[uuid.UUID] = _user(nullable=False)
    muted_id: Mapped[uuid.UUID] = _user(nullable=False, index=True)
    label: Mapped[str] = mapped_column(String(20), nullable=False)
    avatar: Mapped[str] = mapped_column(String(10), nullable=False)
    created_at: Mapped[datetime] = now_column()


class TitleRating(Base):
    """A profile's star rating of a title (1 to 5). Per profile: a household shares an account,
    not a taste."""

    __tablename__ = "title_ratings"
    __table_args__ = (
        PrimaryKeyConstraint("profile_id", "title_id"),
        CheckConstraint("rating BETWEEN 1 AND 5", name="rating"),
    )

    profile_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("profiles.id", ondelete="CASCADE"), nullable=False
    )
    title_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("titles.id", ondelete="CASCADE"), nullable=False, index=True
    )
    user_id: Mapped[uuid.UUID] = _user(nullable=False, index=True)
    rating: Mapped[int] = mapped_column(SmallInteger, nullable=False)
    updated_at: Mapped[datetime] = now_column()


class TitleReview(Base):
    """A profile's written review of a title (one each), with the rating it was written with."""

    __tablename__ = "title_reviews"
    __table_args__ = (
        UniqueConstraint("profile_id", "title_id"),
        CheckConstraint("rating BETWEEN 1 AND 5", name="rating"),
        Index("ix_title_reviews_title", "title_id", "created_at"),
    )

    id: Mapped[str] = mapped_column(String(24), primary_key=True)
    title_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("titles.id", ondelete="CASCADE"), nullable=False
    )
    user_id: Mapped[uuid.UUID] = _user(nullable=False, index=True)
    profile_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("profiles.id", ondelete="CASCADE"), nullable=False
    )
    author_name: Mapped[str] = mapped_column(String(20), nullable=False)
    rating: Mapped[int] = mapped_column(SmallInteger, nullable=False)
    body: Mapped[str] = mapped_column(String(2000), nullable=False)
    spoiler: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    removed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    removed_by: Mapped[uuid.UUID | None] = _user("SET NULL")
    created_at: Mapped[datetime] = now_column()
    updated_at: Mapped[datetime] = now_column()


class CommunityReport(Base):
    """A report of a post, a debate reply, a review or a person, for the Studio queue. The
    reported account is kept for moderators only; the reporter's export never names them."""

    __tablename__ = "community_reports"
    __table_args__ = (
        CheckConstraint(_in("target_kind", TARGETS), name="target_kind"),
        CheckConstraint(_in("reason", REASONS), name="reason"),
        CheckConstraint(_in("status", REPORT_STATUSES), name="status"),
        UniqueConstraint("user_id", "target_kind", "target_id"),
        Index("ix_community_reports_queue", "status", "created_at"),
    )

    id: Mapped[str] = mapped_column(String(24), primary_key=True)
    user_id: Mapped[uuid.UUID] = _user(nullable=False, index=True)
    target_kind: Mapped[str] = mapped_column(String(10), nullable=False)
    target_id: Mapped[str] = mapped_column(String(40), nullable=False)
    target_user_id: Mapped[uuid.UUID | None] = _user("SET NULL", index=True)
    reason: Mapped[str] = mapped_column(String(12), nullable=False)
    note: Mapped[str] = mapped_column(String(500), nullable=False, default="")
    excerpt: Mapped[str] = mapped_column(String(200), nullable=False, default="")
    status: Mapped[str] = mapped_column(String(10), nullable=False, default="open")
    decided_by: Mapped[uuid.UUID | None] = _user("SET NULL")
    decided_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    created_at: Mapped[datetime] = now_column()
