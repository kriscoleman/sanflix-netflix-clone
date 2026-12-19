"""Serve Astro pages with Flask's existing session and template context."""

import os
from pathlib import Path

from flask import abort, current_app, redirect, render_template, request, send_from_directory
from jinja2 import ChoiceLoader, FileSystemLoader, PrefixLoader

FRONTEND = Path(__file__).resolve().parent / "frontend"
DIST = FRONTEND / "dist"
PREBUILT = FRONTEND / "prebuilt"
PREFERENCE = "sanflix_interface"


def init_app(app):
    directory = DIST
    if os.environ.get("SANFLIX_UI_PREBUILT") == "1" or not (DIST / "index.html").is_file():
        directory = PREBUILT
    app.config["SANFLIX_UI_DIR"] = directory

    # Keep request-specific values (like CSRF tokens and player IDs) in Flask.
    app.jinja_loader = ChoiceLoader([
        app.jinja_loader,
        PrefixLoader({"modern": FileSystemLoader(directory)}),
    ])
    app.config["SANFLIX_UI"] = os.environ.get("SANFLIX_UI", "classic")
    app.context_processor(lambda: {"modern_ui_available": available})
    app.add_url_rule("/interface/<interface>", view_func=switch_interface)
    app.add_url_rule("/ui-assets/_astro/<path:filename>", view_func=frontend_asset)


def available():
    return (current_app.config["SANFLIX_UI_DIR"] / "index.html").is_file()


def modern_enabled():
    preferred = request.cookies.get(PREFERENCE, current_app.config["SANFLIX_UI"])
    return preferred == "modern" and available()


def render_page(name, **context):
    if modern_enabled():
        path = "index.html" if name == "index" else f"{name}/index.html"
        if (current_app.config["SANFLIX_UI_DIR"] / path).is_file():
            return render_template(f"modern/{path}", **context)
    return render_template(f"{name}.html", **context)


def frontend_asset(filename):
    return send_from_directory(current_app.config["SANFLIX_UI_DIR"] / "_astro", filename,
                               max_age=365 * 24 * 60 * 60)


def switch_interface(interface):
    if interface not in {"modern", "classic"} or (interface == "modern" and not available()):
        abort(404)
    response = redirect("/")
    response.set_cookie(
        PREFERENCE, interface, httponly=True, samesite="Lax",
        secure=current_app.config["SESSION_COOKIE_SECURE"],
        max_age=365 * 24 * 60 * 60,
    )
    return response
