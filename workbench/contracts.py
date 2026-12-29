import re
from urllib.parse import urlsplit

KINDS = {"source", "compare", "flow", "point", "close"}
STORYBOARD_FIELDS = ("trigger", "visualAction", "camera", "assets", "screenText", "sound")


def can_resume(job):
    """Only repeat an operation already approved by the user."""
    if job.get("status") == "paused":
        return True
    if job.get("status") != "cancelled":
        return False
    stage = job.get("stage")
    return (stage == "final"
            or (stage == "recording" and bool(job.get("recordingOperation")))
            or (stage == "voice" and bool(job.get("voiceUpload")))
            or (stage == "storyboard" and job.get("storyboardPhase") in
                ("text_generating", "sample_generating", "visual_generating", "scene_redo")))


def article_url(value):
    if not isinstance(value, str) or not value.strip() or len(value) > 2048:
        raise ValueError("请输入有效的文章链接。")
    value = value.strip()
    try:
        parts = urlsplit(value)
        valid = (parts.scheme in ("https", "http") and parts.hostname and not parts.username
                 and not parts.password and parts.port in (None, 80, 443))
    except ValueError:
        valid = False
    if not valid or re.search(r"[\s\\]", value):
        raise ValueError("请输入公开的 HTTP 或 HTTPS 文章链接。")
    return parts._replace(fragment="").geturl()


def x_post_parts(url):
    parts = urlsplit(url)
    host = parts.hostname.lower().removeprefix('www.').removeprefix('mobile.')
    if host in ('x.com', 'twitter.com'):
        match = re.fullmatch(r'/([A-Za-z0-9_]{1,15}|i/web)/status/(\d+)(?:/(?:photo|video)/\d+)?/?', parts.path)
        if match:
            return match[1].split('/')[0], match[2]
    return None


def x_post_url(value):
    url = article_url(value)
    if not x_post_parts(url):
        raise ValueError("请输入公开的 X 帖子链接，例如 https://x.com/用户名/status/123。")
    return url


def pasted_article(value):
    if not isinstance(value, str) or not value.strip():
        raise ValueError("请粘贴文章正文。")
    text = value.strip()
    if len(text) > 120_000:
        raise ValueError("文章正文最多支持 120,000 字。")
    title = ' '.join(text.splitlines()[0].split())[:60] or '粘贴的文本'
    return {"url": "", "title": title, "byline": "", "text": text}


FIELD_LABELS = {
    "title": "标题",
    "narration": "口播稿",
    "anchor": "切镜词锚",
    "takeaway": "本镜结论",
    "cue": "动作词锚",
    "label": "画面标签",
    "value": "画面展示内容",
}

STORYBOARD_FIELD_LABELS = {
    "trigger": "触发词",
    "visualAction": "主体动作",
    "camera": "机位与景别",
    "assets": "素材与做法",
    "screenText": "屏幕文字",
    "sound": "声音提示",
}


def field(data, key, low=None, high=None, label=None):
    text = data.get(key) if isinstance(data, dict) else None
    name = label or FIELD_LABELS.get(key, key)
    if low is None:
        if not isinstance(text, str) or not text.strip() or "\0" in text:
            raise ValueError(f"{name}须填写有效文本。")
        return text.strip()
    if not isinstance(text, str):
        raise ValueError(f"{name}须为 {low}–{high} 字的文本。")
    length = len(text.strip())
    if not low <= length <= high:
        raise ValueError(f"{name}请控制在 {low}–{high} 字（当前 {length} 字）。")
    return text.strip()


def validate_draft(result):
    """Validate an in-progress editor value without requiring final script length."""
    title = result.get("title") if isinstance(result, dict) else None
    narration = result.get("narration") if isinstance(result, dict) else None
    if not isinstance(title, str) or not 1 <= len(title.strip()) <= 48:
        raise ValueError("标题请控制在 1–48 字。")
    if not isinstance(narration, str):
        raise ValueError("口播稿格式有误。")
    return {"title": title.strip(), "narration": narration}


def validate_script(result):
    narration = result.get("narration") if isinstance(result, dict) else None
    if not isinstance(narration, str) or not narration.strip():
        raise ValueError("请输入口播正文。")
    return {"title": field(result, "title", 2, 48), "narration": narration.strip()}


def normalize(text):
    return "".join(char for char in text.casefold() if char.isalnum())


def validate_storyboard(result, narration, *, unbounded_text=False, min_scenes=4, max_scenes=10):
    scenes = result.get("scenes") if isinstance(result, dict) else None
    if not isinstance(scenes, list) or len(scenes) < min_scenes or (max_scenes and len(scenes) > max_scenes):
        if max_scenes is None:
            raise ValueError("请提供至少一个完整镜头。")
        raise ValueError(f"分镜需要包含 {min_scenes}–10 个场景。")
    normalized = normalize(narration)
    clean, previous = [], -1
    anchor_bounds = () if unbounded_text else (4, len(narration))
    title_bounds = () if unbounded_text else (2, 17)
    label_bounds = () if unbounded_text else (1, 13)
    for idx, scene in enumerate(scenes):
        try:
            anchor = field(scene, "anchor", *anchor_bounds)
            term = normalize(anchor)
            index = normalized.find(term)
            ambiguous = normalized.find(term, index + 1) != -1
            if max_scenes is None and ambiguous and (not clean or type(scene.get("offset")) is int):
                index = scene.get("offset", 0) if clean else 0
                ambiguous = not normalized.startswith(term, index)
            if not term or index <= previous or ambiguous:
                raise ValueError(f"分镜词锚缺失、重复或倒序：{anchor}")
            if not clean and index != 0:
                raise ValueError("首个分镜必须从口播第一句开始。")
            previous = index
            kind = scene.get("kind")
            labels = scene.get("labels")
            if kind not in KINDS or not isinstance(labels, list) or len(labels) != (3 if kind == "flow" else 2 if kind == "compare" else 1):
                raise ValueError("分镜场景类型或标签数量不正确。")
            extra = {}
            for key in STORYBOARD_FIELDS:
                value = scene.get(key, "")
                if not isinstance(value, str) or "\0" in value:
                    raise ValueError(f"{STORYBOARD_FIELD_LABELS[key]}须为纯文本。")
                if not unbounded_text and len(value) > 500:
                    raise ValueError(f"{STORYBOARD_FIELD_LABELS.get(key, key)}不能超过 500 字（当前 {len(value)} 字）。")
                extra[key] = value.strip()
            clean.append({"anchor": anchor, "offset": index, "kind": kind, "title": field(scene, "title", *title_bounds),
                          "labels": [field({"label": label}, "label", *label_bounds) for label in labels], **extra})
        except ValueError as error:
            raise ValueError(f"第 {idx + 1} 镜：{error}") from error
    return clean


def validate_storyboard_scene(result, previous):
    """Validate a replacement while retaining the original scene anchor and kind."""
    if not isinstance(result, dict):
        raise ValueError("新镜头内容格式不正确，请重试。")
    kind = previous.get("kind")
    labels = result.get("labels")
    count = 3 if kind == "flow" else 2 if kind == "compare" else 1
    if kind not in KINDS or not isinstance(labels, list) or len(labels) != count:
        raise ValueError("新镜头的画面标签数量不符合场景类型，请重试。")
    return {"title": field(result, "title", 2, 17),
            "labels": [field({"label": label}, "label", 1, 13) for label in labels]}
