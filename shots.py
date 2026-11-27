#!/usr/bin/env python3
"""Take the four staged screenshots of Windward Isles with headless Chromium.

Serves game/ on a local port, opens each ?shot= scene, waits for the game's
window.__shotReady flag (max 30 s), then saves a JPEG (quality 82) to
screenshots/. Fails if any shot times out, or if the page logs a console
error, a page error, or makes a request that is not to the local server
(the game must run fully offline).

Run with the venv that has Playwright, e.g.:
    ~/workspace/wl-agent/venv/bin/python shots.py
"""
import http.server
import json
import os
import socketserver
import sys
import threading
from functools import partial

ROOT = os.path.dirname(os.path.abspath(__file__))
GAME_DIR = os.path.join(ROOT, "game")
SHOTS_DIR = os.path.join(ROOT, "screenshots")
SHOTS_JSON = os.path.join(ROOT, "shots.json")

PORT = int(os.environ.get("SHOTS_PORT", "8931"))
VIEWPORT = {"width": 1280, "height": 720}


class QuietHandler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass


def serve():
    handler = partial(QuietHandler, directory=GAME_DIR)
    httpd = socketserver.TCPServer(("127.0.0.1", PORT), handler)
    thread = threading.Thread(target=httpd.serve_forever, daemon=True)
    thread.start()
    return httpd


def main():
    with open(SHOTS_JSON, encoding="utf-8") as f:
        shots = json.load(f)
    os.makedirs(SHOTS_DIR, exist_ok=True)
    httpd = serve()

    from playwright.sync_api import sync_playwright

    errors = []
    with sync_playwright() as p:
        browser = p.chromium.launch(
            args=[
                "--use-gl=angle",
                "--use-angle=swiftshader",
                "--enable-unsafe-swiftshader",
                "--no-sandbox",
                "--disable-dev-shm-usage",
            ]
        )
        try:
            for shot in shots:
                name = shot["shot"]
                out_path = os.path.join(SHOTS_DIR, shot["file"])
                page = browser.new_page(viewport=VIEWPORT, device_scale_factor=1)
                messages = []

                def on_console(msg):
                    if msg.type in ("error", "warning"):
                        messages.append(f"console.{msg.type}: {msg.text}")

                def on_pageerror(err):
                    messages.append(f"pageerror: {err}")

                def on_request(req):
                    if not req.url.startswith(f"http://127.0.0.1:{PORT}/"):
                        messages.append(f"external request: {req.url}")

                page.on("console", on_console)
                page.on("pageerror", on_pageerror)
                page.on("request", on_request)
                url = f"http://127.0.0.1:{PORT}/index.html?shot={name}"
                page.goto(url, wait_until="load", timeout=30000)
                try:
                    page.wait_for_function("window.__shotReady === true", timeout=30000)
                except Exception as exc:
                    errors.append(f"{name}: shot never became ready ({exc})")
                    for m in messages:
                        errors.append(f"{name}: {m}")
                    page.close()
                    continue
                page.screenshot(path=out_path, type="jpeg", quality=82)
                size = os.path.getsize(out_path)
                print(f"{name}: {shot['file']} {size} bytes")
                if size > 262144:
                    errors.append(f"{name}: {size} bytes, over the 256 KiB cap")
                for m in messages:
                    errors.append(f"{name}: {m}")
                page.close()
        finally:
            browser.close()
    httpd.shutdown()
    if errors:
        print("ERRORS:", file=sys.stderr)
        for e in errors:
            print(f"  - {e}", file=sys.stderr)
        return 1
    print("All shots OK, no console errors, no external requests.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
