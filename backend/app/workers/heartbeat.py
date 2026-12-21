"""Worker heartbeat: the beat scheduler asks a worker to stamp Redis periodically."""

HEARTBEAT_KEY = "afterglow:worker:heartbeat"
HEARTBEAT_TTL_SECONDS = 300
HEARTBEAT_INTERVAL_SECONDS = 30.0
