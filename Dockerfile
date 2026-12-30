FROM oven/bun:1 AS frontend
WORKDIR /build
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile
COPY astro.config.mjs ./
COPY frontend/ ./frontend/
RUN bun --bun run astro build

FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    SANFLIX_UI=modern \
    SANFLIX_HOST=0.0.0.0 \
    SANFLIX_PORT=5000

RUN apt-get update \
    && apt-get install -y --no-install-recommends ffmpeg ca-certificates \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY requirements.txt ./requirements.txt
RUN python -m pip install --no-cache-dir -r requirements.txt
COPY . .
COPY --from=frontend /build/dist ./frontend/dist
RUN mkdir -p /app/media/movies /app/media/series /app/media/music /app/database /app/thumbnails /app/hls_cache

EXPOSE 5000
CMD ["python", "serve.py"]
