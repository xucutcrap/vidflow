"""Resolve a style brief once and keep it with the video job."""
import hashlib
import json
import os
from pathlib import Path
import re

from .contracts import field

CATALOG = json.loads(Path(__file__).with_name("style-catalog.json").read_text(encoding="utf-8"))
STYLES = {style["id"]: style for style in CATALOG["styles"]}
VIDEO_STYLE_LIBRARY_PATH = Path(__file__).with_name("video-style-library.json")
VIDEO_STYLE_LIBRARY = json.loads(VIDEO_STYLE_LIBRARY_PATH.read_text(encoding="utf-8"))
VIDEO_PRESETS = {preset["id"]: preset for preset in VIDEO_STYLE_LIBRARY["presets"]}
VIDEO_LIBRARIES = {library["id"]: library for library in VIDEO_STYLE_LIBRARY["libraries"]}
MAX_SKILL_BYTES = 32_768
DEFAULT_SKILL_DIR = Path("~/.agents/skills/huashu-art-motion")

# The workbench applies the skill's visual direction within its existing production pipeline.
DIRECTION = """片首以与题材有关的具体物体和动作开场。以一个具体例子贯穿，逐镜为题材重新构图。
全片统一画风与色板，避免逐页字卡。观众要读字或物体已在动时让镜头稳定，快动作留给重音。
用物体变化推动解说，镜头内安排主动作和辅助动作。有真实素材时优先用真实素材。
未提供真实图像时，只画明确的示意图。参考样片的表现手法，构图、角色和素材用于新题材重新创作。
"""


def original_style_snapshot(design):
    """Store only the model's original art direction and renderer-safe values."""
    name = field(design, "name", 1, 48, "画风名称")
    reason = field(design, "reason", 1, 300, "设计思路")
    look = field(design, "look", 1, 1200, "画法")
    composition = field(design, "composition", 1, 1200, "构图")
    rhythm = field(design, "rhythm", 1, 800, "动作节奏")
    palette = design.get("palette")
    keys = ("bg", "body", "paper", "ink", "accent", "metal")
    if not isinstance(palette, dict) or not all(
            isinstance(palette.get(k), str) and re.fullmatch(r"#[0-9a-fA-F]{6}", palette[k]) for k in keys):
        raise ValueError("原创画风的色板不完整，请重试。")
    if design.get("mode") not in ("light", "dark") or design.get("background") not in ("solid", "radial", "dots", "grid"):
        raise ValueError("原创画风的背景设置无法渲染，请重试。")
    direction = f"{look}\n{composition}\n{rhythm}"
    return {
        "kind": "original", "identity": {"name": name, "reason": reason},
        "canvas": {"width": 1080, "height": 1920},
        "visualSystem": {"mode": design["mode"], "backgroundStyle": design["background"],
                         "palette": {key: palette[key] for key in keys},
                         "look": look, "composition": composition},
        "editingGrammar": {"rhythm": rhythm},
        "contracts": {"storyboardPromptBlock": direction, "cinemaPromptBlock": direction},
    }


def video_preset_snapshot(preset_id):
    # The frontend watches this file, so a running server must see edits too.
    library_data = json.loads(VIDEO_STYLE_LIBRARY_PATH.read_text(encoding="utf-8"))
    presets = {preset["id"]: preset for preset in library_data["presets"]}
    libraries = {library["id"]: library for library in library_data["libraries"]}
    if not isinstance(preset_id, str) or preset_id not in presets:
        raise ValueError("请选择风格库中的视频风格。")
    preset = presets[preset_id]
    library = libraries[preset["library"]]
    direction = f"{preset['look']}\n{preset['rhythm']}"
    palette = dict(zip(("bg", "body", "paper", "ink", "accent", "metal"), preset["palette"], strict=True))
    snapshot = {
        "kind": "preset",
        "presetId": preset_id,
        "identity": {"name": preset["name"], "tagline": library["name"]},
        "sourceUrl": preset["example"],
        "canvas": {"width": 1080, "height": 1920},
        "visualSystem": {
            "mode": preset.get("mode", "light"),
            "palette": palette,
            "backgroundStyle": preset["background"],
            "cardStyle": "sharp" if preset["family"] in ("editorial", "screen-demo") else "rounded",
            "rendering": {"family": preset["family"], "motion": preset["motion"], "layouts": preset["layouts"]},
        },
        "editingGrammar": {"rhythm": preset["rhythm"]},
        "contracts": {"storyboardPromptBlock": direction, "cinemaPromptBlock": direction},
    }
    if preset.get("examples"):
        digest = hashlib.sha256(preset_still(preset_id).read_bytes()).hexdigest()
        revision = hashlib.sha256((json.dumps(preset, sort_keys=True) + digest).encode()).hexdigest()[:32]
        snapshot.update(analysisVersion=3, evidence=dict(authored=True, revision=revision,
                        stillDigest=digest, segments=[dict(row) for row in preset["examples"]]))
        snapshot["visualSystem"]["visualNotes"] = direction
    return snapshot


def directed_style(profile):
    """Expose authored styles to the directed planner without inventing measured reference cuts."""
    if profile.get("analysisVersion") == 3 or profile.get("kind") not in ("original", "preset"):
        return profile
    revision = hashlib.sha256(json.dumps(profile, sort_keys=True, ensure_ascii=False).encode()).hexdigest()[:32]
    visual = {**profile["visualSystem"], "visualNotes": profile["contracts"]["cinemaPromptBlock"]}
    return {**profile, "analysisVersion": 3, "visualSystem": visual,
            "evidence": {"authored": True, "revision": revision, "segments": [{"captionHintY": .82}]}}


def preset_still(preset_id):
    library_data = json.loads(VIDEO_STYLE_LIBRARY_PATH.read_text(encoding="utf-8"))
    if not isinstance(preset_id, str) or not any(preset["id"] == preset_id for preset in library_data["presets"]):
        raise ValueError("内置画风样张不存在。")
    return Path(__file__).parent / "web" / "video-style-stills" / f"{preset_id}.webp"


def resolve_style(selection):
    if selection is None:
        selection = {"styleId": CATALOG["defaultStyleId"]}
    if not isinstance(selection, dict):
        raise ValueError("画面风格的提交格式有误。")
    if "custom" in selection:
        custom = selection["custom"]
        filename = custom.get("filename") if isinstance(custom, dict) else None
        content = custom.get("content") if isinstance(custom, dict) else None
        if not isinstance(filename, str) or not 1 <= len(filename) <= 120 or not filename.lower().endswith(".md"):
            raise ValueError("请上传 Markdown 格式的风格 Skill。")
        if any(char in filename for char in "/\\\0\r\n"):
            raise ValueError("风格文件名无效。")
        if not isinstance(content, str) or not content.strip() or "\0" in content:
            raise ValueError("风格 Skill 需要包含 UTF-8 的 Markdown 文本。")
        try:
            if len(content.encode("utf-8")) > MAX_SKILL_BYTES:
                raise ValueError("风格 Skill 最大支持 32 KiB。")
        except UnicodeEncodeError as error:
            raise ValueError("风格 Skill 需要包含 UTF-8 的 Markdown 文本。") from error
        return {"source": "custom", "label": filename, "direction": content.strip()}

    style_id = selection.get("styleId")
    if not isinstance(style_id, str) or style_id not in STYLES:
        raise ValueError("请选择风格目录中的画面风格。")
    style = STYLES[style_id]
    skill_id = CATALOG["skill"]["id"]
    root = Path(os.getenv("VIDEO_FACTORY_STYLE_SKILL_DIR", str(DEFAULT_SKILL_DIR))).expanduser()
    card_id = "25_ghibli" if style_id == "54_ghibli_lab" else style_id
    card = root / "references" / "风格配方" / f"{card_id}.md"
    try:
        # Keep the task self-contained even if the user's installed Skill changes later.
        reference = card.read_text(encoding="utf-8")[:14_000]
    except (OSError, UnicodeError):
        reference = ""
    return {"source": "builtin", "label": style["name"], "skillId": skill_id, "styleId": style_id,
            "direction": DIRECTION, "technique": style["technique"], "motion": style["motion"],
            "reference": reference}
