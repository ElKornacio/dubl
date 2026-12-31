"""End-to-end checks using a disposable directory and a loopback socket."""

import io
import json
import os
import subprocess
import sys
import tempfile
import threading
import time
import unittest
import wave
from http.client import HTTPConnection
from pathlib import Path
from unittest.mock import patch

import diagnose
import serve

SID = "a" * 24
URL = "/diag/" + SID
CODE = "x" * 32


def packet():
    return {
        "at": int(time.time() * 1000),
        "active": True,
        "allow": True,
        "events": [
            [1, 0, "sync", {"mode": "free", "age": 3}],
            [2, 0, "sync", {"mode": "lock", "errorMs": -35}],
        ],
    }


def sound():
    out = io.BytesIO()
    with wave.open(out, "wb") as w:
        w.setparams((1, 2, 8000, 0, "NONE", "not compressed"))
        w.writeframes(bytes(1920000))
    return out.getvalue()


class Integration(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.log = self.root / "sessions"
        self.log.mkdir()
        switch = patch.object(diagnose, "LOG", self.log)
        switch.start()
        self.addCleanup(switch.stop)
        self.server = serve.create_server(0, CODE, True)
        self.addCleanup(self.server.server_close)
        threading.Thread(
            target=self.server.serve_forever, args=(0.01,), daemon=True
        ).start()
        self.addCleanup(self.server.shutdown)

    def call(self, url=URL, data=None, code=CODE):
        c = HTTPConnection(*self.server.server_address, timeout=5)
        try:
            binary = isinstance(data, bytes)
            c.request(
                "GET" if data is None else "POST",
                url,
                data if binary else json.dumps(data) if data is not None else None,
                headers={
                    "Content-Type": "audio/wav" if binary else "application/json",
                    "Authorization": "Bearer " + code,
                },
            )
            r = c.getresponse()
            return r.status, r.read()
        finally:
            c.close()

    def cli(self, *args):
        return subprocess.run(
            [sys.executable, "diagnose.py", *args],
            check=False,
            env={**os.environ, "DUBL_DATA": str(self.root)},
            capture_output=True,
            text=True,
            timeout=5,
        )

    def test_static(self):
        self.server.code = None
        self.assertEqual(self.call(data=packet())[0], 404)
        self.assertEqual(self.call("/")[0], 200)
        self.assertEqual(self.call("/dubl.wasm?v=2")[1][:4], b"\0asm")
        for url in [
            "/diagnose.py",
            "/sessions/" + SID + "/state.json",
            "/../Cargo.toml",
            URL,
        ]:
            self.assertEqual(self.call(url)[0], 404)
        self.assertEqual(
            {
                p.name
                for p in serve.WEB.iterdir()
                if p.is_file() and not p.name.startswith(".")
            },
            serve.ASSETS,
        )

    def test_consent(self):
        self.assertEqual(self.call(data=packet(), code="wrong")[0], 401)
        self.assertEqual(self.call(data={"at": None})[0], 400)
        self.server.audio = False
        self.assertFalse(json.loads(self.call(data=packet())[1])["audio"])
        self.assertNotEqual(self.cli("request", SID).returncode, 0)
        self.assertEqual(self.call(URL + "/" + SID, b"bad")[0], 403)
        report = json.loads(self.cli("summary", SID[:8]).stdout)
        self.assertEqual(report["measurements"], 1)
        self.assertEqual(report["medianReportedErrorMs"], 35)
        self.assertNotEqual(self.cli("clips", "../").returncode, 0)

    def test_saved_after_stop(self):
        stopped = packet()
        stopped.update(active=False, allow=False)
        stopped["saved"] = [{"id": SID, "at": stopped["at"], "seconds": 120}]
        self.assertEqual(self.call(data=stopped)[0], 200)
        self.assertIn(SID, self.cli("saved").stdout)
        self.assertEqual(self.cli("request", SID).returncode, 0)
        time.sleep(0.32)
        reply = json.loads(self.call(data=stopped)[1])
        self.assertEqual(reply["archived"], SID)
        target = URL + "/" + reply["clip"]
        self.assertEqual(self.call(target, sound())[0], 200)
        self.assertEqual(self.call(target, sound())[0], 400)

    def test_one_shot(self):
        self.assertEqual(self.call(data=packet())[0], 200)
        self.assertEqual(self.cli("request", SID[:8]).returncode, 0)
        self.assertNotEqual(self.cli("request", SID).returncode, 0)
        time.sleep(0.32)
        nonce = json.loads(self.call(data=packet())[1])["clip"]
        target = URL + "/" + nonce
        self.assertEqual(self.call(target, b"bad")[0], 400)
        raw = sound()
        self.assertEqual(self.call(target + "/0", raw[:960044])[0], 200)
        self.assertEqual(self.call(target + "/1", raw[960044:])[0], 200)
        self.assertEqual(self.call(target, raw)[0], 400)
        path = self.log / SID / (nonce + ".wav")
        self.assertEqual(path.read_bytes(), raw)
        self.assertEqual(self.call(target + ".wav")[0], 404)
        os.utime(path, (1, 1))
        diagnose.sweep()
        self.assertFalse(path.exists())
