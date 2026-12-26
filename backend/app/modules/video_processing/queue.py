"""Handing work to the workers (D-070, D-071, D-072). The API and the workers call this; tests
swap it (app.state.media_enqueue).

`what` is a stage or a rendition:
- `probe`: check the upload in the sandbox (queue `media_check`);
- `h264`, `av1`: plan the stage and queue each of its renditions (quick, queue `default`);
- a rendition name (`posters`, `audio_0`, `h264_720p`, `av1_240p`, …): encode it, on
  `video_h264`, `video_h264_hd` (H.264 from 1080p, more CPUs) or the low-priority `video_av1`;
- `stt:{track id}`: transcribe one audio track into a subtitle draft (queue `subtitles`,
  D-073).
"""

from collections.abc import Callable

from app.modules.video_processing.plan import HD_MIN_RUNG

# (job id, what): the stage or the rendition to run next.
MediaEnqueue = Callable[[str, str], None]

STAGES = ("h264", "av1")


def queue_for(what: str) -> str:
    if what == "probe":
        return "media_check"
    if what.startswith("stt:"):
        return "subtitles"
    if what in STAGES:
        return "default"
    if what.startswith("av1_"):
        return "video_av1"
    if what.startswith("h264_") and what.endswith("p") and what[5:-1].isdigit():
        return "video_h264_hd" if int(what[5:-1]) >= HD_MIN_RUNG else "video_h264"
    if what == "posters" or what.startswith("audio_"):
        return "video_h264"
    raise ValueError(f"no worker runs {what}")


def celery_enqueue(job_id: str, what: str) -> None:
    queue = queue_for(what)
    if what == "probe":
        from app.workers.tasks.uploads import check_upload

        check_upload.apply_async(kwargs={"job_id": job_id}, queue=queue)
        return
    if what.startswith("stt:"):
        from app.workers.tasks.subtitles import transcribe

        transcribe.apply_async(kwargs={"track_id": what[4:]}, queue=queue)
        return
    if what in STAGES:
        from app.workers.tasks.video import encode

        encode.apply_async(kwargs={"job_id": job_id, "stage": what}, queue=queue)
        return
    from app.workers.tasks.video import rendition

    rendition.apply_async(kwargs={"job_id": job_id, "name": what}, queue=queue)
