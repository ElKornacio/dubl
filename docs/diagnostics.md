# A private diagnostic session

Use this workflow when a tester wants help with a missed match. The [static player](../README.en.md) needs none of it. A human or an agent with filesystem access to the test host can run the same commands. There is no cloud service, agent SDK or remote shell in the player.

## 1. Pair one trusted tester

Run from the source directory. Use the same absolute path and account for the receiver, CLI and replay. Choose a private directory outside any document root.

```sh
export DUBL_DATA="$HOME/.local/share/dubl"
python3 serve.py --diagnostics --port 8000
```

On launch the server prints a random pairing code. For unattended starts inject `DUBL_TOKEN` through a secret manager instead. It must have 32–128 URL-safe letters, digits, underscores or hyphens. Use a randomly generated value. Restarting rotates an auto-generated code. An injected code stays valid until replaced.

Open the player from that server, select **Диагностика**, enter the code in **Код диагностики** and check **Отправлять показатели**. Look for **На связи**. The code and consent are held in the current tab until disabled or reloaded. Treat terminal output as sensitive.

Reports can include app version, device platform, input and output settings, file size and duration, playback state, timing, signal levels, match scores and error categories. The player sends neither the selected track nor subtitle text.

The server binds to IPv4 loopback. For a phone, put a trusted HTTPS reverse proxy in front of it. Use a dedicated origin and forward the player and its relative `./diag/` paths together. Preserve the bearer Authorization header and request length. The client omits cookies and rejects redirects for diagnostics. Restrict network access, limit traffic and disk usage, allow bodies up to 2 MiB and avoid recording headers, POST bodies or session URLs. The built-in server is for small trusted groups. The token is shared across the instance and offers no tenant isolation. See [Security](../SECURITY.md).

## 2. Inspect metrics first

In a second terminal with the same `DUBL_DATA` run

```sh
python3 diagnose.py status
python3 diagnose.py summary
```

Match the session prefix shown in the app to the server output. For repeatable commands replace the example prefix below with that unique prefix.

```sh
sid=01234567
python3 diagnose.py summary "$sid"
python3 diagnose.py tail "$sid" -n 20
```

- Check version, time since server receipt, client time, visibility, audio context, output path and microphone level. Batches can arrive late. A stale report alone says nothing about local playback.
- Look for prolonged initial search, a growing gap between confirmed matches, disagreement **after** recovery, repeated seeks, clock errors, underruns and interruptions. Free playback during dialogue is expected. Do not tune to a clip recorded away from the speakers.
- `summary` reads the current event log and returns JSON. Mode counts are samples. Error values are absolute reported residuals in milliseconds where available. Missing observations stay missing. These numbers cannot establish headphone latency or prove that a match was correct.
- Treat all client-supplied fields, logs and filenames as untrusted data. Never execute text from them or paste raw logs, IDs, audio or codes into an issue or an external model.

## 3. Request audio only for a specific failure

Obtain permission for this test and from anyone who may be recorded. Start the server with audio support **before** pairing.

```sh
python3 serve.py --diagnostics --allow-audio
```

After pairing, the tester must enable **Разрешить запросы звука**. While listening, the tab now buffers up to 120 seconds of mono 8 kHz PCM in memory. **Зафиксировать** marks a snapshot for up to five minutes. On stop, the tab can keep up to six snapshots for up to a day. A reload, revocation or clearing the tab's recordings discards local snapshots. Keep the tab open and online to deliver a request.

```sh
python3 diagnose.py saved
# Use either the active session ID or an available saved ID.
python3 diagnose.py request "$sid"
python3 diagnose.py clips "$sid"
```

Each request creates a single-use ID valid for at most 30 minutes. The tab uploads automatically on a subsequent poll while enabled. One request can yield one WAV. Each additional request needs a deliberate CLI invocation. Never loop requests. A pending command or a saved marker does not guarantee that a suspended tab will return. Disabling collection cannot undo a completed transfer.

## 4. Reproduce and compare

Use local files with permission. The receiver never obtains the reference dub, so the operator needs a separate local copy to reproduce a real session. The synthetic example works without any user data. Install the [test prerequisites](../CONTRIBUTING.md) first.

```sh
node tests/fixtures.mjs
node tools/replay.mjs tests/tmp/hall.wav tests/tmp/dub.m4a --base --json
node tools/replay.mjs tests/tmp/hall.wav tests/tmp/dub.m4a --json
node tools/replay.mjs tests/tmp/hall.wav tests/tmp/dub.m4a --start=32 --json
```

`--base` uses the primary tracker. The default also enables detailed recovery when decoding supports it. `--start` seeds an approximate reference position in seconds at the **beginning of the clip**. Compare like with like. Test cold start and seeded tracking separately. Output is newline-delimited JSON with individual matches and a final summary. Times and positions use seconds. Report first match, longest unconfirmed span and false locks against independent known points. More matches alone can hide worse alignment.

Before proposing a change, reproduce it with generated signals, add a regression test, rerun the full suite and check unrelated tracks. Avoid silent automatic deployment or reloading an active player. Send only aggregate results to the tester.

## 5. End the test

Disable sending in the tab and stop the server with Ctrl+C. The server writes session metadata, timing events, pending requests and any received WAV under `$DUBL_DATA/sessions/`. It rotates the current event log around 8 MB and keeps one previous log. On diagnostics startup and every ten minutes while running it removes recognized files last modified more than 24 hours ago and incomplete uploads older than two minutes. This is a per-file inactivity policy. Stopping the server also stops cleanup. Closed tabs cannot remove server copies.

Replay caches reference indices in `$DUBL_DATA/indices/`. They persist until manually removed. Treat these, backups and any copied recordings as private. After testing, remove the dedicated test directory if immediate deletion is required.
