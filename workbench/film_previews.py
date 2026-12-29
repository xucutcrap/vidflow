"""Read-only previews of validated boards. No model calls or edits to project.json."""

import hashlib
import json
import logging
import re
import tempfile
from copy import deepcopy
from pathlib import Path

from . import film_fframes, film_speech, skill_engine as engine
from .skill_library import LOCK, check, digest, read, save


def timeline_duration(p):
    if "timelineDuration" in p:
        return p["timelineDuration"]
    if p.get("voiceDuration"):
        return p["voiceDuration"] / p["speed"]
    if p.get("trial"):
        return p["seconds"]
    return sum(line["duration"] for line in p.get("script", []))


def preview_path(folder, p, shot):
    inputs = [engine.AUDIO_VERSION, p["spec"], p["speed"], p["tracks"],
              timeline_duration(p), p.get("timedVoice"),
              {k: v for k, v in shot.items() if k != "id"}]
    if p.get("voiceConfig"):
        inputs.append([p["voiceConfig"], p.get("speechTiming")])
    if p.get("pronunciations"):
        captions = [text for _, text in engine.caption_cues(shot, p["spec"]["fps"])]
        spoken = [film_speech.spoken(p, text) for text in captions]
        if spoken != captions:
            inputs.append(spoken)
    if film_fframes.selected(p["spec"]):
        inputs.append(film_fframes.version())
    if shot.get("program"):
        inputs.append(engine.skill_canvas.version(shot))
    key = hashlib.sha256(json.dumps(inputs, sort_keys=True).encode()).hexdigest()[:24]
    return folder / "clips" / f"preview-{key}.mp4"


def mux(video, mix, dest, start, duration):
    # Seek only the audio input. Copy H.264 and AAC packets without another
    # lossy encode. MP4 edit lists retain the exact audible start time.
    engine.run([*engine.FF, "-i", video, "-ss", str(start), "-t", str(duration), "-i", mix,
                "-map", "0:v", "-map", "1:a", "-c", "copy", "-movflags", "+faststart", dest])
    audio = next((s for s in engine.streams(dest) if s["codec_type"] == "audio"), None)
    check(audio and audio["sample_rate"] == "48000" and audio["channels"] == 2
          and abs(float(audio["duration"]) - duration) < .04, "分镜混音规格或时长异常")


def mixed_clips(folder, shots, videos, mix):
    """Use the continuous master for completed shots, retaining silent render caches."""
    key = digest(mix)
    start = 0
    result = {}
    with tempfile.TemporaryDirectory(dir=folder) as temp:
        for shot, video in zip(shots, videos, strict=True):
            length = shot["duration"]
            inputs = [key, video.name, start, length, engine.AUDIO_VERSION]
            code = hashlib.sha256(json.dumps(inputs).encode()).hexdigest()[:24]
            output = folder / "clips" / f"mixed-{code}.mp4"
            if not output.exists():
                dest = Path(temp) / "clip.mp4"
                mux(video, mix, dest, start, length)
                dest.replace(output)
            result[shot["id"]] = output.name
            start += length
    return result


def render(folder, p, shot):
    """Make a small mixed clip without reserving the final render cache."""
    tracks, spec = p["tracks"], p["spec"]
    output = preview_path(folder, p, shot)
    if output.is_file():
        return output.name
    output.parent.mkdir(exist_ok=True)
    board = deepcopy(shot)
    fps = min(24, spec["fps"])
    small = dict(spec, fps=fps, width=spec["width"] // 2, height=spec["height"] // 2)
    # Layer movement is specified in output pixels. Camera coordinates are in design units.
    for o in board["objects"]:
        for key in ("dx", "dy", "travel", "rise"):
            if key in o:
                o[key] /= 2
        for key in o.get("poses", []):
            key[1] = float(key[1]) / 2
            key[2] = float(key[2]) / 2
    for cut in board["cinema"]:
        cut["frame"] = round(cut["frame"] * fps / spec["fps"])
    with tempfile.TemporaryDirectory(dir=folder) as temp:
        tmp = Path(temp)
        (tmp / "assets").symlink_to(folder.resolve() / "assets", target_is_directory=True)
        if shot.get("program"):
            for name in ("manifest.json", "skill-snapshot", "programs"):
                (tmp / name).symlink_to(folder.resolve() / name)
            src = None
        elif film_fframes.selected(spec) and not film_fframes.native_art(shot):
            src = None
        else:
            src = engine.compile_engine(folder, cinema=True)
        silent, _ = engine.render_shot(tmp, small, board, src)
        # Only read existing speech. A missing clip must never trigger a paid request.
        def cached_voice(text):
            path = film_speech.clip(folder, p, text)
            return path, engine.speech_duration(path) / p["speed"]

        audio = dict(music=False, fx=False, musicDb=0, fxDb=0, voiceDb=0)
        audio.update(tracks)
        audio["voice"] = bool(tracks["voice"] and (tracks.get("voiceFile") or p.get("voiceConfig")))
        if any(audio[k] for k in ("voice", "music", "fx")):
            speed = p["speed"]
            start = shot.get("offset", 0) / (speed if p.get("timedVoice") else 1)
            length = timeline_duration(p)
            fps = spec["fps"]
            job = dict(p, tracks=audio, shots=[shot], timedVoice=tracks.get("voiceFile"),
                       timelineDuration=round(length * fps) / fps,
                       python=folder.parents[1] / "skill-env/bin/python")
            engine.soundtrack(folder, tmp, job, cached_voice if p.get("voiceConfig") else None,
                              preview_start=round(start * fps) / fps)
            dest = tmp / "preview.mp4"
            mux(silent, tmp / "mix.m4a", dest, 0, shot["duration"])
            dest.replace(output)
        else:
            silent.replace(output)
    return output.name


def reel(folder, p, shots, rows, *, partial=False):
    """Copy the pictures and supply one unbroken audio track, without AAC priming between cuts."""
    count = len(shots)
    check(1 < count <= len(rows) and all(row.get("file") for row in rows[:count]), "缺少连续分镜")
    files = [row["file"] for row in rows[:count]]
    check(all(re.fullmatch(r"preview-[0-9a-f]{24}\.mp4", name) for name in files), "分镜文件名无效")
    key = hashlib.sha256(json.dumps([files, partial]).encode()).hexdigest()[:24]
    target = folder / "clips" / f"reel-{key}.mp4"
    if not target.is_file():
        with tempfile.TemporaryDirectory(dir=folder) as temp:
            tmp = Path(temp)
            job = dict(p, shots=shots, python=folder.parents[1] / "skill-env/bin/python",
                       timelineDuration=timeline_duration(p))

            def voice(text):
                path = film_speech.clip(folder, p, text)
                return path, engine.speech_duration(path) / p["speed"]

            if partial:
                # Keep the renderer free for the next board. Decode each existing
                # mix separately so MP4 edit lists discard its encoder delay.
                inputs, filters = [], []
                for i, (file, shot) in enumerate(zip(files, shots, strict=True)):
                    inputs += ["-i", folder / "clips" / file]
                    samples = round(shot["duration"] * 48000)
                    filters.append(f"[{i}:a]apad,atrim=end_sample={samples},asetpts=N/SR/TB[a{i}]")
                filters.append("".join(f"[a{i}]" for i in range(count)) + f"concat=n={count}:v=0:a=1[out]")
                engine.run([*engine.FF, *inputs, "-filter_complex", ";".join(filters), "-map", "[out]",
                            "-c:a", "aac", "-b:a", "256k", "mix.m4a"], tmp)
            else:
                # At review time normalize once, with continuous background and
                # effects across all boards, just like the final master.
                engine.soundtrack(folder, tmp, job, voice, preview_start=0)
            # The 24 fps pictures can round either way relative to the 60 fps
            # master. Anchor every next cut to its original frame clock.
            (tmp / "video.list").write_text("".join(
                f"file '../clips/{name}'\nduration {shot['duration']:.9f}\n"
                for name, shot in zip(files, shots, strict=True)))
            engine.run([*engine.FF, "-f", "concat", "-safe", "0", "-i", "video.list", "-i", "mix.m4a",
                        "-map", "0:v:0", "-map", "1:a:0", "-c", "copy", "-movflags", "+faststart", "reel.mp4"], tmp)
            output = tmp / "reel.mp4"
            expected = sum(shot["duration"] for shot in shots)
            video, audio = engine.streams(output)[:2]
            check(all(abs(float(stream["duration"]) - expected) < .05 for stream in (video, audio)),
                  "连续预览音画时长不符")
            output.replace(target)
    return dict(file=target.name, count=count)


def manifest(folder, generation):
    return folder / "clips" / f"boards-{generation}.json"


def revision_manifest(folder, p):
    return folder / "clips" / f"boards-{p['previewGeneration']}-r{p['revision']}.json"


def gallery(folder, p):
    # Pausing advances the generation to stop further model calls. Finished clips
    # still belong to the drawing pass that produced them.
    generation = p.get("previewGeneration")
    if generation is None and p.get("boardProgress", {}).get("done"):
        generation = p["generation"] - int(p["status"] in ("paused", "stopped"))
    if generation is None:
        return {}
    try:
        path = manifest(folder, generation)
        if p["revision"] > 1 and p.get("previewGeneration") is not None:
            revised = revision_manifest(folder, p)
            if revised.is_file():
                path = revised
        data = read(path)
    except (OSError, ValueError):
        return {}
    if data.get("generation") != generation:
        return {}
    if p.get("shots"):
        # Once revision 1 exists, the editor must only use revision data.
        for row in data["boards"]:
            row.pop("shot", None)
    if data.get("revision", 1) == max(1, p["revision"]):
        return data
    # Editing or reordering a single board must not discard every other
    # preview. The render key covers the picture, timing and sound settings.
    if not p.get("shots") or not p.get("voiceConfig"):
        return {}
    original = data["boards"]
    by_file = {row["file"]: row for row in original if row.get("file")}
    rows = []
    for shot in p["shots"]:
        match = by_file.get(preview_path(folder, p, shot).name)
        rows.append(dict(match, id=shot["id"]) if match else {})
    if not any(rows):
        return {}
    if [r.get("file") for r in rows] != [r.get("file") for r in original]:
        data.pop("reel", None)
    return dict(data, boards=rows)


def refresh_revision(folder, p):
    """Rebuild only missing pictures and the continuous mix, using local assets."""
    try:
        shots = p["shots"]
        data = gallery(folder, p)
        if data.get("reel") and data["reel"]["count"] == len(shots):
            return
        path = revision_manifest(folder, p)
        rows = data.get("boards") or [{} for _ in shots]
        result = dict(generation=p["previewGeneration"], revision=p["revision"], boards=rows)
        for i, shot in enumerate(shots):
            if not rows[i].get("file"):
                rows[i] = dict(id=shot["id"], title=shot.get("title", ""), duration=shot["duration"], file="")
        save(path, result)
        for row, shot in zip(rows, shots, strict=True):
            if row.get("file"):
                continue
            if read(folder / "project.json")["revision"] != p["revision"]:
                return
            try:
                if not shot.get("program"):
                    row["poster"] = render_poster(folder, p, shot)
                    save(path, result)
                row["file"] = render(folder, p, shot)
            except Exception:
                logging.exception("Could not refresh preview %s/%s", folder.name, shot["id"])
                row["error"] = "修改后的分镜暂时无法预览"
            save(path, result)
        if len(shots) > 1 and all(row.get("file") for row in rows):
            result["reel"] = reel(folder, p, shots, rows)
            save(path, result)
    except FileNotFoundError:
        pass  # Project removed while a preview was queued.
    except Exception:
        logging.exception("Could not refresh revision %s/%d", folder.name, p["revision"])


def render_poster(folder, p, shot):
    poster = preview_path(folder, p, shot).with_suffix(".jpg")
    if not poster.is_file():
        vector_only = film_fframes.selected(p["spec"]) and not film_fframes.native_art(shot)
        src = None if vector_only else engine.compile_engine(folder, cinema=True)
        engine.render_shot(folder, p["spec"], shot, src, poster=poster)
    return poster.name


def available(folder, p):
    return gallery(folder, p).get("boards", [])


def publish(folder, p, group, shot, index, filename):
    generation = p["generation"]
    path = manifest(folder, generation)
    row = {k: group[k] for k in ("title", "start", "end", "duration")}
    # Expose each validated shot to the editor without committing a partial
    # revision or making the worker treat an unfinished film as complete.
    row.update(file=filename, id=shot["id"], shot=shot)
    with LOCK:
        if read(folder / "project.json")["generation"] != generation:
            return
        data = read(path) if index and path.exists() else dict(generation=generation, boards=[])
        rows = data["boards"] = data["boards"][:index]
        if data.get("reel", {}).get("count", 0) > len(rows):
            data.pop("reel", None)
        rows.append(row)
        save(path, data)
        return len(rows) - 1


def enqueue(pool, folder, p, group, shot, index, sequence=None):
    """Publish a placeholder and queue work without delaying the next paid call."""
    # A repair of a later board replays prior receipts with fresh object IDs.
    # Keep the playable prefix intact while those receipts are being checked.
    if sequence and p.get("voiceConfig"):
        path = manifest(folder, p["generation"])
        cached = preview_path(folder, p, shot)
        with LOCK:
            if path.exists() and cached.is_file():
                data = read(path)
                rows = data["boards"]
                if (index < len(rows) and rows[index]["file"] == cached.name
                        and read(folder / "project.json")["generation"] == p["generation"]):
                    rows[index].update(id=shot["id"], shot=shot)
                    save(path, data)
                    return
    index = publish(folder, p, group, shot, index, "")
    if index is None:
        return
    generation = p["generation"]
    settings = {k: deepcopy(p[k]) for k in ("tracks", "speed", "spec", "timedVoice", "voiceConfig", "speechTiming", "pronunciations") if k in p}
    settings["timelineDuration"] = timeline_duration(p)
    if sequence and p.get("voiceConfig") and index:
        settings["partial"] = index + 1 < len(p.get("boardOutline", []))
        settings["sequence"] = ([{"duration": s["duration"]} for s in sequence]
                                if settings["partial"] else deepcopy(sequence))
    pool.submit(_produce, folder, generation, settings, deepcopy(shot), index)


def _produce(folder, generation, settings, shot, index):
    path = manifest(folder, generation)

    def current():
        p = read(folder / "project.json")
        if p.get("previewGeneration") != generation or p["revision"] > 1:
            return None
        data = read(path)
        rows = data["boards"]
        if index < len(rows) and rows[index]["id"] == shot["id"]:
            return data
        return None

    def publish_result(**result):
        with LOCK:
            data = current()
            if data:
                data["boards"][index].update(result)
                save(path, data)
                return True
        return False

    try:
        if not current():
            return
        if settings.get("voiceConfig") and not shot.get("program"):
            try:
                if not publish_result(poster=render_poster(folder, settings, shot)):
                    return
            except Exception:
                logging.exception("Could not render poster %s/%d", folder.name, index + 1)
        try:
            result = dict(file=render(folder, settings, shot))
        except Exception:
            logging.exception("Could not render board preview %s/%d", folder.name, index + 1)
            result = dict(error="本机预览生成失败，仍可继续制作")
        if publish_result(**result) and result.get("file") and "sequence" in settings:
            try:
                data = current()
                if data:
                    sequence = settings.pop("sequence")
                    joined = reel(folder, settings, sequence, data["boards"], partial=settings["partial"])
                    with LOCK:
                        data = current()
                        if data:
                            save(path, dict(data, reel=joined))
            except Exception:
                logging.exception("Could not assemble continuous preview for %s", folder.name)
    except FileNotFoundError:
        pass  # Project removed while a preview was queued.
