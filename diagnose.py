"""Read local Dubl metrics and queue a single user-authorized clip request."""

import argparse
import json
import os
import re
import secrets
import threading
import time
import wave
from io import BytesIO
from pathlib import Path

DATA = (
    Path(os.environ.get("DUBL_DATA") or Path.home() / ".local/share/dubl")
    .expanduser()
    .resolve()
)
if DATA.is_relative_to(Path(__file__).resolve().parent / "web"):
    raise SystemExit("DUBL_DATA must be outside web/")
LOG = DATA / "sessions"
LOCK = threading.Lock()
ID = re.compile("[0-9a-f]{24}")


def write(path, value):
    tmp = path.with_name("." + secrets.token_hex(12))
    tmp.write_text(json.dumps(value, ensure_ascii=False))
    tmp.replace(path)


def read(path):
    try:
        return json.loads(path.read_text())
    except FileNotFoundError:
        return {}


def sweep():
    now = time.time()
    for session in LOG.iterdir():
        if (
            not ID.fullmatch(session.name)
            or session.is_symlink()
            or not session.is_dir()
        ):
            continue
        for p in session.iterdir():
            if p.is_symlink() or not p.is_file():
                continue
            if p.name not in {
                "request.json",
                "state.json",
                "events.jsonl",
                "previous.jsonl",
                "saved.json",
            } and not re.fullmatch(r"[0-9a-f]{24}\.(?:part|partial|wav)", p.name):
                continue
            if now - p.stat().st_mtime > (
                120 if p.suffix in {".part", ".partial"} else 86400
            ):
                p.unlink(missing_ok=True)
        try:
            session.rmdir()
        except OSError:
            pass


def acquire(sid, payload):
    if not ID.fullmatch(sid):
        raise ValueError()
    for key in ("active", "allow"):
        if type(payload.get(key)) is not bool:
            raise ValueError()
    if type(payload.get("at")) is not int:
        raise ValueError()
    root = LOG / sid
    root.mkdir(mode=0o700, parents=True, exist_ok=True)
    with LOCK:
        last = read(root / "state.json")
        now = time.time()
        if now - last.get("server", 0) < 0.3:
            raise ValueError()
        events = payload.pop("events", [])
        if not isinstance(events, list) or len(events) > 750:
            raise ValueError()
        for event in events:
            if (
                not isinstance(event, list)
                or len(event) != 4
                or not isinstance(event[2], str)
                or not isinstance(event[3], dict)
            ):
                raise ValueError()
        saved = payload.get("saved", [])
        if not isinstance(saved, list) or len(saved) > 6:
            raise ValueError()
        for item in saved:
            if not isinstance(item, dict) or not ID.fullmatch(item.get("id", "")):
                raise ValueError()
            if not 0 < item.get("seconds", 0) <= 120:
                raise ValueError()
            if not isinstance(item.get("at"), int) or not 0 < item["at"] < 10**14:
                raise ValueError()
        state = {**payload, "server": now}
        write(root / "state.json", state)
        if events:
            log = root / "events.jsonl"
            if log.exists() and log.stat().st_size > 8_000_000:
                log.replace(root / "previous.jsonl")
            with log.open("a") as f:
                for e in events:
                    f.write(
                        json.dumps(e, ensure_ascii=False, separators=(",", ":")) + "\n"
                    )
        for item in saved:
            previous = LOG / item["id"]
            previous.mkdir(mode=0o700, exist_ok=True)
            marker = previous / "saved.json"
            meta = read(marker)
            if not meta or now - meta["seen"] > 30:
                write(
                    marker, {"seconds": item["seconds"], "at": item["at"], "seen": now}
                )
            request = read(previous / "request.json")
            if request.get("until", 0) > now:
                return {"clip": request["id"], "archived": item["id"]}
        req = read(root / "request.json")
        if state.get("allow") and state.get("active") and req.get("until", 0) > now:
            return {"clip": req["id"]}
        return {}


def upload(sid, nonce, raw, part=None):
    if not ID.fullmatch(sid) or not ID.fullmatch(nonce):
        raise ValueError()
    root = LOG / sid
    with LOCK:
        req = read(root / "request.json")
        state = read(root / "state.json")
        available = state.get("allow") and state.get("active")
        if not available:
            available = time.time() - read(root / "saved.json").get("seen", 0) < 90
        if req.get("id") != nonce or req["until"] < time.time() or not available:
            raise ValueError()
        first = root / (nonce + ".part")
        if part == "0":
            if len(raw) != 960044 or raw[:4] != b"RIFF":
                raise ValueError()
            first.write_bytes(raw)
            return {"part": 0}
        if part == "1":
            if len(raw) > 960000 or not first.exists():
                raise ValueError()
            raw = first.read_bytes() + raw
            first.unlink()
        with wave.open(BytesIO(raw), "rb") as f:
            if (f.getframerate(), f.getnchannels(), f.getsampwidth()) != (
                8000,
                1,
                2,
            ) or not 1 <= f.getnframes() <= 960000:
                raise ValueError()
            pcm = f.readframes(f.getnframes())
            if len(pcm) != 2 * f.getnframes():
                raise ValueError()
        tmp = root / (nonce + ".partial")
        with wave.open(str(tmp), "wb") as f:
            f.setparams((1, 2, 8000, 0, "NONE", "NONE"))
            f.writeframes(pcm)
        tmp.replace(root / (nonce + ".wav"))
        (root / "request.json").unlink()
        return {"received": len(pcm) // 2}


def summary(lines, session):
    # Error is observed only on matches. Missing observations must not count as zero.
    from collections import Counter
    from math import isfinite

    modes = Counter()
    counts = Counter()
    errors = []
    ages = []
    for line in lines:
        try:
            _, _, kind, data = json.loads(line)
        except ValueError:
            continue
        counts[kind] += 1
        if kind != "sync":
            continue
        modes[str(data.get("mode"))] += 1
        for key, values in [("errorMs", errors), ("age", ages)]:
            value = data.get(key)
            if type(value) in (int, float) and abs(value) < 1e10 and isfinite(value):
                values.append(abs(value))
    errors.sort()
    return {
        "session": session,
        "modes": modes,
        "events": counts,
        "measurements": len(errors),
        "medianReportedErrorMs": errors[len(errors) // 2] if errors else None,
        "p90ReportedErrorMs": errors[int(0.9 * len(errors))] if errors else None,
        "maxReportedAgeSec": max(ages, default=None),
    }


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument(
        "action",
        nargs="?",
        default="status",
        choices=["status", "summary", "tail", "request", "clips", "saved"],
    )
    parser.add_argument("session", nargs="?", default="")
    parser.add_argument("-n", type=int, default=20)
    args = parser.parse_args()
    if args.session and not re.fullmatch("[a-f0-9]{1,24}", args.session):
        raise SystemExit("Invalid session")
    LOG.mkdir(parents=True, exist_ok=True)
    states = [
        (read(p), p.parent)
        for p in LOG.glob("*/state.json")
        if p.parent.name.startswith(args.session)
    ]
    states.sort(key=lambda r: r[0]["server"], reverse=True)
    if args.action == "status":
        for state, p in states[:12]:
            print(
                p.name,
                round(time.time() - state["server"]),
                "s ago",
                json.dumps(state, ensure_ascii=False),
            )
        return
    if args.action == "clips":
        for p in LOG.glob(args.session + "*/" + "*.wav"):
            print(p, p.stat().st_size)
        return
    archives = [
        (read(p), p.parent)
        for p in LOG.glob("*/saved.json")
        if p.parent.name.startswith(args.session)
    ]
    if args.action == "saved":
        for item, p in sorted(archives, key=lambda t: t[0]["at"], reverse=True):
            print(
                p.name,
                item["seconds"],
                "s",
                "stopped",
                round(time.time() - item["at"] / 1000),
                "s ago, last available",
                round(time.time() - item["seen"]),
                "s ago",
            )
        return
    if args.action == "request" and archives:
        if len({p for _, p in archives + states}) != 1 or not args.session:
            raise SystemExit("Specify one exact session")
        item, p = archives[0]
        until = min(time.time() + 1800, item["at"] / 1000 + 86400)
        if until <= time.time():
            raise SystemExit("Saved clip expired")
        if read(p / "request.json").get("until", 0) > time.time():
            raise SystemExit("Already pending")
        nonce = secrets.token_hex(12)
        write(p / "request.json", {"id": nonce, "until": until, "saved": True})
        print(
            "One request for saved clip, expires in up to 30 min:", p / (nonce + ".wav")
        )
        return
    if not states:
        raise SystemExit("No session")
    state, p = states[0]
    if args.action in ("tail", "summary"):
        if args.session and len(states) != 1:
            raise SystemExit("Ambiguous session")
        if not (p / "events.jsonl").exists():
            raise SystemExit("No events yet")
    if args.action == "summary":
        with (p / "events.jsonl").open() as f:
            print(json.dumps(summary(f, p.name)))
        return
    if args.action == "tail":
        from collections import deque

        with (p / "events.jsonl").open() as f:
            print("".join(deque(f, args.n)))
        return
    if not args.session or len(states) != 1:
        raise SystemExit("Specify one exact session")
    if (
        time.time() - state["server"] > 1800
        or not state.get("active")
        or not state.get("allow")
    ):
        raise SystemExit("Session is offline or remote capture was not enabled")
    if read(p / "request.json").get("until", 0) > time.time():
        raise SystemExit("Already pending")
    nonce = secrets.token_hex(12)
    write(p / "request.json", {"id": nonce, "until": time.time() + 1800})
    print("One request, expires in 30 min:", p / (nonce + ".wav"))


if __name__ == "__main__":
    os.umask(0o077)
    main()
