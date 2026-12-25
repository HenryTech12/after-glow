"""Handing a processing job to the worker for its stage (D-070, D-071). The API and the workers
call this; tests swap it (app.state.media_enqueue)."""

from collections.abc import Callable

# (job id, stage): the stage the job is to run next.
MediaEnqueue = Callable[[str, str], None]

QUEUE_FOR_STAGE = {"probe": "media_check", "h264": "video_h264", "av1": "video_av1"}


def celery_enqueue(job_id: str, stage: str) -> None:
    if stage == "probe":
        from app.workers.tasks.uploads import check_upload

        check_upload.apply_async(kwargs={"job_id": job_id}, queue="media_check")
        return
    if stage not in ("h264", "av1"):
        raise ValueError(f"no worker runs the {stage} stage")
    from app.workers.tasks.video import encode

    encode.apply_async(kwargs={"job_id": job_id, "stage": stage}, queue=QUEUE_FOR_STAGE[stage])
