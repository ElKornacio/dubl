# Dubl

[Русский](README.ru.md) · [For agents](AGENTS.md) · [Diagnostics & replay](docs/diagnostics.md) · [Build & contribute](CONTRIBUTING.md) · [Security](SECURITY.md)

<img src="docs/player.jpg" width="225" align="right" alt="Dubl in sync with a film, with a +40 ms headphone adjustment below the Stop button">

**Watch on the big screen. Listen in your language.** Load a dub, put on headphones and tap **Слушать зал** (Listen to the room). Dubl recognizes a door slam, rainfall or music shared by both mixes, even when the dialogue is completely different. Join halfway through a film with just your alternate track.

- **Sync within tens of milliseconds.** In a [cinema field test](#how-we-measured-accuracy) on an iPhone, the median gap between playback and Dubl’s estimated film position was **20 ms** when a match was available. In a synthetic replay, 198 of 208 position estimates were within 40 ms of the known film position.
- **Designed to save battery.** Once locked, Dubl checks just a few seconds around the predicted position. It brings back the expensive searches when a match becomes uncertain.
- **Works in airplane mode.** Matching runs on your phone. Once the track and captions are ready offline, you can disconnect.

[Using the player](#using-the-player) · [Bluetooth timing](#headphone-delay) · [Getting a track](#where-to-get-a-track) · [Setup](#run-in-a-minute)

<br clear="right">

## How sync works

Dubl starts by searching the whole track. Once it knows the scene, it switches to fast local checks. AudioWorklet supplies short microphone blocks to a [Rust and WebAssembly engine](src/) running on the device.

- **Position prediction** uses the last confirmed match and the film's playback rate to predict where to look next.
- **Fast local tracking** checks the latest 1.12 seconds of sound every 200 ms within ±5 seconds of that prediction.
- **Longer local checks** compare 3.2 seconds of sound to distinguish a weak match from chance.
- **Adaptive search** tries seven speeds from 0.91× to 1.09× and expands the search radius up to ±12 seconds.
- **Fine spectral matching** decodes a small section again and checks five seconds of spectral detail within ±8 seconds.
- **Global fingerprint search** uses pairs of spectral peaks to shortlist scenes across the film, then verifies the best candidates.
- **Weak-match consensus** can connect isolated sounds up to 65 seconds apart when starting during dialogue.
- **Fallback scan** compares 64-bit signatures of changes in sound across the whole track at seven speeds.

During silence or long dialogue, **Свободный ход** (Free playback) keeps the track playing at 1×. Once shared sounds return, the [player](web/transport.js) gently adjusts playback speed. A hard seek requires a confirmed discrepancy greater than three seconds.

## Using the player

The controls are in Russian. The labels below match the screen.

1. **Prepare your phone.** Open the [HTTPS deployment](#deploy-to-a-phone). For offline use, add the site to your home screen and open it from there before selecting files.
2. **Tap Добавить дорожку** (Add track) and choose an M4A, MP3, WAV or FLAC file supported by your browser. Use a full mix with music and effects from the same cut of the film. Wait for indexing.
3. **Tap Субтитры** (Subtitles) to add an optional SRT or WebVTT file timed to the dub. Wait for **Доступно офлайн** (Available offline) and test a reload in airplane mode. Keep a backup in case your browser evicts its data.
4. **Connect headphones**, check the volume, tap **Слушать зал** and allow microphone access. Dubl starts playback automatically when **Синхронно** (In sync) appears. You can start listening at any point in the film.
5. **Tap the moon** to dim the screen and keep captions visible. Tap the screen to bring the controls back. Keep the tab visible and the phone unlocked so the OS can keep the microphone active.

**▶** plays the track manually, useful for checking volume. **Остановить** (Stop), pause and seeking turn off the microphone. Tap **Слушать зал** again to resume automatic sync.

### Headphone delay

Look for **−10 · 0 мс · +10** below the main button. The middle number is your fixed timing adjustment in milliseconds. Bluetooth headphones can introduce a small delay even when the scene is correctly identified. Dubl uses the browser's output latency estimate when available. You can adjust any remaining difference while listening.

| What you hear | What to tap |
| --- | --- |
| A door slams in the room first, then in your headphones | **+10** plays the track 10 ms earlier |
| You hear the slam in your headphones first | **−10** plays the track 10 ms later |
| You want to clear the adjustment | Tap the middle number to return to **0 мс** |

If the sound is consistently about 40 ms late, tap **+10 four times**. The display will read **+40 мс**, as in the screenshot. Captions move with the audio. Check several sharp sounds shared by both mixes. If the delay changes from scene to scene, let Dubl find the next match before adjusting.

Use media you have permission to use and respect venue rules.

## Run in a minute

You need Git and Python 3.10+ on the computer. Run these commands from a folder where you want to keep Dubl.

```sh
git clone https://github.com/ElKornacio/dubl.git
cd dubl
python3 serve.py
```

Without Git, [download the source ZIP](https://github.com/ElKornacio/dubl/archive/refs/heads/main.zip), extract it and run only the last command from the folder containing `serve.py`. The WebAssembly engine is included. Python alone can serve the player.

Open [127.0.0.1:8000](http://127.0.0.1:8000/) on **the same computer**. Keep the terminal open. Press Ctrl+C to stop. If the port is busy, use `python3 serve.py --port 8080` and open [127.0.0.1:8080](http://127.0.0.1:8080/).

## Deploy to a phone

Use a trusted HTTPS host. The loopback URL above only works on the computer running the server. Copy **only the contents of `web/`** to the host, or create a static ZIP from the project root with Python 3.10+.

```sh
python3 tools/package.py
```

Extract **`dist/dubl-0.1.0-web.zip`** into a clean directory on the host. Only the archive ending in `-web.zip` is intended for hosting. Open the directory URL with a trailing slash on your phone. Check that `index.html` is at that URL, `.wasm` is served as `application/wasm`, and the browser can revalidate `sw.js`. No Python process is needed on the static host.

To preview the static files on the computer, stop the previous server and run

```sh
python3 -m http.server 8000 --bind 127.0.0.1 --directory web
```

## Where to get a track

- Start with a separate dub supplied by a filmmaker, distributor or localization studio, a mix you made yourself, or a multilingual video file you have permission to export from. If the publisher offers downloads, look for **full mix** and the same cut, opening logos and frame rate as the screening. A music-only soundtrack album or isolated dialogue is a poor match.
- If you already have a supported audio file, import it directly. If you only have streaming access, ask the provider for a downloadable version. Dubl accepts local files. Keep private media outside the project and the web host.
- To extract from a local video, install [FFmpeg](https://ffmpeg.org/download.html). Open a terminal in the media folder. Replace `movie.mkv` with your filename and [list the streams](https://ffmpeg.org/ffprobe.html).

```sh
ffprobe -v error -show_entries stream=index,codec_type,codec_name:stream_tags=language,title -of compact "movie.mkv"
```

Suppose the desired audio is `index=2` and the matching text subtitles are `index=4`. Use your actual [stream indices](https://ffmpeg.org/ffmpeg.html#Stream-selection). Run the second command only if you want captions. The commands leave existing files untouched.

```sh
ffmpeg -n -i "movie.mkv" -map 0:2 -c:a aac -ac 2 -b:a 192k "dub.m4a"
ffmpeg -n -i "movie.mkv" -map 0:4 -c:s srt "captions.srt"
```

For stereo AAC you can replace `-c:a aac -ac 2 -b:a 192k` with `-c:a copy` to avoid re-encoding. Image subtitles such as PGS require OCR or separate SRT/VTT captions. Transfer the results privately to the phone, for example via AirDrop to Files, and check a scene near each end for timing.

**No movie handy?** With Node.js and FFmpeg run `node tests/fixtures.mjs`. Import `tests/tmp/dub.m4a` and play `tests/tmp/hall.wav` on another device. The generated test starts around 00:32 in the dub.

## How we measured accuracy

**Cinema field test.** During one screening, we logged 2,013 distinct timing measurements on an iPhone running successive development builds. The absolute gap between the player and its estimated target had a median of **20 ms** and a 90th percentile of 308 ms. The app could report this gap only when it recognized the scene. We didn’t measure when sound reached the headphones.

**Replay of cinema recordings.** We also ran the current engine on six clips from that screening, starting each at its first confirmed match. Across 423 checkpoints, including free playback, the median absolute error was **33 ms** and the 90th percentile was 359 ms. We estimated reference positions from the recordings. We had no independent projector timestamps.

**Synthetic replay.** Our [58-second test](tests/fixtures.mjs) combines different speech-like signals with shared background sounds, echo, noise and three deliberate timing jumps. The [tracker](web/engine.js) found its first match after **2.9 seconds**. Of 208 position estimates, 198 were within **40 ms** of the known position. Immediately after jumps, the error briefly reached 4.2 seconds.

This measures the tracker's position estimates. Periods without a match are excluded, with the longest gap lasting 11.6 seconds. Headphone latency and battery consumption were outside the scope of this test.

<details>
<summary>Reproduce with Node.js 22+, FFmpeg, ffprobe and Python 3.10+</summary>

Run from the project root. Results can vary slightly by codec version.

```sh
node tests/fixtures.mjs
node tools/replay.mjs tests/tmp/hall.wav tests/tmp/dub.m4a --json > tests/tmp/replay.jsonl
python3 - <<'PY'
import json
from pathlib import Path

rows = map(json.loads, Path("tests/tmp/replay.jsonl").read_text().splitlines())
errors = []
for row in rows:
    if row["type"] == "match":
        t = row["t"]
        offset = 32 if t < 10 else 33.4 if t < 34 else 29.2 if t < 46 else 31.2
        errors.append(1000 * abs(row["position"] - (t + offset)))
print(sum(e <= 40 for e in errors), "/", len(errors), "within 40 ms")
print("Max error (ms)", round(max(errors)))
PY
```

</details>

## Data and diagnostics

The app caches its shell in a service worker. IndexedDB holds the latest imported track, captions and index. A short-lived position and trim hint can survive a reload in the same tab. **Диагностика → Сбросить данные сеанса** clears session state and keeps the media. **Убрать** removes the saved selection.

The default server only serves the player. For a private test, start `python3 serve.py --diagnostics` and pair the tab explicitly. An operator or coding agent can inspect timing metrics locally with `python3 diagnose.py summary`. Microphone uploads require a separate server flag, user opt-in and an individual request. Read the [operator guide](docs/diagnostics.md) before enabling collection.

## Development

Run `npm test` for synthetic cross-language scenarios and HTTP integration tests. See [CONTRIBUTING](CONTRIBUTING.md) for prerequisites, rebuilding the engine, packaging, and release checks. See the [changelog](CHANGELOG.md) and [code of conduct](CODE_OF_CONDUCT.md).

Dubl is released under the [MIT license](LICENSE). Dependencies retain [their licenses and source links](web/licenses.txt).
