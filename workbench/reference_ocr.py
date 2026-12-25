"""Optional, local text positioning on immutable reference frame sequences."""
import hashlib
import json
import math
import os
from pathlib import Path
import shutil
import subprocess
import sys
import unicodedata


_SCRIPT = Path(__file__).with_suffix(".swift")
_BATCH = 24


def _vision(paths):
    """Bound peak memory and execution time. A null result is a failed frame."""
    if sys.platform != "darwin" or not _SCRIPT.is_file() or not shutil.which("swift"):
        return None
    try:
        # /usr/bin/swift can be an installer stub on machines without the CLT.
        subprocess.run(["xcode-select", "-p"], capture_output=True, check=True, timeout=5)
        proc = subprocess.run(["nice", "-n", "10", "swift", str(_SCRIPT), *map(str, paths)],
                              env={**os.environ, "VECLIB_MAXIMUM_THREADS": "1", "OMP_NUM_THREADS": "1"},
                              capture_output=True, check=True, timeout=45 + 5 * len(paths))
        rows = json.loads(proc.stdout)
        return rows if isinstance(rows, list) and len(rows) == len(paths) else None
    except (OSError, subprocess.SubprocessError, ValueError):
        return None


def _verified(folder, frame):
    name = frame.get("filename")
    if (not isinstance(name, str) or not name.endswith(".jpg") or Path(name).name != name
            or "\0" in name or folder.is_symlink()):
        return None
    path = folder / name
    try:
        if path.is_symlink() or not path.is_file() or not 0 < path.stat().st_size <= 2 * 1024**2:
            return None
        if hashlib.sha256(path.read_bytes()).hexdigest() == frame.get("sha256"):
            return path
    except OSError:
        return None


def _sample(time, observation):
    if not isinstance(observation, dict):
        return None
    text, box, confidence = (observation.get(k) for k in ("text", "rect", "confidence"))
    if (not isinstance(text, str) or not text.strip() or "\0" in text
            or not isinstance(box, list) or len(box) != 4
            or not all(type(v) in (int, float) and math.isfinite(v) for v in [*box, confidence])
            or not 0 <= confidence <= 1):
        return None
    x, y, w, h = box
    left, top = round(max(0, x), 5), round(max(0, y), 5)
    right, bottom = round(min(1, x+w), 5), round(min(1, y+h), 5)
    if left >= right or top >= bottom:
        return None
    return {"time": time, "text": text.strip(), "confidence": round(confidence, 3),
            "rect": [left, top, round(right-left, 5), round(bottom-top, 5)]}


def _distance(a, b):
    # A line can grow in either direction. Compare its left, centre and right
    # anchors, while keeping adjacent lines distinct even in dense interfaces.
    x, y, w, h = a
    u, v, r, s = b
    dy = abs(y+h/2-v-s/2)
    dx = min(abs(x+w*f-u-r*f) for f in (0, .5, 1))
    if (dy <= min(h, s) * .55 and dx <= min(.04, min(w, r) * .5)
            and min(h, s) >= .5 * max(h, s)):
        return dy + dx + .1 * abs(w-r)
    return math.inf


def _regions(observations):
    tracks = []
    for time, lines in observations:
        samples = [item for line in lines if (item := _sample(time, line))]
        pairs = sorted((distance, i, j) for i, track in enumerate(tracks) for j, sample in enumerate(samples)
                       if (distance := _distance(track[-1]["rect"], sample["rect"])) < math.inf)
        matched, used = set(), set()
        for _, i, j in pairs:
            if i not in matched and j not in used:
                tracks[i].append(samples[j])
                matched.add(i)
                used.add(j)
        tracks.extend([sample] for j, sample in enumerate(samples) if j not in used)
    result = []
    for samples in tracks:
        texts = {"".join(unicodedata.normalize("NFKC", s["text"]).split()) for s in samples}
        change = "single" if len(samples) == 1 else "stable" if len(texts) == 1 else "changed"
        best = max(samples, key=lambda s: s["confidence"])
        result.append({**best, "estimated": True, "change": change, "samples": samples})
    return sorted(result, key=lambda region: (region["rect"][1], region["rect"][0]))


def annotate_text(folder, evidence, progress_cb=None):
    """Estimate text positions, never classify a region as a subtitle or fact."""
    folder = Path(folder)
    segments = evidence["segments"]
    sequence = []
    for i, row in enumerate(segments):
        frames = sorted((f for f in row["frames"] if type(f.get("time")) in (int, float)
                         and math.isfinite(f["time"]) and f["time"] >= 0), key=lambda f: f["time"])
        if frames:
            for index in sorted({0, len(frames)//2, len(frames)-1}):
                sequence.append((i, frames[index]))
    stats = {"source": "apple-vision", "estimated": True, "requested": len(sequence),
             "frames": 0, "regions": 0, "status": "unavailable"}
    observations = [[] for _ in segments]
    for start in range(0, len(sequence), _BATCH):
        if progress_cb:
            end = min(start + _BATCH, len(sequence))
            current = f"{start + 1} 至 {end}" if end > start + 1 else str(end)
            progress_cb(52 + round(3 * start / len(sequence)),
                        f"共抽取了 {len(sequence)} 张画面，正在检查第 {current} 张里的文字位置。")
        batch = [(i, frame["time"], path) for i, frame in sequence[start:start+_BATCH]
                 if (path := _verified(folder, frame))]
        if not batch:
            continue
        results = _vision([path for _, _, path in batch])
        if results is None:
            break
        for (i, time, _), lines in zip(batch, results):
            if isinstance(lines, list):
                observations[i].append((time, lines))
                stats["frames"] += 1
    for row, items in zip(segments, observations):
        row["textRegions"] = _regions(items)
        stats["regions"] += len(row["textRegions"])
    if stats["frames"]:
        stats["status"] = "ready" if stats["frames"] == stats["requested"] else "partial"
    evidence["ocr"] = stats
    return evidence
