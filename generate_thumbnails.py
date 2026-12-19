"""
SANFLIX — Thumbnail Generator
Captures a landscape frame beyond opening logos using FFmpeg.
"""

import os
import subprocess
import re
import hashlib
import json
import tempfile
from media_utils import fingerprint


THUMBNAILS_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "thumbnails")

# Ensure ffmpeg is in PATH
ffmpeg_path = os.path.join(os.environ.get("LOCALAPPDATA", ""), "ffmpegio", "ffmpeg-downloader", "ffmpeg", "bin")
if os.path.exists(ffmpeg_path) and ffmpeg_path not in os.environ.get("PATH", ""):
    os.environ["PATH"] = ffmpeg_path + os.pathsep + os.environ.get("PATH", "")


def sanitize_filename(name):
    """Create a safe filename from a string."""
    name = os.path.splitext(os.path.basename(name))[0]
    name = re.sub(r'[^\w\s-]', '', name)
    name = re.sub(r'[\s]+', '_', name).strip('_')
    return name.lower()


def _cached_jpeg(source, output_dir, variant):
    try:
        relative = os.path.relpath(source, os.path.dirname(os.path.abspath(__file__))).replace('\\', '/')
    except ValueError:  # Standalone calls may supply media on a different drive.
        relative = os.path.realpath(source).replace('\\', '/')
    identity = variant + relative + json.dumps(fingerprint(source), sort_keys=True)
    name = hashlib.sha256(identity.encode('utf-8')).hexdigest()[:24] + '.jpg'
    return os.path.join(output_dir, name)


def render_photo_jpeg(source, output_dir=None, *, thumbnail=True):
    """Cache an uncropped photo thumbnail or a browser-compatible full-size copy."""
    output_dir = output_dir or THUMBNAILS_DIR
    os.makedirs(output_dir, exist_ok=True)
    path = _cached_jpeg(source, output_dir, 'photo-960-v1:' if thumbnail else 'photo-full-v1:')
    if os.path.isfile(path) and os.path.getsize(path):
        return path
    fd, temporary = tempfile.mkstemp(suffix='.jpg', dir=output_dir)
    os.close(fd)
    filters = ["-vf", "scale='min(960,iw)':'min(960,ih)':force_original_aspect_ratio=decrease"] if thumbnail else []
    try:
        result = subprocess.run([
            "ffmpeg", "-nostdin", "-v", "error", "-threads", "1", "-i", source,
            "-map", "0:v:0", "-frames:v", "1", *filters, "-threads", "1", "-q:v", "3" if thumbnail else "2",
            "-y", temporary,
        ], capture_output=True, timeout=30)
        if result.returncode == 0 and os.path.getsize(temporary):
            os.replace(temporary, path)
            return path
    except (OSError, subprocess.TimeoutExpired) as error:
        print(f"  - Photo rendition error: {error}")
    finally:
        if os.path.exists(temporary):
            os.unlink(temporary)
    return None


def generate_thumbnail(video_path, output_dir=None, duration_seconds=None):
    """
    Generate a thumbnail for a video file.
    Captures a frame 15% into the video when its duration is known.
    Returns the relative path to the thumbnail.
    """
    if output_dir is None:
        output_dir = THUMBNAILS_DIR

    os.makedirs(output_dir, exist_ok=True)

    thumbnail_path = _cached_jpeg(video_path, output_dir, 'landscape-v2:')
    thumbnail_filename = os.path.basename(thumbnail_path)

    # Skip if thumbnail already exists
    if os.path.exists(thumbnail_path) and os.path.getsize(thumbnail_path) > 0:
        return f"thumbnails/{thumbnail_filename}"

    fd, temporary = tempfile.mkstemp(suffix='.jpg', dir=output_dir)
    os.close(fd)
    # Use the scanner's existing duration probe. Keep old cached artwork intact.
    preferred = min(900, max(0, float(duration_seconds) * 0.15)) if duration_seconds else 10
    for seek_time in [str(preferred), "1", "0"]:
        try:
            cmd = [
                "ffmpeg",
                "-ss", seek_time,
                "-i", video_path,
                "-frames:v", "1",
                "-q:v", "2",
                "-vf", "scale=1280:720:force_original_aspect_ratio=increase,crop=1280:720,setsar=1",
                "-y",
                temporary
            ]
            result = subprocess.run(
                cmd,
                capture_output=True,
                text=True,
                encoding='utf-8', errors='replace',
                timeout=30
            )
            if result.returncode == 0 and os.path.getsize(temporary) > 0:
                os.replace(temporary, thumbnail_path)
                print(f"  + Thumbnail: {thumbnail_filename}")
                return f"thumbnails/{thumbnail_filename}"
        except subprocess.TimeoutExpired:
            continue
        except Exception as e:
            print(f"  - Thumbnail error: {e}")
            continue

    if os.path.exists(temporary):
        os.unlink(temporary)
    print(f"  - Failed to generate thumbnail for: {os.path.basename(video_path)}")
    return None


if __name__ == "__main__":
    import sys
    if len(sys.argv) > 1:
        result = generate_thumbnail(sys.argv[1])
        if result:
            print(f"Thumbnail saved: {result}")
        else:
            print("Failed to generate thumbnail")
    else:
        print("Usage: python generate_thumbnails.py <video_path>")
