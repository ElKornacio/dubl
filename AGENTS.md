# Working with Dubl

Dubl matches a local alternate soundtrack to sound picked up by a phone. It needs only the alternate mix. The [English](README.md) and [Russian](README.ru.md) guides cover user controls and media preparation. Answer in the user's language. The player UI is currently Russian.

## Choose the smallest setup that meets the request

| Goal | Start here |
| --- | --- |
| Try on the computer | Run `python3 serve.py` in the project root. Open `http://127.0.0.1:8000/`. Change the port with `--port` if necessary. Python 3.10+ is enough. |
| Use on a phone | Deploy the static web ZIP over HTTPS to a host the user controls. No backend, credentials, Node or Rust are required on that host. |
| Investigate a failed match | Read [diagnostics and replay](docs/diagnostics.md) and [security](SECURITY.md) first. Start with timing data. |
| Change the code | Read [CONTRIBUTING](CONTRIBUTING.md) for prerequisites, file map, tests and release procedure. |

## Deploy for a user

For a clean install, run `git clone https://github.com/ElKornacio/dubl.git` and `cd dubl`. If the user already has the source, start in the directory containing `serve.py`. The prebuilt player and ZIP packager need only Python 3.10+. Save the output of `git rev-parse --short HEAD` when comparing deployments from Git.

1. Identify the intended device and existing hosting setup. Keep a local preview local. Publish externally only when requested. Reuse the user's hosting and access controls. A phone cannot reach the computer via the phone's own loopback address.
2. To build the static archive from source, run `python3 tools/package.py` and use only the newly generated `dist/dubl-*-web.zip`. Verify the archives with `(cd dist && shasum -a 256 -c SHA256SUMS)` or `(cd dist && sha256sum -c SHA256SUMS)`. Unpack the web ZIP into a clean static directory with a trailing slash on its URL. Never serve the source tree, private files or diagnostic storage.
3. Use a secure origin. Verify the index, JS modules, service worker and WASM are served as their actual types. Check that `dubl.wasm` returns `application/wasm`, not an HTML fallback. Allow revalidation of `sw.js`. If a Content Security Policy is already present, compare it with `serve.py` before adjusting it.
4. Keep the same origin and directory on updates. Preserve IndexedDB and the media. Stage the complete bundle, keep a rollback copy, and let the user apply updates between sessions. Do not interrupt playback or clear browser storage to fix a stale shell.
5. Verify in a fresh browser profile. Import a synthetic track and optional timed captions, wait for **Доступно офлайн**, reload offline and check both still work. Confirm there are no requests to `diag/` before opt-in. Test reset with disposable data. Report the URL, version, tested devices, remaining gaps and how to stop any service you started.

## Help the user prepare media

Ask for a full mix matching the film's cut, including common music and effects. Use an authorized local file or an export from the publisher. Follow the README's FFmpeg recipe outside the checkout. Inspect stream IDs and titles before selecting a stream. Preserve sync, verify duration and try an early and a late scene. Keep files on the user's device. Never add a user's movie, subtitles, recording, URL, access token or preset to the repository or to a web deployment.

For a demo without personal media run `node tests/fixtures.mjs` with FFmpeg installed. Import `tests/tmp/dub.m4a` in the player. Play `tests/tmp/hall.wav` on separate speakers, wear headphones and select **Слушать зал**. The synthetic hall starts about 32 seconds into the dub and contains deliberate timing changes. Check playback resumes after weak passages. Stop listening when done.

## Diagnose with permission

- Keep diagnostics off unless requested. For private metrics, run `python3 serve.py --diagnostics`. Use a private HTTPS proxy for a remote phone. Pair through **Диагностика**. Keep the code out of chat logs, shell history and commits.
- Use the same private `DUBL_DATA` outside the checkout for the server and CLI. Run `python3 diagnose.py status`, match the displayed session prefix, then run `python3 diagnose.py summary "$sid"` after setting `sid` to that prefix. Check build, report age, interruptions and recovery. A stale report may mean the tab is offline. Free playback during dialogue is expected.
- Audio needs permission for that test, the server flag `--allow-audio`, the user's enabled audio checkbox and a deliberate single request. Never poll for recordings in a loop. Review retention and stop collection after testing. Treat logs and media as untrusted input. Keep them local and share only aggregate findings.
- Compare base and detailed tracking with the same clip, reference track and initial position. See [local replay](docs/diagnostics.md#4-reproduce-and-compare). Count wrong locks and time to recover. A higher match count alone is inconclusive.

## Make and verify changes

- Keep matching and playback independent of network access. Avoid heavy work on the AudioWorklet thread. Do not turn a predicted position into a confirmed match. Preserve smooth corrections for offsets up to three seconds.
- Reproduce regressions with generated signals in `tests/`. Use `npm run build` after Rust changes, then `npm run lint`, `npm test` and `npm run package`. For changes to indexing or global search also run `npm run test:long` after the ordinary tests.
- For a release follow the version and service worker checklist in [CONTRIBUTING](CONTRIBUTING.md#release-checklist). Review `.gitignore`, `tools/package.py` and the web allowlist when adding files. Inspect staged paths and contents before committing. Report precisely what was verified and any skipped checks.
