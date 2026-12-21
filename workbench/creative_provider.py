"""Optional, server-configured generators. The UI never chooses an endpoint or a file path."""
import json
import os
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import urlsplit
from urllib.request import Request, urlopen

from . import usage
from .tls import tls_context


def available():
    return {k: bool(os.getenv(f"VIDEO_FACTORY_{k.upper()}_GENERATOR")) for k in ("video", "music")}


def generate(kind, prompt, frames, request_id, dest, stop, *, canvas):
    prefix = f"VIDEO_FACTORY_{kind.upper()}_GENERATOR"
    endpoint = os.getenv(prefix, "")
    parsed = urlsplit(endpoint)
    if not parsed.hostname or parsed.username or parsed.password or not (
        parsed.scheme == "https" or (parsed.scheme == "http" and parsed.hostname in ("127.0.0.1", "localhost", "::1"))
    ):
        raise ValueError("请配置 HTTPS 或本地生成服务。")
    payload = {"kind": kind, "prompt": prompt, "fps": 30, "frames": frames, "requestId": request_id}
    if kind == "video":
        payload.update(width=canvas["width"], height=canvas["height"], audio=False)
    req = Request(endpoint, json.dumps(payload).encode(),
                  {"Content-Type": "application/json", "Idempotency-Key": request_id})
    if path := os.getenv(prefix+"_KEY_FILE"):
        try:
            req.add_unredirected_header("Authorization", "Bearer "+Path(path).expanduser().read_text().strip())
        except OSError as exc:
            raise ValueError("无法读取生成服务的密钥文件。") from exc
    tmp = dest.with_suffix(".tmp")
    try:
        with usage.remote("生成视频" if kind == "video" else "生成配乐", endpoint, kind, seconds=frames/30):
            with urlopen(req, context=tls_context(), timeout=600) as response, tmp.open("wb") as output:
                while chunk := response.read(1024*512):
                    if stop.is_set():
                        raise InterruptedError
                    if output.tell()+len(chunk) > 2_000_000_000:
                        raise ValueError("生成结果超过 2 GB。")
                    output.write(chunk)
        tmp.replace(dest)
    except HTTPError as exc:
        raise ValueError(f"生成服务返回 HTTP {exc.code}，请检查服务设置。") from exc
    except (URLError, TimeoutError) as exc:
        raise ValueError("生成服务未响应，请核对请求状态后重试。") from exc
    finally:
        tmp.unlink(missing_ok=True)
