"""Serve Dubl locally. The optional diagnostics API has no read endpoint."""

import argparse
import json
import mimetypes
import os
import re
import secrets
import threading
import wave
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit

import diagnose

WEB = Path(__file__).resolve().parent / "web"
ASSETS = frozenset(
    [
        "index.html",
        "app.js",
        "media.js",
        "worker.js",
        "engine.js",
        "capture.js",
        "art.js",
        "sw.js",
        "dubl.wasm",
        "style.css",
        "licenses.txt",
        "manifest.webmanifest",
        "icon.svg",
        "icon-180.png",
        "icon-192.png",
        "icon-512.png",
        "diagnostics.js",
        "archive.js",
        "transport.js",
        "decoder.js",
        "output.js",
    ]
)
ROUTE = re.compile(r"/diag/([a-f0-9]{24})(?:/([a-f0-9]{24})(?:/([01]))?)?")


class Handler(BaseHTTPRequestHandler):
    def log_message(self, fmt, *args):
        # Do not log session IDs, request nonces, or user-controlled URLs.
        pass

    def setup(self):
        super().setup()
        self.connection.settimeout(30)

    def respond(self, status, content=b"", mime="text/plain"):
        self.send_response(status)
        self.send_header("Content-Type", mime)
        self.send_header("Content-Length", str(len(content)))
        self.send_header(
            "Cache-Control", "no-store" if self.command == "POST" else "no-cache"
        )
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("Cross-Origin-Resource-Policy", "same-origin")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header(
            "Permissions-Policy", "camera=(), microphone=(self), geolocation=()"
        )
        self.send_header(
            "Content-Security-Policy",
            "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; media-src blob:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
        )
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(content)

    def do_GET(self):
        name = urlsplit(self.path).path.removeprefix("/") or "index.html"
        if name not in ASSETS:
            return self.respond(404)
        mime = (
            "application/wasm"
            if name.endswith(".wasm")
            else mimetypes.guess_type(name)[0] or "application/octet-stream"
        )
        self.respond(200, (WEB / name).read_bytes(), mime)

    do_HEAD = do_GET

    def do_POST(self):
        match = ROUTE.fullmatch(self.path)
        if not self.server.code or not match:
            return self.respond(404)
        auth = self.headers.get("Authorization", "")
        if not auth.isascii() or not secrets.compare_digest(
            auth, "Bearer " + self.server.code
        ):
            return self.respond(401)
        if self.headers.get("Sec-Fetch-Site", "same-origin") != "same-origin":
            return self.respond(403)
        sid, nonce, part = match.groups()
        if nonce and not self.server.audio:
            return self.respond(403)
        if self.headers.get_content_type() != (
            "audio/wav" if nonce else "application/json"
        ):
            return self.respond(415)
        try:
            size = int(self.headers.get("Content-Length", 0))
            if not 0 < size <= (1920044 if nonce else 200000):
                return self.respond(413)
            body = self.rfile.read(size)
            if len(body) != size:
                return self.respond(400)
            if nonce:
                reply = diagnose.upload(sid, nonce, body, part)
            else:
                payload = json.loads(body)
                if not isinstance(payload, dict):
                    raise ValueError()
                if not self.server.audio:
                    payload.update(allow=False, saved=[])
                reply = diagnose.acquire(sid, payload)
                reply["audio"] = self.server.audio
        except (
            ValueError,
            TypeError,
            KeyError,
            EOFError,
            RecursionError,
            TimeoutError,
            wave.Error,
        ):
            return self.respond(400)
        self.respond(200, json.dumps(reply).encode(), "application/json")


def create_server(port, code=None, audio=False):
    if code and not re.fullmatch(r"[A-Za-z0-9_-]{32,128}", code):
        raise ValueError("Use a 32–128 character URL-safe DUBL_TOKEN.")
    server = ThreadingHTTPServer(("127.0.0.1", port), Handler)
    server.code = code
    server.audio = bool(code and audio)
    return server


def cleanup():
    while True:
        threading.Event().wait(600)
        with diagnose.LOCK:
            diagnose.sweep()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=8000)
    parser.add_argument(
        "--diagnostics",
        action="store_true",
        help="enable authenticated metrics uploads",
    )
    parser.add_argument(
        "--allow-audio",
        action="store_true",
        help="also accept one-shot audio requests with client consent",
    )
    args = parser.parse_args()
    if args.allow_audio and not args.diagnostics:
        parser.error("--allow-audio requires --diagnostics")
    code = None
    if args.diagnostics:
        code = os.getenv("DUBL_TOKEN") or secrets.token_urlsafe(24)
        diagnose.LOG.mkdir(mode=0o700, parents=True, exist_ok=True)
        diagnose.sweep()
        threading.Thread(target=cleanup, daemon=True).start()
    with create_server(args.port, code, args.allow_audio) as server:
        print(f"Dubl at http://127.0.0.1:{server.server_port}/", flush=True)
        if code and not os.getenv("DUBL_TOKEN"):
            print("Diagnostics pairing code", code, flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass


if __name__ == "__main__":
    os.umask(0o077)
    main()
