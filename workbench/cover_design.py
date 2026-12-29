"""Generate cover art from job content and visual references."""
import base64
import binascii
import json
import os
from pathlib import Path
import subprocess
from urllib.error import HTTPError, URLError
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, HTTPSHandler, Request, build_opener
from uuid import uuid4

from . import usage
from .evidence import IMAGE_FORMATS, INPUT_FORMATS, ingest
from .model_provider import MODEL_ID, ModelProvider
from .publication import COVER_FORMATS, video_details
from .tls import tls_context

MAX_IMAGE_BYTES = 6 * 1024 * 1024
MAX_UPLOAD_BYTES = 12 * 1024 * 1024
MAX_REQUEST_BYTES = 4 * MAX_UPLOAD_BYTES // 3 + 16_000
MAX_MATERIALS = 4
NATIVE_IMAGE_SIZES = {
    "landscape": "1536x1152",
    "portrait": "1152x1536",
}
PRESET_IMAGE_SIZES = {
    "landscape": "1536x1024",
    "portrait": "1024x1536",
}


class CoverServiceError(Exception):
    pass


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def image_connection(provider):
    saved = provider.read_image_connection()
    if saved:
        return saved["baseUrl"], saved["apiKey"], saved["model"]
    model = os.getenv("VIDEO_FACTORY_IMAGE_MODEL") or os.getenv("OPENAI_IMAGE_MODEL") or "gpt-image-2"
    image_key = os.getenv("VIDEO_FACTORY_IMAGE_API_KEY", "").strip()
    image_url = os.getenv("VIDEO_FACTORY_IMAGE_BASE_URL", "").strip()
    if image_url or image_key:
        base_url = image_url or "https://api.openai.com/v1"
        key = image_key
    else:
        with provider.lock:
            config = provider.public()
            key = provider.key_path.read_text(encoding="utf-8").strip() if config["hasApiKey"] else ""
        if key:
            base_url = config["baseUrl"]
        else:
            base_url = os.getenv("OPENAI_BASE_URL") or "https://api.openai.com/v1"
            key = os.getenv("OPENAI_API_KEY", "").strip()
    if not MODEL_ID.fullmatch(model):
        raise ValueError("封面图像模型名称无效。")
    return ModelProvider.normalize_base_url(base_url), key, model


def image_service_info(provider):
    try:
        url, key, model = image_connection(provider)
    except (OSError, ValueError) as error:
        return {"ready": False, "error": str(error)}
    return {"ready": bool(key), "host": urlsplit(url).netloc, "baseUrl": url, "model": model}


def cover_inputs(data, assets):
    selected = data.get("assetIds", [])
    uploads = data.get("materials", [])
    notes = data.get("notes", "")
    if not isinstance(notes, str) or len(notes) > 500:
        raise ValueError("封面要求最多 500 字。")
    if not isinstance(selected, list) or not isinstance(uploads, list) or len(selected) + len(uploads) > MAX_MATERIALS:
        raise ValueError(f"最多使用 {MAX_MATERIALS} 份封面素材。")
    if any(not isinstance(asset_id, str) or asset_id not in assets for asset_id in selected) or len(set(selected)) != len(selected):
        raise ValueError("所选任务素材已更新，请重新选择。")
    images = []
    total = 0
    for upload in [data.get("reference"), *uploads]:
        if not isinstance(upload, dict):
            raise ValueError("请上传一张封面风格参考图。")
        name, content = upload.get("name"), upload.get("data")
        if not isinstance(name, str) or INPUT_FORMATS.get(Path(name).suffix.lower()) not in IMAGE_FORMATS:
            raise ValueError("封面参考图和新上传的素材须为 PNG、JPG 或 WebP。")
        if not isinstance(content, str) or not 1 <= len(content) <= 4 * MAX_IMAGE_BYTES // 3:
            raise ValueError("每张图片最大 6 MB。")
        try:
            decoded = base64.b64decode(content, validate=True)
        except (ValueError, binascii.Error):
            raise ValueError("图片上传内容无效，请重新选择文件。") from None
        total += len(decoded)
        if total > MAX_UPLOAD_BYTES:
            raise ValueError("上传图片的总大小不能超过 12 MB。")
        images.append((name, decoded))
    return images, [assets[asset_id] for asset_id in selected], notes.strip()


def write_jpeg(source, output, filters, at=None, demuxer=None):
    command = ["ffmpeg", "-v", "error", "-nostdin", "-y", "-protocol_whitelist", "file"]
    if at is not None:
        command.extend(("-ss", str(at)))
    if demuxer:
        command.extend(("-f", demuxer))
    command.extend(("-i", str(source), "-map", "0:v:0", "-vf", filters, "-frames:v", "1",
                    "-q:v", "2", "-threads", "1", str(output)))
    try:
        subprocess.run(command, check=True, capture_output=True, timeout=30)
        if output.stat().st_size:
            return output
    except (OSError, subprocess.SubprocessError):
        pass
    raise ValueError("封面或素材画面无法解码，请检查图片和成片文件。")


def request_image(connection, prompt, size, images, *, fallback_size=None, purpose="生成封面", quality="medium"):
    base_url, key, model = connection
    boundary = uuid4().hex
    body = bytearray()
    fields = {"model": model, "prompt": prompt, "size": size, "quality": quality, "output_format": "jpeg"}
    for name, value in fields.items():
        body.extend(f'--{boundary}\r\nContent-Disposition: form-data; name="{name}"\r\n\r\n{value}\r\n'.encode())
    for index, image in enumerate(images):
        body.extend(f'--{boundary}\r\nContent-Disposition: form-data; name="image[]"; filename="reference-{index}.jpg"\r\n'
                    'Content-Type: image/jpeg\r\n\r\n'.encode())
        body.extend(image.read_bytes())
        body.extend(b"\r\n")
    body.extend(f"--{boundary}--\r\n".encode())
    request = Request(base_url + "/images/edits", data=bytes(body), headers={
        "Authorization": f"Bearer {key}", "Accept": "application/json",
        "Content-Type": f"multipart/form-data; boundary={boundary}",
        "User-Agent": "video-factory/1.0",
    })
    try:
        opener = build_opener(HTTPSHandler(context=tls_context()), NoRedirect())
        with usage.remote(purpose + " " + size, base_url, model, images=1) as call:
            with opener.open(request, timeout=210) as response:
                payload = json.loads(response.read(24 * 1024 * 1024))
            usage.response(call, payload)
            return base64.b64decode(payload["data"][0]["b64_json"], validate=True)
    except HTTPError as error:
        status = error.code
        with error:
            try:
                details = json.loads(error.read(16_384)) if status in (400, 403, 422) else None
            except (ValueError, OSError):
                details = None
        if fallback_size and status in (400, 422) and isinstance(details, dict):
            issue = details.get("error", details)
            if isinstance(issue, dict) and (
                issue.get("param") == "size" or issue.get("code") in ("invalid_size", "unsupported_size")
            ):
                return request_image(connection, prompt, fallback_size, images, purpose=purpose, quality=quality)
        if isinstance(details, dict) and details.get("cloudflare_error"):
            message = "图像网关的 Cloudflare 访问策略拦截了请求。"
        elif status in (401, 403):
            message = "请检查图像服务密钥及模型访问权限。"
        elif status in (400, 404, 405, 415, 422):
            message = f"请确认网关的 /images/edits 支持 {model} 和多张参考图。"
        elif status == 429:
            message = "请检查图像服务额度或稍后重试。"
        else:
            message = "请检查图像服务地址，或稍后重试。"
        raise CoverServiceError(f"{purpose}失败（HTTP {status}）。{message}") from None
    except (URLError, OSError):
        raise CoverServiceError("连接图像服务失败或等待超时，请检查网络后重试。") from None
    except (ValueError, TypeError, KeyError, IndexError):
        raise CoverServiceError("图像服务未返回可用的图片数据，请检查模型与接口配置。") from None


def generate_cover(video, title, narration, temporary, inputs, connection, cover_format):
    uploads, assets, notes = inputs
    still_filter = "scale=1280:1280:force_original_aspect_ratio=decrease"
    details = video_details(video, video.stat().st_mtime_ns)
    dimensions = COVER_FORMATS[cover_format]
    width, height, duration = dimensions["width"], dimensions["height"], details["duration"]
    preset_size = PRESET_IMAGE_SIZES[cover_format]
    model = connection[2].lower()
    custom_size = model == "gpt-image-2" or model.startswith(("gpt-image-2.", "gpt-image-2-"))
    size = NATIVE_IMAGE_SIZES[cover_format] if custom_size else preset_size
    images = []
    roles = ["图 1 是风格参考。借鉴其配色、构图、字体气质、光线与质感，按本片主题重做画面。参考图上的原有文字、品牌及主题不可当作本片内容。"]
    for index, (name, content) in enumerate(uploads):
        raw = temporary / "upload"
        raw.write_bytes(content)
        asset = ingest(raw, temporary, f"upload-{index}", name)
        images.append(write_jpeg(temporary / asset["file"], temporary / f"input-{index}.jpg", still_filter))
        if index:
            roles.append(f"图 {len(images)} 是用户补充的内容素材「{asset['name']}」。")
    for asset in assets:
        if asset["kind"] == "frame":
            source, at = video, asset["at"]
        else:
            source = video.parent / "evidence" / asset["file"]
            at = min(1, asset["duration"] / 2) if asset["kind"] == "video" else None
        images.append(write_jpeg(source, temporary / f"input-{len(images)}.jpg", still_filter, at=at))
        roles.append(f"图 {len(images)} 是用户选定的任务素材「{asset['name']}」。")
    first_frame = len(images) + 1
    for at in (min(1, duration * .2), duration * .5):
        images.append(write_jpeg(video, temporary / f"input-{len(images)}.jpg", still_filter, at=at))
    roles.append(f"图 {first_frame} 和图 {len(images)} 是成片截图，用于理解视频内容和其中出现的对象。")
    transcript = narration if len(narration) <= 8000 else narration[:6000] + "\n……\n" + narration[-2000:]
    prompt = "\n".join([
        "为下面的视频设计一张发布封面。参考图按顺序说明如下。",
        *roles,
        f"设计抖音{dimensions['label']}封面，成品比例为 {dimensions['ratio']}。背景铺满整张画布。",
        "使用一个手机上也容易辨认的视觉焦点。优先采用上传素材中与主题直接相关的主体，保持真实对象可辨认。",
        "需要文字时只保留醒目的简短标题，准确书写汉字。避免堆叠字幕、仿造数据、添加平台控件或边框。",
        f"视频标题：{title}",
        f"已确认的口播：\n{transcript}",
        f"用户的封面要求：{notes or '根据视频内容提炼封面主题'}",
        "排版时四边各留出至少 10% 的背景安全区。所有文字及其描边和阴影，包括顶部标题和底部小字，"
        "都完整放在中央 80% 的宽高范围内。人物的脸和关键信息也放在安全区内。"
        "参考图里的文字若有贴边，重新排版并留出安全区。",
    ])
    content = request_image(connection, prompt, size, images, fallback_size=preset_size if custom_size else None)
    demuxer = (
        "jpeg_pipe" if content.startswith(b"\xff\xd8\xff") else
        "png_pipe" if content.startswith(b"\x89PNG\r\n\x1a\n") else
        "webp_pipe" if content.startswith(b"RIFF") and content[8:12] == b"WEBP" else None
    )
    if not demuxer:
        raise CoverServiceError("图像服务返回的图片格式无法识别。")
    generated = temporary / "generated"
    generated.write_bytes(content)
    # Keep the whole model image. A soft copy of its colors fills any space left by the fit.
    filters = (
        "split[art][background];"
        f"[background]scale=32:32,gblur=sigma=4,scale={width}:{height},setsar=1[canvas];"
        f"[art]scale={width}:{height}:force_original_aspect_ratio=decrease:force_divisible_by=2[fit];"
        "[canvas][fit]overlay=(W-w)/2:(H-h)/2,setsar=1"
    )
    return write_jpeg(generated, temporary / "cover.jpg", filters, demuxer=demuxer)
