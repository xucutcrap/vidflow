"""Task-local adapter for the huashu-art-motion storyboard and clip engine.

Only declarative clip specifications are accepted here.  In particular this
adapter does not execute code or shell commands supplied by a model or a style.
"""
import json
import math
import shutil
import subprocess
import sys
from pathlib import Path

from .styles import DEFAULT_SKILL_DIR


class HuashuError(ValueError):
    def __init__(self, message, diagnostic=""):
        super().__init__(message)
        self.diagnostic = diagnostic


class HuashuEngine:
    def __init__(self, skill_root=None):
        self.root = Path(skill_root or DEFAULT_SKILL_DIR).expanduser().resolve()

    def _run(self, command, *, cwd=None, timeout=180):
        try:
            result = subprocess.run(command, cwd=cwd, capture_output=True, text=True, timeout=timeout)
        except (OSError, subprocess.TimeoutExpired) as error:
            raise HuashuError("花叔动画工具无法运行或已超时，请检查依赖和任务日志。", str(error)) from error
        output = result.stdout + result.stderr
        if result.returncode:
            raise HuashuError("花叔动画检查或渲染未通过，请查看任务日志。", output)
        return output

    def lint_storyboard(self, folder, storyboard, narration):
        folder = Path(folder)
        folder.mkdir(parents=True, exist_ok=True)
        script = self.root / "scripts/storyboard_lint.py"
        if not script.is_file():
            raise HuashuError("找不到花叔镜头表检查工具，请检查 huashu-art-motion 安装。")
        table = folder / "镜头表.md"
        text = folder / "文稿.txt"
        table.write_text(storyboard, encoding="utf-8")
        text.write_text(narration, encoding="utf-8")
        try:
            report = self._run([sys.executable, str(script), str(table), "--script", str(text)])
        except HuashuError as error:
            (folder / "镜头表检查.txt").write_text(error.diagnostic, encoding="utf-8")
            raise
        (folder / "镜头表检查.txt").write_text(report, encoding="utf-8")
        return report

    def prepare(self, folder):
        source = self.root / "scripts/engine"
        if not (source / "render.py").is_file():
            raise HuashuError("找不到花叔动画引擎，请检查 huashu-art-motion 安装。")
        target = Path(folder) / "花叔引擎"
        if not target.exists():
            shutil.copytree(source, target, symlinks=False)
        return target

    def render_clip(self, folder, spec, name):
        # Restrict file references until explicitly managed task assets are supported.
        # The engine's local asset loader may otherwise expose arbitrary local files.
        if not isinstance(name, str) or not name.isascii() or not name.isalnum():
            raise HuashuError("镜头名称无效。")
        if not isinstance(spec, dict):
            raise HuashuError("动画片段格式无效。")
        duration = spec.get("duration")
        if type(duration) not in (int, float) or not math.isfinite(duration) or not 0 < duration <= 8:
            raise HuashuError("花叔参数化片段时长必须大于 0 且不超过 8 秒。")
        def no_assets(value):
            if isinstance(value, dict):
                return all(key not in ("image", "frames", "character") and no_assets(item) for key, item in value.items())
            return not isinstance(value, list) or all(no_assets(item) for item in value)
        if not no_assets(spec):
            raise HuashuError("该镜头需要素材或角色帧；当前适配器尚未接入受控素材。")
        engine = self.prepare(folder)
        schema = json.loads((engine / "clip_schema.json").read_text(encoding="utf-8"))
        if spec.get("grammar") not in schema["grammars"]:
            raise HuashuError("花叔引擎不支持该动画语法。")
        if spec.get("width") != 1080 or spec.get("height") != 1920 or spec.get("fps") != 30:
            raise HuashuError("动画片段必须使用 1080×1920、30 fps。")
        uv = shutil.which("uv")
        if not uv or not shutil.which("ffmpeg"):
            raise HuashuError("花叔渲染需要本机安装 uv 和 ffmpeg。")
        folder = Path(folder)
        spec_path = folder / f"{name}.json"
        output = folder / f"{name}.mp4"
        candidate = folder / f"{name}.partial.mp4"
        spec_path.write_text(json.dumps(spec, ensure_ascii=False, indent=2), encoding="utf-8")
        lint = self.root / "scripts/clip_lint.py"
        if not lint.is_file():
            raise HuashuError("找不到花叔片段检查工具，请检查 huashu-art-motion 安装。")
        try:
            lint_report = self._run([sys.executable, str(lint), str(spec_path.resolve())])
        except HuashuError as error:
            (folder / f"{name}-lint.log").write_text(error.diagnostic, encoding="utf-8")
            raise
        (folder / f"{name}-lint.log").write_text(lint_report, encoding="utf-8")
        try:
            report = self._run([uv, "run", "--with", "playwright", "python", str(engine / "render.py"),
                                "--spec", str(spec_path.resolve()), "--out", str(candidate.resolve())], timeout=900)
            if not candidate.is_file() or not candidate.stat().st_size:
                raise HuashuError("花叔引擎未生成有效视频。", report)
            candidate.replace(output)
        except HuashuError as error:
            (folder / f"{name}-render.log").write_text(error.diagnostic, encoding="utf-8")
            raise
        finally:
            candidate.unlink(missing_ok=True)
        (folder / f"{name}-render.log").write_text(report, encoding="utf-8")
        return output
