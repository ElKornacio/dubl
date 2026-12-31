# Contributing to Dubl

Start with a reproducible symptom, the affected browser and the behavior you expected. For a change to matching, include a small synthetic example and timing measurements before and after the patch. Keep media, credentials, private URLs and diagnostic logs out of patches. See [conduct](CODE_OF_CONDUCT.md) and [private security reporting](SECURITY.md).

## Build and test

Use a POSIX shell, Node.js 22+, npm, Python 3.10+ and FFmpeg with ffprobe, MP3 and AAC encoding. Tests run without downloads, system voices, real films or microphones. The bundled player, tests and packager work without installing npm dependencies. The Python server uses the standard library. To rebuild the included WebAssembly binary use Rust stable with rustup (tested with 1.91.1).

```sh
rustup target add wasm32-unknown-unknown
rustup component add rustfmt clippy
npm ci --ignore-scripts
python3 -m venv .venv
. .venv/bin/activate
python3 -m pip install ruff==0.17.8
npm run lint
npm run build
npm test
npm run package
```

The first Rust check downloads locked crates. To test the bundled engine directly run only `npm test`. Install Git to exercise the first-import check. This check stages a disposable copy with decoy private files in a temporary Git index. The default tests generate short fixtures under `tests/tmp/`, exercise four containers, interruptions, changing playback rates, recovery, timing and the diagnostic API on a loopback port. After `npm test`, `npm run test:long` embeds a known section into a synthetic 9,000-second file and checks matching deep in the index. Allow at least 1 GB of free scratch space. This is not a battery test.

Use [local replay](docs/diagnostics.md) to compare the base and recovery trackers. For UI changes test a fresh profile and an offline reload. Verify that the selected media survives a session reset, that stopping releases the mic and that no diagnostic request is made before opt-in.

## Where to work

| Area | Files |
| --- | --- |
| Audio features, coarse search, local detail, decoding | `src/{features,search,detail,playback}.rs` |
| WASM interface and tracking | `src/lib.rs`, `web/engine.js`, `web/worker.js` |
| Capture, playback and correction | `web/{capture,decoder,output,transport}.js` |
| UI, offline media and updates | `web/{app,media,sw}.js`, `web/index.html`, `web/style.css` |
| Optional metrics and replay | `web/{diagnostics,archive}.js`, `serve.py`, `diagnose.py`, `tools/replay.mjs` |

`npm run lint` runs Oxlint, Prettier, Ruff, rustfmt and Clippy locally. Include tests for failure and recovery. Keep capture processing short and avoid network dependencies in the playback path.

## Release checklist

1. Review dependency changes, regenerate the WASM with `npm run build`, and check the licenses and source links in `web/licenses.txt` against `cargo tree --locked --target wasm32-unknown-unknown`.
2. Update the version in `Cargo.toml`, `Cargo.lock`, `package.json`, `package-lock.json`, `web/diagnostics.js`, both README archive examples and the changelog. Increment the numeric build in `web/sw.js` and every matching asset query in the web files. Test an upgrade with cached media. Change the index version only for incompatible index formats.
3. The Git ignore rules admit only recognized project paths. Check `git status --ignored` for new work and update `.gitignore` as needed. Update the static allowlist in `serve.py`, the service worker precache and the source list in `tools/package.py` when adding files. Run the commands above and inspect both ZIPs in `dist/` before distribution. Verify with `cd dist && shasum -a 256 -c SHA256SUMS`. Digests check integrity. They do not authenticate the distributor.
4. For a public repository, enable private vulnerability reporting and review repository permissions. Upload only the reviewed archives and checksums. Never publish a working tree containing local test data.

The project layout follows the [Open Source Guides](https://opensource.guide/starting-a-project/) and [GitHub community checklist](https://docs.github.com/en/communities/setting-up-your-project-for-healthy-contributions/about-community-profiles-for-public-repositories). Security checks draw on the [OpenSSF concise guide](https://best.openssf.org/Concise-Guide-for-Developing-More-Secure-Software).
