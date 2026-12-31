"""Community (Increment 11, D-135 to D-140): groups, posts, polls, debates, shared watchlists,
follows, mutes, ratings, reviews and reports.

Revision ID: 0025
Revises: 0024
Create Date: 2026-12-31 12:12:32.108441
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0025"
down_revision: str | None = "0024"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "community_reports",
        sa.Column("id", sa.String(length=24), nullable=False),
        sa.Column("user_id", sa.UUID(), nullable=False),
        sa.Column("target_kind", sa.String(length=10), nullable=False),
        sa.Column("target_id", sa.String(length=40), nullable=False),
        sa.Column("target_user_id", sa.UUID(), nullable=True),
        sa.Column("reason", sa.String(length=12), nullable=False),
        sa.Column("note", sa.String(length=500), nullable=False),
        sa.Column("excerpt", sa.String(length=200), nullable=False),
        sa.Column("status", sa.String(length=10), nullable=False),
        sa.Column("decided_by", sa.UUID(), nullable=True),
        sa.Column("decided_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.CheckConstraint(
            "reason IN ('spoiler', 'harassment', 'hate', 'spam', 'other')",
            name=op.f("ck_community_reports_reason"),
        ),
        sa.CheckConstraint(
            "status IN ('open', 'removed', 'dismissed')", name=op.f("ck_community_reports_status")
        ),
        sa.CheckConstraint(
            "target_kind IN ('post', 'reply', 'review', 'person')",
            name=op.f("ck_community_reports_target_kind"),
        ),
        sa.ForeignKeyConstraint(
            ["decided_by"],
            ["users.id"],
            name=op.f("fk_community_reports_decided_by_users"),
            ondelete="SET NULL",
        ),
        sa.ForeignKeyConstraint(
            ["target_user_id"],
            ["users.id"],
            name=op.f("fk_community_reports_target_user_id_users"),
            ondelete="SET NULL",
        ),
        sa.ForeignKeyConstraint(
            ["user_id"],
            ["users.id"],
            name=op.f("fk_community_reports_user_id_users"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_community_reports")),
        sa.UniqueConstraint(
            "user_id", "target_kind", "target_id", name=op.f("uq_community_reports_user_id")
        ),
    )
    op.create_index(
        "ix_community_reports_queue", "community_reports", ["status", "created_at"], unique=False
    )
    op.create_index(
        op.f("ix_community_reports_target_user_id"),
        "community_reports",
        ["target_user_id"],
        unique=False,
    )
    op.create_index(
        op.f("ix_community_reports_user_id"), "community_reports", ["user_id"], unique=False
    )
    op.create_table(
        "follows",
        sa.Column("follower_id", sa.UUID(), nullable=False),
        sa.Column("followed_id", sa.UUID(), nullable=False),
        sa.Column("label", sa.String(length=20), nullable=False),
        sa.Column("avatar", sa.String(length=10), nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.ForeignKeyConstraint(
            ["followed_id"],
            ["users.id"],
            name=op.f("fk_follows_followed_id_users"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["follower_id"],
            ["users.id"],
            name=op.f("fk_follows_follower_id_users"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("follower_id", "followed_id", name=op.f("pk_follows")),
    )
    op.create_index(op.f("ix_follows_followed_id"), "follows", ["followed_id"], unique=False)
    op.create_table(
        "user_mutes",
        sa.Column("muter_id", sa.UUID(), nullable=False),
        sa.Column("muted_id", sa.UUID(), nullable=False),
        sa.Column("label", sa.String(length=20), nullable=False),
        sa.Column("avatar", sa.String(length=10), nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.ForeignKeyConstraint(
            ["muted_id"],
            ["users.id"],
            name=op.f("fk_user_mutes_muted_id_users"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["muter_id"],
            ["users.id"],
            name=op.f("fk_user_mutes_muter_id_users"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("muter_id", "muted_id", name=op.f("pk_user_mutes")),
    )
    op.create_index(op.f("ix_user_mutes_muted_id"), "user_mutes", ["muted_id"], unique=False)
    op.create_table(
        "community_groups",
        sa.Column("id", sa.String(length=24), nullable=False),
        sa.Column("name", sa.String(length=60), nullable=False),
        sa.Column("description", sa.String(length=280), nullable=False),
        sa.Column("visibility", sa.String(length=10), nullable=False),
        sa.Column("cover_title_id", sa.String(length=64), nullable=True),
        sa.Column("invite_hash", sa.LargeBinary(length=32), nullable=False),
        sa.Column("invite_sealed", sa.Text(), nullable=False),
        sa.Column("created_by", sa.UUID(), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.CheckConstraint(
            "visibility IN ('public', 'private')", name=op.f("ck_community_groups_visibility")
        ),
        sa.ForeignKeyConstraint(
            ["cover_title_id"],
            ["titles.id"],
            name=op.f("fk_community_groups_cover_title_id_titles"),
            ondelete="SET NULL",
        ),
        sa.ForeignKeyConstraint(
            ["created_by"],
            ["users.id"],
            name=op.f("fk_community_groups_created_by_users"),
            ondelete="SET NULL",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_community_groups")),
        sa.UniqueConstraint("invite_hash", name=op.f("uq_community_groups_invite_hash")),
    )
    op.create_index(
        "ix_community_groups_discover",
        "community_groups",
        ["visibility", "created_at"],
        unique=False,
    )
    op.create_table(
        "title_ratings",
        sa.Column("profile_id", sa.UUID(), nullable=False),
        sa.Column("title_id", sa.String(length=64), nullable=False),
        sa.Column("user_id", sa.UUID(), nullable=False),
        sa.Column("rating", sa.SmallInteger(), nullable=False),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.CheckConstraint("rating BETWEEN 1 AND 5", name=op.f("ck_title_ratings_rating")),
        sa.ForeignKeyConstraint(
            ["profile_id"],
            ["profiles.id"],
            name=op.f("fk_title_ratings_profile_id_profiles"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["title_id"],
            ["titles.id"],
            name=op.f("fk_title_ratings_title_id_titles"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["user_id"],
            ["users.id"],
            name=op.f("fk_title_ratings_user_id_users"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("profile_id", "title_id", name=op.f("pk_title_ratings")),
    )
    op.create_index(op.f("ix_title_ratings_title_id"), "title_ratings", ["title_id"], unique=False)
    op.create_index(op.f("ix_title_ratings_user_id"), "title_ratings", ["user_id"], unique=False)
    op.create_table(
        "title_reviews",
        sa.Column("id", sa.String(length=24), nullable=False),
        sa.Column("title_id", sa.String(length=64), nullable=False),
        sa.Column("user_id", sa.UUID(), nullable=False),
        sa.Column("profile_id", sa.UUID(), nullable=False),
        sa.Column("author_name", sa.String(length=20), nullable=False),
        sa.Column("rating", sa.SmallInteger(), nullable=False),
        sa.Column("body", sa.String(length=2000), nullable=False),
        sa.Column("spoiler", sa.Boolean(), nullable=False),
        sa.Column("removed_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("removed_by", sa.UUID(), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.CheckConstraint("rating BETWEEN 1 AND 5", name=op.f("ck_title_reviews_rating")),
        sa.ForeignKeyConstraint(
            ["profile_id"],
            ["profiles.id"],
            name=op.f("fk_title_reviews_profile_id_profiles"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["removed_by"],
            ["users.id"],
            name=op.f("fk_title_reviews_removed_by_users"),
            ondelete="SET NULL",
        ),
        sa.ForeignKeyConstraint(
            ["title_id"],
            ["titles.id"],
            name=op.f("fk_title_reviews_title_id_titles"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["user_id"],
            ["users.id"],
            name=op.f("fk_title_reviews_user_id_users"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_title_reviews")),
        sa.UniqueConstraint("profile_id", "title_id", name=op.f("uq_title_reviews_profile_id")),
    )
    op.create_index(
        "ix_title_reviews_title", "title_reviews", ["title_id", "created_at"], unique=False
    )
    op.create_index(op.f("ix_title_reviews_user_id"), "title_reviews", ["user_id"], unique=False)
    op.create_table(
        "group_members",
        sa.Column("group_id", sa.String(length=24), nullable=False),
        sa.Column("user_id", sa.UUID(), nullable=False),
        sa.Column("profile_id", sa.UUID(), nullable=True),
        sa.Column("name", sa.String(length=20), nullable=False),
        sa.Column("avatar", sa.String(length=10), nullable=False),
        sa.Column("role", sa.String(length=10), nullable=False),
        sa.Column(
            "joined_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False
        ),
        sa.CheckConstraint(
            "role IN ('owner', 'admin', 'member')", name=op.f("ck_group_members_role")
        ),
        sa.ForeignKeyConstraint(
            ["group_id"],
            ["community_groups.id"],
            name=op.f("fk_group_members_group_id_community_groups"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["profile_id"],
            ["profiles.id"],
            name=op.f("fk_group_members_profile_id_profiles"),
            ondelete="SET NULL",
        ),
        sa.ForeignKeyConstraint(
            ["user_id"],
            ["users.id"],
            name=op.f("fk_group_members_user_id_users"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("group_id", "user_id", name=op.f("pk_group_members")),
    )
    op.create_index(op.f("ix_group_members_user_id"), "group_members", ["user_id"], unique=False)
    op.create_table(
        "group_posts",
        sa.Column("id", sa.String(length=24), nullable=False),
        sa.Column("group_id", sa.String(length=24), nullable=False),
        sa.Column("user_id", sa.UUID(), nullable=False),
        sa.Column("profile_id", sa.UUID(), nullable=True),
        sa.Column("author_name", sa.String(length=20), nullable=False),
        sa.Column("author_avatar", sa.String(length=10), nullable=False),
        sa.Column("kind", sa.String(length=10), nullable=False),
        sa.Column("text", sa.String(length=1000), nullable=False),
        sa.Column("spoiler", sa.Boolean(), nullable=False),
        sa.Column("title_id", sa.String(length=64), nullable=True),
        sa.Column("poll_question", sa.String(length=200), nullable=True),
        sa.Column("poll_options", postgresql.JSONB(astext_type=sa.Text()), nullable=True),
        sa.Column("debate_take", sa.String(length=280), nullable=True),
        sa.Column("removed_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("removed_by", sa.UUID(), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.CheckConstraint(
            "kind IN ('message', 'title', 'poll', 'debate')", name=op.f("ck_group_posts_kind")
        ),
        sa.ForeignKeyConstraint(
            ["group_id"],
            ["community_groups.id"],
            name=op.f("fk_group_posts_group_id_community_groups"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["profile_id"],
            ["profiles.id"],
            name=op.f("fk_group_posts_profile_id_profiles"),
            ondelete="SET NULL",
        ),
        sa.ForeignKeyConstraint(
            ["removed_by"],
            ["users.id"],
            name=op.f("fk_group_posts_removed_by_users"),
            ondelete="SET NULL",
        ),
        sa.ForeignKeyConstraint(
            ["title_id"],
            ["titles.id"],
            name=op.f("fk_group_posts_title_id_titles"),
            ondelete="SET NULL",
        ),
        sa.ForeignKeyConstraint(
            ["user_id"], ["users.id"], name=op.f("fk_group_posts_user_id_users"), ondelete="CASCADE"
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_group_posts")),
    )
    op.create_index("ix_group_posts_group", "group_posts", ["group_id", "created_at"], unique=False)
    op.create_index(op.f("ix_group_posts_user_id"), "group_posts", ["user_id"], unique=False)
    op.create_table(
        "group_watchlist",
        sa.Column("group_id", sa.String(length=24), nullable=False),
        sa.Column("title_id", sa.String(length=64), nullable=False),
        sa.Column("user_id", sa.UUID(), nullable=True),
        sa.Column("added_by_name", sa.String(length=20), nullable=False),
        sa.Column(
            "added_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False
        ),
        sa.ForeignKeyConstraint(
            ["group_id"],
            ["community_groups.id"],
            name=op.f("fk_group_watchlist_group_id_community_groups"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["title_id"],
            ["titles.id"],
            name=op.f("fk_group_watchlist_title_id_titles"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["user_id"],
            ["users.id"],
            name=op.f("fk_group_watchlist_user_id_users"),
            ondelete="SET NULL",
        ),
        sa.PrimaryKeyConstraint("group_id", "title_id", name=op.f("pk_group_watchlist")),
    )
    op.create_index(
        op.f("ix_group_watchlist_user_id"), "group_watchlist", ["user_id"], unique=False
    )
    op.create_table(
        "group_debate_replies",
        sa.Column("id", sa.String(length=24), nullable=False),
        sa.Column("post_id", sa.String(length=24), nullable=False),
        sa.Column("user_id", sa.UUID(), nullable=False),
        sa.Column("profile_id", sa.UUID(), nullable=True),
        sa.Column("author_name", sa.String(length=20), nullable=False),
        sa.Column("author_avatar", sa.String(length=10), nullable=False),
        sa.Column("side", sa.String(length=10), nullable=False),
        sa.Column("text", sa.String(length=500), nullable=False),
        sa.Column("removed_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("removed_by", sa.UUID(), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.CheckConstraint(
            "side IN ('agree', 'disagree')", name=op.f("ck_group_debate_replies_side")
        ),
        sa.ForeignKeyConstraint(
            ["post_id"],
            ["group_posts.id"],
            name=op.f("fk_group_debate_replies_post_id_group_posts"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["profile_id"],
            ["profiles.id"],
            name=op.f("fk_group_debate_replies_profile_id_profiles"),
            ondelete="SET NULL",
        ),
        sa.ForeignKeyConstraint(
            ["removed_by"],
            ["users.id"],
            name=op.f("fk_group_debate_replies_removed_by_users"),
            ondelete="SET NULL",
        ),
        sa.ForeignKeyConstraint(
            ["user_id"],
            ["users.id"],
            name=op.f("fk_group_debate_replies_user_id_users"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_group_debate_replies")),
    )
    op.create_index(
        "ix_group_debate_replies_post",
        "group_debate_replies",
        ["post_id", "created_at"],
        unique=False,
    )
    op.create_index(
        op.f("ix_group_debate_replies_user_id"), "group_debate_replies", ["user_id"], unique=False
    )
    op.create_table(
        "group_debate_votes",
        sa.Column("post_id", sa.String(length=24), nullable=False),
        sa.Column("user_id", sa.UUID(), nullable=False),
        sa.Column("side", sa.String(length=10), nullable=False),
        sa.Column(
            "voted_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False
        ),
        sa.CheckConstraint(
            "side IN ('agree', 'disagree')", name=op.f("ck_group_debate_votes_side")
        ),
        sa.ForeignKeyConstraint(
            ["post_id"],
            ["group_posts.id"],
            name=op.f("fk_group_debate_votes_post_id_group_posts"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["user_id"],
            ["users.id"],
            name=op.f("fk_group_debate_votes_user_id_users"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("post_id", "user_id", name=op.f("pk_group_debate_votes")),
    )
    op.create_index(
        op.f("ix_group_debate_votes_user_id"), "group_debate_votes", ["user_id"], unique=False
    )
    op.create_table(
        "group_poll_votes",
        sa.Column("post_id", sa.String(length=24), nullable=False),
        sa.Column("user_id", sa.UUID(), nullable=False),
        sa.Column("option", sa.String(length=1), nullable=False),
        sa.Column(
            "voted_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False
        ),
        sa.ForeignKeyConstraint(
            ["post_id"],
            ["group_posts.id"],
            name=op.f("fk_group_poll_votes_post_id_group_posts"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["user_id"],
            ["users.id"],
            name=op.f("fk_group_poll_votes_user_id_users"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("post_id", "user_id", name=op.f("pk_group_poll_votes")),
    )
    op.create_index(
        op.f("ix_group_poll_votes_user_id"), "group_poll_votes", ["user_id"], unique=False
    )


def downgrade() -> None:
    op.drop_index(op.f("ix_group_poll_votes_user_id"), table_name="group_poll_votes")
    op.drop_table("group_poll_votes")
    op.drop_index(op.f("ix_group_debate_votes_user_id"), table_name="group_debate_votes")
    op.drop_table("group_debate_votes")
    op.drop_index(op.f("ix_group_debate_replies_user_id"), table_name="group_debate_replies")
    op.drop_index("ix_group_debate_replies_post", table_name="group_debate_replies")
    op.drop_table("group_debate_replies")
    op.drop_index(op.f("ix_group_watchlist_user_id"), table_name="group_watchlist")
    op.drop_table("group_watchlist")
    op.drop_index(op.f("ix_group_posts_user_id"), table_name="group_posts")
    op.drop_index("ix_group_posts_group", table_name="group_posts")
    op.drop_table("group_posts")
    op.drop_index(op.f("ix_group_members_user_id"), table_name="group_members")
    op.drop_table("group_members")
    op.drop_index(op.f("ix_title_reviews_user_id"), table_name="title_reviews")
    op.drop_index("ix_title_reviews_title", table_name="title_reviews")
    op.drop_table("title_reviews")
    op.drop_index(op.f("ix_title_ratings_user_id"), table_name="title_ratings")
    op.drop_index(op.f("ix_title_ratings_title_id"), table_name="title_ratings")
    op.drop_table("title_ratings")
    op.drop_index("ix_community_groups_discover", table_name="community_groups")
    op.drop_table("community_groups")
    op.drop_index(op.f("ix_user_mutes_muted_id"), table_name="user_mutes")
    op.drop_table("user_mutes")
    op.drop_index(op.f("ix_follows_followed_id"), table_name="follows")
    op.drop_table("follows")
    op.drop_index(op.f("ix_community_reports_user_id"), table_name="community_reports")
    op.drop_index(op.f("ix_community_reports_target_user_id"), table_name="community_reports")
    op.drop_index("ix_community_reports_queue", table_name="community_reports")
    op.drop_table("community_reports")
