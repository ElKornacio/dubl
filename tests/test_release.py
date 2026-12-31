"""Test the first Git import and both ZIPs without touching a real Git index."""

import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from zipfile import ZipFile

from tools import package

PUBLIC = set(package.SOURCE) | {"web/" + name for name in package.ASSETS}
PRIVATE = (
    "track.M4A",
    "movie.mkv",
    "web/audio.mp3",
    "web/subtitles.srt",
    "src/clip.WAV",
    "docs/film.vtt",
    "tests/tmp/dub.flac",
    "tests/tmp/generated.mjs",
    "sessions/example/events.jsonl",
    "indices/track.bin",
    ".env",
    "local/private.key",
    "dist/old.zip",
)


class Release(unittest.TestCase):
    def setUp(self):
        scratch = tempfile.TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        self.root = Path(scratch.name)
        for name in PUBLIC | set(PRIVATE):
            path = self.root / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(
                package.load(name) if name in PUBLIC else b"private fixture"
            )

    @unittest.skipUnless(shutil.which("git"), "Git unavailable")
    def test_first_import(self):
        # Never inherit a repository, index or hooks from the caller.
        env = {k: v for k, v in os.environ.items() if not k.startswith("GIT_")}
        env.update(GIT_CONFIG_GLOBAL=os.devnull, GIT_CONFIG_NOSYSTEM="1")

        def git(*args):
            return subprocess.check_output(["git", *args], cwd=self.root, env=env)

        git("init", "--quiet", "--template=")
        git("add", "--all")
        staged = git("ls-files", "-z").decode().strip("\0").split("\0")
        self.assertEqual(set(staged), PUBLIC)

    def test_packages(self):
        env = {**os.environ, "DUBL_DATA": str(self.root / "private")}
        subprocess.run(
            [sys.executable, "tools/package.py"],
            cwd=self.root,
            check=True,
            capture_output=True,
            env=env,
        )
        self.assertIn("AGENTS.md", PUBLIC)
        for path in (self.root / "dist").glob("dubl-*.zip"):
            with ZipFile(path) as archive:
                names = set(archive.namelist())
                if path.name.endswith("-web.zip"):
                    self.assertEqual(names, package.ASSETS)
                else:
                    self.assertEqual(names, {path.stem + "/" + name for name in PUBLIC})
                self.assertIsNone(archive.testzip())
        self.assertEqual(len(list((self.root / "dist").glob("dubl-*.zip"))), 2)

    def test_rejects_symlinks(self):
        # A private file must not be pulled in through an allowed path.
        link = self.root / "borrowed.js"
        link.symlink_to(self.root / PRIVATE[0])
        with (
            patch.object(package, "ROOT", self.root.resolve()),
            self.assertRaises(ValueError),
        ):
            package.load("borrowed.js")
