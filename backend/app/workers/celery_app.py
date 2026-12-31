"""Celery application: Redis broker, one queue per workload class."""

from typing import Any

from celery import Celery
from celery.schedules import crontab
from celery.signals import beat_init, celeryd_init, setup_logging
from kombu import Exchange, Queue

from app.core.config import get_settings
from app.core.logging import configure_logging, init_sentry
from app.workers.heartbeat import HEARTBEAT_INTERVAL_SECONDS

QUEUES = (
    "default",
    # Untrusted uploads checked in the media sandbox (D-070): workers that can run it.
    "media_check",
    "video_h264",
    # H.264 from 1080p, with more CPUs (D-072).
    "video_h264_hd",
    "video_av1",
    # Speech-to-text at ingest (D-073).
    "subtitles",
    "notifications",
    # Email by priority (D-063): the worker lists them in this order and drains them in order.
    "email_security",
    "email_party",
    "email_bulk",
)

settings = get_settings()

celery_app = Celery(
    "afterglow",
    broker=settings.broker_url,
    include=[
        "app.workers.tasks.system",
        "app.workers.tasks.email",
        "app.workers.tasks.push",
        "app.workers.tasks.accounts",
        "app.workers.tasks.catalogue",
        "app.workers.tasks.parties",
        "app.workers.tasks.requests",
        "app.workers.tasks.uploads",
        "app.workers.tasks.stills",
        "app.workers.tasks.ads",
        "app.workers.tasks.protection",
        "app.workers.tasks.billing",
        "app.workers.tasks.payouts",
        "app.workers.tasks.video",
        "app.workers.tasks.subtitles",
    ],
)
celery_app.conf.update(
    task_queues=[Queue(name, Exchange(name, type="direct"), routing_key=name) for name in QUEUES],
    task_default_queue="default",
    task_default_exchange="default",
    task_default_routing_key="default",
    task_acks_late=True,
    task_reject_on_worker_lost=True,
    worker_prefetch_multiplier=1,
    task_time_limit=60 * 60 * 6,
    broker_connection_retry_on_startup=True,
    # Consume queues strictly in the order the worker lists them (-Q), not round robin. An
    # unacknowledged task goes back to the queue after the visibility timeout: longer than the
    # longest encode stage (D-071), which video.recover covers when a worker is lost outright.
    broker_transport_options={
        "queue_order_strategy": "priority",
        "visibility_timeout": 60 * 60 * 25,
    },
    timezone="UTC",
    enable_utc=True,
    beat_schedule={
        "worker-heartbeat": {
            "task": "system.heartbeat",
            "schedule": HEARTBEAT_INTERVAL_SECONDS,
            "options": {"queue": "default", "expires": HEARTBEAT_INTERVAL_SECONDS},
        },
        # Ends Premium whose paid time and grace are over (D-109).
        "billing-expire": {
            "task": "billing.expire",
            "schedule": 60 * 60,
            "options": {"queue": "default", "expires": 60 * 60},
        },
        # Payouts (D-116, D-117): account changes whose hold ended, due reserves, transfers
        # left queued or unanswered, and ones still in flight.
        "payouts-tick": {
            "task": "payouts.tick",
            "schedule": 5 * 60,
            "options": {"queue": "default", "expires": 5 * 60},
        },
        # Erases accounts past their 7-day deletion grace period; removes ended sessions.
        "accounts-purge": {
            "task": "accounts.purge",
            "schedule": 60 * 60,
            "options": {"queue": "default", "expires": 60 * 60},
        },
        # Ends uploads left unfinished past UPLOAD_SESSION_DAYS (D-070).
        "uploads-expire": {
            "task": "uploads.expire",
            "schedule": 60 * 60,
            "options": {"queue": "default", "expires": 60 * 60},
        },
        # Queues again any encode whose worker went away (D-071).
        "video-recover": {
            "task": "video.recover",
            "schedule": 5 * 60,
            "options": {"queue": "default", "expires": 5 * 60},
        },
        # And any transcription (D-073).
        "subtitles-recover": {
            "task": "subtitles.recover",
            "schedule": 5 * 60,
            "options": {"queue": "default", "expires": 5 * 60},
        },
        # Publishes scheduled titles whose time has come.
        "catalogue-tick": {
            "task": "catalogue.tick",
            "schedule": 60,
            "options": {"queue": "default", "expires": 60},
        },
        # Requested films that are now watchable for their requesters (D-092).
        "requests-tick": {
            "task": "requests.tick",
            "schedule": 60,
            "options": {"queue": "default", "expires": 60},
        },
        # Producer trust (D-122, D-126): the daily YouTube search for suspected copies (within
        # YOUTUBE_DAILY_SEARCHES, counted per Pacific day) and expired watermark codes.
        "protection-daily": {
            "task": "protection.daily",
            "schedule": crontab(hour=4, minute=17),
            "options": {"queue": "default", "expires": 6 * 60 * 60},
        },
        # Daily digests whose local send time has passed (D-143); each person's at most once.
        "email-digest": {
            "task": "email.digest",
            "schedule": crontab(minute=3),
            "options": {"queue": "default", "expires": 60 * 60},
        },
        # Party reminders and live notices, expiry, and rooms everyone has left (D-080).
        "parties-tick": {
            "task": "parties.tick",
            "schedule": 60,
            "options": {"queue": "default", "expires": 60},
        },
    },
)


@setup_logging.connect
def _json_logs(**_: Any) -> None:
    """Workers and beat log one JSON object per line, like the API (D-095)."""
    configure_logging(settings.log_level)


@celeryd_init.connect
@beat_init.connect
def _error_tracking(**_: Any) -> None:
    """Task failures reach Sentry (its Celery integration turns on by itself)."""
    init_sentry(settings)
