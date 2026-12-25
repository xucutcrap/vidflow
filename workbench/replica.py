"""Compile a reference analysis into the settings shared by planning and rendering."""
from copy import deepcopy
import base64
from hashlib import sha256
import json
import math
import re

from . import collage, direction
from .scene_design import validate_scene_layers

VERSION = 2
LAYOUTS = ("interface", "flow", "comparison", "document", "emphasis")
COMIC = "halftone-comic"
FAMILIES = (collage.FAMILY, COMIC, "paper-workbench", "screen-demo", "dashboard", "editorial")


def sample_rows(rows, count):
    if len(rows) <= count:
        return rows
    return [rows[round(i*(len(rows)-1)/max(1, count-1))] for i in range(count)]


def evidence_images(folder, evidence, samples=()):
    """Read up to four representative frames from the frozen analysis."""
    if folder.is_symlink():
        return []
    if not samples:
        rows = [row for row in evidence["segments"] if row.get("frames")]
        samples = [r["frames"][len(r["frames"]) // 2] for r in sample_rows(rows, 4)]
    images = []
    seen = set()
    revision = evidence.get("frameRevision") or evidence.get("revision", "")
    for frame in samples[:4]:
        name = frame.get("filename")
        if not isinstance(name, str) or not re.fullmatch(r"ev_[a-f0-9]{32}_\d{6,}\.jpg", name) or name.split("_")[1] != revision:
            continue
        path = folder / "keyframes" / name
        if path.is_symlink() or path.parent.is_symlink() or not path.is_file() or not 0 < path.stat().st_size <= 1024**2:
            continue
        data = path.read_bytes()
        digest = sha256(data).hexdigest()
        if digest != frame.get("sha256") or digest in seen:
            continue
        seen.add(digest)
        images.append({"type": "image", "mimeType": "image/jpeg", "data": base64.b64encode(data).decode("ascii")})
    return images


def reference_images(root, profile, model, provider):
    """Attach a small selection only on the multimodal route used for analysis."""
    item = profile.get("referenceId")
    if (profile.get("analysisMode") != "multimodal" or not re.fullmatch(r"[0-9a-f]{32}", str(item))
            or not model or model.get("id") != profile.get("modelUsed")
            or not hasattr(provider, "module")):
        return []
    route = provider.module("reference").public()
    if any(route.get(key) != model.get(key) for key in ("baseUrl", "api")):
        return []
    original_route = (profile.get("evidence") or {}).get("analysisRoute")
    if original_route and any(original_route.get(k) != model.get(k) for k in ("baseUrl", "api")):
        return []
    folder = root / "douyin" / "items" / item
    if folder.is_symlink():
        return []
    try:
        if direction.is_v3(profile):
            frames = (profile.get("telemetry") or {}).get("keyframes") or []
            indices = (profile.get("visualSystem") or {}).get("sampleIndices", [])
            samples = [frames[i] for i in indices if type(i) is int and 0 <= i < len(frames)]
            return evidence_images(folder, profile["evidence"], samples)
        saved = json.loads((folder / "analysis.json").read_text(encoding="utf-8"))
        if not profile.get("analyzedAt") or saved.get("analyzedAt") != profile["analyzedAt"]:
            return []
        frames = (profile.get("telemetry") or {}).get("keyframes") or []
        images = []
        # Include the hook, its first change, and two interior shots. End cards
        # frequently repeat the hook.
        for index in sorted({0, 1, len(frames) // 3, len(frames) * 2 // 3}):
            if index >= len(frames):
                continue
            name = frames[index].get("filename")
            if not isinstance(name, str) or not re.fullmatch(r"kf_\d+\.jpg", name):
                continue
            path = folder / "keyframes" / name
            if path.is_file() and not path.is_symlink() and 0 < path.stat().st_size <= 1024 * 1024:
                images.append({"type": "image", "mimeType": "image/jpeg",
                               "data": base64.b64encode(path.read_bytes()).decode("ascii")})
        return images
    except (OSError, json.JSONDecodeError):
        return []


def upgrade_comic_profile(profile):
    """Recognize old analyses that had no way to encode a printed comic strip."""
    if not profile or direction.is_v3(profile) or profile.get("kind") or profile.get("analysisMode") != "multimodal":
        return profile
    visual = profile.get("visualSystem") or {}
    rendering = visual.get("rendering") or {}
    if rendering.get("family") not in ("paper-workbench", "editorial", None):
        return profile
    description = " ".join(str(visual.get(k, "")) for k in ("motifStyle", "visualNotes"))
    if not ("网点" in description and "漫画" in description and
            any(term in description for term in ("分格", "画格", "长卷"))):
        return profile
    cap = dict(visual.get("captionStyle") or {})
    notes = description + " " + (profile.get("contracts") or {}).get("cinemaPromptBlock", "")
    match = re.search(r"字幕[^，。；\n]{0,22}?(\d{2})\s*[%％]", notes)
    if match and 40 <= int(match[1]) <= 92:
        cap.setdefault("centerY", int(match[1]) / 100)
    return {**profile, "visualSystem": {**visual, "captionStyle": cap,
            "rendering": {**rendering, "family": COMIC, "layouts": []}}}


def reference_for_generation(profile):
    """Project saved style instructions without modifying library data or approved work."""
    if profile.get("kind") in ("preset", "original"):
        return profile

    def neutralize(value):
        if isinstance(value, list):
            return [neutralize(item) for item in value]
        if isinstance(value, dict):
            return {key: neutralize(item) for key, item in value.items()}
        if not isinstance(value, str):
            return value
        # Older analyses mix a mascot's appearance with useful blocking and timing.
        return re.sub(r"(?:橘白|橙白|灰白)?((?:像素|体素)+)(?:小猫|猫咪|猫(?!头鹰|粮)|小狗|狗狗|萌宠|吉祥物|角色)",
                      r"\1引导员", value).replace("萌宠", "引导员")

    grammar = neutralize(profile.get("editingGrammar") or {})
    summary = grammar.get("pacingSummary")
    visual = {key: neutralize(profile[key]) for key in ("identity", "visualSystem", "contracts") if key in profile}
    telemetry = profile.get("telemetry") or {}
    return {**profile, **direction.visual_only(visual, summary), "editingGrammar": grammar,
            "telemetry": {k: telemetry[k] for k in ("width", "height", "keyframes") if k in telemetry}}


def compile_for_prompt(profile, *, portrait=None):
    """Keep playback snapshots compatible while excluding source timing from model input."""
    rendered = compile_reference(profile, portrait=portrait)
    rendered.pop("avgShotSeconds", None)
    rendered.pop("hookCuts5s", None)
    if profile.get("kind") not in ("preset", "original"):
        return direction.visual_only(rendered, (profile.get("editingGrammar") or {}).get("pacingSummary"))
    return rendered


def checkpoint_path(index, scene, narration, reference, revision=None):
    planned_scene = {key: value for key, value in scene.items() if key != "replicaVisuals"}
    inputs = [planned_scene, narration, reference, revision]
    digest = sha256(json.dumps(inputs, sort_keys=True, ensure_ascii=False).encode()).hexdigest()
    return f"shot-checkpoints/{index + 1:02d}-{digest}.json"


def replica_canvas(reference):
    width, height = reference["width"], reference["height"]
    scale = 960 / max(width, height)
    return round(width * scale), round(height * scale)


def shot_render(compiled, scene):
    if compiled["version"] != 3:
        return compiled
    d = scene["direction"]
    result = {**compiled, "family": d["family"], "captionY": d["captionY"]}
    if d["family"] == COMIC:
        result["comic"] = {"captionY": d["captionY"], "split": d["split"]}
    return result


def caption_boundary(reference):
    if "captionY" in reference:
        return reference["captionY"] - .045
    if reference.get("comic"):
        return reference["comic"]["captionY"] - .045
    if reference["family"] == "paper-workbench":
        return .79
    return .83 if reference["theme"].get("captionStyle", {}).get("position") == "mid-lower" else .88


def visuals_current(timeline):
    version = (timeline.get("referenceRender") or {}).get("version")
    return (version in (VERSION, 3) and
            bool(timeline.get("scenes")) and all(
                (version == VERSION or scene.get("direction", {}).get("family")) and (
                scene.get("shotType") == "evidence" or
                (scene.get("replicaVisuals") and len(scene["replicaVisuals"]) == len(scene.get("beats", []))))
                for scene in timeline["scenes"]))


def is_text_shadow(visuals, beat, parts):
    """Recognize a label painted twice in the same moving layer for a shadow."""
    if not beat or not visuals or not 1 <= beat <= len(visuals) or len(parts) != 2:
        return False
    if not all(re.fullmatch(r"\d+:\d+", part or "") for part in parts):
        return False
    (layer, i), (other, j) = (map(int, part.split(":")) for part in parts)
    layers = visuals[beat - 1]["layers"]
    if layer != other or abs(i - j) != 1 or layer >= len(layers):
        return False
    items = layers[layer]["parts"]
    if max(i, j) >= len(items):
        return False
    a, b = items[i], items[j]
    return (a[0] == b[0] == "text" and a[5] == b[5] and a[3] == b[3]
            and a[4].lower() != b[4].lower()
            and 0 < math.hypot(a[1] - b[1], a[2] - b[2]) <= min(4, a[3] * .1))


def fit_overlapping_text(visuals, problems):
    """Reduce only labels identified by the rendered layout check."""
    targets = set()
    for issue in problems:
        if issue["problem"] not in ("文字重叠", "与字幕重叠", "越出画面", "进入字幕预留区"):
            continue
        if not issue.get("beat"):
            continue
        for part in issue.get("parts", []):
            layer, position = map(int, part.split(":"))
            targets.add((issue["beat"] - 1, layer, position))
    if not targets:
        return None
    fitted = deepcopy(visuals)
    changed = False
    for beat, layer, position in targets:
        part = fitted[beat]["layers"][layer]["parts"][position]
        if part[0] == "text" and part[3] > 16:
            size = max(16, round(part[3] * .8))
            if size < part[3]:
                part[3] = size
                changed = True
    return fitted if changed else None


def validate_visuals(result, scene, *, family=None, assets=None, partial=False):
    d = scene.get("direction")
    allowed = direction.scene_assets([scene], assets or {}) if d else None
    static = d and d["hold"]
    visuals = result.get("visuals") if isinstance(result, dict) else None
    if not isinstance(visuals, list) or len(visuals) != len(scene["beats"]):
        raise ValueError(f"请按原顺序给出 {len(scene['beats'])} 个动作拍的画面。")
    clean = []
    previous_graphics = None
    for i, visual in enumerate(visuals, 1):
        try:
            if family == collage.FAMILY and isinstance(visual, dict) and "shots" in visual:
                if visual.get("layers"):
                    raise ValueError("同一拍请在连续镜头和分层绘制中选择一种。")
                shots = collage.validate_sequence(visual["shots"], scene["beats"][i-1])
                if previous_graphics == shots:
                    raise ValueError("不能重复上一拍的表演，请推进事件。")
                clean.append({"layers": [], "shots": shots})
                previous_graphics = shots
                continue
            layers = validate_scene_layers(visual, collage=family == collage.FAMILY, assets=allowed, static=static)
            if family == COMIC and not (d and direction.used_media([{"layers": layers}])):
                def illustrated(layer):
                    return any(part[0] in ("path", "asset") for part in layer["parts"])
                if not all(any(layer.get("role") == role and illustrated(layer) for layer in layers)
                           for role in ("background", "focus")):
                    raise ValueError("网点漫画须分别绘制 background 环境和 focus 主体，两层都要有墨线路径。")
            if family == collage.FAMILY:
                collage.validate_collage(layers, scene["beats"][i-1])
            graphics = [{**layer, "parts": [part for part in layer["parts"] if part[0] != "text"]}
                        for layer in layers]
            graphics = [layer for layer in graphics if layer["parts"]]
            if (sum(len(layer["parts"]) for layer in graphics) < 2 and
                    not any(p[0] == "asset" for layer in graphics for p in layer["parts"])):
                raise ValueError("需要绘出主体及其关系，不能只用文字配一个色块。")
            if graphics == previous_graphics and not static and not direction.used_media([{"layers": layers}]):
                raise ValueError("与上一拍的图形和动作相同，请画出实际发生的变化。")
            clean.append({"layers": layers})
            previous_graphics = graphics
        except ValueError as error:
            raise ValueError(f"第 {i} 拍：{error}") from error
    if d and not partial and set(d["assetIds"]) - direction.used_media(clean):
        raise ValueError("本镜选定的素材尚未通过 asset 图层展示。")
    return clean


def compile_reference(profile, *, portrait=None):
    if not isinstance(profile, dict):
        raise ValueError("请先在参考片库拆解视频，再选择参考风格。")
    telemetry = profile.get("telemetry") or {}
    visual = profile.get("visualSystem") or {}
    grammar = profile.get("editingGrammar") or {}
    authored = profile.get("kind") in ("preset", "original")
    if not authored and (profile.get("analysisMode") != "multimodal" or not telemetry.get("keyframes")):
        raise ValueError("请使用支持图片的模型重新拆解参考片，获取真实画面的构图与镜头。")
    canvas = (profile.get("canvas") or {}) if authored else telemetry
    width, height = canvas.get("width"), canvas.get("height")
    if not all(type(n) is int and n > 0 for n in (width, height)):
        raise ValueError("参考片画幅无法读取，请重新拆解参考视频。")
    palette = visual.get("palette") or {}
    if not all(isinstance(palette.get(key), str) and len(palette[key]) == 7
               and palette[key].startswith("#") and all(c in "0123456789abcdefABCDEF" for c in palette[key][1:])
               for key in ("bg", "body", "paper", "ink", "accent", "metal")):
        raise ValueError("参考片拆解缺少可用色板，请重新拆解。")

    if profile.get("analysisVersion") == 3:
        if not direction.is_v3(profile):
            raise ValueError("新版参考片缺少分段证据，请重新拆解。")
        scale = min(1080 / min(width, height), 1920 / max(width, height))
        dimensions = portrait or [max(2, round(n * scale / 2) * 2) for n in (width, height)]
        return {"version": 3, "family": direction.MEDIUM, "layouts": [], "motion": "directed", "avgShotSeconds": None,
                "revision": profile["evidence"]["revision"], "width": dimensions[0], "height": dimensions[1],
                "theme": {k: visual[k] for k in ("mode", "palette", "typography", "captionStyle", "backgroundStyle", "paperGrain")
                          if k in visual}, "editing": {k: grammar[k] for k in ("rhythm", "pace") if k in grammar}}

    # Original scenes are drawn directly from their action and composition notes.
    if profile.get("kind") == "original":
        width, height = portrait or (width, height)
        return {"version": VERSION, "family": "original", "motion": grammar["rhythm"], "layouts": [],
                "width": width, "height": height, "theme": visual, "editing": grammar}

    rendering = visual.get("rendering") or {}
    family = rendering.get("family")
    if family not in FAMILIES:
        # Older analyses recorded these same choices as finish and background texture.
        family = {
            "studio": "screen-demo", "glass": "dashboard",
        }.get(visual.get("finish"), "editorial")
        if visual.get("finish") == "paper" and visual.get("backgroundStyle") == "dots":
            family = "paper-workbench"
    motion = rendering.get("motion")
    if motion not in ("cut", "reveal", "highlight"):
        motion = {"screen-demo": "cut", "dashboard": "highlight"}.get(family, "reveal")
    layouts = [layout for layout in rendering.get("layouts", []) if layout in LAYOUTS]
    if family == COMIC:
        layouts = []
    elif not layouts:
        layouts = {
            collage.FAMILY: [],
            "paper-workbench": ["interface", "document", "flow", "comparison"],
            "screen-demo": ["interface", "document", "comparison", "emphasis"],
            "dashboard": ["comparison", "flow", "interface", "document"],
            "editorial": ["document", "emphasis", "comparison", "flow"],
        }[family]

    # 30 FPS export uses even dimensions. Preserve the measured aspect at a
    # maximum long edge of 1920, including square and nonstandard sources.
    scale = min(1080 / min(width, height), 1920 / max(width, height))
    dimensions = portrait or [max(2, round(n * scale / 2) * 2) for n in (width, height)]
    seconds = telemetry.get("avgShotSeconds")
    extra = {}
    if family == COMIC:
        cap = visual.get("captionStyle") or {}
        center = cap.get("centerY")
        if type(center) not in (int, float) or not .4 <= center <= .92:
            center = .65 if cap.get("position") == "mid-lower" else .85
        # The live presenter has a separate safe area and subtitle track.
        if portrait:
            center = .84
        extra["comic"] = {"captionY": center, "split": not portrait and height > width and center <= .76}
    return {"version": VERSION, "family": family, "motion": motion, "layouts": list(dict.fromkeys(layouts)),
            **extra,
            "width": dimensions[0], "height": dimensions[1], "theme": visual,
            "avgShotSeconds": seconds if telemetry.get("detectedCuts") and isinstance(seconds, (int, float))
            and math.isfinite(seconds) and seconds > 0 else None,
            "hookCuts5s": telemetry.get("hookCuts5s") or 0,
            "editing": grammar}


def apply_layouts(timeline, reference):
    layouts = reference["layouts"]
    for scene in timeline["scenes"]:
        if not layouts:
            scene.pop("layout", None)
            continue
        if scene.get("layout") in layouts:
            continue
        # Already approved storyboards predate the layout field. Map their
        # actual visual actions before falling back to the reference's primary layout.
        action = scene.get("visualAction", "")
        candidates = [
            ("comparison", ("对比", "并排", "对照", "左右", "核对")),
            ("flow", ("流程", "箭头", "依次", "先后")),
            ("interface", ("界面", "窗口", "屏幕", "录屏")),
            ("document", ("笔记", "文件", "原文", "日志")),
        ]
        scene["layout"] = next((layout for layout, terms in candidates
                                if layout in layouts and any(term in action for term in terms)), layouts[0])
    timeline.update(referenceRender=reference, width=reference["width"], height=reference["height"],
                    totalFrames=timeline["frames"])


def read_layout(data):
    layout = data.get("layout")
    if layout is not None and layout not in LAYOUTS:
        raise ValueError("请选择参考拆解支持的镜头版式。")
    return {"layout": layout} if layout else {}
