# Dubl

[Русский](README.ru.md) · [For agents](AGENTS.md) · [Diagnostics & replay](docs/diagnostics.md) · [Build & contribute](CONTRIBUTING.md) · [Security](SECURITY.md)

<img src="docs/player.jpg" width="225" align="right" alt="Dubl on a phone with audio and subtitle pickers">

**Listen to a different language track in sync with a film playing nearby.** Dubl uses the phone microphone to find sounds shared by the room and your track. Plug in headphones and it follows the film. Optional subtitles follow the same clock.

The player runs locally in a browser. No account, original-language file, hosted matching service or API key is required. You provide the media. The interface is in Russian. Matching works across languages when both mixes share sounds.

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

<br clear="right">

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

## Try a screening

1. On a phone use **HTTPS**. Loopback on a laptop works for development. Opening an HTML file or using a plain HTTP LAN address will not give the phone the required browser features.
2. Choose **Добавить дорожку** and load an M4A, MP3, WAV or FLAC file supported by your browser. Add an optional SRT or WebVTT file timed to that track. Wait for indexing. No film or dub is bundled.
3. For offline use, install to the home screen first, import there, wait for **Доступно офлайн** and test a reload in airplane mode. Keep a separate copy of the media. Browsers can evict site storage.
4. Start the film on another device. Connect headphones, select **Слушать зал** and allow microphone access. Keep the tab visible and the screen unlocked. The moon dims the display. Mobile operating systems can suspend background capture.
5. If the headphones sound late, tap **+10** to play 10 ms earlier. **−10** plays later. Tap the value to reset. Pause or seek to stop listening. ▶ plays manually.

Use media you have permission to use and respect venue rules. A voice-only dub, long silent sections, different cuts and unrelated background sounds can prevent a reliable match. If timing drifts, wait for shared effects or restart listening at a recognizable scene.

## How it works

- A worker uses Rust and [Symphonia](https://github.com/pdeljanov/Symphonia) in WebAssembly to decode your track and build a searchable acoustic index. AudioWorklet supplies short microphone blocks.
- The tracker searches the whole index, checks competing matches and follows nearby positions and rates. During weak dialogue it coasts. A second pass can decode a small region of the track and check finer spectral detail against repeated observations.
- Playback steers speed for small corrections. A hard timing correction needs a consistent discrepancy greater than three seconds. Captions use the adjusted playback position.

See [the tracker](web/engine.js), [signal processing](src/), [playback policy](web/transport.js) and [test scenarios](tests/).

## Data and diagnostics

The app caches its shell in a service worker. IndexedDB holds the latest imported track, captions and index. A short-lived position and trim hint can survive a reload in the same tab. **Диагностика → Сбросить данные сеанса** clears session state and keeps the media. **Убрать** removes the saved selection.

The default server only serves the player. For a private test, start `python3 serve.py --diagnostics` and pair the tab explicitly. An operator or coding agent can inspect timing metrics locally with `python3 diagnose.py summary`. Microphone uploads require a separate server flag, user opt-in and an individual request. Read the [operator guide](docs/diagnostics.md) before enabling collection.

## Development

Run `npm test` for synthetic cross-language scenarios and HTTP integration tests. See [CONTRIBUTING](CONTRIBUTING.md) for prerequisites, rebuilding the engine, packaging, and release checks. See the [changelog](CHANGELOG.md) and [code of conduct](CODE_OF_CONDUCT.md).

Dubl is released under the [MIT license](LICENSE). Dependencies retain [their licenses and source links](web/licenses.txt).
