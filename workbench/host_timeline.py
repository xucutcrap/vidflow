"""Compile live host events from reviewed, programme-relative word timestamps."""
from bisect import bisect_right
import json
import math
from pathlib import Path
import re
import subprocess

from .contracts import normalize
from .media import FPS, build_timeline, caption_ranges
from .recording import DEFAULT_HOST_CROP, HOST_ZOOM_MAX, HOST_ZOOM_MIN, face_crop, face_envelope

POSITIONS = ("top-left", "top-right", "bottom-left", "bottom-right")
HOST_FRAMING_VERSION = 2
HOST_SIZE_MIN, HOST_SIZE_MAX = .10, .60


def finite_number(value):
    return type(value) is int or type(value) is float and math.isfinite(value)


def captions_for(segments, *, directed=False):
    captions = []
    for segment in segments:
        words = segment["words"]
        chunk = []

        def add():
            text, boundaries = "", {0: 0}
            for i, w in enumerate(chunk, 1):
                text += w["text"]
                boundaries[len(text)] = i
            ranges = caption_ranges(text, boundaries) if directed else [(0, len(text))]
            for start, end in ranges:
                captions.append({"start": chunk[boundaries[start]]["begin_time"] / 1000,
                                 "end": chunk[boundaries[end]-1]["end_time"] / 1000,
                                 "text": text[start:end].strip()})
            chunk.clear()

        for word in words:
            if chunk and (word["begin_time"] - chunk[-1]["end_time"] > 550 or
                          (not directed and len("".join(w["text"] for w in chunk) + word["text"]) > 23)):
                add()
            chunk.append(word)
            if re.search(r"[，。！？；!?;][”’」』]*\s*$", word["text"]):
                add()
        if chunk:
            add()
    return captions


COMPOSITION_SIZES = {"inset": .24, "presenter": .48, "split": .54, "visual": .24}


def default_events(scenes):
    events = []
    previous_direction = None
    previous_end = 0
    for index, scene in enumerate(scenes):
        directions = [(i, beat) for i, beat in enumerate(scene["beats"]) if beat.get("host")]
        at_start = any(beat["frame"] == scene["start"] for _, beat in directions)
        if scene.get("hostMode") and not at_start:
            previous_direction = None
            events.append({"id": f"scene-{index}", "cue": scene["anchor"], "mode": scene["hostMode"],
                           "position": scene.get("hostPosition", "top-left"),
                           "transition": scene.get("hostTransition", "cut"),
                           "reason": scene.get("hostReason", "")})
        elif previous_direction and not at_start and previous_end <= scene["start"]:
            # Carry the direction across a cut, but let the next shot solve
            # its placement independently of an approved preview.
            events.append({**previous_direction, "id": f"scene-{index}", "cue": scene["anchor"],
                           "transition": "cut", "reason": "延续上一镜构图，随新画面自动避让。"})
        for i, beat in directions:
            direction = beat["host"]
            composition = direction["composition"]
            previous_direction = {**direction, "mode": "hidden" if composition == "visual" else "pip",
                                  "size": COMPOSITION_SIZES[composition]}
            previous_end = beat["frame"] + (10 if direction["transition"] == "ease" else 0)
            events.append({**previous_direction, "id": f"beat-{index}-{i}", "cue": beat["cue"],
                           "beatRef": [index, i]})
    return events


def compile_events(raw, scenes, words, frames, default_crop=DEFAULT_HOST_CROP):
    if not isinstance(raw, list) or (len(raw) > 150 and not any(s.get("direction") for s in scenes)):
        raise ValueError("主讲人轨最多支持 150 个事件。")
    text, offsets, word_offsets = "", [], {}
    word_frames = []
    for word in words:
        word_offsets[word["id"]] = len(text)
        offsets.append(len(text))
        word_frames.append(round(word["begin_time"] * FPS / 1000))
        text += normalize(word["text"])
    compiled, ids = [], set()
    scene_starts = {scene["anchor"]: scene["start"] for scene in scenes}
    for index, event in enumerate(raw, 1):
        where = f"主讲事件 {index}"
        if not isinstance(event, dict):
            raise ValueError(f"{where}格式错误。")
        identity, cue = event.get("id"), event.get("cue", "")
        mode = event.get("mode")
        position = event.get("position", "top-left")
        placement = event.get("placement")
        transition = event.get("transition", "cut")
        length = event.get("durationFrames", 10 if transition == "ease" else 0)
        offset = event.get("frameOffset", 0)
        word_id = event.get("wordId")
        reason = event.get("reason", "")
        if (not isinstance(identity, str) or not identity or len(identity) > 80 or identity in ids
                or not isinstance(cue, str) or not isinstance(reason, str) or len(reason) > 500
                or (word_id is not None and not isinstance(word_id, str))):
            raise ValueError(f"{where}的标识、词锚或剪辑理由无效。")
        if mode not in ("pip", "hidden"):
            raise ValueError(f"{where}的主讲人只支持圆窗或隐藏。")
        if (position not in POSITIONS or transition not in ("cut", "ease")
                or type(offset) is not int or not -15 <= offset <= 15 or type(length) is not int
                or (transition == "ease" and not 6 <= length <= 18) or (transition == "cut" and length != 0)):
            raise ValueError(f"{where}的状态、落位或转场设置无效。")
        if placement is not None and (not isinstance(placement, dict) or set(placement) != {"x", "y"}
                                      or any(not finite_number(value) or not 0 <= value <= 1
                                             for value in placement.values())):
            raise ValueError(f"{where}的圆窗坐标须在画幅范围内。")
        crop = event.get("crop", {})
        if not isinstance(crop, dict):
            raise ValueError(f"{where}的取景设置无效。")
        if crop == {"x": .5, "y": .35}:
            crop = {}  # Older storyboards saved the fixed default on every event.
        x, y, zoom = (crop.get(key, default_crop[key]) for key in ("x", "y", "zoom"))
        composition = event.get("composition", "visual" if mode == "hidden" else "inset")
        if (not isinstance(composition, str) or composition not in COMPOSITION_SIZES
                or (composition == "visual") != (mode == "hidden")):
            raise ValueError(f"{where}的构图和出镜状态不一致。")
        size = event.get("size", COMPOSITION_SIZES[composition])
        if (any(not finite_number(v) for v in (x, y, zoom, size))
                or not (0 <= x <= 1 and 0 <= y <= 1 and HOST_ZOOM_MIN <= zoom <= HOST_ZOOM_MAX
                        and HOST_SIZE_MIN <= size <= HOST_SIZE_MAX)):
            raise ValueError(f"{where}的取景坐标须在 0–1 内，远近须为 40–300%，圆窗大小须为画幅宽度的 10–60%。")
        term = normalize(cue)
        ref = event.get("beatRef")
        if ref is not None:
            if (not isinstance(ref, list) or len(ref) != 2 or any(type(n) is not int or n < 0 for n in ref)
                    or ref[0] >= len(scenes) or ref[1] >= len(scenes[ref[0]]["beats"]) or word_id):
                raise ValueError(f"{where}的关联拍点已失效，请重新选择。")
            beat = scenes[ref[0]]["beats"][ref[1]]
            cue, begin = beat["cue"], beat["frame"] + offset
        elif word_id:
            where_in_text = word_offsets.get(word_id, -1)
            if where_in_text < 0 or (term and not text.startswith(term, where_in_text)):
                raise ValueError(f"{where}所选词项已变更，请重新定位：{cue}")
        else:
            where_in_text = text.find(term)
            if not term or where_in_text < 0 or text.find(term, where_in_text + 1) >= 0:
                raise ValueError(f"{where}的原话缺失或重复，请选择具体词项：{cue}")
        if ref is None:
            word_frame = word_frames[bisect_right(offsets, where_in_text) - 1]
            begin = (word_frame if word_id else scene_starts.get(cue, word_frame)) + offset
        if not 0 <= begin < frames or begin + length > frames:
            raise ValueError(f"{where}的转场超出节目帧范围：{cue}")
        locked = event.get("locked", False)
        if type(locked) is not bool:
            raise ValueError(f"{where}的落位锁定设置无效。")
        ids.add(identity)
        compiled.append({"id": identity, "cue": cue, "wordId": word_id, "mode": mode, "position": position,
                         "composition": composition, **({"beatRef": ref} if ref is not None else {}),
                         **({"placement": placement} if placement is not None else {}),
                         "transition": transition, "durationFrames": length, "frameOffset": offset,
                         "size": size, "crop": {"x": x, "y": y, "zoom": zoom}, "reason": reason, "locked": locked,
                         "autoCrop": not crop,
                         "frame": begin, "endFrame": begin + length})
    compiled.sort(key=lambda event: event["frame"])
    for previous, current in zip(compiled, compiled[1:]):
        if current["frame"] == previous["frame"] or current["frame"] < previous["endFrame"]:
            raise ValueError(f"主讲转场重叠：{previous['cue']} / {current['cue']}，请调整触发词或缩短时长。")
    return compiled


def fit_faces(timeline, boxes, clipped=()):
    """Use a steady crop for each appearance, covering both ends of a dissolve."""
    events = timeline["hostEvents"]
    media = timeline["hostMedia"]
    for i, event in enumerate(events):
        if event["mode"] != "pip":
            continue
        start = event["frame"]
        end = events[i + 1]["endFrame"] if i + 1 < len(events) else timeline["frames"]
        samples = [box for box in boxes if start <= box[0] < end]
        edge = next((f for f in clipped if event["endFrame"] <= f < end), None)
        if edge is not None:
            event["faceEdgeFrame"] = edge
        # A missed detection must not make us zoom in on an unrelated part
        # of the recording. Keep the full source when tracking is lost.
        times = [start, *(b[0] for b in samples), end]
        if samples and all(b - a <= FPS for a, b in zip(times, times[1:])):
            event["faceBounds"] = face_envelope(samples)
        elif event["autoCrop"]:
            event["untracked"] = True
            event["faceBounds"] = [0, 0, 1, 1]
        if event["autoCrop"]:
            event["crop"] = face_crop(event["faceBounds"], media["width"] / media["height"])


def fit_gestures(timeline):
    """Use one stable crop per appearance. Preserve user framing and headroom."""
    events = timeline["hostEvents"]
    aspect = timeline["hostMedia"]["width"] / timeline["hostMedia"]["height"]
    for i, event in enumerate(events):
        if timeline["hostEffects"]["cutout"] and timeline["hostEffects"].get("background", "transparent") == "transparent":
            event["cutout"] = True
        if event["mode"] != "pip" or not event["autoCrop"]:
            continue
        end = events[i + 1]["frame"] if i + 1 < len(events) else timeline["frames"]
        points = [p for g in timeline["gestures"] if g["start"] < end and g["end"] > event["frame"]
                  for p in g["points"] if event["frame"] <= p[0] < end]
        if not points:
            continue
        directions = [p for g in timeline["gestures"] if g["kind"] == "point"
                      for p in g["points"] if event["frame"] <= p[0] < end]
        if directions:
            event["pointBias"] = [sum(p[3] for p in directions) * aspect, sum(p[4] for p in directions)]
        crop = event["crop"]
        ratio = event["size"] if event["composition"] == "split" else 1
        half = .5 / crop["zoom"]
        vertical = aspect * ratio
        left = min(crop["x"] - half, min(p[1] for p in points) - .06)
        right = max(crop["x"] + half, max(p[1] for p in points) + .06)
        top = min(crop["y"] - half * vertical, min(p[2] for p in points) - .04)
        bottom = max(crop["y"] + half * vertical, max(p[2] for p in points) + .04)
        zoom = max(HOST_ZOOM_MIN, min(1 / (right - left), vertical / (bottom - top)))
        event["crop"] = {"x": (left + right) / 2, "y": (top + bottom) / 2, "zoom": zoom}


def compile_live(script, scenes, transcript, metadata, assets, raw_events=None):
    segments = transcript["segments"]
    words = [word for segment in segments for word in segment["words"]]
    timeline = build_timeline(script, scenes, words, metadata["frames"] / FPS,
                              program_frames=metadata["frames"], timed_captions=captions_for(segments, directed=any(s.get("direction") for s in scenes)))
    raw = default_events(timeline["scenes"]) if raw_events is None else raw_events
    default_crop = metadata.get("hostFraming", {}).get("crop", DEFAULT_HOST_CROP)
    timeline.update(productionMode="live_host", jointComposition=True, recordingRevision=transcript["recordingRevision"],
                    transcriptRevision=transcript["transcriptRevision"], width=1080, height=1920,
                    hostFramingVersion=HOST_FRAMING_VERSION,
                    hostMedia={"width": metadata.get("width", 1080), "height": metadata.get("height", 1920)},
                    hostEvents=compile_events(raw, timeline["scenes"], words, timeline["frames"], default_crop),
                    assets=assets, platformSafeAreas=[{"name": "平台底栏", "rect": [0, 1800, 1080, 120]},
                                                      {"name": "平台侧栏", "rect": [1002, 1020, 78, 780]}])
    # Store editorial intent separately. An automatic resize or temporary exit must
    # never become a manual edit when the user opens and saves the storyboard.
    drafts = event_drafts(timeline["hostEvents"])
    framing = metadata.get("hostFraming", {})
    fit_faces(timeline, framing.get("faceBoxes", []), framing.get("clippedFrames", []))
    if metadata.get("hostEffects"):
        timeline.update(hostEffects=metadata["hostEffects"], gestures=metadata["gestures"])
        fit_gestures(timeline)
    timeline["hostClearances"] = review_layout(timeline)
    return timeline, drafts


def review_layout(timeline, *, fixed=()):
    script_path = Path(__file__).with_name("host-layout-cli.mjs")
    payload = {key: timeline[key] for key in ("scenes", "frames", "fps", "hostEvents", "captions", "assets",
                                              "platformSafeAreas", "hostMeasurements", "hostMedia", "gestures") if key in timeline}
    payload["fixedHostIds"] = list(fixed)
    result = subprocess.run(["node", str(script_path)], input=json.dumps(payload, ensure_ascii=False),
                            text=True, capture_output=True, check=True, timeout=15)
    layout = json.loads(result.stdout)
    timeline["hostEvents"] = layout["events"]
    timeline["hostLayoutIssues"] = layout["issues"]
    return layout["clearances"]


def event_drafts(events):
    return [
        {k: v for k, v in item.items()
         if k not in ("frame", "endFrame", "autoCrop") and (k != "crop" or not item["autoCrop"])}
        for item in events
    ]


def remap_host_beats(previous, generated, transcript, index=None):
    """Keep manual positions on the original spoken words when shots are redrawn."""
    old = {e["id"]: e for e in previous["hostEvents"]}
    words = {round(w["begin_time"] * FPS / 1000): w for segment in transcript["segments"]
             for w in segment["words"] if normalize(w["text"])}
    scenes = generated["scenes"]
    boundaries = {scene["start"]: i for i, scene in enumerate(scenes)}
    beats = {beat["frame"]: (i, j) for i, scene in enumerate(scenes) for j, beat in enumerate(scene["beats"])}
    result, spans, used = [], [], set()

    def keep(draft, frame):
        identity = draft["id"]
        while identity in used:
            identity += "-r"
        used.add(identity)
        result.append({**draft, "id": identity})
        spans.append((frame, frame + max(1, draft["durationFrames"])))

    for draft in previous["hostEventDrafts"]:
        event = old[draft["id"]]
        frame = event["frame"]
        anchor = frame - draft["frameOffset"]
        locked = draft.get("locked") or draft.get("placement")
        ref = draft.get("beatRef")
        if index is not None and (not ref or ref[0] != index):
            # A single-shot revision does not replace custom spoken cues,
            # boundary events or the direction of any other shot.
            keep(draft, frame)
            continue
        if not locked and index is None:
            continue
        if anchor in beats and (ref or anchor not in boundaries):
            i, j = beats[anchor]
            identity = f"manual-{frame}" if draft["id"].startswith("scene-") else draft["id"]
            keep({**draft, "id": identity, "beatRef": [i, j], "wordId": None,
                  "cue": scenes[i]["beats"][j]["cue"]}, frame)
        elif locked:
            # Resolve by programme time, even when the same phrase is spoken
            # multiple times, or the model moved it to another scene.
            detached = {k: v for k, v in draft.items() if k != "beatRef"}
            if anchor in boundaries and not draft["frameOffset"]:
                i = boundaries[anchor]
                detached.update(id=f"scene-{i}", cue=scenes[i]["anchor"], wordId=None)
            elif anchor in words:
                word = words[anchor]
                detached.update(id=f"manual-{frame}", cue=word["text"].strip(), wordId=word["id"])
            keep(detached, frame)

    planned = {event["id"]: event for event in generated["hostEvents"]}
    for draft in generated["hostEventDrafts"]:
        frame = planned[draft["id"]]["frame"]
        if index is not None and not scenes[index]["start"] <= frame < scenes[index]["end"]:
            continue
        end = frame + max(1, draft["durationFrames"])
        if any(frame < stop and start < end for start, stop in spans):
            continue
        keep(draft, frame)
    return result
