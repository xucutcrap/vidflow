"""Immutable source trees. Library visibility and validation are separate from project pins."""

import hashlib
import json
import os
import re
import shutil
import subprocess
import tempfile
import threading
import time
import uuid
import zipfile
from pathlib import Path, PurePosixPath
from urllib.parse import unquote, urlsplit
from urllib.request import urlopen

from .tls import tls_context

ROOT = Path(__file__).resolve().parents[1]
GOUACHE = ROOT / "gouache-story-video"
LIMIT = 512 * 1024**2
LOCK = threading.RLock()


def uid():
    return uuid.uuid4().hex[:16]


def check(ok, message):
    if not ok:
        raise ValueError(message)


def ident(value):
    check(isinstance(value, str) and re.fullmatch("[a-zA-Z0-9_-]{1,64}", value), "标识无效")
    return value


def read(path):
    return json.loads(path.read_text())


def save(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    temp = path.with_suffix("." + uid() + ".tmp")
    temp.write_text(json.dumps(value, ensure_ascii=False, indent=2, allow_nan=False))
    os.replace(temp, path)


def digest(path):
    with path.open("rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()


def relative(name):
    p = PurePosixPath(name)
    check(
        name
        and p.parts
        and not p.is_absolute()
        and ".." not in p.parts
        and "\\" not in name
        and not any(s.startswith(".") or s.endswith(".key") for s in p.parts)
        and not re.search(r"[\x00-\x1f:]", name),
        "文件路径无效或包含隐藏文件",
    )
    return str(p)


def copy(source, target):
    shutil.copytree(source, target, ignore=shutil.ignore_patterns(".*", "__pycache__", "*.key"))


def receive(root, stream, size, name):
    check(0 < size <= LIMIT, "文件大小须在 512 MiB 以内")
    ext = Path(name).suffix.lower() or ".bin"
    check(re.fullmatch(r"\.[a-z0-9]{1,12}", ext), "请保留文件扩展名")
    key = uid() + ext
    root.mkdir(exist_ok=True, parents=True)
    with (root / key).open("xb") as file:
        while size:
            chunk = stream.read(min(size, 1 << 20))
            check(chunk, "上传中断")
            file.write(chunk)
            size -= len(chunk)
    return {"key": key}


def upload(root, key):
    check(isinstance(key, str) and re.fullmatch(r"[0-9a-f]{16}\.[a-z0-9]{1,12}", key), "素材编号无效")
    path = root / key
    check(path.is_file(), "请重新上传素材")
    return path


def unpack(file, target, sub=""):
    try:
        with zipfile.ZipFile(file) as archive:
            items = [
                i
                for i in archive.infolist()
                if not i.is_dir()
                and "__MACOSX" not in i.filename
                and not any(p.startswith(".") and p != ".." for p in PurePosixPath(i.filename).parts)
            ]
            check(
                len(items) < 4000 and sum(i.file_size for i in items) <= LIMIT, "解压后文件过多或超过 512 MiB"
            )
            for item in items:
                relative(item.filename)
            roots = [
                PurePosixPath(i.filename).parent for i in items if PurePosixPath(i.filename).name == "SKILL.md"
            ]
            if sub:
                roots = [p for p in roots if "/".join(p.parts[1:]) == sub]
            check(roots, "未找到 SKILL.md，请检查目录或 GitHub 分支")
            roots.sort(key=lambda p: len(p.parts))
            check(
                len(roots) == 1 or len(roots[1].parts) > len(roots[0].parts), "包含多个 Skill，请指定具体子目录"
            )
            for item in items:
                name = PurePosixPath(item.filename)
                if name.is_relative_to(roots[0]):
                    out = target / relative(str(name.relative_to(roots[0])))
                    out.parent.mkdir(parents=True, exist_ok=True)
                    with archive.open(item) as src, out.open("xb") as dst:
                        shutil.copyfileobj(src, dst)
    except zipfile.BadZipFile as error:
        raise ValueError("ZIP 损坏或格式不支持") from error


def github(url, target):
    m = re.fullmatch(
        r"https://github\.com/([\w.-]+)/([\w.-]+)(?:/(?:blob|tree)/([\w.-]+)(?:/([^?#]+))?)?/?", url
    )
    check(
        m and all(v not in (".", "..") for v in m.groups()[:3]), "请输入公开 GitHub 仓库、目录或 SKILL.md 地址"
    )
    owner, repo, ref, sub = m.groups()
    sub = unquote(sub or "").removesuffix("SKILL.md").rstrip("/")
    with tempfile.TemporaryDirectory() as tmp:
        try:
            with urlopen(
                f"https://codeload.github.com/{owner}/{repo.removesuffix('.git')}/zip/{ref or 'HEAD'}",
                timeout=45,
                context=tls_context(),
            ) as r:
                file = Path(tmp) / "repo.zip"
                with file.open("wb") as out:
                    while chunk := r.read(1 << 20):
                        check(out.tell() + len(chunk) <= LIMIT, "仓库过大，请仅上传 Skill 目录")
                        out.write(chunk)
            unpack(file, target, sub)
            with zipfile.ZipFile(file) as archive:
                return url + " @ " + (archive.comment.decode(errors="replace")[:40] or digest(file))
        except OSError as exc:
            raise ValueError("GitHub 下载失败，请检查地址或导入本地 ZIP") from exc


def inspect(source, data):
    files = sorted(p.relative_to(source).as_posix() for p in source.rglob("*") if p.is_file())
    doc = source / "SKILL.md"
    check(doc.is_file() and doc.stat().st_size <= 500000, "需要 UTF-8 编码的 SKILL.md（最多 500 KB）")
    rules = doc.read_text(encoding="utf-8-sig")
    check(rules.strip(), "制作规则不能为空")
    gaps, risks, deps = [], set(), {"ffmpeg", "ffprobe", "say"}
    native = "assets/engine/film.cpp" in files and "references/example-cat/custom.hpp" in files
    adapter = "scripts/vidflow.js" in files
    if native or adapter:
        deps.add("clang++")
    else:
        import importlib.util
        import sys
        deps.add("Python · Pillow · macOS 沙箱")
        if sys.platform != "darwin" or importlib.util.find_spec("PIL") is None:
            gaps.append({"path": "", "why": "隔离绘制需要 macOS，并在启动工作台的 Python 环境安装 Pillow"})
    if adapter:
        deps.add("swiftc")
        risks.add("运行独立 JS 绘图脚本")
    if native:
        for name in [
            "assets/engine/film.cpp",
            "references/example-cat/custom.hpp",
            "assets/engine/paint",
            "scripts/score.py",
            "scripts/film_gate.py",
        ]:
            if name in files and digest(source / name) != digest(GOUACHE / name):
                gaps.append({"path": name, "why": "与已审阅水粉引擎不匹配，请提供兼容原件或转换成规则型 Skill"})
    required = set()
    if native:
        required.update(
            [
                "assets/engine/paint",
                "references/example-cat/plan.json",
                "scripts/score.py",
                "scripts/film_gate.py",
            ]
        )
    for file in files:
        path = source / file
        if path.suffix.lower() == ".md" and path.stat().st_size < 600000:
            for link in re.findall(r"\]\(([^)\s]+)\)", path.read_text(errors="replace")):
                link = unquote(link.split("#")[0])
                if not link or urlsplit(link).scheme:
                    continue
                dest = (path.parent / link).resolve()
                if not dest.is_relative_to(source.resolve()):
                    gaps.append({"path": "", "why": f"{file} 引用包外路径 {link}，请改为相对路径"})
                elif not dest.exists():
                    required.add(str(dest.relative_to(source.resolve())))
                    gaps.append(
                        {
                            "path": str(dest.relative_to(source.resolve())),
                            "why": f"{file} 引用的制作资料，可上传替代文件",
                        }
                    )
        if file.endswith(("requirements.txt", "package.json")):
            deps.add(file)
        if file.startswith("scripts/") or path.suffix in (".sh", ".py", ".mjs", ".js", ".cpp"):
            risks.add("自带脚本")
            with path.open("rb") as src:
                body = src.read(200000).decode(errors="ignore")
            for regex, desc in [
                (r"https?://|requests\.|urlopen|curl ", "外部网络"),
                (r"pip install|npm i|brew install", "安装依赖"),
                (r"~/|/Users/|expanduser", "额外目录"),
            ]:
                if re.search(regex, body):
                    risks.add(desc)
    gaps.extend(
        {"path": f, "why": "原生引擎必需文件"}
        for f in required - set(files)
        if not any(g["path"] == f for g in gaps)
    )
    if re.search(
        r"(?:仅|只|only).{0,18}(?:mp4|整片|合成视频)|不可编辑|无(?:法|对象).{0,5}分层|flattened",
        rules,
        re.IGNORECASE,
    ):
        gaps.append(
            {"path": "", "why": "仅有合成输出，无法建立独立对象映射。请补充可分层绘制规则或可编辑源工程。"}
        )
    for dep in sorted(deps):
        if " · " not in dep and "/" not in dep and dep not in files and not shutil.which(dep):
            gaps.append({"path": "", "why": f"本机缺少 {dep}，安装后重新检查"})
    if not (data / "skill-env/bin/python").exists():
        gaps.append(
            {"path": "", "why": "需在独立环境安装 NumPy 和 OpenCV，用于原生混音与验收", "install": True}
        )
    fps = re.search(r"(?<![0-9])(24|25|30|50|60)\s*(?:fps|帧每秒|帧/秒)", rules, re.IGNORECASE)
    rate = re.search(r"(\d+(?:\.\d+)?)\s*倍(?:速)?", rules)
    speed = float(rate[1]) if rate else 1
    defaults = {"fps": int(fps[1]) if fps else 60 if native else 30, "speed": speed if 0.5 <= speed <= 2 else 1}
    scopes = [s for s in ("文案", "分镜", "画风", "绘图", "动画", "剪辑", "字幕", "声音", "验收") if s in rules]
    return {
        "files": files,
        "rules": rules,
        "engine": "gouache" if native else "javascript" if adapter else "layers",
        "gaps": gaps,
        "scopes": scopes,
        "defaults": defaults,
        "dependencies": sorted(deps),
        "permissions": sorted(risks),
        "adaptation": "原生 Core Graphics · 独立对象映射与逐镜编码"
        if native
        else "JavaScriptCore · 授权后调用 scripts/vidflow.js 生成分层镜头"
        if adapter
        else "Agent 按需查阅资料，在 macOS 沙箱中编写并运行 Python 绘图程序，逐镜看图修正",
        "fingerprint": hashlib.sha256(
            json.dumps([(f, digest(source / f)) for f in files]).encode()
        ).hexdigest(),
    }


def reference_rules(blueprint):
    """Turn an existing analysis into portable directions, without the source transcript or timeline."""
    identity = blueprint.get("identity") or {}
    visual = blueprint.get("visualSystem") or {}
    motion = visual.get("motionGuide") or {}
    editing = blueprint.get("editingGrammar") or {}
    voice = blueprint.get("narrationSystem") or {}
    contracts = blueprint.get("contracts") or {}
    name = identity.get("name") or "参考片风格"
    lines = [f"# {name}", "", identity.get("tagline") or visual.get("visualNotes") or "沿用参考片的画风与镜头语言。"]

    def section(title, *notes):
        notes = list(dict.fromkeys(note.strip() for note in notes if note and note.strip()))
        if notes:
            lines.extend(["", f"## {title}", *("- " + note for note in notes)])

    def settings(label, values):
        if values:
            return label + " · " + "，".join(f"{key} {value}" for key, value in values.items())

    section("文案与声音", contracts.get("scriptPromptBlock"), voice.get("hookFormula"),
            "、".join(voice.get("narrativeArc") or []), voice.get("sentenceStyle"),
            "；".join(voice.get("avoidPatterns") or []))
    section("分镜与构图", contracts.get("storyboardPromptBlock"), editing.get("hookStructure"),
            motion.get("composition"), contracts.get("cinemaPromptBlock"),
            *(f"{shot['name']} · {shot['usage']}" for shot in editing.get("shotTypes", []) if shot.get("usage")))
    section("画风与分层绘图", visual.get("visualNotes"), visual.get("motifStyle"),
            settings("配色", visual.get("palette")), motion.get("drawing"), motion.get("texture"), motion.get("parts"))
    section("动画与剪辑", editing.get("pacingSummary"), editing.get("motionLanguage"),
            motion.get("animation"), editing.get("transitionStyle"), motion.get("continuity"))
    section("标题与字幕", settings("标题", visual.get("typography")), settings("字幕", visual.get("captionStyle")),
            motion.get("captions"))
    section("手动校正", *(row[field] for row in (blueprint.get("evidence") or {}).get("segments", [])
                          for field in row.get("manualFields", []) if isinstance(row.get(field), str)))
    section("试片与验收", motion.get("avoid"), *(identity.get("replicaChecklist") or []),
            "用新主题制作试片，核对画风、镜头衔接和字幕可读性。参考帧只用于对照，不直接贴入成片。")
    return name, "\n".join(lines) + "\n"


class Library:
    def __init__(self, data):
        self.data = data
        self.root = data / "skills"
        self.uploads = data / "skill-uploads"
        self.root.mkdir(parents=True, exist_ok=True)
        with LOCK:
            self.reference_ids = {}
            for path in self.root.glob("*/meta.json"):
                self._index_reference(read(path))
            for key, title in [("free", "跟随创意"), ("gouache", "水粉叙事动画")]:
                if not (self.root / key / "meta.json").exists():
                    self.create(
                        {
                            "name": title,
                            "rules": "根据当次创意制定全片视觉约定，围绕主题创作独立可编辑对象。保持角色、配色和字幕一致，检查所有切点。",
                        },
                        builtin=key,
                    )

    def get(self, key):
        return read(self.root / ident(key) / "meta.json")

    def put(self, entry):
        save(self.root / entry["id"] / "meta.json", entry)
        self._index_reference(entry)

    def _index_reference(self, entry):
        ref = entry.get("referenceId")
        if ref:
            if not entry.get("deleted"):
                self.reference_ids[ref] = entry["id"]
            elif self.reference_ids.get(ref) in (None, entry["id"]):
                self.reference_ids[ref] = None

    def version(self, entry, num):
        check(1 <= int(num) <= len(entry["versions"]), "Skill 版本不存在")
        return entry["versions"][int(num) - 1]

    def source(self, key, num):
        return self.root / ident(key) / str(int(num)) / "source"

    def list(self):
        return [entry for f in sorted(self.root.glob("*/meta.json")) if not (entry := read(f)).get("deleted")]

    def sync_reference(self, item_id, blueprint, frames):
        name, rules = reference_rules(blueprint)
        with tempfile.TemporaryDirectory() as tmp:
            refs = Path(tmp) / "references"
            refs.mkdir()
            for index, frame in enumerate(frames):
                shutil.copyfile(frame, refs / f"frame-{index + 1:02d}.jpg")
            return self.create({"name": name, "rules": rules, "origin": "参考片拆解"},
                               prepared=Path(tmp), reference_id=item_id)

    def create(self, d, builtin=None, base=None, prepared=None, reference_id=None):
        key = builtin or uid()
        if base and d.get("update"):
            key = base[0]
            check(key != "free", "跟随创意仅支持另存为新 Skill")
        with tempfile.TemporaryDirectory(dir=self.root) as tmp:
            src = Path(tmp) / "source"
            origin = d.get("origin", "本地创建")
            if builtin == "gouache":
                copy(GOUACHE, src)
                origin = "内置水粉 Skill"
            elif base:
                copy(self.source(*base), src)
                origin = f"{base[0]} v{base[1]}"
            elif d.get("github"):
                origin = github(d["github"], src)
            elif prepared:
                copy(prepared, src)
            else:
                src.mkdir()
            files = d.get("files", [])
            check(
                len(files) < 4000
                and sum(upload(self.uploads, f["key"]).stat().st_size for f in files) <= LIMIT,
                "文件过多或合计超过 512 MiB",
            )
            if len(files) == 1 and files[0]["key"].endswith(".zip"):
                unpack(upload(self.uploads, files[0]["key"]), src)
            else:
                for file in files:
                    name = relative(file["name"])
                    path = src / name
                    path.parent.mkdir(parents=True, exist_ok=True)
                    shutil.copyfile(upload(self.uploads, file["key"]), path)
            if "rules" in d and builtin != "gouache":
                (src / "SKILL.md").write_text(d["rules"])
            if d.get("append"):
                with (src / "SKILL.md").open("a") as f:
                    f.write("\n\n## 新版制作要求\n" + d["append"])
            result = inspect(src, self.data)
            with LOCK:
                linked = self.reference_ids.get(reference_id)
                if linked:
                    key = linked
                if linked or (base and d.get("update")):
                    entry = self.get(key)
                else:
                    entry = {"id": key, "active": None, "disabled": False, "versions": []}
                check(not entry.get("deleted"), "原 Skill 已删除，请另存")
                if reference_id:
                    if entry.get("referenceFingerprint") == result["fingerprint"]:
                        return entry
                    entry.update(referenceId=reference_id, referenceFingerprint=result["fingerprint"])
                num = len(entry["versions"]) + 1
                dest = self.source(key, num)
                name = (d.get("name") or "").strip() or next(
                    iter(re.findall(r"^# (.+)$", result["rules"], re.MULTILINE)), "未命名 Skill"
                )
                result.update(
                    number=num,
                    name=name[:80],
                    origin=origin,
                    at=time.time(),
                    tests=[],
                    grants=[],
                    state="draft" if result["gaps"] else "ready",
                )
                if builtin == "free":
                    result.update(state="published")
                    entry["active"] = 1
                dest.parent.mkdir(parents=True, exist_ok=True)
                src.rename(dest)
                save(dest.parent / "manifest.json", result)
                entry["versions"].append(result)
                self.put(entry)
                return entry

    def manage(self, key, d):
        action = d["action"]
        num = int(d["number"])
        if action in ("edit", "copy"):
            self.version(self.get(key), num)
            return self.create({**d, "update": action == "edit"}, base=(key, num))
        if action == "install":
            check(any(g.get("install") for g in self.version(self.get(key), num)["gaps"]), "本版无需安装环境")
            check(d.get("confirm") is True, "请确认安装依赖")
            env = self.data / "skill-env"
            if not (env / "bin/python").exists():
                subprocess.run(["uv", "venv", "--python", "3.12", env], check=True)
            subprocess.run(
                ["uv", "pip", "install", "--python", env / "bin/python", "numpy", "opencv-python-headless"],
                check=True,
            )
            action = "check"
        with LOCK:
            e = self.get(key)
            v = self.version(e, num)
            check((key != "free" or action == "check") and not e.get("deleted"), "内置自由创作保留为默认选项")
            if action == "check":
                result = inspect(self.source(key, num), self.data)
                check(result["fingerprint"] == v["fingerprint"], "文件有变化，请保存为新版")
                v.update(result)
                if v["state"] in ("draft", "ready"):
                    v["state"] = "draft" if v["gaps"] else "ready"
            elif action == "grant":
                v["grants"] = [name for name in ("model", "script") if d.get(name) is True]
            elif action == "draft":
                check(v["state"] != "published", "已上架版本不能转回草稿")
                v["state"] = "draft"
            elif action == "publish":
                check(
                    v["state"] == "confirm" and not v["gaps"] and d.get("confirm") is True,
                    "需通过试片验收并人工确认",
                )
                test = v["tests"][-1]
                check(d.get("file") == test.get("file"), "试片已更新，请重新观看后确认")
                file = self.data / "films" / test["project"] / "exports" / test["file"]
                check(
                    test["passed"] and file.is_file() and digest(file) == test["sha256"],
                    "试片缺失或已变化，请重新验证",
                )
                v.update(state="published", confirmed=time.time(), baseline=test)
                e.update(active=num, disabled=False)
            elif action == "rollback":
                check(v["state"] == "published", "仅能回滚至已确认的版本")
                e["active"] = num
            elif action == "disable":
                e["disabled"] = not e["disabled"]
            elif action == "delete":
                e.update(deleted=True, disabled=True)
            else:
                raise ValueError("未知操作")
            self.put(e)
            return e

    def export(self, key, num):
        v = self.version(self.get(key), num)
        src = self.source(key, num)
        target = src.parent / "skill.zip"
        tmp = src.parent / (uid() + ".zip")
        with zipfile.ZipFile(tmp, "w", zipfile.ZIP_DEFLATED) as z:
            for name in v["files"]:
                if name != "vidflow-manifest.json":
                    z.write(src / name, name)
            z.writestr(
                "vidflow-manifest.json",
                json.dumps(
                    {
                        **v,
                        "grants": [],
                        "runtime": "macOS, clang++, Core Graphics, FFmpeg, Python 3.12 + numpy + opencv-python-headless",
                    },
                    ensure_ascii=False,
                    indent=2,
                ),
            )
        tmp.replace(target)
        return target
