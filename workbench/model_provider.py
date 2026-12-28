"""Local configuration and model discovery for OpenAI-compatible gateways."""
import json
import os
from pathlib import Path
import re
import shutil
from threading import RLock
from urllib.error import HTTPError, URLError
from urllib.parse import urlsplit, urlunsplit
from urllib.request import Request, urlopen

from .tls import tls_context


DEFAULT_BASE_URL = ""
DEFAULT_MODEL = ""
DEFAULT_EFFORT = "high"
DEFAULT_SHOT_CONCURRENCY = 6
MAX_SHOT_CONCURRENCY = 12
MODEL_ID = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._:/+-]{0,199}$")
EFFORTS = {"low", "medium", "high", "xhigh", "max"}
NON_TEXT_MARKERS = ("image", "embedding", "whisper", "transcri", "tts", "audio", "moderation")


class ModelProvider:
    def __init__(self, root):
        self.root = Path(root)
        self.root.mkdir(parents=True, exist_ok=True)
        self.config_path = self.root / "model-provider.json"
        self.key_path = self.root / "model-provider.key"
        self.dashscope_key_path = self.root / "dashscope.key"
        self.image_config_path = self.root / "image-provider.json"
        self.lock = RLock()
        if not self.config_path.exists():
            self._save({"baseUrl": DEFAULT_BASE_URL, "api": "openai-responses", "models": [],
                        "visibleModels": [], "defaultModel": DEFAULT_MODEL})

    def _read(self):
        try:
            return json.loads(self.config_path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            return {"baseUrl": DEFAULT_BASE_URL, "api": "openai-responses", "models": [],
                    "visibleModels": [], "defaultModel": DEFAULT_MODEL}

    def module(self, name, create=False):
        if name == "script":
            return self
        if name not in ("storyboard", "reference"):
            raise ValueError("未知模型模块。")
        directory = self.root / "model-modules" / name
        if not (directory / "model-provider.json").exists():
            if not create:
                return self
            directory.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(self.config_path, directory / "model-provider.json")
            os.chmod(directory / "model-provider.json", 0o600)
            if self.key_path.exists():
                shutil.copyfile(self.key_path, directory / "model-provider.key")
                os.chmod(directory / "model-provider.key", 0o600)
        return ModelProvider(directory)

    def _save(self, config):
        temporary = self.config_path.with_suffix(".tmp")
        temporary.write_text(json.dumps(config, ensure_ascii=False), encoding="utf-8")
        os.chmod(temporary, 0o600)
        temporary.replace(self.config_path)
        os.chmod(self.config_path, 0o600)

    @staticmethod
    def normalize_base_url(value):
        if not isinstance(value, str) or len(value) > 2048:
            raise ValueError("请输入有效的 API 基础地址。")
        parsed = urlsplit(value.strip())
        if parsed.scheme not in ("http", "https") or not parsed.hostname or parsed.username or parsed.password:
            raise ValueError("API 地址需使用 http 或 https，并填写完整主机名。")
        if parsed.query or parsed.fragment:
            raise ValueError("API 基础地址不能包含查询参数或片段。")
        path = parsed.path.rstrip("/")
        return urlunsplit((parsed.scheme, parsed.netloc, path, "", ""))

    def public(self):
        with self.lock:
            config = self._read()
            return {"baseUrl": config["baseUrl"], "api": config.get("api", "openai-responses"),
                    "hasApiKey": self.key_path.is_file(), "models": config.get("models", []),
                    "visibleModels": config.get("visibleModels", []),
                    "defaultModel": config.get("defaultModel", DEFAULT_MODEL)}

    def voice_public(self):
        with self.lock:
            return {"hasApiKey": self.dashscope_key_path.is_file()}

    def read_image_connection(self):
        with self.lock:
            try:
                return json.loads(self.image_config_path.read_text(encoding="utf-8"))
            except FileNotFoundError:
                return None

    def save_image_connection(self, data, fallback=None):
        base_url = self.normalize_base_url(data.get("baseUrl"))
        model = data.get("model")
        key = data.get("apiKey", "")
        if not isinstance(model, str) or not MODEL_ID.fullmatch(model):
            raise ValueError("请输入有效的图像模型名称。")
        if not isinstance(key, str) or len(key) > 4096 or "\n" in key or "\r" in key:
            raise ValueError("请输入有效的图像服务 API 密钥。")
        with self.lock:
            previous = self.read_image_connection() or fallback or {}
            key = key.strip() or (previous.get("apiKey") if previous.get("baseUrl") == base_url else "")
            if not key:
                raise ValueError("请填写此图像服务的 API 密钥。")
            config = {"baseUrl": base_url, "model": model, "apiKey": key}
            temporary = self.image_config_path.with_suffix(".tmp")
            fd = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
            with os.fdopen(fd, "w", encoding="utf-8") as file:
                json.dump(config, file, ensure_ascii=False)
            temporary.chmod(0o600)
            temporary.replace(self.image_config_path)

    def storyboard_concurrency(self):
        with self.lock:
            value = self._read().get("shotConcurrency")
            return value if type(value) is int and 1 <= value <= MAX_SHOT_CONCURRENCY else DEFAULT_SHOT_CONCURRENCY

    def save_storyboard_concurrency(self, data):
        value = data.get("shotConcurrency")
        if type(value) is not int or not 1 <= value <= MAX_SHOT_CONCURRENCY:
            raise ValueError(f"画面生成并发数须为 1–{MAX_SHOT_CONCURRENCY} 的整数。")
        with self.lock:
            config = self._read()
            config["shotConcurrency"] = value
            self._save(config)
        return {"shotConcurrency": value}

    def save_voice_key(self, data):
        key = data.get("apiKey")
        if not isinstance(key, str) or not key.strip() or len(key) > 4096 or "\n" in key or "\r" in key:
            raise ValueError("请输入有效的百炼 API Key。")
        with self.lock:
            temporary = self.dashscope_key_path.with_suffix(".key.tmp")
            fd = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
            with os.fdopen(fd, "w", encoding="utf-8") as stream:
                stream.write(key.strip() + "\n")
            os.chmod(temporary, 0o600)
            temporary.replace(self.dashscope_key_path)
            return self.voice_public()

    def save_connection(self, data):
        base_url = self.normalize_base_url(data.get("baseUrl"))
        api = data.get("api", "openai-responses")
        if api not in ("openai-responses", "openai-completions"):
            raise ValueError("请选择 Responses API 或 Chat Completions API。")
        key = data.get("apiKey", "")
        if not isinstance(key, str) or len(key) > 4096:
            raise ValueError("API 密钥长度无效。")
        with self.lock:
            config = self._read()
            endpoint_changed = base_url != config.get("baseUrl")
            if endpoint_changed:
                config.update(models=[], visibleModels=[], defaultModel=DEFAULT_MODEL)
                if not key.strip() and not data.get("clearApiKey"):
                    self.key_path.unlink(missing_ok=True)
            config.update(baseUrl=base_url, api=api)
            if data.get("clearApiKey"):
                self.key_path.unlink(missing_ok=True)
            elif key.strip():
                self.key_path.parent.mkdir(parents=True, exist_ok=True)
                fd = os.open(self.key_path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
                with os.fdopen(fd, "w", encoding="utf-8") as stream:
                    stream.write(key.strip() + "\n")
                os.chmod(self.key_path, 0o600)
            if isinstance(data.get("models"), list):
                valid_models = [
                    m for m in data["models"]
                    if isinstance(m, str) and MODEL_ID.fullmatch(m)
                ]
                config["models"] = list(dict.fromkeys(valid_models))
            if isinstance(data.get("visibleModels"), list):
                allowed = set(config.get("models", []))
                selected = [
                    m for m in data["visibleModels"]
                    if isinstance(m, str) and (not allowed or m in allowed)
                ]
                config["visibleModels"] = list(dict.fromkeys(selected))
                requested_default = data.get("defaultModel")
                if requested_default in config["visibleModels"]:
                    config["defaultModel"] = requested_default
                elif config.get("defaultModel") not in config["visibleModels"]:
                    config["defaultModel"] = (
                        DEFAULT_MODEL if DEFAULT_MODEL in config["visibleModels"]
                        else (config["visibleModels"][0] if config["visibleModels"] else "")
                    )
            self._save(config)
            return self.public()

    def _fetch_remote_models(self, base_url, key):
        request = Request(base_url + "/models", headers={
            "Authorization": f"Bearer {key}", "Accept": "application/json",
            "User-Agent": "video-factory/1.0"})
        try:
            with urlopen(request, context=tls_context(), timeout=25) as response:
                payload = json.loads(response.read(2_000_001))
        except HTTPError as error:
            if error.code == 403:
                try:
                    details = json.loads(error.read(16_384))
                except (ValueError, OSError):
                    details = {}
                if isinstance(details, dict) and details.get("cloudflare_error"):
                    raise ValueError("模型服务的 Cloudflare 安全策略拦截了请求，请联系服务商检查访问限制。") from None
            if error.code in (401, 403):
                raise ValueError("API 密钥未通过验证，请检查密钥后重试。") from None
            if error.code == 404:
                raise ValueError("没有找到模型列表接口，请确认地址以 /v1 结尾并支持 GET /models。") from None
            raise ValueError(f"获取模型列表失败（HTTP {error.code}）。") from None
        except (URLError, TimeoutError, OSError, json.JSONDecodeError):
            raise ValueError("连接模型服务失败，请检查地址、网络或 TLS 证书。") from None
        if not isinstance(payload, dict) or not isinstance(payload.get("data"), list):
            raise ValueError("模型服务返回格式不符合 OpenAI 模型列表格式。")
        model_ids = []
        for item in payload["data"]:
            model_id = item.get("id") if isinstance(item, dict) else None
            if isinstance(model_id, str) and MODEL_ID.fullmatch(model_id) and not any(
                    marker in model_id.lower() for marker in NON_TEXT_MARKERS):
                model_ids.append(model_id)
        model_ids = sorted(set(model_ids), key=str.casefold)
        if not model_ids:
            raise ValueError("接口没有返回可用于文本生成的模型。")
        return model_ids

    def discover(self, data=None):
        data = data if isinstance(data, dict) else {}
        preview = bool(data.get("preview"))
        with self.lock:
            config = self._read()
            if preview:
                raw_url = data.get("baseUrl")
                base_url = self.normalize_base_url(raw_url) if raw_url is not None else config.get("baseUrl", "")
                if not base_url:
                    raise ValueError("请先填写 API 基础地址。")
                base_url = self.normalize_base_url(base_url)
                raw_key = data.get("apiKey")
                if isinstance(raw_key, str) and raw_key.strip():
                    key = raw_key.strip()
                elif base_url == config.get("baseUrl") and self.key_path.is_file():
                    key = self.key_path.read_text(encoding="utf-8").strip()
                else:
                    raise ValueError("请先填写 API 密钥。")
                model_ids = self._fetch_remote_models(base_url, key)
                prior_visible = data.get("visibleModels")
                if isinstance(prior_visible, list) and base_url == config.get("baseUrl") and config.get("models"):
                    old_visible = set(prior_visible)
                    visible = [model for model in model_ids if model in old_visible]
                elif base_url == config.get("baseUrl") and config.get("models"):
                    old_visible = set(config.get("visibleModels", []))
                    visible = [model for model in model_ids if model in old_visible]
                else:
                    visible = model_ids.copy()
                return {"models": model_ids, "visibleModels": visible}

            base_url = config.get("baseUrl", "")
            if not base_url:
                raise ValueError("请先填写并保存 API 基础地址。")
            if not self.key_path.is_file():
                raise ValueError("请先填写并保存 API 密钥。")
            key = self.key_path.read_text(encoding="utf-8").strip()
            model_ids = self._fetch_remote_models(self.normalize_base_url(base_url), key)
            old_visible = set(config.get("visibleModels", []))
            visible = [model for model in model_ids if model in old_visible]
            if not config.get("models"):
                visible = model_ids.copy()
            default = config.get("defaultModel", DEFAULT_MODEL)
            if default not in visible:
                default = DEFAULT_MODEL if DEFAULT_MODEL in visible else (visible[0] if visible else "")
            config.update(models=model_ids, visibleModels=visible, defaultModel=default)
            self._save(config)
            return self.public()

    def save_visible_models(self, data):
        selected = data.get("visibleModels")
        if not isinstance(selected, list) or any(not isinstance(model, str) for model in selected):
            raise ValueError("请选择要显示的模型。")
        with self.lock:
            config = self._read()
            allowed = set(config.get("models", []))
            if any(model not in allowed for model in selected):
                raise ValueError("模型列表已更新，请重新获取后再保存。")
            config["visibleModels"] = list(dict.fromkeys(selected))
            requested_default = data.get("defaultModel")
            if requested_default in config["visibleModels"]:
                config["defaultModel"] = requested_default
            elif config["visibleModels"]:
                config["defaultModel"] = (DEFAULT_MODEL if DEFAULT_MODEL in config["visibleModels"]
                                           else config["visibleModels"][0])
            else:
                config["defaultModel"] = ""
            self._save(config)
            return self.public()

    def resolve_choice(self, model_id, effort):
        with self.lock:
            config = self._read()
            model_id = model_id or config.get("defaultModel")
            if not isinstance(model_id, str) or model_id not in config.get("visibleModels", []):
                raise ValueError("请先在模型设置中勾选一个可用模型。")
            if effort not in EFFORTS:
                raise ValueError("请选择有效的推理强度。")
            if not self.key_path.is_file():
                raise ValueError("请先在模型设置中填写 API 密钥。")
            return {"id": model_id, "effort": effort, "baseUrl": config["baseUrl"], "api": config["api"]}

    def runtime_config(self, model_id, effort, base_url=None, api=None):
        with self.lock:
            config = self._read()
            if not self.key_path.is_file():
                raise ValueError("模型服务密钥文件不存在，请在模型设置中重新保存密钥。")
            return {"id": model_id, "effort": effort, "baseUrl": base_url or config["baseUrl"],
                    "api": api or config.get("api", "openai-responses"), "keyFile": str(self.key_path)}
