"""Local configuration and model discovery for OpenAI-compatible gateways."""
from copy import copy
import json
import os
from pathlib import Path
import re
import shutil
import tempfile
from threading import RLock
from urllib.error import HTTPError, URLError
from urllib.parse import urlsplit, urlunsplit
from urllib.request import Request, urlopen

from .tls import tls_context


TEXT_MODULES = ("script", "storyboard", "transcription", "agent", "auditor", "reference")
DEFAULT_BASE_URL = ""
DEFAULT_EFFORT = "high"
DEFAULT_VOICE_MODEL = "cosyvoice-v3-flash"
VOICE_CATALOG = json.loads(Path(__file__).with_name("voice-catalog.json").read_text(encoding="utf-8"))
VOICE_MODELS = list(dict.fromkeys(voice["model"] for voice in VOICE_CATALOG["voices"]))
DEFAULT_SHOT_CONCURRENCY = 3
MAX_SHOT_CONCURRENCY = 5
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
        self.modules = {}
        if not self.config_path.exists():
            self._save({"baseUrl": DEFAULT_BASE_URL, "api": "openai-responses", "models": [],
                        "defaultModel": ""})

    def _read(self):
        try:
            return json.loads(self.config_path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            return {"baseUrl": DEFAULT_BASE_URL, "api": "openai-responses", "models": [],
                    "defaultModel": ""}

    def _route(self, name):
        if name not in TEXT_MODULES:
            raise ValueError("未知模型模块。")
        saved = self._read().get("moduleRoutes", {}).get(name)
        if saved:
            return saved
        if (self.root / "model-modules" / name / "model-provider.json").is_file():
            return {"mode": "independent"}
        if name == "transcription":
            return {"mode": "storyboard"}
        # Older agents inherited the storyboard connection on every request.
        if name in ("agent", "auditor") and self._route("storyboard")["mode"] != "global":
            return {"mode": "storyboard"}
        return {"mode": "global"}

    def _independent(self, name, source=None):
        if name in self.modules:
            return self.modules[name]
        directory = self.root / "model-modules" / name
        if not (directory / "model-provider.json").exists():
            if source is None:
                raise ValueError("未找到模块的独立配置。")
            directory.mkdir(parents=True, exist_ok=True)
            if source.key_path.exists():
                shutil.copyfile(source.key_path, directory / "model-provider.key")
                os.chmod(directory / "model-provider.key", 0o600)
            config = source.public()
            self.modules[name] = ModelProvider(directory)
            self.modules[name]._save({k: config[k] for k in ("baseUrl", "api", "models", "defaultModel")})
        else:
            self.modules[name] = ModelProvider(directory)
        return self.modules[name]

    def module(self, name, create=False):
        with self.lock:
            route = self._route(name)
            if route["mode"] == "independent":
                return self._independent(name)
            if create and (name != "script" or route["mode"] != "global"):
                config = self._read()
                provider = self._independent(name, self.module(name))
                if "moduleRoutes" in config:
                    config["moduleRoutes"][name] = {"mode": "independent"}
                    self._save(config)
                return provider
            if route["mode"] == "storyboard":
                return self.module("storyboard")
            if route["mode"] == "model":
                # Share the live connection and key file, overriding only model selection.
                provider = copy(self)
                provider.selected_model = route["model"]
                return provider
            return self

    def settings(self):
        with self.lock:
            routes = {}
            for name in TEXT_MODULES:
                route = dict(self._route(name))
                if (self.root / "model-modules" / name / "model-provider.json").is_file():
                    route["independent"] = self._independent(name).public()
                routes[name] = route
            return {"global": self.public(), "modules": routes, "shotConcurrency": self.storyboard_concurrency()}

    def preview_models(self, data):
        name = data.get("source", "global")
        with self.lock:
            if name != "global" and name not in TEXT_MODULES:
                raise ValueError("未知模型模块。")
            if name == "global":
                provider = self
            elif (self.root / "model-modules" / name / "model-provider.json").exists():
                provider = self._independent(name)
            else:
                provider = self.module(name)
        return provider.discover(dict(data, preview=True), audio=name == "transcription")

    def _apply_settings(self, data, image_fallback):
        # Run on a private staging copy. No active configuration changes until all validation passes.
        routes = {name: self._route(name) for name in TEXT_MODULES}
        changes = data.get("modules", {})
        if not isinstance(changes, dict) or not set(changes).issubset(TEXT_MODULES):
            raise ValueError("未知模型模块。")
        # Seed new independent modules before editing any parent connection.
        for name, route in changes.items():
            if not isinstance(route, dict):
                raise ValueError("模块配置格式错误。")
            if route.get("mode") == "independent":
                self._independent(name, self.module(name))
        for name, route in changes.items():
            mode = route.get("mode")
            if mode == "independent":
                connection = route.get("connection")
                if not isinstance(connection, dict):
                    raise ValueError("请填写独立连接配置。")
                saved = self._independent(name).save_connection(connection)
                if not saved["hasApiKey"] or not saved["defaultModel"]:
                    raise ValueError("请填写独立连接的密钥并选择模型。")
            elif mode == "model":
                if not isinstance(route.get("model"), str) or not MODEL_ID.fullmatch(route["model"]):
                    raise ValueError("请选择要使用的模型。")
            elif mode != "global" and not (mode == "storyboard" and name in ("agent", "auditor", "transcription")):
                raise ValueError("不支持的配置方式。")
            routes[name] = {"mode": mode}
            if mode == "model":
                routes[name]["model"] = route["model"]
        if "global" in data:
            saved = self.save_connection(data["global"])
            if not saved["hasApiKey"] or not saved["defaultModel"]:
                raise ValueError("请填写全局连接的密钥并选择默认模型。")
        if changes or "global" in data:
            public = self.public()
            for name, route in routes.items():
                if route["mode"] == "model" and route["model"] not in public["models"]:
                    raise ValueError(f"全局连接缺少模型 {route['model']}，请重新选择。")
                if name in changes and route["mode"] in ("global", "model") and not (
                    public["hasApiKey"] and public["defaultModel"]
                ):
                    raise ValueError("请先完成全局模型配置。")
            self._save(dict(self._read(), moduleRoutes=routes))
        if "shotConcurrency" in data:
            self.save_storyboard_concurrency(data)
        if "voice" in data:
            self.save_voice_settings(data["voice"])
        if "cover" in data:
            self.save_image_connection(data["cover"], image_fallback)

    def save_settings(self, data, image_fallback=None):
        for key in ("global", "voice", "cover"):
            if key in data and not isinstance(data[key], dict):
                raise ValueError("模型设置格式错误。")
        with self.lock, tempfile.TemporaryDirectory(dir=self.root) as temp:
            stage = Path(temp)
            files = [self.config_path, self.key_path, self.dashscope_key_path, self.image_config_path]
            for name in TEXT_MODULES:
                folder = self.root / "model-modules" / name
                files.extend([folder / "model-provider.json", folder / "model-provider.key"])
            originals = {}
            for path in files:
                if path.is_file():
                    originals[path] = path.read_bytes()
                    dest = stage / path.relative_to(self.root)
                    dest.parent.mkdir(parents=True, exist_ok=True)
                    shutil.copyfile(path, dest)
                    dest.chmod(0o600)
            ModelProvider(stage)._apply_settings(data, image_fallback)
            committed = []
            try:
                for path in reversed(files):
                    dest = stage / path.relative_to(self.root)
                    if not dest.exists() or dest.read_bytes() == originals.get(path):
                        continue
                    path.parent.mkdir(parents=True, exist_ok=True)
                    dest.replace(path)
                    committed.append(path)
            except OSError:
                for path in reversed(committed):
                    if path in originals:
                        backup = stage / path.relative_to(self.root)
                        backup.write_bytes(originals[path])
                        backup.chmod(0o600)
                        backup.replace(path)
                    else:
                        path.unlink(missing_ok=True)
                raise
            self.modules.clear()
            return self.settings()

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

    def _default_model(self, config):
        if getattr(self, "selected_model", None):
            return self.selected_model
        model = config.get("defaultModel")
        legacy = config.get("visibleModels") or []
        if isinstance(model, str) and model and (model in config.get("models", []) or model in legacy):
            return model
        # Older settings stored a list, and the first entry was the UI fallback.
        return next((item for item in legacy if isinstance(item, str) and MODEL_ID.fullmatch(item)), "")

    def public(self):
        with self.lock:
            config = self._read()
            model = self._default_model(config)
            return {"baseUrl": config["baseUrl"], "api": config.get("api", "openai-responses"),
                    "hasApiKey": self.key_path.is_file(), "models": config.get("models", []),
                    "visibleModels": [model] if model else [], "defaultModel": model}

    def voice_public(self):
        with self.lock:
            return {"hasApiKey": self.dashscope_key_path.is_file(),
                    "model": self._read().get("voiceModel", DEFAULT_VOICE_MODEL), "models": VOICE_MODELS}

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
            return min(value, MAX_SHOT_CONCURRENCY) if type(value) is int and value >= 1 else DEFAULT_SHOT_CONCURRENCY

    def save_storyboard_concurrency(self, data):
        value = data.get("shotConcurrency")
        if type(value) is not int or not 1 <= value <= MAX_SHOT_CONCURRENCY:
            raise ValueError(f"分镜并行数量须为 1–{MAX_SHOT_CONCURRENCY} 的整数。")
        with self.lock:
            config = self._read()
            config["shotConcurrency"] = value
            self._save(config)
        return {"shotConcurrency": value}

    def save_voice_settings(self, data):
        key = data.get("apiKey", "")
        model = data.get("model")
        if not isinstance(key, str) or len(key) > 4096 or "\n" in key or "\r" in key or ("apiKey" in data and not key.strip()):
            raise ValueError("请输入有效的百炼 API Key。")
        if "model" in data and model not in VOICE_MODELS:
            raise ValueError("请选择可用的配音模型。")
        with self.lock:
            if key:
                temporary = self.dashscope_key_path.with_suffix(".key.tmp")
                fd = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
                with os.fdopen(fd, "w", encoding="utf-8") as stream:
                    stream.write(key.strip() + "\n")
                os.chmod(temporary, 0o600)
                temporary.replace(self.dashscope_key_path)
            if model:
                config = self._read()
                config["voiceModel"] = model
                self._save(config)
            return self.voice_public()

    def save_connection(self, data):
        base_url = self.normalize_base_url(data.get("baseUrl"))
        api = data.get("api", "openai-responses")
        if api not in ("openai-responses", "openai-completions"):
            raise ValueError("请选择 Responses API 或 Chat Completions API。")
        key = data.get("apiKey", "")
        if not isinstance(key, str) or len(key) > 4096 or "\n" in key or "\r" in key:
            raise ValueError("API 密钥长度无效。")
        with self.lock:
            config = self._read()
            endpoint_changed = base_url != config.get("baseUrl")
            models = [] if endpoint_changed else config.get("models", [])
            current = "" if endpoint_changed else self._default_model(config)
            if isinstance(data.get("models"), list):
                models = list(dict.fromkeys(m for m in data["models"]
                                            if isinstance(m, str) and MODEL_ID.fullmatch(m)))
            if "defaultModel" in data:
                selected = data["defaultModel"]
                if not isinstance(selected, str) or (selected and selected not in models and
                                                      (selected != current or "models" in data)):
                    raise ValueError("模型列表已更新，请重新获取后再保存。")
            elif "visibleModels" in data:
                selected = self._legacy_selection(data, models, current)
            else:
                selected = current if current in models or ("models" not in data and not endpoint_changed) else ""
            config.update(baseUrl=base_url, api=api, models=models, defaultModel=selected)
            config.pop("visibleModels", None)
            if data.get("clearApiKey") or (endpoint_changed and not key.strip()):
                self.key_path.unlink(missing_ok=True)
            elif key.strip():
                self.key_path.parent.mkdir(parents=True, exist_ok=True)
                fd = os.open(self.key_path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
                with os.fdopen(fd, "w", encoding="utf-8") as stream:
                    stream.write(key.strip() + "\n")
                os.chmod(self.key_path, 0o600)
            if selected and selected not in models:
                config["models"] = [*models, selected]
            self._save(config)
            return self.public()

    def _fetch_remote_models(self, base_url, key, *, audio=False):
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
        markers = tuple(m for m in NON_TEXT_MARKERS if not audio or m != "audio")
        model_ids = []
        for item in payload["data"]:
            model_id = item.get("id") if isinstance(item, dict) else None
            if isinstance(model_id, str) and MODEL_ID.fullmatch(model_id) and not any(
                    marker in model_id.lower() for marker in markers):
                model_ids.append(model_id)
        model_ids = sorted(set(model_ids), key=str.casefold)
        if not model_ids:
            raise ValueError("接口没有返回可用于文本生成的模型。")
        return model_ids

    def discover(self, data=None, *, audio=False):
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
                return {"models": self._fetch_remote_models(base_url, key, audio=audio)}

            base_url = config.get("baseUrl", "")
            if not base_url:
                raise ValueError("请先填写并保存 API 基础地址。")
            if not self.key_path.is_file():
                raise ValueError("请先填写并保存 API 密钥。")
            key = self.key_path.read_text(encoding="utf-8").strip()
            model_ids = self._fetch_remote_models(self.normalize_base_url(base_url), key)
            model = self._default_model(config)
            config.update(models=model_ids, defaultModel=model if model in model_ids else "")
            config.pop("visibleModels", None)
            self._save(config)
            return self.public()

    @staticmethod
    def _legacy_selection(data, models, current):
        selected = data.get("visibleModels")
        if not isinstance(selected, list) or any(not isinstance(model, str) or model not in models for model in selected):
            raise ValueError("模型列表已更新，请重新获取后再保存。")
        return current if current in selected else next(iter(selected), "")

    def save_visible_models(self, data):
        with self.lock:
            config = self._read()
            selected = self._legacy_selection(data, config.get("models", []), self._default_model(config))
            requested = data.get("defaultModel")
            config["defaultModel"] = requested if requested in data["visibleModels"] else selected
            config.pop("visibleModels", None)
            self._save(config)
            return self.public()

    def resolve_choice(self, model_id, effort):
        with self.lock:
            config = self._read()
            model = self._default_model(config)
            model_id = model_id or model
            if not isinstance(model_id, str) or not model_id or (model_id != model and model_id not in config.get("models", [])):
                raise ValueError("请先在模型设置中选择模型。")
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
            if base_url and base_url != config["baseUrl"]:
                raise ValueError("模型服务地址已变更，请重新选择模型后再试。")
            return {"id": model_id, "effort": effort, "baseUrl": base_url or config["baseUrl"],
                    "api": api or config.get("api", "openai-responses"), "keyFile": str(self.key_path)}
