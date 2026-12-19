"""External-library and catalog-management tests use temporary media roots."""

import json
import os
import shutil
import sqlite3
import subprocess
from pathlib import Path
import sys
import tempfile
import unittest
from contextlib import closing
from unittest.mock import patch
from urllib.parse import quote

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import sanflix_test_env  # noqa: F401
import app
import catalog_store
import generate_thumbnails
import media_file_service
import media_library_service
import metadata_service
import scan_media
from media_utils import atomic_json


class MediaManagementTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory(prefix="sanflix-media-management-")
        self.root = Path(self.temporary.name).resolve()
        self.media = self.root / "media"
        self.media.mkdir()
        self.database = self.root / "database"
        self.database.mkdir()
        self.catalog = self.database / "media_library.json"
        atomic_json(self.catalog, [])
        self.thumbnails = self.root / "thumbnails"
        self.thumbnails.mkdir()
        self.hls = self.root / "hls_cache"
        self.hls.mkdir()
        self.stack = []
        for target, name, value in (
            (app, "BASE_DIR", str(self.root)), (app, "MEDIA_DIR", str(self.media)),
            (app, "DATABASE_FILE", str(self.catalog)), (app, "THUMBNAILS_DIR", str(self.thumbnails)),
            (app, "HLS_DIR", str(self.hls)),
        ):
            manager = patch.object(target, name, value)
            manager.start(); self.stack.append(manager)
        for target, name, value in (
            (app, "_library_cache", {"data": None, "mtime": None, "etag": None}),
            (app, "_codec_cache", {}), (app, "_hls_jobs", {}), (app, "_login_failures", {}),
            (app, "_revoked", {"stamp": None, "data": {}}),
        ):
            manager = patch.object(target, name, value)
            manager.start(); self.stack.append(manager)
        config = patch.dict(app.app.config, TESTING=True,
                            ADMIN_PASSWORD_HASH=app.generate_password_hash("management-admin-pass"),
                            VIEW_PASSWORD_HASH=app.generate_password_hash("management-view-pass"))
        config.start(); self.stack.append(config)
        self.client = app.app.test_client()
        self.client.get("/")
        with self.client.session_transaction() as session:
            self.csrf = session["csrf_token"]
        self.headers = {"X-CSRF-Token": self.csrf}
        response = self.client.post("/api/admin/login", json={"password": "management-admin-pass"}, headers=self.headers)
        self.assertEqual(response.status_code, 200)
        self.catalog_db = self.database / "media_catalog.sqlite3"

    def tearDown(self):
        for future in app._hls_jobs.values():
            future.result(timeout=30)
        for manager in reversed(self.stack):
            manager.stop()
        self.temporary.cleanup()

    def add_library(self, name, root, content_type="mixed", writable=False):
        response = self.client.post("/api/admin/libraries", json={
            "name": name, "path": str(root), "content_type": content_type, "writable": writable,
        }, headers=self.headers)
        self.assertEqual(response.status_code, 201, response.get_data(as_text=True))
        return response.json

    def put_catalog_item(self, library, relative, data=b"video-bytes", **metadata):
        full = Path(library["root"]) / relative
        full.parent.mkdir(parents=True, exist_ok=True)
        full.write_bytes(data)
        scan_id = catalog_store.create_scan(self.catalog_db, library["id"])
        result = catalog_store.finish_scan(self.catalog_db, library["id"], scan_id, [
            {"relative_path": relative, "title": Path(relative).stem, "filename": Path(relative).name,
             "category": "movie", "media_type": "video", "size_bytes": len(data), **metadata}
        ], discovered=1)
        self.assertEqual(result["indexed"], 1)
        return catalog_store.external_items(self.catalog_db)[-1]

    def test_recursive_external_scan_multiple_roots_and_preserves_files(self):
        first_root, second_root = self.root / "mount-a", self.root / "mount-b"
        for folder in (first_root, second_root): folder.mkdir()
        first = first_root / "films" / "Example.mkv"
        second = second_root / "Nested" / "Another.mp4"
        first.parent.mkdir(); second.parent.mkdir()
        first.write_bytes(b"unchanged-a"); second.write_bytes(b"unchanged-b")
        first_library = self.add_library("A", first_root, "movies")
        second_library = self.add_library("B", second_root, "videos")

        def fake_probe(path, root, content_type="mixed", **kwargs):
            return {"title": Path(path).stem, "filename": Path(path).name, "category": "video",
                    "media_type": "video", "size_bytes": Path(path).stat().st_size,
                    "relative_path": Path(path).relative_to(root).as_posix()}

        with patch("media_library_service.shutil.which", return_value="/usr/bin/mock"), \
             patch("scan_media.scan_file", side_effect=fake_probe):
            first_result = media_library_service.scan_library(self.catalog_db, first_library["id"])
            second_result = media_library_service.scan_library(self.catalog_db, second_library["id"])
        self.assertEqual((first_result["indexed"], second_result["indexed"]), (1, 1))
        items = catalog_store.external_items(self.catalog_db)
        self.assertEqual(len(items), 2)
        self.assertTrue(all(item["file"].startswith("@") for item in items))
        self.assertNotIn(str(first_root), json.dumps(items))
        self.assertEqual(first.read_bytes(), b"unchanged-a")
        self.assertEqual(second.read_bytes(), b"unchanged-b")

    def test_scan_marks_missing_catalog_entries_unavailable_without_deleting_files(self):
        root = self.root / "mount"
        root.mkdir()
        video = root / "Keep.mp4"
        video.write_bytes(b"source")
        library = self.add_library("Collection", root)
        with patch("media_library_service.shutil.which", return_value="/usr/bin/mock"), \
             patch("scan_media.scan_file", return_value={"title": "Keep", "filename": "Keep.mp4", "size_bytes": 6}):
            media_library_service.scan_library(self.catalog_db, library["id"])
        self.assertEqual(len(catalog_store.external_items(self.catalog_db)), 1)
        video.unlink()
        with patch("media_library_service.shutil.which", return_value="/usr/bin/mock"), \
             patch("scan_media.scan_file"):
            media_library_service.scan_library(self.catalog_db, library["id"])
        self.assertEqual(catalog_store.external_items(self.catalog_db), [])

    def test_symlink_outside_root_is_skipped_and_never_resolved(self):
        root, outside = self.root / "mount", self.root / "outside.mp4"
        root.mkdir(); outside.write_bytes(b"outside")
        (root / "escape.mp4").symlink_to(outside)
        library = {"root": str(root), "allow_symlinks": False}
        with self.assertRaises(ValueError):
            media_file_service.resolve_in_library(library, "escape.mp4")
        result = scan_media.scan_library_files(str(root), allow_symlinks=False)
        self.assertEqual(result["discovered"], 0)
        self.assertEqual(outside.read_bytes(), b"outside")

    def test_scan_preserves_ffprobe_failure_details_for_mounted_files(self):
        root = self.root / "mounted"; root.mkdir()
        (root / "Unreadable.mp4").write_bytes(b"fixture")
        failure = subprocess.CompletedProcess(
            ["ffprobe"], 1, "", "Permission denied while opening mounted media")
        with patch("scan_media.subprocess.run", return_value=failure):
            result = scan_media.scan_library_files(str(root))
        self.assertEqual(result["discovered"], 1)
        self.assertFalse(result["complete"])
        self.assertIn("Permission denied while opening mounted media", result["errors"][0])

    def test_virtual_path_rejects_traversal_and_unauthorized_paths(self):
        root = self.root / "mount"; root.mkdir()
        library = self.add_library("Safe", root)
        file = root / "Clip.mp4"; file.write_bytes(b"safe")
        config = catalog_store.get_library(self.catalog_db, library["id"])
        with self.assertRaises(ValueError):
            media_file_service.resolve_in_library(config, "../secret.mp4")
        with self.assertRaises(ValueError):
            media_file_service.resolve_in_library(config, "Clip.mp4/../../secret.mp4")

    def test_read_only_library_allows_display_title_but_blocks_physical_rename(self):
        root = self.root / "read-only"; root.mkdir()
        library = self.add_library("Read only", root, writable=False)
        item = self.put_catalog_item(library, "Film.mp4")
        renamed = self.client.post(f"/api/admin/media/{item['id']}/rename", json={"filename": "Changed.mp4"}, headers=self.headers)
        self.assertEqual(renamed.status_code, 403)
        edit = self.client.patch(f"/api/admin/media/{item['id']}", json={"display_title": "A new display title"}, headers=self.headers)
        self.assertEqual(edit.status_code, 200, edit.get_data(as_text=True))
        self.assertEqual(edit.json["title"], "A new display title")
        self.assertTrue((root / "Film.mp4").exists())

    def test_file_rename_preserves_extension_and_rejects_collisions(self):
        root = self.root / "writable"; root.mkdir()
        (root / "Film.mp4").write_bytes(b"original")
        (root / "Taken.mp4").write_bytes(b"keep")
        library = {"root": str(root), "writable": True, "allow_symlinks": False}
        with self.assertRaises(FileExistsError):
            media_file_service.rename_in_library(library, "Film.mp4", "Taken.mp4")
        with self.assertRaises(ValueError):
            media_file_service.rename_in_library(library, "Film.mp4", "Film.mkv")
        old, new = media_file_service.rename_in_library(library, "Film.mp4", "New Film.mp4")
        self.assertEqual((old, new), ("Film.mp4", "New Film.mp4"))
        self.assertEqual((root / "New Film.mp4").read_bytes(), b"original")
        self.assertEqual((root / "Taken.mp4").read_bytes(), b"keep")

    def test_metadata_conflict_preview_json_and_nfo_export(self):
        root = self.root / "metadata"; root.mkdir()
        media = root / "Film.mkv"; media.write_bytes(b"media")
        Path(str(media) + ".sanflix.json").write_text(json.dumps({"metadata": {"title": "Sidecar", "year": 2020}}))
        item = {"title": "Catalog title", "technical": {"format_tags": {"title": "Embedded"}}}
        preview = metadata_service.preview(item, media, {"title": "Database title", "year": 2021})
        self.assertEqual(preview["resolved"]["title"], "Database title")
        self.assertEqual(preview["resolved"]["year"], 2021)
        self.assertIn("title", {entry["field"] for entry in preview["conflicts"]})
        self.assertEqual(metadata_service.metadata_for_import(
            item, media, "resolved", {"title": "Database title"})["title"], "Database title")
        json_file = Path(metadata_service.export_metadata(media, {"title": "Portable", "genre": ["Drama"]}, "json"))
        self.assertEqual(json.loads(json_file.read_text())["metadata"]["title"], "Portable")
        nfo_file = Path(metadata_service.export_metadata(media, {"title": "Portable", "genre": ["Drama"], "cast": ["Actor"]}, "nfo"))
        self.assertEqual(metadata_service.read_nfo(nfo_file)["cast"], ["Actor"])

    def test_tag_and_channel_crud_associations_and_order(self):
        root = self.root / "items"; root.mkdir()
        library = self.add_library("Items", root)
        first = self.put_catalog_item(library, "One.mp4")
        scan_id = catalog_store.create_scan(self.catalog_db, library["id"])
        catalog_store.finish_scan(self.catalog_db, library["id"], scan_id, [
            {"relative_path": "Two.mp4", "title": "Two", "filename": "Two.mp4", "size_bytes": 1}
        ], discovered=1)
        items = catalog_store.external_items(self.catalog_db)
        second = next(item for item in items if item["filename"] == "Two.mp4")
        tag = catalog_store.save_tag(self.catalog_db, {"name": "Cozy", "category": "Mood", "color": "#ffaa00"})
        with self.assertRaises(ValueError):
            catalog_store.save_tag_category(self.catalog_db, "Mood", "Custom")
        catalog_store.assign_tags(self.catalog_db, [first["id"], second["id"]], [tag["id"]], "add")
        channel = catalog_store.save_channel(self.catalog_db, {"name": "Sunday", "description": "For Sunday"})
        catalog_store.set_channel_items(self.catalog_db, channel["id"], [second["id"], first["id"]])
        self.assertEqual(catalog_store.list_channels(self.catalog_db)[0]["items"], [second["id"], first["id"]])
        tagged = catalog_store.apply_overlays(self.catalog_db, items)
        self.assertTrue(all(len(item["tags"]) == 1 for item in tagged))
        self.assertTrue(catalog_store.delete_tag(self.catalog_db, tag["id"]))
        self.assertTrue(catalog_store.delete_channel(self.catalog_db, channel["id"]))

    def test_photo_tags_are_separate_and_legacy_photo_assignments_follow_photos(self):
        atomic_json(self.catalog, [
            {"id": "still", "file": "media/Trip/Stairs.jpg", "filename": "Stairs.jpg", "category": "video"},
            {"id": "movie", "file": "media/Stairs.mp4", "filename": "Stairs.mp4", "category": "movie"},
        ])
        video_tag = catalog_store.save_tag(self.catalog_db, {"name": "Travel"})
        catalog_store.assign_tags(self.catalog_db, ["still", "movie"], [video_tag["id"]])
        photo_tag, = self.client.get("/api/tags?scope=photo").json
        self.assertEqual(photo_tag["name"], video_tag["name"])
        self.assertNotEqual(photo_tag["id"], video_tag["id"])
        self.assertEqual(photo_tag["item_count"], 1)
        self.assertEqual(self.client.get("/api/tags").json[0]["item_count"], 1)
        photos = {item["id"]: item for item in self.client.get("/api/media").json}
        self.assertEqual(photos["still"]["media_type"], "image")
        self.assertEqual([tag["id"] for tag in photos["still"]["tags"]], [photo_tag["id"]])
        self.assertEqual([tag["id"] for tag in photos["movie"]["tags"]], [video_tag["id"]])

        for ids, tag in [(["still"], video_tag), (["movie"], photo_tag), (["still", "movie"], photo_tag)]:
            result = self.client.post("/api/admin/tags/assign", headers=self.headers,
                                      json={"item_ids": ids, "tag_ids": [tag["id"]], "mode": "add"})
            self.assertEqual(result.status_code, 400)
        for tag, scope in [(photo_tag, "video"), (video_tag, "photo")]:
            result = self.client.delete(f"/api/admin/tags/{tag['id']}?scope={scope}", headers=self.headers)
            self.assertEqual(result.status_code, 404)
        result = self.client.post("/api/admin/tags/assign", headers=self.headers,
                                  json={"item_ids": ["still"], "tag_ids": [photo_tag["id"]], "mode": "remove"})
        self.assertEqual(result.status_code, 200)
        self.assertEqual(self.client.get("/api/media/still").json["tags"], [])
        self.assertEqual(self.client.get("/api/media/movie").json["tags"][0]["id"], video_tag["id"])

    def test_schema_v1_tags_upgrade_in_place(self):
        path = self.database / "legacy.sqlite3"
        with closing(sqlite3.connect(path)) as connection:
            connection.executescript("""
                CREATE TABLE tags (id TEXT PRIMARY KEY, name TEXT, category TEXT, color TEXT,
                                   description TEXT, created_at REAL);
                CREATE UNIQUE INDEX tags_name_category ON tags(lower(name), lower(category));
                CREATE TABLE tag_categories (name TEXT PRIMARY KEY COLLATE NOCASE);
                CREATE TABLE item_tags (item_id TEXT, tag_id TEXT REFERENCES tags(id),
                                        PRIMARY KEY(item_id, tag_id));
                INSERT INTO tag_categories VALUES ('Custom');
                INSERT INTO tags VALUES ('travel', 'Travel', 'Custom', '#000000', '', 0);
                INSERT INTO item_tags VALUES ('movie', 'travel');
                PRAGMA user_version=1;
            """)
        video_tag, = catalog_store.list_tags(path)
        self.assertEqual((video_tag["id"], video_tag["scope"], video_tag["item_count"]), ("travel", "video", 1))
        photo_tag = catalog_store.save_tag(path, {"name": "Travel", "scope": "photo"})
        self.assertNotEqual(photo_tag["id"], video_tag["id"])

    @unittest.skipUnless(shutil.which("ffmpeg") and shutil.which("ffprobe"), "FFmpeg and FFprobe required")
    def test_photo_scan_keeps_original_size_and_caches_uncropped_thumbnail(self):
        photo = self.media / "Portrait.jpg"
        subprocess.run(["ffmpeg", "-v", "error", "-f", "lavfi", "-i", "color=c=red:s=1200x2400",
                        "-threads", "1", "-frames:v", "1", str(photo)], check=True)
        original = photo.read_bytes()
        with patch.object(generate_thumbnails, "THUMBNAILS_DIR", str(self.thumbnails)):
            entry = scan_media.scan_file(str(photo), str(self.media), "photos")
            again = scan_media.scan_file(str(photo), str(self.media), "photos")
        self.assertEqual(entry["media_type"], "image")
        self.assertEqual((entry["width"], entry["height"]), (1200, 2400))
        self.assertEqual(entry["thumbnail"], again["thumbnail"])
        thumb = self.thumbnails / Path(entry["thumbnail"]).name
        streams = scan_media.get_metadata(thumb)["streams"]
        self.assertEqual((streams[0]["width"], streams[0]["height"]), (480, 960))
        self.assertEqual(photo.read_bytes(), original)

    def test_addition_dates_survive_managed_and_mounted_library_rescans(self):
        original = self.media / "Original.mp4"
        original.write_bytes(b"video")
        legacy = self.media / "Legacy.mp4"
        legacy.write_bytes(b"video")
        atomic_json(self.catalog, [
            {"id": "old", "file": "media/Original.mp4", "title": "Original", "added_at": 10},
            {"id": "legacy", "file": "media/Legacy.mp4", "title": "Legacy"},
        ])
        legacy_date = self.client.get("/api/media/legacy").json["added_at"]
        self.assertGreater(legacy_date, 0)
        (self.media / "New.mp4").write_bytes(b"video")
        with (
            patch.multiple(scan_media, BASE_DIR=str(self.root), MEDIA_DIR=str(self.media),
                           DATABASE_DIR=str(self.database), DATABASE_FILE=str(self.catalog)),
            patch.object(scan_media.shutil, "which", return_value="/usr/bin/mock"),
            patch.object(scan_media, "get_metadata", return_value={"streams": [{"codec_type": "video"}]}),
            patch.object(scan_media, "generate_thumbnail", return_value=None),
            patch.object(scan_media, "artwork_for", return_value={}),
        ):
            first = {item["filename"]: item["added_at"] for item in scan_media.scan_media()}
            second = {item["filename"]: item["added_at"] for item in scan_media.scan_media()}
        self.assertEqual(first, second)
        self.assertEqual(second["Original.mp4"], 10)
        self.assertEqual(second["Legacy.mp4"], legacy_date)
        self.assertGreater(second["New.mp4"], 10)

        mount = self.root / "mounted"
        mount.mkdir()
        library = self.add_library("Mounted", mount)
        external = self.put_catalog_item(library, "External.mp4")
        rescanned = self.put_catalog_item(library, "External.mp4")
        self.assertEqual(rescanned["added_at"], external["added_at"])
        catalog = {item["filename"]: item["added_at"] for item in self.client.get("/api/media").json}
        self.assertEqual(catalog, {**second, "External.mp4": external["added_at"]})

    def test_create_channel_with_titles_and_edit_membership_individually(self):
        atomic_json(self.catalog, [
            {"id": name, "file": f"media/movies/{name}.mp4", "title": name}
            for name in ("one", "two", "three")
        ])
        route = "/api/admin/channels"
        invalid = self.client.post(route, json={"name": "Missing", "item_ids": ["unknown"]}, headers=self.headers)
        self.assertEqual(invalid.status_code, 404)
        self.assertEqual(self.client.get("/api/channels").json, [])

        created = self.client.post(route, json={"name": "Late night", "item_ids": ["two", "one"]}, headers=self.headers)
        self.assertEqual(created.status_code, 201)
        self.assertEqual(created.json["items"], ["two", "one"])
        route += f"/{created.json['id']}/items"
        added = self.client.patch(route, json={"mode": "add", "item_ids": ["three", "two"]}, headers=self.headers)
        self.assertEqual(added.json["items"], ["two", "one", "three"])
        removed = self.client.patch(route, json={"mode": "remove", "item_ids": ["one"]}, headers=self.headers)
        self.assertEqual(removed.json["items"], ["two", "three"])
        self.assertEqual(self.client.get("/api/channels").json[0]["items"], ["two", "three"])

        emptied = self.client.put(route, json={"item_ids": []}, headers=self.headers)
        self.assertEqual(emptied.json, {"success": True})
        self.assertEqual(self.client.get("/api/channels").json[0]["items"], [])

    def test_rename_managed_file_preserves_tags_and_channels(self):
        original = self.media / "Film.mp4"
        original.write_bytes(b"video-bytes")
        file_path = "media/Film.mp4"
        media_id = scan_media.generate_id(file_path)
        atomic_json(self.catalog, [{"id": media_id, "file": file_path, "filename": original.name, "title": "Film"}])
        tag = catalog_store.save_tag(self.catalog_db, {"name": "Drama", "category": "Genre", "color": "#ffaa00"})
        catalog_store.assign_tags(self.catalog_db, [media_id], [tag["id"]], "add")
        catalog_store.save_channel(self.catalog_db, {"name": "Movies"}, item_ids=[media_id])

        response = self.client.post(f"/api/admin/media/{media_id}/rename", json={"filename": "New.mp4"}, headers=self.headers)
        self.assertEqual(response.status_code, 200, response.get_data(as_text=True))
        self.assertFalse(original.exists())
        self.assertEqual((self.media / "New.mp4").read_bytes(), b"video-bytes")
        self.assertEqual(response.json["filename"], "New.mp4")
        self.assertEqual(response.json["id"], scan_media.generate_id("media/New.mp4"))
        self.assertEqual(response.json["tags"][0]["id"], tag["id"])
        self.assertEqual(self.client.get("/api/channels").json[0]["items"], [response.json["id"]])

    def test_database_migration_is_versioned_and_idempotent(self):
        catalog_store.initialize(self.catalog_db, self.media)
        catalog_store.initialize(self.catalog_db, self.media)
        with closing(sqlite3.connect(self.catalog_db)) as connection:
            self.assertEqual(connection.execute("PRAGMA user_version").fetchone()[0], catalog_store.SCHEMA_VERSION)
            names = {row[0] for row in connection.execute("SELECT name FROM sqlite_master WHERE type='table'")}
        self.assertTrue({"libraries", "catalog_items", "tags", "channels", "scan_runs"}.issubset(names))
        self.assertEqual(json.loads(self.catalog.read_text()), [])

    def test_external_stream_uses_catalog_virtual_path(self):
        root = self.root / "stream"; root.mkdir()
        library = self.add_library("Stream", root)
        item = self.put_catalog_item(library, "Watch.mp4", data=b"stream bytes")
        with patch.object(app, "get_file_codecs", return_value={"default_audio_index": None, "audio_tracks": []}), \
             patch.object(app, "get_stream_strategy", return_value="direct"):
            response = self.client.get("/stream/" + quote(item["file"], safe="/@"))
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.data, b"stream bytes")
        self.assertNotIn(str(root), response.headers.get("Content-Disposition", ""))
        response.close()

    def test_player_return_target_is_local_and_preserves_browse_url(self):
        root = self.root / "player"; root.mkdir()
        library = self.add_library("Player", root)
        item = self.put_catalog_item(library, "Return.mp4")
        response = self.client.get(
            f"/player/{item['id']}?return_to=%2F%3Fsource%3Dmovies%23movie")
        self.assertEqual(response.status_code, 200)
        self.assertIn('data-return-to="/?source=movies#movie"', response.get_data(as_text=True))
        external = self.client.get(f"/player/{item['id']}?return_to=https%3A%2F%2Fevil.example")
        self.assertIn('data-return-to="/"', external.get_data(as_text=True))


if __name__ == "__main__":
    unittest.main()
