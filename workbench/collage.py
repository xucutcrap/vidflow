"""Art direction and drawing checks for the vintage engraving preset."""
from .contracts import normalize

FAMILY = "engraving-collage"
CUTOUTS = {
    "traveler": "红围巾成年学者背影",
    "scholar": "戴圆眼镜的卡通学者，侧身向右讲解、举指",
    "reader": "同一学者俯身翻书",
    "press": "齿轮转动、连续吐纸的计算机器",
    "hourglass": "沙漏落沙",
    "lens": "手持放大镜",
    "volumes": "八摞逐渐堆高的精装书",
    "formula": "函数曲线和折返的推导轨迹",
    "novel": "书中扬帆的小船随浪前行",
    "cat": "仰头追视、甩尾的猫",
}
STORYBOARD = """依据 referenceDirection 拍摄给成年观众的复古版画叙事短片。通读口播后，确定片中人想完成的一件具体的事。
第一镜让他已经在行动，先给出一个让观众想追下去的疑问。中段让他的尝试产生意料之外的后果；最后用改变了含义的开场动作收束。时间跨度很大时，用同一物件或手势匹配切到下一个时代。
每拍写清之前动作如何触发眼前的事，谁在什么空间里做什么，留下什么后果给下一拍。用景别变化揭开关键信息，别把口播里的名词挨个做成独立插画。保留事实限定，想象中的场景作为视觉比喻。
按口播设计 4–10 镜。每镜填写 anchor（起始原话，首镜从第一字开始，全文唯一）、title、takeaway、visualAction（谁对什么做了什么、后果）、camera（景别与切点）。自由构图，省略 layout。
每镜 1–4 个 beats，cue 为本镜内唯一且依次出现的原话，首拍从镜头开头起。shotType=mechanism 时每拍填 label（主体）和 value（主体造型、肢体动作、道具如何响应及下一个构图）。长拍按口播转折安排多个动作，写明何时切到特写。
例如数学家想读完一页推导，跟着纸页穿过长廊，在空书案前伸手却抓空。等到纸张规模揭晓，才从肩后拉远，巨型藏书楼里纸如洪水，人只剩一点红。不要把主张、解释和限定语写在纸上，已有独立字幕。
有可核实且内容对应的实拍素材才可用 shotType=evidence，填写 assetId、trim、每拍的 label 和归一化 rect。避免伪造真实证据。
只返回 {"scenes":[...]}，单镜重做时返回 {"scene":{...}}，保留原词锚。"""

DRAWING = """以成年人的历史题材电影为目标。每拍要改变人物的处境，延续上一个动作及方向，给下一个镜头留出视觉线索。
按题材原创绘制分层铜版画。大块墨色剪影、暖色轮廓光、密排线和一处暗朱红。用前景遮挡、透视线、远处逆光、人物在环境中的相对大小构成空间。不要空底上的漂浮图标、彩纸圆斑或大头卡通人。背景须自行绘制具体场所，系统仅提供底色和颗粒。
至少两层独立活动的主体或道具，其中一层为 focus，使用精细轮廓 path。安排动作贯穿前中后段，避免连续 2.5 秒停顿。默认零文字，整拍至多两个短标记，合计不超过 10 字。"""


def actor_beats(beats, spoken):
    """Match the actual spoken interval even when the actor follows a short cue."""
    words = normalize(spoken)
    starts = [0] + [words.find(normalize(b["cue"])) for b in beats[1:]] + [len(words)]
    for i, beat in enumerate(beats):
        text = words[starts[i]:starts[i+1]] if starts[i] < starts[i+1] else ""
        if "数学家" in text or "数学家" in beat["cue"]:
            beat["requiredActor"] = "数学家"


def validate_collage(layers, beat):
    labels = [p[-1] for layer in layers for p in layer["parts"] if p[0] == "text"]
    if len(labels) > 2 or sum(map(len, labels)) > 10:
        raise ValueError("复古版画每拍至多两个短标记、合计 10 字。删去正文，用角色和道具演出来。")
    moving = []
    actor = False
    for layer in layers:
        if layer.get("role") == "background":
            continue
        keys = layer["keys"]
        parts = layer["parts"]
        if layer.get("role") == "focus" and any(
                p[0] == "cutout" and p[4] in ("scholar", "reader", "traveler") and p[3] >= 140 for p in parts):
            actor = True
        if not any(p[0] in ("cutout", "path") for p in parts):
            continue
        for a, b in zip(keys, keys[1:]):
            if max(a[5], b[5]) >= .3 and any(abs(a[j] - b[j]) >= limit
                                             for j, limit in enumerate((8, 8, .06, 5), 1)):
                moving.append(layer)
                break
    if beat.get("requiredActor") and not actor:
        raise ValueError("数学家须用边长至少 140 的 traveler 剪影出镜，role 为 focus。")
    if len(moving) < 2 or not any(layer.get("role") == "focus" for layer in moving):
        raise ValueError("需要两层独立运动的版画主体和道具，至少一层为 focus，不能只挪动纸张或批注。")


def inspect_action(samples, short_edge, fps):
    """Measure large, visible subject layers only. Ignore decor and small annotations."""
    last_change = samples[0][0]
    positions = {}
    for frame, shapes in samples:
        for key, rect in shapes.items():
            if key not in positions:
                positions[key] = rect
            if any(abs(a-b) >= short_edge * .025 for a, b in zip(rect[:4], positions[key][:4])):
                last_change = frame
                positions[key] = rect
        if frame - last_change > 2.5 * fps:
            return "主体连续超过 2.5 秒缺少明显动作，请按口播安排连续表演和道具响应"
    if last_change == samples[0][0]:
        return "版画主体动作过小或未出现在画面内"
    return None


# Named tableaux are authored actions in a single space, with their own camera.
# Offsets are fractions of the spoken beat, never absolute programme timestamps.
TABLEAUX = {
    "gust": "风掀红围巾，单页擦肩", "chase": "数学家横穿回廊追纸", "clock": "悬钟下纸页飞过",
    "door": "纸被吸进门缝，人推门", "enter": "门开，人在空书桌前停下", "desk": "纸落在灯下又被卷走",
    "press": "巨型齿轮咬合，辊筒开始吐纸", "deluge": "从数学家肩后拉远，巨型藏书楼纸页如瀑倾泻",
    "reach": "人伸手试图拦下一张纸", "tape": "机械轮轴卷走穿孔纸带",
    "stairs": "跟着纸页穿越交错楼梯", "bridge": "纸越过断桥，人止步",
}
ACTOR_SHOTS = {"gust", "chase", "door", "enter", "deluge", "reach", "bridge"}


def validate_sequence(shots, beat):
    if not isinstance(shots, list) or not 1 <= len(shots) <= 6:
        raise ValueError("请在每拍安排 1–6 个连续子镜头。")
    result = []
    for item in shots:
        if not isinstance(item, dict) or not isinstance(item.get("shot"), str) or item["shot"] not in TABLEAUX:
            raise ValueError("请选择可用的藏书楼镜头。")
        at = item.get("at")
        if (type(at) not in (int, float) or not 0 <= at < 1 or (not result and at != 0)
                or result and (at <= result[-1]["at"] or item["shot"] == result[-1]["shot"])):
            raise ValueError("子镜从 0 起按时间比例递增，相邻镜头要发生不同事件。")
        result.append({"at": at, "shot": item["shot"]})
    if beat.get("requiredActor") and not ACTOR_SHOTS.intersection(item["shot"] for item in result):
        raise ValueError("请让数学家实际出镜。")
    return result


def inspect_sequence(samples, fps):
    """Measure a film strip in pixel space, independently of its DOM bounds."""
    anchor, prior = samples[0]
    for frame, pixels in samples[1:]:
        difference = sum(abs(a-b) for a, b in zip(pixels, prior)) / len(prior)
        if difference >= 1.5:
            anchor, prior = frame, pixels
        if frame - anchor > 2.5 * fps:
            return "藏书楼镜头长时间没有可见变化"
    if anchor == samples[0][0] and samples[-1][0] - anchor > fps / 2:
        return "镜内动作不可见"
    return None

def drawing_direction(live):
    if live:
        return DRAWING + '需要学者出镜时用 ["cutout",左上x,左上y,边长,"traveler"] 保持红围巾背影一致，边长至少140，role 为 focus。'
    return DRAWING + f"""
仅在题材、动作确实对应时，可用藏书楼连续演出的 shots 代替该拍的 layers。每拍不可同时输出两种形式。可用镜头为 {TABLEAUX}。
例如 {{"shots":[{{"at":0,"shot":"gust"}},{{"at":0.35,"shot":"chase"}},{{"at":0.72,"shot":"door"}}]}}。
at 是本拍内时间比例，首镜 0，递增且小于 1。用 fromFrame、toFrame 和口播转折安排每个子镜约 2–5 秒，deluge 需要足够时间拉远，整段高潮仅用一次。
若指定 requiredActor，优先选有数学家的子镜头，避免只拍物件。若选用手绘 layers，可用 ["cutout",左上x,左上y,边长,"traveler"] 放入同一位红围巾成年学者，边长至少140，role 为 focus。
"""
