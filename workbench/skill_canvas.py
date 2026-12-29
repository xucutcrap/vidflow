"""Store immutable drawing programs and stream isolated, fixed-size RGB frames to the encoder."""

import hashlib
import json
import re
import subprocess as sp
import sys
import tempfile
import threading
from pathlib import Path

from . import film_fframes, film_rust
from .skill_library import check, ident, read, uid

WORKER = Path(__file__).with_name("skill_painter.py")
VERSION = hashlib.sha256(WORKER.read_bytes()).hexdigest()[:16]


def version(shot):
    return film_rust.VERSION if shot.get("language") == "rust" else VERSION


def source(root, key, language="python"):
    check(
        isinstance(key, str) and re.fullmatch("[a-f0-9]{64}", key), "绘图程序编号无效"
    )
    path = root / "programs" / (key + (".rs" if language == "rust" else ".py"))
    code = path.read_bytes()
    check(hashlib.sha256(code).hexdigest() == key, "绘图程序发生变化，已停止渲染")
    return code.decode()


def store(root, code, language="python"):
    check(
        isinstance(code, str) and 0 < len(code) <= 120000,
        f"请提交完整的 {language} 绘图程序",
    )
    if language == "rust":
        check(re.search(r"\bpub\s+fn\s+paint\s*\(", code), "请提交 pub fn paint 的完整 Rust 源码")
    body = code.encode()
    key = hashlib.sha256(body).hexdigest()
    folder = root / "programs"
    folder.mkdir(exist_ok=True)
    path = folder / (key + (".rs" if language == "rust" else ".py"))
    if not path.exists():
        tmp = folder / (uid() + ".tmp")
        tmp.write_bytes(body)
        tmp.replace(path)
    return key


def assemble(root, spec, group, result, language="python"):
    from . import skill_engine as engine

    width, height = spec["width"], spec["height"]
    layers = result["objects"]
    check(
        isinstance(layers, list) and 2 <= len(layers) <= 100, "需分别定义背景和独立对象"
    )
    objects = []
    for item in layers:
        key = ident(item["id"])
        x, y, w, h = map(float, item["box"])
        check(
            key not in ("caption", "host", "material")
            and 1 <= w <= width * 2
            and 1 <= h <= height * 2,
            "请检查对象名称和绘制尺寸",
        )
        if not objects:
            check(
                w / 2 >= max(x, width - x) and h / 2 >= max(y, height - y),
                "首个对象须覆盖完整画幅",
            )
        objects.append(
            engine.obj(
                key,
                str(item["name"])[:60],
                x * 1080 / width,
                y * 1920 / height,
                w * 1080 / width,
                h * 1920 / height,
                "paint",
                item.get("color", ""),
                str(item.get("text", ""))[:180],
            )
        )
    cues, views = group["cues"], result["cinema"]
    check(len(cues) == len(views), "每条字幕需要一个子镜头")
    cinema = []
    for (i, frame, _), view in zip(cues, views):
        check(view["cue"] == i, "镜头编号与字幕不一致")
        cinema.append(
            {
                "frame": frame,
                "camera": view["camera"],
                "zoom": view.get("zoom", 1),
                "focus": view.get("focus", ""),
                "hide": view.get("hide", []),
            }
        )
    check(
        any(o["id"] not in cut["hide"] for o in objects[1:] for cut in cinema),
        "所有主体均已隐藏",
    )
    sub = engine.caption(cues[0][2])
    sub["following"] = [c[2] for c in cues[1:]]
    sub["color"] = result.get("captionColor", "#FFFFFF")
    effects = result.get("fx", [])
    check(
        isinstance(effects, list)
        and len(effects) <= 100
        and all(
            isinstance(at, (int, float))
            and 0 <= at < group["duration"]
            and name in ("按键", "落子", "翻页", "提示", "风浪")
            for at, name in effects
        ),
        "请检查音效事件",
    )
    return {
        "id": uid(),
        "scene": "layers",
        "program": store(root, result["code"], language),
        **({"language": "rust"} if language == "rust" else {}),
        "canvas": [width, height],
        "camera": cinema[0]["camera"],
        "cinema": cinema,
        "objects": objects + [sub],
        "fx": effects,
        "title": group["title"],
        "action": group["action"],
        "offset": group["offset"],
        "duration": group["duration"],
        "voice": "".join(c[2] for c in cues),
        "depends": [],
    }


def encode(root, folder, shot, spec, args):
    check(sys.platform == "darwin", "当前绘制沙箱需要 macOS")
    manifest = read(root / "manifest.json")
    check(manifest.get("engine") in ("layers", "gouache"), "该工程未启用代码绘制")
    package = (
        str((root / "skill-snapshot").resolve())
        if "script" in manifest.get("grants", [])
        else None
    )
    composite = film_fframes.selected(spec)
    art = shot
    if composite:
        # Keep the original paint program and cue boundaries. FFrames performs
        # the camera transform and draws captions outside the sandbox.
        art = film_fframes.without_caption(shot)
        art["cinema"] = [dict(cut, camera="停", zoom=1) for cut in shot["cinema"]]
    payload = {
        "code": source(root, shot["program"]),
        "shot": art,
        "spec": spec,
        "package": package,
    }
    # No project path, env secrets or inherited descriptors enter the sandbox.
    with tempfile.TemporaryFile() as request, tempfile.TemporaryFile() as errors:
        request.write(json.dumps(payload, ensure_ascii=False).encode())
        request.seek(0)
        with sp.Popen(
            [sys.executable, "-I", "-B", WORKER],
            cwd=folder,
            env={"LANG": "en_US.UTF-8"},
            stdin=request,
            stdout=sp.PIPE,
            stderr=errors,
        ) as worker:
            timer = threading.Timer(min(480, 30 + shot["duration"] * 8), worker.kill)
            timer.start()
            try:
                encoded = None
                if composite:
                    frames = round(shot["duration"] * spec["fps"])
                    try:
                        film_fframes.encode(folder, shot, spec, range(frames), args, painting=worker.stdout)
                    except ValueError as exc:
                        # Keep actionable painter errors for the existing repair loop.
                        if errors.tell():
                            errors.seek(max(0, errors.tell() - 1100))
                            raise ValueError("隔离绘制失败 " + errors.read(1100).decode(errors="replace")) from exc
                        raise
                else:
                    encoded = sp.run(
                        args,
                        cwd=folder,
                        stdin=worker.stdout,
                        stdout=sp.DEVNULL,
                        stderr=sp.PIPE,
                        timeout=500,
                        check=False,
                    )
                worker.stdout.close()
                status = worker.wait(timeout=5)
            finally:
                timer.cancel()
                if worker.poll() is None:
                    worker.kill()
            errors.seek(max(0, errors.tell() - 1100))
            message = errors.read(1100).decode(errors="replace")
            check(
                status == 0 and (encoded is None or encoded.returncode == 0),
                "隔离绘制失败 "
                + (
                    message
                    or (encoded and encoded.stderr.decode(errors="replace")[-500:])
                    or "执行超时"
                ),
            )
