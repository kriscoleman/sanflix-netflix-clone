"""The built frontend must fit Flask's existing routes and template context."""

import re
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

from flask import Flask

import sanflix_test_env  # noqa: F401
import app
import modern_ui


class ModernUiTests(unittest.TestCase):
    def setUp(self):
        settings = patch.dict(app.app.config, SANFLIX_UI="modern", TESTING=True, LOCAL_BYPASS=True)
        settings.start()
        self.addCleanup(settings.stop)
        self.client = app.app.test_client()

    def test_bundled_ui_is_available_without_a_local_build(self):
        with TemporaryDirectory() as folder, patch.dict("os.environ", SANFLIX_UI_PREBUILT="0"):
            with patch.object(modern_ui, "DIST", Path(folder)):
                server = Flask(__name__)
                modern_ui.init_app(server)
            with server.app_context():
                self.assertTrue(modern_ui.available())
                template = server.jinja_env.get_template("modern/index.html")
                self.assertEqual(Path(template.filename), modern_ui.PREBUILT / "index.html")

    def test_routes_render_and_load_built_assets(self):
        for path in ("/", "/login", "/youtube", "/hub"):
            with self.subTest(path=path):
                response = self.client.get(path)
                self.assertEqual(response.status_code, 200)
                html = response.get_data(as_text=True)
                self.assertIn("modern-ui", html)
                self.assertNotIn("{{", html)
                assets = re.findall(r'href="(/ui-assets/[^"]+)"', html)
                self.assertTrue(assets)
                for url in assets:
                    with self.client.get(url) as asset:
                        self.assertEqual(asset.status_code, 200)
        hub_csp = self.client.get("/hub").headers["Content-Security-Policy"]
        self.assertIn("connect-src 'self'", hub_csp)
        self.assertIn("font-src 'self'", hub_csp)
        self.assertNotIn("unsafe-inline", hub_csp)

    def test_browse_exposes_title_controls_and_preview_grid(self):
        html = self.client.get("/").get_data(as_text=True)
        self.assertIn('class="nav-link" data-filter="photo" href="/?tab=photos"', html)
        self.assertIn('class="nav-link" data-filter="channels" href="/#channels"', html)
        self.assertIn('class="card-grid" id="search-grid"', html)
        self.assertIn('id="hero-play"', html)
        self.assertIn('id="hero-rotation"', html)
        self.assertIn('id="hero-preview-sound"', html)
        self.assertIn('id="detail-preview-sound"', html)
        self.assertIn('id="detail-upscale"', html)
        self.assertIn('class="modal-overlay detail-view hidden"', html)
        self.assertIn('id="browse-rename-reveal"', html.split('id="modal-technical-details"')[0])
        self.assertIn('id="detail-tags-title">Tags</h3>', html.split('id="modal-technical-details"')[0])

    def test_instance_name_is_rendered_as_text_in_both_interfaces(self):
        for interface, wordmark in (("modern", "wordmark"), ("classic", "logo")):
            with self.subTest(interface=interface), patch.dict(
                app.app.config, SANFLIX_APP_NAME="Homeflix <Media>", SANFLIX_UI=interface
            ):
                html = self.client.get("/").get_data(as_text=True)
                self.assertIn("<title>Homeflix &lt;Media&gt;</title>", html)
                self.assertIn(f'class="{wordmark}"', html)
                self.assertIn('aria-label="Homeflix &lt;Media&gt; home"', html)
                self.assertNotIn("<Media>", html)

    def test_interface_switch_preserves_the_session(self):
        self.client.get("/")
        with self.client.session_transaction() as session:
            token = session["csrf_token"]
        classic = self.client.get("/interface/classic", follow_redirects=True)
        self.assertNotIn(b'class="modern-ui', classic.data)
        modern = self.client.get("/interface/modern", follow_redirects=True)
        self.assertIn(b'class="modern-ui', modern.data)
        with self.client.session_transaction() as session:
            self.assertEqual(session["csrf_token"], token)

    def test_player_retains_flask_config_and_escapes_return_url(self):
        with patch.object(app, "find_item", return_value={}):
            response = self.client.get("/player/example", query_string={"return_to": '/?q="<demo>"'})
        self.assertEqual(response.status_code, 200)
        self.assertIn(b'data-media-id="example"', response.data)
        self.assertIn(b'data-return-to="/?q=&#34;&lt;demo&gt;&#34;"', response.data)
        self.assertIn(b'id="player-upscale"', response.data)

    def test_public_share_templates_are_safe_and_do_not_need_a_session(self):
        with patch.dict(app.app.config, LOCAL_BYPASS=False):
            response = self.client.get("/s/unavailable")
            self.assertEqual(response.status_code, 404)
            self.assertIn(b"This link is unavailable", response.data)
            self.assertEqual(response.headers["Referrer-Policy"], "no-referrer")
            with app.app.test_request_context("/s/example"):
                html = modern_ui.render_page(
                    "share", available=True, title="<Example>", duration="1 min",
                    size="2 MB", expires_at=1000000000, expires_text="soon",
                    has_art=False, allow_stream=True, allow_download=False,
                )
            self.assertIn("&lt;Example&gt;", html)
            self.assertIn("1 min · 2 MB", html)
            self.assertIn('id="share-video"', html)
            self.assertNotIn('id="share-download"', html)

    def test_previews_require_library_access_and_can_be_played_by_range(self):
        with patch.dict(app.app.config, LOCAL_BYPASS=False):
            self.assertEqual(self.client.get("/preview/example").status_code, 401)
        with (
            patch.object(app, "find_item", return_value={"file": "movies/Clip.mp4", "duration_seconds": 90}),
            patch.object(app, "media_path", return_value="/library/movies/Clip.mp4"),
            patch.object(app.media_preview, "video_preview", return_value=b"mp4-preview") as encode,
        ):
            with self.client.get("/preview/example", headers={"Range": "bytes=0-2"}) as response:
                self.assertEqual(response.status_code, 206)
                self.assertEqual(response.mimetype, "video/mp4")
                self.assertEqual(response.data, b"mp4")
            encode.assert_called_once_with("/library/movies/Clip.mp4", 90)

    def test_preview_seeks_to_the_first_quarter_even_for_short_clips(self):
        for duration, offset in ((7200, 1800), (12, 3), (4, 1), (None, 0)):
            with (
                self.subTest(duration=duration),
                patch.object(app.media_preview, "fingerprint", return_value={"size": 20, "mtime_ns": 10}),
                patch.object(app.media_preview, "_encode", return_value=b"mp4-preview") as encode,
            ):
                self.assertEqual(app.media_preview.video_preview("Clip.mp4", duration), b"mp4-preview")
                encode.assert_called_once_with("Clip.mp4", (20, 10), offset)
