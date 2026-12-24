from redis import Redis

from app.workers.celery_app import QUEUES, celery_app
from app.workers.heartbeat import HEARTBEAT_KEY, HEARTBEAT_TTL_SECONDS
from app.workers.tasks.system import write_heartbeat
from tests.conftest import TEST_REDIS_URL


def test_queues_are_declared() -> None:
    queues = {queue.name: queue for queue in celery_app.conf.task_queues}
    assert set(queues) == set(QUEUES)
    for name, queue in queues.items():
        assert queue.routing_key == name
        assert queue.exchange.name == name
    assert celery_app.conf.task_default_queue == "default"


def test_beat_schedules_heartbeat() -> None:
    entry = celery_app.conf.beat_schedule["worker-heartbeat"]
    assert entry["task"] == "system.heartbeat"
    assert "system.heartbeat" in celery_app.tasks


def test_write_heartbeat_sets_expiring_stamp() -> None:
    client: Redis = Redis.from_url(TEST_REDIS_URL, decode_responses=True)
    try:
        write_heartbeat(client, now=1234.5)
        assert client.get(HEARTBEAT_KEY) == "1234.500"
        ttl = client.ttl(HEARTBEAT_KEY)
        assert 0 < ttl <= HEARTBEAT_TTL_SECONDS
    finally:
        client.delete(HEARTBEAT_KEY)
        client.close()


def test_email_task_and_priority_queues() -> None:
    import app.workers.tasks.email  # noqa: F401

    assert "email.send" in celery_app.tasks
    assert {"email_security", "email_party", "email_bulk"} <= set(QUEUES)
    assert celery_app.conf.broker_transport_options["queue_order_strategy"] == "priority"


def test_compose_worker_drains_security_email_first() -> None:
    from pathlib import Path

    compose = (Path(__file__).parents[2] / "docker-compose.yml").read_text()
    assert '"-Q", "email_security,email_party,default,notifications,email_bulk"' in compose
