"""Place sound cues on the same scene clocks as the workbench renderer."""

import re
import wave
from itertools import groupby

from .skill_library import GOUACHE, check

KINDS = ("按键", "落子", "翻页", "提示", "风浪")


def catalog():
    cases, sounds = {}, {}
    for row in (GOUACHE / "references/cases.md").read_text().splitlines():
        if re.match(r"^\|\d+\|", row):
            _, number, _, _, scene, purpose, action, camera, kind, words, _ = row.split("|")
            check(kind in (*KINDS, "留白"), "水粉案例音效无效")
            cases[scene] = (int(number), purpose, action, camera, words)
            sounds[scene] = kind
    return cases, sounds


CASES, SOUNDS = catalog()
DEFAULTS = {"提示": .38, "翻页": .06, "按键": .21, "落子": .42, "风浪": .15}
# Scene-relative seconds from the bundled animations. Mark accents rather
# than playing every stone, orange or bead in a rapid sequence.
ACCENTS = {
    "calc": tuple(.34 + .27 * i for i in range(6)),
    "go": tuple(.16 + .142 * i for i in (0, 2, 5, 8, 11, 14)),
    "typing": (.11, .32, .57, .92, 1.15, 1.59, 1.87),
    "compare": (.68,),
    "library": tuple(.24 + .24 * i for i in (0, 2, 4, 6, 7)),
    "balls": tuple(.58 + .132 * i for i in (2, 4, 7, 9)),
    "abacus": tuple(.53 + .27 * i for i in range(5)),
    "build": tuple(.53 + .48 * i for i in range(4)),
    "chat": (.31, 1.19, 1.92),
    "code": (.18, .41, .68),
    "glyph": (.22, .49, .85),
    "clocks": (.25, 1.25, 2.25),
}


def action_sound(action):
    for pattern, kind in (
        ("键盘|按键|敲击|打字|计算器", "按键"),
        ("落子|棋子|落地|碰撞|堆叠|敲打", "落子"),
        ("书页|报纸|纸张|翻页|日历|卷轴", "翻页"),
        ("海浪|风浪|风吹|浪花", "风浪"),
        ("亮起|弹出|消息|闪烁|提示|问号|出现", "提示"),
    ):
        if re.search(pattern, action):
            return kind
    return "留白"


def events(shot, fps):
    """Explicit cues take precedence. Recover older boards with empty fx."""
    duration = shot["duration"]
    cues = shot.get("fx", [])
    check(isinstance(cues, list) and all(
        isinstance(c, list) and len(c) == 2 and type(c[0]) in (int, float)
        and 0 <= c[0] < 1800 and c[1] in KINDS for c in cues
    ), "请检查音效事件")
    if cues:
        valid = [c for c in cues if c[0] < duration]
        if valid:
            return valid
    views = shot.get("cinema", [])
    if not views:
        return []
    # Adjacent subtitles in the same set do not restart its animation.
    starts = [next(group) for _, group in groupby(views, key=lambda cut: cut.get("stage"))]
    result = []
    for i, view in enumerate(starts):
        start = view["frame"] / fps
        stop = starts[i + 1]["frame"] / fps if i + 1 < len(starts) else duration
        stage = view.get("stage", "")
        scene = stage.removeprefix("art_")
        if stage.startswith("art_"):
            check(scene in SOUNDS, "原生场景缺少音效定义")
            kind = SOUNDS[scene]
        else:
            action = shot.get("action", "")
            if stage:
                action = " ".join(o["name"] for o in shot["objects"] if o.get("stage") == stage)
            kind = action_sound(action)
        if kind == "留白":
            continue
        times = ACCENTS.get(scene, (min(DEFAULTS[kind], (stop - start) / 2),))
        for at in times:
            if start + at < stop - .04:
                result.append([round(start + at, 6), kind])
    return result


def verify_effects(path, plan):
    """Check real PCM at every planned onset, independently of voice and music."""
    with wave.open(str(path), "rb") as sound:
        rate = sound.getframerate()
        for i, (start, _, _, cues) in enumerate(plan, 1):
            for at, kind in cues:
                pos = round((start + at) * rate)
                check(pos < sound.getnframes(), f"第 {i} 镜音效超出音轨")
                sound.setpos(pos)
                samples = memoryview(sound.readframes(round(rate * .12))).cast("h")
                check(any(abs(n) > 8 for n in samples), f"第 {i} 镜 {at:.2f} 秒的{kind}音效为空")
