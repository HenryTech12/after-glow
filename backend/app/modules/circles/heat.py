"""The reaction heat bar and its peaks (spec 8.6: "where people gasped, laughed, cried",
spoiler-free), from reactions binned by movie time (D-077)."""

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.modules.circles.live import MOMENT_BIN_SEC
from app.modules.circles.models import ReactionBin

BARS = 48
# Below this many reactions a heat bar says more about a few people than about the film.
MIN_REACTIONS = 20
PEAK_SHARE = 0.6
MAX_PEAKS = 3
KIND = {"😱": "gasp", "😂": "laugh", "😭": "cry", "🔥": "cheer", "❤️": "cheer", "👏": "cheer"}


async def heat(
    db: AsyncSession, title_id: str, runtime_sec: float
) -> tuple[list[float], list[dict[str, object]]]:
    """(bars, peaks): BARS values 0-1 across the film, and up to MAX_PEAKS peaks at their
    position (0-1) with the reaction most of them were. Both empty until MIN_REACTIONS."""
    if runtime_sec <= 0:
        return [], []
    rows = (
        await db.execute(
            select(ReactionBin.bin, ReactionBin.emoji, func.sum(ReactionBin.count))
            .where(ReactionBin.title_id == title_id, ReactionBin.episode_key == "")
            .group_by(ReactionBin.bin, ReactionBin.emoji)
        )
    ).all()
    total = sum(int(n) for _b, _e, n in rows)
    if total < MIN_REACTIONS:
        return [], []
    bars = [0.0] * BARS
    kinds: list[dict[str, int]] = [{} for _ in range(BARS)]
    for scene, emoji, n in rows:
        at = (scene + 0.5) * MOMENT_BIN_SEC / runtime_sec
        i = min(BARS - 1, max(0, int(at * BARS)))
        bars[i] += int(n)
        kind = KIND.get(emoji, "cheer")
        kinds[i][kind] = kinds[i].get(kind, 0) + int(n)
    top = max(bars)
    levels = [round(b / top, 3) for b in bars]
    peaks: list[dict[str, object]] = []
    for i in sorted(range(BARS), key=lambda i: -bars[i]):
        if levels[i] < PEAK_SHARE or len(peaks) >= MAX_PEAKS:
            break
        # Peaks next to one already chosen are the same moment.
        if any(abs(i - int(float(str(p["at"])) * BARS)) <= 1 for p in peaks):
            continue
        kind = max(kinds[i], key=lambda k: kinds[i][k])
        peaks.append({"at": round((i + 0.5) / BARS, 3), "kind": kind})
    peaks.sort(key=lambda p: float(str(p["at"])))
    return levels, peaks
