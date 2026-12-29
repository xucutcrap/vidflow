"""Motion direction and inexpensive, local picture checks for gouache boards."""

import hashlib
import json
import math
import tempfile
from subprocess import TimeoutExpired
from pathlib import Path

from . import skill_engine as engine
from .skill_library import check, read, save

FPS = 12
RED = .035
TARGET = .06
SHORT = 20
DIRECTION = """
先按旁白设计动画，再选择布景。每段最多 5 条字幕。每个 board 必填 beat 数组
[全片字幕编号,主体,动作前状态,动作后状态,镜头]，如 [3,"铲斗","从右上探入","挖起大块泥土向左翻出","停"]。
选该段最能说明因果的一句。主体要占据足够画幅，让观众看清由起点到结果的过程，写清动作如何跟旁白同步。
镜头选 停、横移、拉远、缓推、快推。主体动作足够明显时选停。运镜要有叙事理由，避免连续重复推镜。
可为短暂停顿写 beat 为 null。每段 30 秒内都要分布有力动作，全片镜内快动目标至少 6%，切镜、换字幕不计。
"""
DRAWING = """
按 board.beat 执行。beat 第一项已换成本段 cue 编号，该镜 camera 由导演指定。画出动作前后状态和中间过程。
原创布景在此 cue 的 cinema 项填 lead（主角的根图层 id，不能是背景、文字或装饰）。
主角及相连部件用 parent 联动。为 lead 填 path，2–6 个 [相对进度,横移,纵移,旋转度,缩放] 节点，
只描述该句内的动作，0 到 1 严格递增。系统自动换算为连续布景时间，勿再给 lead 写 poses 或 travel/rise/turn。
例 "lead":"scoop","path":[[0,200,-180,-18,1],[0.48,0,0,0,1],[0.86,-240,-90,25,1]]。
动作要有可见幅度和重音，避免全段缓慢漂移或仅动小图标。按画幅留出动作空间，保持字和主体可读。
原生场景用原生动作，无需 lead 和 path。beat 为空时保留呼吸停顿。不要自行添加字幕行。
"""


class MotionError(ValueError):
    """A local failure must not trigger another paid drawing or a full render."""


class WeakBeat(MotionError):
    """A design that needs a different drawing, not a replay of the same receipt."""


def direct(output, groups, fps):
    boards = output["boards"]
    check(len(boards) == len(groups), "每段最多 5 句，请分别设计动作")
    for group, board in zip(groups, boards, strict=True):
        check("beat" in board, f"字幕 {group['start']} 起的分镜缺少动作设计 beat")
        beat = board["beat"]
        if beat is not None:
            check(isinstance(beat, list) and len(beat) == 5 and type(beat[0]) is int
                  and group["start"] <= beat[0] <= group["end"]
                  and all(isinstance(v, str) and v.strip() for v in beat[1:])
                  and beat[2].strip() != beat[3].strip() and beat[4] in engine.CAMERAS[1:6],
                  f"请检查字幕 {group['start']} 起的主体、动作起止、字幕编号及运镜")
            beat = [beat[0] - group["start"] + 1, *beat[1:]]
        group["beat"] = beat
    # Plan coverage is checked before any drawing requests are submitted.
    elapsed = last = budget = 0
    for group in groups:
        if group["beat"]:
            cue = group["beat"][0] - 1
            starts = [frame / fps for _, frame, _ in group["cues"]] + [group["duration"]]
            at = elapsed + starts[cue]
            check(at - last < 30, "两次主体动作间隔过长，请在每 30 秒内安排主体动作")
            last = at
            # One designed accent can cover at most its own spoken cue.
            # This is a planning budget, not a measurement of actual pixels.
            budget += min(1.5, starts[cue+1] - starts[cue])
        elapsed += group["duration"]
    check(budget > 0 and elapsed - last < 30 and budget >= elapsed * TARGET,
          "主体动作覆盖不足，请缩短连续留白并在较长段落中分配更多动作")
    return groups


def stage(group, shot, cuts, ids, fps):
    beat = group.get("beat")
    if not beat:
        return
    cue, subject, before, after, camera = beat
    idx = cue - 1
    views = shot["cinema"]
    view = views[idx]
    view["camera"] = camera
    shot["camera"] = views[0]["camera"]
    shot["beat"] = beat
    if view["stage"].startswith("art_"):
        return
    cut = cuts[idx]
    key = ids[cut["set"]].get(cut.get("lead"))
    lead = next((o for o in shot["objects"] if o["id"] == key), None)
    check(lead and not lead.get("parent") and lead["shape"] not in ("panel", "text"),
          f"请把{subject}绑定到该布景内的独立主角根图层 lead")
    path = cut.get("path")
    check(isinstance(path, list) and 2 <= len(path) <= 6, f"请为{subject}设计该句内的动作 path")
    engine.motion_lines(dict(id=key, poses=path), dict(width=1080, height=1920))
    check(any(pose[1:] != path[0][1:] for pose in path[1:]), f"{subject}缺少从{before}到{after}的动作")
    check(not any(lead.get(k) for k in ("poses", "travel", "rise", "turn")), "lead 动作只填 path，避免重复位移")
    # Map cue-local keys onto the exact same contiguous set clock as write_timeline.
    first = last = idx
    while first and views[first-1]["stage"] == view["stage"]:
        first -= 1
    while last+1 < len(views) and views[last+1]["stage"] == view["stage"]:
        last += 1
    frames = [v["frame"] for v in views] + [round(shot["duration"] * fps)]
    start, length = frames[idx] - frames[first], frames[idx+1] - frames[idx]
    span = frames[last+1] - frames[first]
    lead["poses"] = [[(start + float(at)*length) / span, *pose] for at, *pose in path]
    view["focus"] = key


def picture_key(spec, shots):
    # Independent of generated shot IDs, voice, cost receipts and review state.
    keys = ("duration", "scene", "camera", "cinema", "objects", "hostSpeed", "offset")
    inputs = [spec, [{k: shot[k] for k in keys if k in shot} for shot in shots]]
    return hashlib.sha256(json.dumps(inputs, sort_keys=True).encode()).hexdigest()


def sample(folder, spec, shot):
    key = picture_key(spec, [shot])
    path = folder / "motion-v1" / (key + ".json")
    count = round(shot["duration"] * FPS)
    if path.exists():
        try:
            row = read(path)
            if isinstance(row, list) and len(row) == count and all(
                    type(v) in (int, float) and (v == -1 or 0 <= v <= 255) for v in row):
                return row
        except (OSError, ValueError):
            pass
    src = engine.compile_engine(folder, cinema=True)
    with tempfile.TemporaryDirectory(dir=folder) as tmp:
        engine.prepare_scene(Path(tmp), shot, spec, src)
        raw = engine.run([src / "film", "0", str(count), str(FPS), "motion"], tmp)
    row = [float(v) for v in raw.split()]
    check(len(row) == count and row[0] == -1, "分镜动作采样不完整")
    save(path, row)
    return row


def classify(row):
    # Discard isolated flashes. Cut boundaries (-1) break runs, including
    # at joins between independently measured boards.
    flags = []
    for i, value in enumerate(row):
        adjacent = (i > 0 and row[i-1] >= 9) or (i+1 < len(row) and row[i+1] >= 9)
        flags.append(-1 if value < 0 else int(value >= 9 and adjacent))
    return flags


def ratio(flags):
    return flags.count(1) / max(1, len(flags) - flags.count(-1))


def inspect_board(folder, spec, shot):
    try:
        return sample(folder, spec, shot)
    except (ValueError, OSError, RuntimeError, TimeoutExpired) as exc:
        raise MotionError(f"分镜动作预检无法完成，已停止制作。{exc}") from exc


def check_beat(shot, spec, row):
    cue, subject, before, after, camera = shot["beat"]
    starts = [v["frame"] / spec["fps"] for v in shot["cinema"]] + [shot["duration"]]
    a, b = (math.ceil(t * FPS) for t in starts[cue-1:cue+1])
    # An individual beat may be quieter than the film-wide motion target.
    if not any(v >= 1 and w >= 1 for v, w in zip(row[a:b], row[a+1:b])):
        raise WeakBeat(f"分镜「{shot['title']}」第 {cue} 句未见明显动作。请让{subject}从{before}到{after}，切镜不计。")


def report(shots, rows):
    flags, details = [], []
    duration = 0
    for index, (shot, row) in enumerate(zip(shots, rows, strict=True), 1):
        local = classify(row)
        details.append(dict(board=index, start=round(duration, 4), fastRatio=round(ratio(local), 4)))
        duration += shot["duration"]
        # Avoid compounding per-board rounding over a long timeline.
        flags.extend(local[:round(duration * FPS) - len(flags)])
        if len(flags) < round(duration * FPS):
            flags.append(-1)
    duration = round(duration, 4)
    width = min(30 * FPS, max(1, len(flags) // 2))
    worst = min(((ratio(flags[i:i+width]), i) for i in range(0, len(flags)-width+1, FPS)))
    start, end = worst[1] / FPS, (worst[1] + width) / FPS
    affected = [item["board"] for item, stop in zip(details, details[1:] + [dict(start=duration)])
                if item["start"] < end and stop["start"] > start]
    fast = round(ratio(flags), 4)
    return dict(fastRatio=fast, duration=duration, boards=details, worstWindow=dict(
        start=start, end=end, fastRatio=round(worst[0], 4), boards=affected),
        verdict="red" if duration >= SHORT and fast <= RED else
                "yellow" if fast <= TARGET or worst[0] <= .02 else "green")


def verify_direction(folder, spec, shot):
    row = adjust_direction(folder, spec, shot)
    check_beat(shot, spec, row)
    return row


def adjust_direction(folder, spec, shot):
    """Preserve the designed trajectory. Try tightening its timing within the
    spoken cue, without moving the ending accent, changing framing or redrawing."""
    row = inspect_board(folder, spec, shot)
    cue = shot["beat"][0] - 1
    view = shot["cinema"][cue]
    if view["focus"] and ratio(classify(row)) < TARGET:
        lead = next(o for o in shot["objects"] if o["id"] == view["focus"])
        poses = lead["poses"]
        end = poses[-1][0]
        cuts = shot["cinema"]
        first = last = cue
        while first and cuts[first-1]["stage"] == view["stage"]:
            first -= 1
        while last+1 < len(cuts) and cuts[last+1]["stage"] == view["stage"]:
            last += 1
        starts = [c["frame"] / spec["fps"] for c in cuts] + [shot["duration"]]
        seconds = (end - poses[0][0]) * (starts[last+1] - starts[first])
        if seconds > 1.1:
            scale = max(.5, .85 / seconds)
            lead["poses"] = [[end - (end - at) * scale, *pose] for at, *pose in poses]
            candidate = inspect_board(folder, spec, shot)
            if ratio(classify(candidate)) > ratio(classify(row)):
                row = candidate
            else:
                lead["poses"] = poses
    return row
