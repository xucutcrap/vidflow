"""Versioned production scenarios and their editorial contracts."""
from dataclasses import dataclass, replace
import math

from .contracts import field, normalize, validate_storyboard
from .replica import read_layout
from .direction import apply_review, scene_assets, validate_direction

EXPLAINER_CINEMA_VERSION = 1
LIVE_HOST_SCENARIO_ID = "live-host-explainer"
EXPLAINER_ART = {
    "motif": "同一案例的实体载体", "finish": "studio",
    "palette": {"bg": "#242d25", "body": "#34413a", "metal": "#bda170",
                "paper": "#f1e9d6", "accent": "#f6d693", "ink": "#20281f"},
}


@dataclass(frozen=True)
class Scenario:
    id: str
    version: int
    label: str
    script_prompt: str
    storyboard_prompt: str
    shot_types: dict
    min_scenes: int = 4

    def public(self):
        return {"id": self.id, "version": self.version, "label": self.label,
                "shotTypes": {key: label for key, (label, _) in self.shot_types.items()}}

    def validate(self, result, narration, assets, *, free_layout=False):
        raw = result.get("scenes") if isinstance(result, dict) else None
        if not isinstance(raw, list) or any(not isinstance(scene, dict) for scene in raw):
            raise ValueError("请提供有效的分镜。")
        # Keep the legacy fallback label stable for already approved previews.
        directed = any("direction" in item for item in raw)
        base = [{**scene, "kind": "point", "labels": [scene["title"].strip()[:13]
                 if isinstance(scene.get("title"), str) else ""]} for scene in raw]
        live = self.id == LIVE_HOST_SCENARIO_ID
        scenes = validate_storyboard({"scenes": base}, narration, unbounded_text=True,
                                     min_scenes=1 if live or directed else self.min_scenes,
                                     max_scenes=None if directed else 10)
        spoken = normalize(narration)
        for index, (scene, data) in enumerate(zip(scenes, raw)):
            try:
                kind = data.get("shotType")
                if not isinstance(kind, str) or kind not in self.shot_types:
                    raise ValueError("请选择有效的镜头类型。")
                end = scenes[index + 1]["offset"] if index + 1 < len(scenes) else len(spoken)
                segment = spoken[scene["offset"]:end]
                details = self.shot_types[kind][1](data, assets)
                previous = -1
                for beat_index, beat in enumerate(details["beats"], start=1):
                    cue = normalize(beat["cue"])
                    position = segment.find(cue)
                    ambiguous = segment.find(cue, position + 1) >= 0
                    offset = data["beats"][beat_index-1].get("offset")
                    if directed and ambiguous and type(offset) is int:
                        position = offset - scene["offset"]
                        ambiguous = not segment.startswith(cue, position)
                    if not cue or position <= previous or ambiguous:
                        raise ValueError(f"第 {beat_index} 拍：动作词锚须在本镜内唯一出现且按口播顺序排列：{beat['cue']}")
                    beat["offset"] = scene["offset"] + position
                    previous = position
                scene.update(shotType=kind, takeaway=field(data, "takeaway"), **details)
                if directed:
                    d = validate_direction(data.get("direction"), assets)
                    if kind == "evidence" and set(d["assetIds"]) - {details["assetId"]}:
                        raise ValueError("单素材讲解仅支持指定的原件，混合图层请选自由绘制。")
                    scene["direction"] = d
                    scene["visualAction"] = d["action"]
                elif not free_layout:
                    scene.update(read_layout(data))
                if live:
                    if data.get("hostMode") not in (None, "pip", "hidden"):
                        raise ValueError("主讲人只支持圆窗或隐藏。")
                    for beat, source in zip(scene["beats"], data["beats"]):
                        if "host" in source:
                            beat["host"] = host_direction(source["host"])
                    for key in ("hostMode", "hostPosition", "hostTransition", "hostReason"):
                        if isinstance(data.get(key), str):
                            scene[key] = data[key]
            except ValueError as error:
                raise ValueError(f"第 {index + 1} 镜：{error}") from error
        return scenes


def host_direction(value):
    if not isinstance(value, dict) or value.get("composition") not in ("presenter", "split", "inset", "visual"):
        raise ValueError("真人构图须为 presenter、split、inset 或 visual。")
    position = value.get("position", "top-right")
    transition = value.get("transition", "ease")
    reason = value.get("reason", "")
    if (position not in ("top-left", "top-right", "bottom-left", "bottom-right")
            or transition not in ("ease", "cut") or not isinstance(reason, str) or len(reason) > 500):
        raise ValueError("真人构图的方位、转场或理由无效。")
    return {"composition": value["composition"], "position": position,
            "transition": transition, "reason": reason}


def read_beats(data):
    beats = data.get("beats")
    if data.get("direction") is not None:
        if not isinstance(beats, list) or not beats:
            raise ValueError("每镜需要至少一个有口播词锚的动作。")
        return beats
    if not isinstance(beats, list) or not 1 <= len(beats) <= 4:
        raise ValueError("每镜需要 1–4 个有口播词锚的动作。")
    return beats


def mechanism(data, _assets):
    beats = []
    for beat_index, item in enumerate(read_beats(data), start=1):
        try:
            beats.append({
                "cue": field(item, "cue"),
                "label": field(item, "label", label="状态 / 对象名"),
                "value": field(item, "value"),
            })
        except ValueError as error:
            raise ValueError(f"第 {beat_index} 拍：{error}") from error
    if "direction" not in data and len({(beat["label"], beat["value"]) for beat in beats}) < len(beats):
        raise ValueError("动作要显示可见的信息变化，不能重复相同状态。")
    return {"beats": beats}


def evidence(data, assets):
    asset_id = data.get("assetId")
    if not isinstance(asset_id, str) or asset_id not in assets:
        raise ValueError("真实素材镜头须选择本任务中已上传的截图或录屏。")
    asset = assets[asset_id]
    if asset.get("generated"):
        raise ValueError("生成插画只能用于示意，不能作为真实证据。")
    trim = data.get("trim", 0)
    if type(trim) not in (int, float) or not 0 <= trim <= max(0, asset.get("duration", 0) - .1):
        raise ValueError("录屏起播时间超出素材时长。")
    beats = []
    for beat_index, item in enumerate(read_beats(data), start=1):
        try:
            cue = field(item, "cue")
            label = field(item, "label", label="标注文字")
            rect = item.get("rect")
            if (not isinstance(rect, list) or len(rect) != 4 or
                    any(type(v) not in (int, float) or not math.isfinite(v) for v in rect)):
                raise ValueError("请提供四个 0–1 的素材标注坐标。")
            x, y, width, height = rect
            if not (0 <= x < 1 and 0 <= y < 1 and .02 <= width <= 1 - x + 1e-8
                    and .02 <= height <= 1 - y + 1e-8):
                raise ValueError("素材标注框必须位于原始画面内。")
            beats.append({"cue": cue, "label": label, "rect": rect})
        except ValueError as error:
            raise ValueError(f"第 {beat_index} 拍：{error}") from error
    return {"beats": beats, "assetId": asset_id, "trim": trim}


AI_EXPLAINER = Scenario(
    id="ai-explainer", version=1, label="AI 科普",
    script_prompt="""把给定材料改编成一条中文 AI 科普视频的口播。围绕一个观众能复述的问题展开，从具体输入、现象或反例切入。
用同一个例子讲清机制，给出可视化的中间状态和结果。术语第一次出现时用短句解释，讲清机制成立的条件和局限。
如果材料包含真实运行结果，区分预期、实际与结论。没有证据时，可以明确举例，避免虚构测评、引用或运行结果。
保留来源里的事实归属和限定语。按自然口语分段，不插入编号、Markdown、网址或画面指令。
如果有上版或反馈，落实到口播正文。""",
    storyboard_prompt="""你是 AI 科普视频的剪辑导演。保持已确认口播，用同一个具体案例贯穿分镜。每镜让观众在静音时也能看懂主动作和结论。
做 4–10 镜。anchor 是镜头开始处逐字引用的原话，首镜从口播第一个字开始，所有 anchor 在全文唯一且严格按口播顺序。
title 为主画面短标题，takeaway 为该镜可从画面看出的结论或待验证问题。每镜 1–4 个 beats；cue 是本镜口播中实际存在、唯一、按顺序出现的原话，第一拍通常位于该镜开头。
只支持以下两种 shotType，可以混用：
mechanism 用机制演示。把同一具体数据、物体或结果逐步变换，每拍给 label（运算、对象或状态名）及 value（具体数据、原文、命令、变化或结果）。visualAction 写出各拍主体做什么、发生什么变化，camera 写出交代关系与看到细节的机位。构思主题专有的实体动作，例如纸页从文档架抽出、句段落入上下文槽、答案与出处对齐，避免用同一个装置反复闪光代替机制。机制图里的假设例子使用「示例」等字样说明。禁止用大段口播或抽象词替代画面。
evidence 用用户上传的真实截图或录屏。只有素材清单中存在且与叙述相关的素材才可使用。填 assetId、trim（录屏起播秒数，未知时填 0）、每拍填 label（标注文字）和 rect（原图归一化左、上、宽、高，各在 0 到 1）。没有画面内容可供确认时用机制演示；不得凭文件名声称看见它的内容。已有真实素材镜头在重做时保留可核验的信息。
不要给出估计的口播时间。如果数据中有 feedback（包括首次生成时的导演要求），请落实到镜头拆分、动作和素材使用上。模型只返回 JSON，例如 {"scenes":[{"anchor":"口播开头的原话","title":"问题如何命中文档","takeaway":"先找到相关原文","shotType":"mechanism","visualAction":"纸页从文档架抽出并滑入检索槽","camera":"俯拍转近景，跟拍纸页落位","beats":[{"cue":"口播开头","label":"查询","value":"退票期限"}]}]}。
如果数据中有 targetScene，只返回 {"scene": {...}}，保留 targetScene 的 anchor，其他字段按反馈修改。""",
    shot_types={"mechanism": ("机制演示", mechanism), "evidence": ("真实素材讲解", evidence)},
)
REFERENCE_REPLICA = Scenario(
    id="reference-replica", version=1, label="参考片复刻",
    script_prompt="""把新文章改编成中文口播，沿用参考拆解的破题、信息顺序、句长和讲解方法。
用新文章里的事实、案例和限定语。按自然口语分段，不插入编号、Markdown、网址或画面指令。
用户的改稿意见落实到本次正文。""",
    storyboard_prompt="""给已确认的口播设计 4–10 个场景。场景是编辑单元，场景内部的口播拍点可以切换画面内容。
根据 referenceRender 的镜头版式、画幅和镜内节奏规划。如有平均镜长和开场切镜测量值，可和录音时长一起参考。使用风格配方时按 referenceDirection 安排镜内动作和节奏。
每镜填写 anchor（起始原话，首镜从第一字开始，每条全文唯一）、title（短标题）、takeaway（本镜目标）、layout（只从 referenceRender.layouts 中选）、visualAction（画面主体和变化）、camera（景别和画面落点）。
每镜 1–4 个 beats，每个 cue 引用本镜内唯一的原话并按顺序，首拍尽量挂在本镜开头。
图解填 shotType=mechanism，每拍填 label（对象名）和 value（交给下一阶段绘制的具体画面状态）。写清什么主体可见、相对位置及发生的变化。要上屏的原文或数据用短引文标出。第一拍先交代正在看的事物。
真实素材填 shotType=evidence、assetId、trim，每拍填 label、rect（原图归一化左上宽高）。只用已提供且内容可核实的素材。需要软件界面但没有真实录屏时，用原创示意界面或关系图，取材自正文。保留实测事实与示意的区别，不虚构操作结果、观众反馈或作者出镜。
把对比关系交给并列版式，把因果交给流程，把原文交给文档页。用每拍的主体、构图或可见事件来延续参考的切镜节奏，避免十几秒一直停在相同的画面状态。依照参考片或风格配方中的变化方式和构图绘制二维画面。
只返回 {"scenes":[...]}。单镜重做时只返回 {"scene":{...}}，保留原切镜词锚。""",
    shot_types={"mechanism": ("图解演示", mechanism), "evidence": ("真实素材", evidence)},
)
DEFAULT_SCENARIO = REFERENCE_REPLICA
LIVE_HOST = Scenario(
    id=LIVE_HOST_SCENARIO_ID, version=1, label="真人知识口播",
    script_prompt=AI_EXPLAINER.script_prompt + "\n把稿件写成可直接朗读的分段提词稿，录屏和图解指令不得进入口播正文。",
    storyboard_prompt="""根据已确认实录拆解设计 4–10 个竖屏讲解镜头。沿用知识视频的图解、动画和真实证据，从第一帧开始用具体案例带动主画面，开场、转折和收尾也要给出可见内容。
每镜返回 anchor（实录里唯一的起始原话，首镜从实录第一个字开始）、title、takeaway、visualAction、camera、shotType 和 beats。
主画面只有 mechanism 和 evidence 两种。素材为 evidence，填写 assetId、trim 和 1–4 个 beats，每拍有 cue、label、rect（0–1 的左、上、宽、高）。只使用来源明确的已上传素材。
示意为 mechanism，每拍需要 cue、label、value，和画面可见的具体变化。每个 cue 引用本镜内唯一、顺序出现的实录原话。
真人和动画共用构图与时间轴。在第一拍和每次视觉重心变化的 beat 内填写 host，例如 {"composition":"presenter","position":"top-right","transition":"ease","reason":"提问时放大主讲人，下方保留作品"}。省略沿用前一拍。不要再生成镜头级 hostMode。
composition 可选 presenter（真人主导，上方大头像）、split（真人上方宽幅取景，图解在下）、inset（讲图为主，小窗伴随）、visual（只看动画或证据，原声继续）。提问和个人观点突出真人，讲步骤让图解展开，密集证据或数据对比暂退。不要整片只用一种构图，也不要每拍换位。
position 是偏好角落 top-left/top-right/bottom-left/bottom-right。transition 选 ease 联动收放或 cut 切镜。让真人动作发生在准确的口播词，把触发原话写在该拍 cue 中。若说完对比才出镜，应在随后那一拍安排回归，没有后续就保持 visual。visualAction 写清主讲让位时哪个主体展开、回归时什么收拢。不要编造时间、素材内容和实录台词。
返回 {"scenes":[...]}，单镜修改时仅返回 {"scene":{...}}。""",
    shot_types=AI_EXPLAINER.shot_types,
)
ACTIVE_SCENARIOS = {item.id: item for item in (REFERENCE_REPLICA, LIVE_HOST)}
SCENARIOS = {(item.id, item.version): item for item in (AI_EXPLAINER, REFERENCE_REPLICA, LIVE_HOST)}


def get_scenario(snapshot, source_type=None):
    if not snapshot:
        return None
    scenario = SCENARIOS.get((snapshot["id"], snapshot["version"]))
    if scenario is None:
        raise ValueError("这个任务的制作场景版本不可用。")
    return replace(scenario, min_scenes=1) if source_type == "audio" else scenario


def recommend_sample(scenes, host_events=()):
    return max(range(len(scenes)), key=lambda i: (
        len(scenes[i].get("direction", {}).get("assetIds", [])),
        len(scenes[i].get("direction", {}).get("modes", [])),
        scenes[i].get("direction", {}).get("transition", "cut") != "cut",
        sum(event["transition"] == "ease" and scenes[i].get("start", 0) <= event["frame"] <
            scenes[i].get("end", 0) for event in host_events),
        len(scenes[i]["beats"]) + (1 if scenes[i]["shotType"] == "evidence" else 0),
        len(scenes[i]["beats"]), i > 0,
    ))


def sample_timeline(timeline, index):
    return apply_review(_slice(timeline, index))


def _slice(timeline, index):
    live = timeline.get("productionMode") == "live_host"
    directed = (timeline.get("referenceRender") or {}).get("version") == 3
    if live or directed:
        source = timeline["scenes"]
        first = last = index
        for event in timeline.get("hostEvents", []):
            # An automatic safety cut must not change which neighbouring
            # scenes belong to the already generated sample.
            planned = event.get("autoLayout", event)
            if planned["transition"] != "ease":
                continue
            if index > 0 and event["frame"] <= source[index]["start"] < planned["endFrame"]:
                first = index - 1
            if index + 1 < len(source) and event["frame"] <= source[index]["end"] < planned["endFrame"]:
                last = index + 1
        # Include the actual outgoing plate for a pan. Rebase both beat
        # and shot clocks, but keep the caption and narration clock absolute.
        if directed and first and source[first]["direction"]["transition"] != "cut":
            first -= 1
        start, end = source[first]["start"], source[last]["end"]
        scenes = []
        for scene in source[first:last + 1]:
            shifted = {**scene, "start": scene["start"] - start, "end": scene["end"] - start,
                       "beats": [{**beat, "frame": beat["frame"] - start} for beat in scene["beats"]]}
            if scene.get("cinema"):
                shifted["cinema"] = [{**shot, "start": shot["start"] - start, "end": shot["end"] - start}
                                     for shot in scene["cinema"]]
            scenes.append(shifted)
        if not live:
            return {**timeline, "assets": scene_assets(scenes, timeline["assets"]), "frames": end - start,
                    "audioStart": start, "sampleSceneOffset": index - first, "scenes": scenes,
                    "captions": [cue for cue in timeline["captions"]
                                 if cue["end"] > start / timeline["fps"] and cue["start"] < end / timeline["fps"]]}
        prior = [event for event in timeline["hostEvents"] if event["frame"] < start]
        within = [event for event in timeline["hostEvents"] if start <= event["frame"] < end]
        history = prior[-2:]
        if timeline.get("jointComposition"):
            # A cut starts from scratch. An ease needs the state immediately
            # before it. Keep both endpoints only for a move already in flight.
            if within and within[0]["frame"] == start:
                planned = within[0].get("autoLayout", within[0])
                history = prior[-1:] if planned["transition"] == "ease" else []
            elif prior and prior[-1].get("autoLayout", prior[-1])["endFrame"] <= start:
                history = prior[-1:]
        events = [*history, *within]
        result = {key: value for key, value in timeline.items() if key not in ("hostEventDrafts", "hostClearances", "hostMeasurements")}
        if "gestures" in result:
            result["gestures"] = [g for g in result["gestures"] if g["start"] < end and g["end"] > start]
        return {**result, "assets": scene_assets(scenes, timeline["assets"]), "frames": end - start, "audioStart": start,
                "previewStartFrame": start, "sampleSceneOffset": index - first, "scenes": scenes,
                "hostEvents": events, "hostLayoutIssues": [issue for issue in timeline["hostLayoutIssues"]
                    if start <= issue["frame"] < end],
                "captions": [cue for cue in timeline["captions"]
                             if cue["end"] > start / timeline["fps"] and cue["start"] < end / timeline["fps"]]}
    scene = timeline["scenes"][index]
    start, end = scene["start"], scene["end"]
    low, high = start / timeline["fps"], end / timeline["fps"]
    assets = {key: value for key, value in timeline["assets"].items() if key == scene.get("assetId")}
    sample_scene = {**scene, "start": 0, "end": end - start,
                    "beats": [{**beat, "frame": beat["frame"] - start} for beat in scene["beats"]]}
    if scene.get("cinema"):
        sample_scene["cinema"] = [{**shot, "start": shot["start"] - start,
                                   "end": shot["end"] - start} for shot in scene["cinema"]]
    return {**timeline, "assets": assets, "frames": end - start, "audioStart": start, "scenes": [sample_scene],
        "captions": [cue for cue in timeline["captions"]
                     if cue["end"] > low and cue["start"] < high]}


def mount_cinema(scene, shots):
    starts = [scene["start"], *(beat["frame"] for beat in scene["beats"][1:]), scene["end"]]
    scene["cinema"] = [{**shot, "start": starts[i], "end": starts[i + 1]}
                       for i, shot in enumerate(shots)]
