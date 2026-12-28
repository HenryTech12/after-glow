"""Seeds demo figures for one account's producer dashboard (D-090), for previews and the demo
video. Refused in production. The figures are made up, deterministic per account and title,
and every one is shown labelled as demo; `--clear` removes them."""

import hashlib
import random
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo

from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.modules.catalogue.models import Title
from app.modules.producer.models import DemoProducerDay, DemoProducerScene, DemoProducerTitle
from app.modules.producer.service import timezone_of
from app.modules.users.models import User

DEMO_DAYS = 90
# A made-up rate for the demo only: naira per qualified hour, in kobo.
DEMO_KOBO_PER_HOUR = 4_500
EMOJI = ("😂", "😮", "😢", "🔥", "❤️", "😱")
# Made-up audience places for demos: (country, city, weight).
PLACES = (
    ("NG", "Lagos", 34),
    ("NG", "Abuja", 12),
    ("NG", "Port Harcourt", 8),
    ("NG", "Ibadan", 6),
    ("NG", "Kano", 4),
    ("GH", "Accra", 9),
    ("KE", "Nairobi", 5),
    ("GB", "London", 10),
    ("US", "Houston", 6),
    ("ZA", "Johannesburg", 3),
    ("CA", None, 3),
)


def _retention(rng: random.Random) -> tuple[list[float], float]:
    """A falling curve: a drop in the first minutes, a slow middle, a dip at the credits."""
    share, curve = 1.0, []
    for i in range(20):
        drop = 0.06 + rng.random() * 0.05 if i < 3 else 0.008 + rng.random() * 0.02
        if i >= 18:
            drop += 0.04 + rng.random() * 0.04
        curve.append(round(share, 4))
        share = max(0.0, share - drop)
    return curve, curve[18]


class DemoRefused(Exception):
    """The demo can't be seeded as asked; the message says why."""


def _rng(*parts: str) -> random.Random:
    seed = hashlib.sha256("|".join(parts).encode()).digest()
    # Made-up demo figures, repeatable per account and title: not a security use.
    return random.Random(int.from_bytes(seed[:8], "big"))  # noqa: S311


async def seed_demo(db: AsyncSession, email: str, slugs: list[str], count: int) -> str:
    user = (await db.scalars(select(User).where(User.email == email))).first()
    if user is None:
        raise DemoRefused(f"No account uses {email}. Sign up (or create-test-user) first.")
    query = select(Title).where(Title.status == "published")
    if slugs:
        query = query.where(Title.slug.in_(slugs))
    titles = list(
        (await db.scalars(query.order_by(Title.popularity.desc(), Title.slug).limit(count))).all()
    )
    if slugs and len(titles) != len(set(slugs)):
        found = {t.slug for t in titles}
        raise DemoRefused(f"Not published: {', '.join(sorted(set(slugs) - found))}.")
    if not titles:
        raise DemoRefused("No published titles to seed from. Run seed-catalogue first.")
    await clear_demo(db, user.id)
    # Demo days are the producer's own days, as the dashboard reads them.
    today = datetime.now(ZoneInfo(await timezone_of(db, user.id))).date()
    for title in titles:
        rng = _rng(str(user.id), title.id)
        base = 40 + rng.random() * 400
        runtime = max(60, title.runtime_min * 60)
        for i in range(DEMO_DAYS):
            day = today - timedelta(days=i)
            # A slow climb towards today, a weekend lift, and noise.
            trend = 0.55 + 0.45 * (DEMO_DAYS - i) / DEMO_DAYS
            weekend = 1.35 if day.weekday() >= 5 else 1.0
            plays = int(base * trend * weekend * (0.8 + rng.random() * 0.4))
            views = int(plays * (0.55 + rng.random() * 0.25))
            seconds = round(views * runtime * (0.4 + rng.random() * 0.45), 1)
            db.add(
                DemoProducerDay(
                    user_id=user.id,
                    title_id=title.id,
                    day=day,
                    plays=plays,
                    views=views,
                    watch_seconds=seconds,
                    earnings_kobo=round(seconds / 3600 * DEMO_KOBO_PER_HOUR),
                )
            )
        retention, completion = _retention(rng)
        weights = [(c, city, w * (0.7 + rng.random() * 0.6)) for c, city, w in PLACES]
        whole = sum(w for _, _, w in weights)
        db.add(
            DemoProducerTitle(
                user_id=user.id,
                title_id=title.id,
                completion_rate=completion,
                retention=retention,
                places=[
                    {"country": c, "city": city, "share": round(w / whole, 4)}
                    for c, city, w in weights
                ],
            )
        )
        starts: set[int] = set()
        while len(starts) < 3:
            starts.add(int(rng.random() * (runtime - 10)) // 10 * 10)
        for start in sorted(starts):
            emoji = rng.choice(EMOJI)
            daily = 5 + int(rng.random() * 60)
            for i in range(DEMO_DAYS):
                db.add(
                    DemoProducerScene(
                        user_id=user.id,
                        title_id=title.id,
                        start_sec=start,
                        day=today - timedelta(days=i),
                        reactions=max(1, int(daily * (0.5 + rng.random()))),
                        emoji=emoji,
                    )
                )
    return (
        f"Seeded {DEMO_DAYS} days of demo figures for {len(titles)} titles on {email}: "
        + ", ".join(t.slug for t in titles)
        + ". The dashboard labels them as demo."
    )


async def clear_demo(db: AsyncSession, user_id: object) -> None:
    await db.execute(delete(DemoProducerDay).where(DemoProducerDay.user_id == user_id))
    await db.execute(delete(DemoProducerScene).where(DemoProducerScene.user_id == user_id))
    await db.execute(delete(DemoProducerTitle).where(DemoProducerTitle.user_id == user_id))


async def clear_demo_for(db: AsyncSession, email: str) -> str:
    user = (await db.scalars(select(User).where(User.email == email))).first()
    if user is None:
        raise DemoRefused(f"No account uses {email}.")
    await clear_demo(db, user.id)
    return f"Removed the demo figures for {email}."
