"""Catalogue: titles, series, people, artwork, trailers, collections, licences, age ratings.

Revision ID: 0004
Revises: 0003
Create Date: 2026-12-25
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0004"
down_revision: str | None = "0003"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

# Reference data the catalogue needs in every environment (the placeholder titles are not
# here: they come from `app.cli seed-catalogue`, never in production).
GENRES = {
    "action": "Action",
    "thriller": "Thriller",
    "crime": "Crime",
    "drama": "Drama",
    "romance": "Romance",
    "comedy": "Comedy",
    "horror": "Horror",
    "mystery": "Mystery",
    "sci-fi": "Sci-Fi",
    "fantasy": "Fantasy",
    "documentary": "Documentary",
    "music": "Music",
    "family": "Family",
    "western": "Western",
    "anime": "Anime",
}
MOODS = {
    "thrilled": "Thrilled",
    "moved": "Moved to tears",
    "laughing": "Laughing",
    "scared": "Scared",
    "mind-bent": "Mind-bent",
    "cosy": "Cosy",
}
COUNTRIES = {
    "NG": "Nigeria",
    "GH": "Ghana",
    "KE": "Kenya",
    "ZA": "South Africa",
    "SN": "Senegal",
    "ML": "Mali",
    "US": "United States",
    "CA": "Canada",
    "IN": "India",
    "KR": "South Korea",
    "JP": "Japan",
    "CN": "China",
    "GB": "United Kingdom",
    "FR": "France",
    "ES": "Spain",
    "NO": "Norway",
    "VN": "Vietnam",
}
LANGUAGES = {
    "en": "English",
    "pcm": "Nigerian Pidgin",
    "yo": "Yorùbá",
    "ha": "Hausa",
    "ig": "Igbo",
    "sw": "Swahili",
    "zu": "isiZulu",
    "fr": "French",
    "wo": "Wolof",
    "hi": "Hindi",
    "ml": "Malayalam",
    "ko": "Korean",
    "ja": "Japanese",
    "zh": "Mandarin",
    "es": "Spanish",
    "no": "Norwegian",
    "vi": "Vietnamese",
}


def upgrade() -> None:
    # unaccent() is STABLE (it reads its dictionary), so it cannot back an index or a generated
    # column; this wrapper names the dictionary explicitly and is declared IMMUTABLE.
    op.execute(
        "CREATE FUNCTION f_unaccent(text) RETURNS text "
        "LANGUAGE sql IMMUTABLE PARALLEL SAFE STRICT "
        "AS $$ SELECT public.unaccent('public.unaccent'::regdictionary, $1) $$"
    )

    op.create_table(
        "collections",
        sa.Column("id", sa.String(length=64), nullable=False),
        sa.Column("slug", sa.String(length=80), nullable=False),
        sa.Column("kind", sa.String(length=4), nullable=False),
        sa.Column("title", sa.String(length=80), nullable=False),
        sa.Column("position", sa.SmallInteger(), nullable=False),
        sa.Column("starts_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("ends_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.CheckConstraint("kind IN ('hero', 'row')", name=op.f("ck_collections_kind")),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_collections")),
        sa.UniqueConstraint("slug", name=op.f("uq_collections_slug")),
    )
    op.create_table(
        "countries",
        sa.Column("code", sa.String(length=2), nullable=False),
        sa.Column("name", sa.String(length=80), nullable=False),
        sa.PrimaryKeyConstraint("code", name=op.f("pk_countries")),
    )
    op.create_table(
        "genres",
        sa.Column("slug", sa.String(length=40), nullable=False),
        sa.Column("name", sa.String(length=60), nullable=False),
        sa.Column("position", sa.SmallInteger(), nullable=False),
        sa.PrimaryKeyConstraint("slug", name=op.f("pk_genres")),
    )
    op.create_table(
        "languages",
        sa.Column("code", sa.String(length=8), nullable=False),
        sa.Column("name", sa.String(length=80), nullable=False),
        sa.PrimaryKeyConstraint("code", name=op.f("pk_languages")),
    )
    op.create_table(
        "moods",
        sa.Column("slug", sa.String(length=40), nullable=False),
        sa.Column("name", sa.String(length=60), nullable=False),
        sa.Column("position", sa.SmallInteger(), nullable=False),
        sa.PrimaryKeyConstraint("slug", name=op.f("pk_moods")),
    )
    op.create_table(
        "people",
        sa.Column("id", sa.UUID(), server_default=sa.text("gen_random_uuid()"), nullable=False),
        sa.Column("slug", sa.String(length=120), nullable=False),
        sa.Column("name", sa.String(length=120), nullable=False),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_people")),
        sa.UniqueConstraint("slug", name=op.f("uq_people_slug")),
    )
    op.create_index(
        "ix_people_name_trgm",
        "people",
        [sa.literal_column("f_unaccent(lower(name)) gin_trgm_ops")],
        unique=False,
        postgresql_using="gin",
    )
    op.create_table(
        "titles",
        sa.Column("id", sa.String(length=64), nullable=False),
        sa.Column("slug", sa.String(length=120), nullable=False),
        sa.Column("title", sa.String(length=160), nullable=False),
        sa.Column("kind", sa.String(length=10), nullable=False),
        sa.Column("status", sa.String(length=12), nullable=False),
        sa.Column("publish_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("year", sa.SmallInteger(), nullable=False),
        sa.Column("runtime_min", sa.SmallInteger(), nullable=False),
        sa.Column("age_rating", sa.String(length=10), nullable=False),
        sa.Column("min_age", sa.SmallInteger(), nullable=False),
        sa.Column("tagline", sa.String(length=200), nullable=False),
        sa.Column("synopsis", sa.Text(), nullable=False),
        sa.Column("country", sa.String(length=2), nullable=False),
        sa.Column("original_language", sa.String(length=8), nullable=False),
        sa.Column("quality", sa.String(length=3), nullable=False),
        sa.Column("is_new", sa.Boolean(), nullable=False),
        sa.Column("popularity", sa.Integer(), nullable=False),
        sa.Column("rating_avg", sa.Float(), nullable=False),
        sa.Column("rating_count", sa.Integer(), nullable=False),
        sa.Column("intro_start", sa.Integer(), nullable=True),
        sa.Column("intro_end", sa.Integer(), nullable=True),
        sa.Column("recap_start", sa.Integer(), nullable=True),
        sa.Column("recap_end", sa.Integer(), nullable=True),
        sa.Column("credits_start", sa.Integer(), nullable=True),
        sa.Column("video_ready_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("created_by", sa.UUID(), nullable=True),
        sa.Column("submitted_by", sa.UUID(), nullable=True),
        sa.Column("review_note", sa.String(length=500), nullable=True),
        sa.Column(
            "search_vector",
            postgresql.TSVECTOR(),
            sa.Computed("to_tsvector('simple', f_unaccent(lower(title)))", persisted=True),
            nullable=False,
        ),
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
        sa.CheckConstraint("kind IN ('movie', 'series')", name=op.f("ck_titles_kind")),
        sa.CheckConstraint("quality IN ('SD', 'HD', '4K')", name=op.f("ck_titles_quality")),
        sa.CheckConstraint(
            "status IN ('draft', 'in_review', 'scheduled', 'published')",
            name=op.f("ck_titles_status"),
        ),
        sa.CheckConstraint("min_age BETWEEN 0 AND 21", name=op.f("ck_titles_min_age")),
        sa.ForeignKeyConstraint(
            ["country"], ["countries.code"], name=op.f("fk_titles_country_countries")
        ),
        sa.ForeignKeyConstraint(
            ["created_by"],
            ["users.id"],
            name=op.f("fk_titles_created_by_users"),
            ondelete="SET NULL",
        ),
        sa.ForeignKeyConstraint(
            ["original_language"],
            ["languages.code"],
            name=op.f("fk_titles_original_language_languages"),
        ),
        sa.ForeignKeyConstraint(
            ["submitted_by"],
            ["users.id"],
            name=op.f("fk_titles_submitted_by_users"),
            ondelete="SET NULL",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_titles")),
        sa.UniqueConstraint("slug", name=op.f("uq_titles_slug")),
    )
    op.create_index(
        "ix_titles_search_vector", "titles", ["search_vector"], unique=False, postgresql_using="gin"
    )
    op.create_index(
        "ix_titles_status_popularity",
        "titles",
        ["status", sa.literal_column("popularity DESC")],
        unique=False,
    )
    op.create_index(op.f("ix_titles_submitted_by"), "titles", ["submitted_by"], unique=False)
    op.create_index(
        "ix_titles_title_trgm",
        "titles",
        [sa.literal_column("f_unaccent(lower(title)) gin_trgm_ops")],
        unique=False,
        postgresql_using="gin",
    )
    op.create_table(
        "artwork",
        sa.Column("title_id", sa.String(length=64), nullable=False),
        sa.Column("key", sa.String(length=40), nullable=False),
        sa.Column("kicker", sa.String(length=60), nullable=True),
        sa.Column("scene", sa.String(length=10), nullable=True),
        sa.Column("subject", sa.String(length=10), nullable=True),
        sa.Column("palette", sa.String(length=20), nullable=True),
        sa.ForeignKeyConstraint(
            ["title_id"], ["titles.id"], name=op.f("fk_artwork_title_id_titles"), ondelete="CASCADE"
        ),
        sa.PrimaryKeyConstraint("title_id", name=op.f("pk_artwork")),
    )
    op.create_table(
        "collection_items",
        sa.Column("collection_id", sa.String(length=64), nullable=False),
        sa.Column("title_id", sa.String(length=64), nullable=False),
        sa.Column("position", sa.SmallInteger(), nullable=False),
        sa.Column("badge", sa.String(length=40), nullable=True),
        sa.ForeignKeyConstraint(
            ["collection_id"],
            ["collections.id"],
            name=op.f("fk_collection_items_collection_id_collections"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["title_id"],
            ["titles.id"],
            name=op.f("fk_collection_items_title_id_titles"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("collection_id", "title_id", name=op.f("pk_collection_items")),
    )
    op.create_index(
        op.f("ix_collection_items_title_id"), "collection_items", ["title_id"], unique=False
    )
    op.create_table(
        "credits",
        sa.Column("id", sa.UUID(), server_default=sa.text("gen_random_uuid()"), nullable=False),
        sa.Column("title_id", sa.String(length=64), nullable=False),
        sa.Column("person_id", sa.UUID(), nullable=False),
        sa.Column("kind", sa.String(length=4), nullable=False),
        sa.Column("role", sa.String(length=120), nullable=False),
        sa.Column("position", sa.SmallInteger(), nullable=False),
        sa.CheckConstraint("kind IN ('cast', 'crew')", name=op.f("ck_credits_kind")),
        sa.ForeignKeyConstraint(
            ["person_id"],
            ["people.id"],
            name=op.f("fk_credits_person_id_people"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["title_id"], ["titles.id"], name=op.f("fk_credits_title_id_titles"), ondelete="CASCADE"
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_credits")),
    )
    op.create_index(op.f("ix_credits_person_id"), "credits", ["person_id"], unique=False)
    op.create_index(
        "ix_credits_title_id", "credits", ["title_id", "kind", "position"], unique=False
    )
    op.create_table(
        "licences",
        sa.Column("title_id", sa.String(length=64), nullable=False),
        sa.Column("licence_type", sa.String(length=20), nullable=True),
        sa.Column("source", sa.String(length=500), nullable=False),
        sa.Column("proof_url", sa.String(length=500), nullable=False),
        sa.Column("owner", sa.String(length=160), nullable=False),
        sa.Column("starts_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("ends_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("territory_mode", sa.String(length=5), nullable=False),
        sa.Column("tier", sa.String(length=10), nullable=False),
        sa.Column("drm_required", sa.Boolean(), nullable=False),
        sa.Column("downloads", sa.Boolean(), nullable=False),
        sa.Column("clips", sa.Boolean(), nullable=False),
        sa.Column("live_commentary", sa.Boolean(), nullable=False),
        sa.Column("guest_playback", sa.Boolean(), nullable=False),
        sa.Column("translation", sa.Boolean(), nullable=False),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.CheckConstraint(
            "licence_type IN ('public_domain', 'cc0', 'cc_by', 'cc_by_sa', 'cc_by_nd', 'cc_by_nc', 'cc_by_nc_sa', 'cc_by_nc_nd', 'owner_permission')",
            name=op.f("ck_licences_licence_type"),
        ),
        sa.CheckConstraint(
            "territory_mode IN ('allow', 'deny')", name=op.f("ck_licences_territory_mode")
        ),
        sa.CheckConstraint("ends_at > starts_at", name=op.f("ck_licences_window")),
        sa.ForeignKeyConstraint(
            ["title_id"],
            ["titles.id"],
            name=op.f("fk_licences_title_id_titles"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("title_id", name=op.f("pk_licences")),
    )
    op.create_index("ix_licences_ends_at", "licences", ["ends_at"], unique=False)
    op.create_table(
        "seasons",
        sa.Column("id", sa.UUID(), server_default=sa.text("gen_random_uuid()"), nullable=False),
        sa.Column("title_id", sa.String(length=64), nullable=False),
        sa.Column("number", sa.SmallInteger(), nullable=False),
        sa.Column("year", sa.SmallInteger(), nullable=False),
        sa.ForeignKeyConstraint(
            ["title_id"], ["titles.id"], name=op.f("fk_seasons_title_id_titles"), ondelete="CASCADE"
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_seasons")),
        sa.UniqueConstraint("title_id", "number", name=op.f("uq_seasons_title_id")),
    )
    op.create_table(
        "title_age_ratings",
        sa.Column("title_id", sa.String(length=64), nullable=False),
        sa.Column("territory", sa.String(length=2), nullable=False),
        sa.Column("label", sa.String(length=12), nullable=False),
        sa.Column("min_age", sa.SmallInteger(), nullable=False),
        sa.CheckConstraint("min_age BETWEEN 0 AND 21", name=op.f("ck_title_age_ratings_min_age")),
        sa.ForeignKeyConstraint(
            ["title_id"],
            ["titles.id"],
            name=op.f("fk_title_age_ratings_title_id_titles"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("title_id", "territory", name=op.f("pk_title_age_ratings")),
    )
    op.create_table(
        "title_genres",
        sa.Column("title_id", sa.String(length=64), nullable=False),
        sa.Column("genre", sa.String(length=40), nullable=False),
        sa.Column("position", sa.SmallInteger(), nullable=False),
        sa.ForeignKeyConstraint(
            ["genre"], ["genres.slug"], name=op.f("fk_title_genres_genre_genres")
        ),
        sa.ForeignKeyConstraint(
            ["title_id"],
            ["titles.id"],
            name=op.f("fk_title_genres_title_id_titles"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("title_id", "genre", name=op.f("pk_title_genres")),
    )
    op.create_index(op.f("ix_title_genres_genre"), "title_genres", ["genre"], unique=False)
    op.create_table(
        "title_languages",
        sa.Column("title_id", sa.String(length=64), nullable=False),
        sa.Column("kind", sa.String(length=8), nullable=False),
        sa.Column("language", sa.String(length=8), nullable=False),
        sa.Column("position", sa.SmallInteger(), nullable=False),
        sa.CheckConstraint("kind IN ('audio', 'subtitle')", name=op.f("ck_title_languages_kind")),
        sa.ForeignKeyConstraint(
            ["language"], ["languages.code"], name=op.f("fk_title_languages_language_languages")
        ),
        sa.ForeignKeyConstraint(
            ["title_id"],
            ["titles.id"],
            name=op.f("fk_title_languages_title_id_titles"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("title_id", "kind", "language", name=op.f("pk_title_languages")),
    )
    op.create_table(
        "title_moods",
        sa.Column("title_id", sa.String(length=64), nullable=False),
        sa.Column("mood", sa.String(length=40), nullable=False),
        sa.Column("position", sa.SmallInteger(), nullable=False),
        sa.ForeignKeyConstraint(["mood"], ["moods.slug"], name=op.f("fk_title_moods_mood_moods")),
        sa.ForeignKeyConstraint(
            ["title_id"],
            ["titles.id"],
            name=op.f("fk_title_moods_title_id_titles"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("title_id", "mood", name=op.f("pk_title_moods")),
    )
    op.create_index(op.f("ix_title_moods_mood"), "title_moods", ["mood"], unique=False)
    op.create_table(
        "trailers",
        sa.Column("title_id", sa.String(length=64), nullable=False),
        sa.Column("duration_sec", sa.Integer(), nullable=False),
        sa.Column("sources", postgresql.JSONB(astext_type=sa.Text()), nullable=False),
        sa.ForeignKeyConstraint(
            ["title_id"],
            ["titles.id"],
            name=op.f("fk_trailers_title_id_titles"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("title_id", name=op.f("pk_trailers")),
    )
    op.create_table(
        "episodes",
        sa.Column("id", sa.String(length=96), nullable=False),
        sa.Column("season_id", sa.UUID(), nullable=False),
        sa.Column("number", sa.SmallInteger(), nullable=False),
        sa.Column("title", sa.String(length=160), nullable=False),
        sa.Column("synopsis", sa.Text(), nullable=False),
        sa.Column("runtime_min", sa.SmallInteger(), nullable=False),
        sa.ForeignKeyConstraint(
            ["season_id"],
            ["seasons.id"],
            name=op.f("fk_episodes_season_id_seasons"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_episodes")),
        sa.UniqueConstraint("season_id", "number", name=op.f("uq_episodes_season_id")),
    )
    op.create_table(
        "licence_territories",
        sa.Column("title_id", sa.String(length=64), nullable=False),
        sa.Column("country", sa.String(length=2), nullable=False),
        sa.ForeignKeyConstraint(
            ["title_id"],
            ["licences.title_id"],
            name=op.f("fk_licence_territories_title_id_licences"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("title_id", "country", name=op.f("pk_licence_territories")),
    )
    for table, rows in (
        (
            "genres",
            [{"slug": k, "name": v, "position": i} for i, (k, v) in enumerate(GENRES.items())],
        ),
        (
            "moods",
            [{"slug": k, "name": v, "position": i} for i, (k, v) in enumerate(MOODS.items())],
        ),
        ("countries", [{"code": k, "name": v} for k, v in COUNTRIES.items()]),
        ("languages", [{"code": k, "name": v} for k, v in LANGUAGES.items()]),
    ):
        columns = list(rows[0])
        op.bulk_insert(sa.table(table, *(sa.column(c) for c in columns)), rows)
    # Library rows saved before the catalogue existed (Increment 4) hold ids as clients sent
    # them. NOT VALID checks every new row now; `app.cli seed-catalogue` (or an operator, see
    # RUNBOOK) removes rows for unknown titles and validates the constraints once titles exist.
    for table in ("watch_progress", "watchlist_items"):
        op.execute(
            f"ALTER TABLE {table} ADD CONSTRAINT fk_{table}_title_id_titles "
            "FOREIGN KEY (title_id) REFERENCES titles (id) ON DELETE CASCADE NOT VALID"
        )


def downgrade() -> None:
    op.drop_constraint(
        op.f("fk_watchlist_items_title_id_titles"), "watchlist_items", type_="foreignkey"
    )
    op.drop_constraint(
        op.f("fk_watch_progress_title_id_titles"), "watch_progress", type_="foreignkey"
    )
    op.drop_table("licence_territories")
    op.drop_table("episodes")
    op.drop_table("trailers")
    op.drop_index(op.f("ix_title_moods_mood"), table_name="title_moods")
    op.drop_table("title_moods")
    op.drop_table("title_languages")
    op.drop_index(op.f("ix_title_genres_genre"), table_name="title_genres")
    op.drop_table("title_genres")
    op.drop_table("title_age_ratings")
    op.drop_table("seasons")
    op.drop_index("ix_licences_ends_at", table_name="licences")
    op.drop_table("licences")
    op.drop_index("ix_credits_title_id", table_name="credits")
    op.drop_index(op.f("ix_credits_person_id"), table_name="credits")
    op.drop_table("credits")
    op.drop_index(op.f("ix_collection_items_title_id"), table_name="collection_items")
    op.drop_table("collection_items")
    op.drop_table("artwork")
    op.drop_index("ix_titles_title_trgm", table_name="titles", postgresql_using="gin")
    op.drop_index(op.f("ix_titles_submitted_by"), table_name="titles")
    op.drop_index("ix_titles_status_popularity", table_name="titles")
    op.drop_index("ix_titles_search_vector", table_name="titles", postgresql_using="gin")
    op.drop_table("titles")
    op.drop_index("ix_people_name_trgm", table_name="people", postgresql_using="gin")
    op.drop_table("people")
    op.drop_table("moods")
    op.drop_table("languages")
    op.drop_table("genres")
    op.drop_table("countries")
    op.drop_table("collections")
    op.execute("DROP FUNCTION f_unaccent(text)")
