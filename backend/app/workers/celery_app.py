"""Celery application: Redis broker, one queue per workload class."""

from celery import Celery
from kombu import Exchange, Queue

from app.core.config import get_settings
from app.workers.heartbeat import HEARTBEAT_INTERVAL_SECONDS

QUEUES = ("default", "video_h264", "video_av1", "subtitles", "notifications")

settings = get_settings()

celery_app = Celery(
    "afterglow",
    broker=settings.broker_url,
    include=["app.workers.tasks.system"],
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
    timezone="UTC",
    enable_utc=True,
    beat_schedule={
        "worker-heartbeat": {
            "task": "system.heartbeat",
            "schedule": HEARTBEAT_INTERVAL_SECONDS,
            "options": {"queue": "default", "expires": HEARTBEAT_INTERVAL_SECONDS},
        },
    },
)
