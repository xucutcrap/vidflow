"""Compile model-authored Rust in Seatbelt and run only wasm32 guest code."""

import hashlib
import json
import os
import select
import shutil
import signal
import subprocess as sp
import tempfile
from functools import lru_cache
from pathlib import Path

from . import film_fframes
from .skill_library import check, uid

GUEST = Path(__file__).resolve().parent / "fframes/guest"
API = GUEST / "api.rs"
RUNNER = GUEST / "run.mjs"
SANDBOX = Path("/usr/bin/sandbox-exec")
TARGET = "wasm32-unknown-unknown"
VERSION = hashlib.sha256(API.read_bytes() + RUNNER.read_bytes() + Path(__file__).read_bytes()).hexdigest()
FRAME_TIMEOUT = 8
INSTALL = "请安装 Rust、Node.js 22+ 并运行 rustup target add wasm32-unknown-unknown"


@lru_cache(maxsize=1)
def toolchain():
    rustc = shutil.which("rustc") or Path.home() / ".cargo/bin/rustc"
    root = Path(sp.check_output([rustc, "--print", "sysroot"], timeout=5, text=True).strip()).resolve()
    node = shutil.which("node")
    check(node and int(sp.check_output([node, "-p", "process.versions.node.split('.')[0]"], timeout=5)) >= 22
          and SANDBOX.is_file() and (root / "bin/rustc").is_file()
          and any((root / "lib/rustlib" / TARGET / "lib").glob("libstd-*.rlib")), INSTALL)
    return root, node


def require():
    try:
        toolchain()
    except (OSError, sp.SubprocessError) as exc:
        raise ValueError(INSTALL) from exc


def available():
    try:
        require()
        return True
    except ValueError:
        return False


def compile_scene(root, key):
    from .skill_canvas import source

    code = source(root, key, "rust")
    tc, _ = toolchain()
    compiler = tc / "bin/rustc"
    stamp = f"{VERSION}-{tc.name}-{compiler.stat().st_mtime_ns}-{key}"
    cache = (root / "programs").resolve() / (hashlib.sha256(stamp.encode()).hexdigest() + ".wasm")
    if cache.is_file():
        return cache
    # No Cargo, build scripts, inherited secrets or project files. The linker is
    # bundled with rustc. Let the OS constrain even compile-time macro expansion.
    with tempfile.TemporaryDirectory() as tmp, tempfile.TemporaryFile() as errors:
        work = Path(tmp).resolve()
        shutil.copyfile(API, work / "api.rs")
        (work / "scene.rs").write_text("use super::{Canvas, Object, Frame};\n" + code)
        profile = """(version 1)(deny default)(import "dyld-support.sb")
            (allow sysctl-read)(allow process-fork)
            (allow process-exec (subpath (param "TOOLCHAIN")))
            (allow file-read* file-map-executable (subpath (param "TOOLCHAIN"))
                (subpath "/System/Library") (subpath "/usr/lib"))
            (allow file-read* (literal "/dev/random") (literal "/dev/urandom"))
            (allow file-read* file-write* (subpath (param "WORK")) (literal "/dev/null"))"""
        args = ["/bin/sh", "-c", 'ulimit -t 18 -f 32768 -c 0 || exit 1; exec "$@"', "compiler",
                SANDBOX, "-D", f"WORK={work}", "-D", f"TOOLCHAIN={tc}", "-p", profile,
                compiler, "api.rs", "--crate-type=cdylib", "--edition=2021", "--target=" + TARGET,
                "--error-format=short", "-Awarnings", "-Copt-level=1", "-Cpanic=abort",
                "-Clink-arg=--max-memory=33554432", "-o", "scene.wasm"]
        with sp.Popen(args, cwd=work, env={"TMPDIR": str(work), "PATH": str(tc / "bin")},
                      stdin=sp.DEVNULL, stdout=sp.DEVNULL, stderr=errors, start_new_session=True) as compiler_job:
            try:
                status = compiler_job.wait(timeout=25)
            except sp.TimeoutExpired as exc:
                os.killpg(compiler_job.pid, signal.SIGKILL)
                raise ValueError("Rust 编译超时，请简化代码") from exc
        if status:
            errors.seek(0)
            reason = errors.read(1100).decode(errors="replace").replace(str(work), "[临时目录]")
            reason = reason.replace(str(tc), "[Rust]").replace(str(Path.home()), "~")
            raise ValueError("Rust 编译失败 " + (reason or "资源超限或编译环境不可用"))
        output = work / "scene.wasm"
        check(output.stat().st_size <= 4194304, "Rust 程序过大，请简化绘制")
        tmp_path = cache.with_suffix("." + uid() + ".tmp")
        shutil.copyfile(output, tmp_path)
        tmp_path.replace(cache)
    return cache


def encode(root, folder, shot, spec, args, *, at=None):
    check(film_fframes.selected(spec), "Rust 分镜需要 FFrames")
    module = compile_scene(root, shot["program"])
    _, node = toolchain()
    w, h = shot["canvas"]
    objects = [o for o in shot["objects"] if o["shape"] == "paint" and not o.get("hidden")]
    layers = [dict(id=o["id"], text=o.get("text", ""), w=o["w"] * w / 1080, h=o["h"] * h / 1920,
                   color=int((o.get("color") or "#000000")[1:], 16)) for o in objects]
    count = round(shot["duration"] * spec["fps"])
    frames = range(count) if at is None else [at]
    request = dict(objects=layers, cuts=shot["cinema"], frames=count, fps=spec["fps"],
                   start=frames[0], count=len(frames))
    cmd = [node, "--max-old-space-size=96", "--wasm-max-mem-pages=512",
           "--wasm-max-table-size=65536", RUNNER, module]
    with tempfile.TemporaryFile() as data, tempfile.TemporaryFile() as errors:
        data.write(json.dumps(request).encode())
        data.seek(0)
        with sp.Popen(cmd, cwd=folder, env={}, stdin=data, stdout=sp.PIPE, stderr=errors, bufsize=0) as worker:
            buffer = bytearray()

            def artwork(n):
                while b"\n" not in buffer:
                    check(select.select([worker.stdout], [], [], FRAME_TIMEOUT)[0], "Rust 单帧执行超时")
                    chunk = os.read(worker.stdout.fileno(), 65536)
                    if not chunk:
                        errors.seek(0)
                        raise ValueError(f"Rust 第 {n + 1} 帧绘制失败 " + errors.read(800).decode(errors="replace"))
                    buffer.extend(chunk)
                    check(len(buffer) <= 2500000, "Rust 单帧输出过大")
                line, _, rest = buffer.partition(b"\n")
                buffer[:] = rest
                return "".join(film_fframes.layer(o, spec, n / count, drawing=art, canvas=shot["canvas"])
                               for o, art in zip(objects, json.loads(line), strict=True) if art)

            try:
                film_fframes.encode(folder, shot, spec, frames, args, artwork=artwork)
                check(worker.wait(timeout=5) == 0, "Rust 绘制异常退出")
            finally:
                if worker.poll() is None:
                    worker.kill()
