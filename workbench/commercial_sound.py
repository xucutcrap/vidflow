"""Synthesize low-level, frame-aligned effects for commercial timelines."""

from array import array
import math
import random
import sys
import wave

RATE = 24000
TAU = math.tau
LENGTHS = {"click": .15, "impact": .34, "sweep": .54, "chime": .64, "paper": .43}


def cue_sound(kind, length, rng):
    count = round(length * RATE)
    filtered = 0.0
    for i in range(count):
        t = i / RATE
        noise = rng.uniform(-1, 1)
        filtered += (noise - filtered) * .13
        tail = min(1, (count - i) / (RATE * .035))
        if kind in ("click", "impact"):
            tone = math.sin(TAU * (144 if kind == "click" else 83) * t)
            sample = (.67 * tone + .24 * noise) * math.exp(-t * (59 if kind == "click" else 25))
        elif kind == "chime":
            sample = (.53 * math.sin(TAU * 329.63 * t) + .15 * math.sin(TAU * 493.88 * t)) * math.exp(-t * 8)
        else:
            body = math.sin(TAU * (126 * t + 130 * t * t)) * .17
            sample = ((noise - filtered) * .19 if kind == "paper" else body + filtered * .6) * math.sin(math.pi * i / count) ** 2
        yield sample * tail * min(1, t / .004)


def write_foley(path, timeline):
    cues = [(beat["frame"], "click") for scene in timeline["scenes"] if scene.get("shotType") and not scene.get("cinema")
            for beat in scene["beats"] if beat["frame"] > scene["start"]]
    for scene in timeline["scenes"]:
        for shot in scene.get("cinema", []):
            kind = shot.get("sound")
            if kind not in LENGTHS:
                continue
            action = shot["action"]
            landing = action["at"] + action["length"] * (.68 if kind in ("click", "impact", "chime") else .15)
            cues.append((shot["start"] + (shot["end"] - shot["start"]) * landing, kind))
    if not cues:
        return None
    fps = timeline["fps"]
    audio = array("h", [0]) * math.ceil(timeline["frames"] * RATE / fps)
    rng = random.Random(71)
    for frame, kind in cues:
        start = round(frame * RATE / fps)
        max_seconds = min(LENGTHS[kind], (len(audio) - start) / RATE)
        gain = {"click": .091, "impact": .10, "chime": .060, "paper": .090, "sweep": .085}[kind]
        for index, sample in enumerate(cue_sound(kind, max_seconds, rng), start):
            if index >= len(audio):
                break
            audio[index] = max(-32768, min(32767, audio[index] + round(sample * gain * 32767)))
    if sys.byteorder != "little":
        audio.byteswap()
    with wave.open(str(path), "wb") as output:
        output.setparams((1, 2, RATE, 0, "NONE", "not compressed"))
        output.writeframes(audio.tobytes())
    return path
