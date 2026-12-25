"""Validate the declarative drawing instructions produced by the video Agent."""
import re

from .collage import CUTOUTS
from .contracts import field, normalize

COLOR = re.compile(r"#[\da-fA-F]{6}")
PATH = re.compile(r"[MmZzLlHhVvCcSsQqTtAa0-9., +\-\s]+")
PARTS = {"rect": "nnpppc", "circle": "nnpc", "ellipse": "nnppc",
         "path": "dccp", "text": "nnpct"}
MAX_LAYER_KEYS = 100


def bounded(value, low, high):
    return type(value) in (int, float) and low <= value <= high


def validate_part(part, *, collage=False, assets=None):
    if assets is not None and isinstance(part, list) and part and part[0] == "asset":
        if (len(part) != 7 or not all(bounded(v, -960, 1920) for v in part[1:3])
                or not all(bounded(v, 1, 1920) for v in part[3:5])
                or not isinstance(part[5], str) or part[5] not in assets):
            raise ValueError("素材层需要有效的坐标、宽高及本镜确认的素材编号。")
        asset = assets[part[5]]
        if asset.get("generated"):
            raise ValueError("只允许嵌入本项目上传的真实资料。")
        length = asset["frames"] if asset["kind"] == "video" else 1
        if type(part[6]) is not int or not 0 <= part[6] < length:
            raise ValueError("素材层起始帧超出素材时长。")
        return part
    if collage and isinstance(part, list) and part and part[0] == "cutout":
        if (len(part) != 5 or not all(bounded(v, -960, 1920) for v in part[1:3])
                or not bounded(part[3], 1, 1920) or not isinstance(part[4], str) or part[4] not in CUTOUTS):
            raise ValueError("剪纸需要左上坐标、正边长及有效名称。")
        return part
    layout = PARTS.get(part[0]) if isinstance(part, list) and part and isinstance(part[0], str) else None
    if layout and part[0] == "path" and len(part) == 3:
        part = [*part, "none", 0]
    if not layout or len(part) != len(layout) + 1:
        if layout:
            raise ValueError(f"{part[0]} 需要 {len(layout)} 个参数，实际收到 {len(part) - 1} 个。")
        raise ValueError("画面部件只能使用 rect、circle、ellipse、path 或 text。")
    for value, code in zip(part[1:], layout):
        if code == "n":
            valid = bounded(value, -960, 1920)
        elif code == "p":
            valid = bounded(value, 0, 1920)
        elif code == "c":
            valid = isinstance(value, str) and (value == "none" or COLOR.fullmatch(value))
        elif code == "d":
            valid = isinstance(value, str) and len(value) <= 460 and PATH.fullmatch(value)
        else:
            valid = isinstance(value, str) and 1 <= len(value.strip()) <= 26
        if not valid:
            raise ValueError(f"{part[0]} 画面部件的 {code} 参数无效。")
    return part


def validate_layer(layer, *, collage=False, assets=None):
    parts = layer.get("parts") if isinstance(layer, dict) else None
    limit = 48 if assets is not None else 18
    if not isinstance(parts, list) or not 1 <= len(parts) <= limit:
        count = len(parts) if isinstance(parts, list) else "非数组"
        raise ValueError(f"每个图层需要 1–{limit} 个画面部件，实际为 {count}。")
    keys = layer.get("keys", [])
    if not isinstance(keys, list):
        raise ValueError("动画关键帧必须是数组。")
    if len(keys) > MAX_LAYER_KEYS:
        raise ValueError(f"每个图层最多支持 {MAX_LAYER_KEYS} 个关键帧。")
    pivot = layer.get("pivot", [270, 420])
    if not isinstance(pivot, list) or len(pivot) != 2 or not all(bounded(value, 0, 960) for value in pivot):
        raise ValueError("动画的缩放或旋转中心无效。")
    limits = ((0, 1), (-960, 960), (-960, 960), (.01, 8), (-720, 720), (0, 1))
    prior = -1
    for key in keys:
        if (not isinstance(key, list) or len(key) != len(limits) or
                not all(bounded(value, *span) for value, span in zip(key, limits)) or key[0] <= prior):
            raise ValueError("动画关键帧格式无效或时间没有递增。")
        prior = key[0]
    result = {"parts": [validate_part(part, collage=collage, assets=assets) for part in parts], "keys": keys, "pivot": pivot}
    if layer.get("flow") is True:
        result["flow"] = True
    if layer.get("role") in ("focus", "background", "support"):
        result["role"] = layer["role"]
    return result


def validate_scene_layers(result, narration=None, *, collage=False, assets=None, static=False):
    layers = result.get("layers") if isinstance(result, dict) else None
    low, high = (1, 24) if assets is not None else (2, 9)
    if not isinstance(layers, list) or not low <= len(layers) <= high:
        raise ValueError(f"新镜头需要 {low}–{high} 个画面图层。")
    clean = [validate_layer(layer, collage=collage, assets=assets) for layer in layers]
    moving = any(len(layer["keys"]) >= 2 and
                 any(key[1:5] != layer["keys"][0][1:5] for key in layer["keys"][1:])
                 for layer in clean if any(part[0] not in ("text", "asset") for part in layer["parts"]))
    video = any(p[0] == "asset" and assets[p[5]]["kind"] == "video" for layer in clean for p in layer["parts"])
    if not (moving or static or video):
        raise ValueError("新镜头至少需要一层非文字物体带有动画。")
    return clean


def validate_design(result, narration):
    palette = result.get("palette") if isinstance(result, dict) else None
    if not isinstance(palette, dict) or any(
            not isinstance(palette.get(key), str) or not COLOR.fullmatch(palette[key])
            for key in ("bg", "ink", "caption")):
        raise ValueError("请为全片提供 bg、ink、caption 三个六位色值。")
    scenes = result.get("scenes")
    if not isinstance(scenes, list) or not 4 <= len(scenes) <= 14:
        raise ValueError("分镜需要包含 4–14 个场景。")
    normalized, previous = normalize(narration), -1
    clean = []
    moving_scenes = 0
    for scene in scenes:
        anchor = field(scene, "anchor", 4, len(narration))
        term = normalize(anchor)
        offset = normalized.find(term)
        if not term or offset <= previous or normalized.find(term, offset + 1) != -1:
            raise ValueError(f"分镜词锚缺失、重复或倒序：{anchor}")
        if previous == -1 and offset != 0:
            raise ValueError("第一镜必须从确认稿的开头开始。")
        layers = scene.get("layers")
        if not isinstance(layers, list) or not 2 <= len(layers) <= 9:
            raise ValueError("每镜需要 2–9 个图层。")
        layers = [validate_layer(layer) for layer in layers]
        moving_scenes += any(len(layer["keys"]) >= 2 and
                             any(key[1:5] != layer["keys"][0][1:5] for key in layer["keys"][1:])
                             for layer in layers if any(part[0] not in ("text", "asset") for part in layer["parts"]))
        clean.append({"anchor": anchor, "offset": offset, "layers": layers})
        previous = offset
    if moving_scenes * 3 < len(clean) * 2:
        raise ValueError(f"至少三分之二的镜头需要有非文字元素的位移、旋转或缩放，当前为 {moving_scenes}/{len(clean)}。")
    return {"palette": {key: palette[key] for key in ("bg", "ink", "caption")}, "scenes": clean}
