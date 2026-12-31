"""Create deterministic source and static ZIPs from reviewed file lists only."""

import hashlib
import json
import re
import sys
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from serve import ASSETS

SOURCE = [
    ".editorconfig",
    ".gitignore",
    ".prettierrc.json",
    "AGENTS.md",
    ".github/ISSUE_TEMPLATE/bug_report.md",
    ".github/ISSUE_TEMPLATE/feature_request.md",
    ".github/pull_request_template.md",
    "README.md",
    "README.en.md",
    "LICENSE",
    "CHANGELOG.md",
    "CODE_OF_CONDUCT.md",
    "CONTRIBUTING.md",
    "SECURITY.md",
    "docs/diagnostics.md",
    "docs/player.jpg",
    "Cargo.lock",
    "Cargo.toml",
    "build.sh",
    "package.json",
    "package-lock.json",
    "serve.py",
    "diagnose.py",
    "src/detail.rs",
    "src/features.rs",
    "src/lib.rs",
    "src/playback.rs",
    "src/search.rs",
    "tools/package.py",
    "tools/replay.mjs",
    "tests/capture.mjs",
    "tests/confirmation.mjs",
    "tests/consensus.mjs",
    "tests/decoder.mjs",
    "tests/energy.mjs",
    "tests/fixtures.mjs",
    "tests/long.mjs",
    "tests/media.mjs",
    "tests/recovery.mjs",
    "tests/ring.mjs",
    "tests/run.mjs",
    "tests/show.mjs",
    "tests/test.mjs",
    "tests/test_server.py",
    "tests/test_release.py",
    "tests/transport.mjs",
    "tests/variable.mjs",
]


def load(name):
    path = ROOT / name
    if path.resolve(strict=True) != path or not path.is_relative_to(ROOT):
        raise ValueError(f"Unsafe archive entry {name}")
    return path.read_bytes()


def validate(files, version):
    if not re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+", version):
        raise ValueError("Expected a numeric release version")
    if f'version = "{version}"' not in files["Cargo.toml"].decode() or (
        f"export const version = '{version}'"
        not in files["web/diagnostics.js"].decode()
    ):
        raise ValueError("Package, Rust and UI versions must match")
    if files["LICENSE"] not in files["web/licenses.txt"]:
        raise ValueError("Include the project license with the web build")
    if not files["web/dubl.wasm"].startswith(b"\x00asm"):
        raise ValueError("Build the WebAssembly module first")
    sw = files["web/sw.js"].decode()
    build = re.search(r"^const build = (\d+)$", sw, re.MULTILINE)[1]
    paths = re.findall(r"^\s*'\./([^']*)',", sw, re.MULTILINE)
    if {p.split("?")[0] for p in paths} != (ASSETS - {"sw.js"}) | {""}:
        raise ValueError("Server and service worker asset lists disagree")
    for name, content in files.items():
        if name.startswith("web/") and name.endswith((".js", ".html")):
            for ref in re.findall(r"\./([\w.-]+\?v=\d+)", content.decode()):
                if ref not in paths or not ref.endswith("?v=" + build):
                    raise ValueError(f"Stale reference in {name}: {ref}")


def bundle(output, files):
    with ZipFile(output, "w") as archive:
        for name in sorted(files):
            info = ZipInfo(name)
            info.create_system = 3
            info.external_attr = (
                0o100755 if name.endswith("/build.sh") else 0o100644
            ) << 16
            archive.writestr(
                info, files[name], compress_type=ZIP_DEFLATED, compresslevel=9
            )
    return hashlib.sha256(output.read_bytes()).hexdigest() + "  " + output.name


def main():
    files = {name: load(name) for name in SOURCE}
    web = {name: load("web/" + name) for name in ASSETS}
    files.update({"web/" + name: data for name, data in web.items()})
    version = json.loads(files["package.json"])["version"]
    validate(files, version)
    dist = ROOT / "dist"
    dist.mkdir(exist_ok=True)
    stem = "dubl-" + version
    sums = [
        bundle(dist / (stem + ".zip"), {stem + "/" + k: v for k, v in files.items()}),
        bundle(dist / (stem + "-web.zip"), web),
    ]
    checksums = "\n".join(sums) + "\n"
    (dist / "SHA256SUMS").write_text(checksums)
    print(checksums, end="")


if __name__ == "__main__":
    main()
