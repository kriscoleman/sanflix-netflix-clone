"""Generate short, silent previews without starting a full playback session."""

from functools import lru_cache
import math
import subprocess
from threading import BoundedSemaphore

from media_utils import fingerprint

_SECONDS = 12
_slots = BoundedSemaphore(2)


@lru_cache(maxsize=32)
def _encode(path, version, offset):
    # The fingerprint participates in the cache key so a replaced file gets a new clip.
    if not _slots.acquire(blocking=False):
        raise BlockingIOError("Preview encoders are busy")
    try:
        command = [
            "ffmpeg", "-nostdin", "-v", "error", "-threads", "2", "-ss", str(offset), "-i", path,
            "-map", "0:V:0", "-an", "-sn", "-dn", "-t", str(_SECONDS),
            "-filter_threads", "1", "-vf",
            r"scale=w=min(640\,iw):h=min(360\,ih):force_original_aspect_ratio=decrease:force_divisible_by=2,fps=24",
            "-c:v", "libx264", "-preset", "ultrafast", "-threads", "2",
            "-pix_fmt", "yuv420p", "-maxrate", "600k", "-bufsize", "600k",
            "-movflags", "+empty_moov+frag_keyframe+default_base_moof",
            "-f", "mp4", "pipe:1",
        ]
        result = subprocess.run(command, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                                check=True, timeout=15)
        if not result.stdout:
            raise ValueError("No preview frames")
        return result.stdout
    finally:
        _slots.release()


def video_preview(path, duration):
    version = fingerprint(path)
    try:
        duration = float(duration or 0)
    except (TypeError, ValueError):
        duration = 0
    if not math.isfinite(duration):
        duration = 0
    # Let short clips end naturally so they also start past the opening frames.
    offset = max(0, duration * 0.25)
    return _encode(str(path), (version["size"], version["mtime_ns"]), round(offset, 2))
