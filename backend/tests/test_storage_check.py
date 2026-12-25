"""`python -m app.cli storage-check` (D-070): the multipart checksum flow against real storage
(MinIO here, R2 once its buckets exist) passes every step and leaves nothing behind."""

from app.core.config import Settings
from app.integrations.storage import Storage
from app.integrations.storage.check import format_steps, run_check
from tests.test_uploads_api import settings as settings

_ = settings


def test_every_step_passes_and_cleans_up(settings: Settings) -> None:
    s = settings.model_copy(update={"storage_cors_origins": ["http://localhost:3100"]})
    storage = Storage(s)
    storage.ensure_buckets()
    steps = run_check(storage, s)
    report = format_steps(steps, s)
    assert all(step.ok for step in steps), report
    assert [step.name for step in steps][:4] == [
        "create a multipart upload (SHA-256, composite)",
        "part 1 with its signed checksum",
        "a tampered part is refused by storage",
        "a part without its checksum header is refused",
    ]
    assert f"{len(steps)} of {len(steps)} steps passed." in report
    assert storage.list_media("checks/") == {}
