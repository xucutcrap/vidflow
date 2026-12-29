"""Translate editable VidFlow layers into SVG frames for the local FFrames renderer."""

import hashlib
import subprocess
import tempfile
from functools import lru_cache
from html import escape
from pathlib import Path

from .skill_library import check

BINARY = Path(__file__).resolve().parent / "fframes/target/release/vidflow-fframes"
BUILD = "npm run build:fframes"
FONTS = {"sans": "PingFang SC", "song": "Songti SC", "kai": "Kaiti SC"}


@lru_cache(maxsize=2)
def _probe(signature):
    result = subprocess.run([BINARY, "--version"], capture_output=True, timeout=5)
    return result.returncode == 0 and result.stdout.strip() == b"vidflow-fframes 2"


def available():
    try:
        stat = BINARY.stat()
        return _probe((stat.st_ino, stat.st_size, stat.st_mtime_ns))
    except (OSError, subprocess.SubprocessError):
        return False


def require():
    check(available(), f"本机 FFrames 未就绪，请运行 {BUILD}，或选择默认引擎。")


def selected(spec):
    return spec.get("renderEngine") == "fframes"


def native_art(shot):
    """Gouache sets carry their own registered illustration and camera clocks."""
    return shot["scene"] != "layers" or any("stage" in cut for cut in shot.get("cinema", []))


def without_caption(shot):
    return dict(shot, objects=[dict(o, hidden=True) if o["id"] == "caption" else o for o in shot["objects"]])


def version():
    require()
    return (hashlib.sha256(Path(__file__).read_bytes()).hexdigest(), BINARY.stat().st_mtime_ns)


def pose(keys, progress):
    if not keys:
        return 0, 0, 0, 1
    left = list(map(float, keys[0]))
    if progress <= left[0]:
        return left[1:]
    for key in keys[1:]:
        right = list(map(float, key))
        if progress <= right[0]:
            t = (progress - left[0]) / (right[0] - left[0])
            return [a + (b - a) * t * t * (3 - 2 * t) for a, b in zip(left[1:], right[1:])]
        left = right
    return left[1:]


# Unit coordinates keep each illustration inside its editable bounding box.
SHAPES = {
    "rect": '<rect width="100" height="100"/>',
    "panel": '<rect width="100" height="100" rx="3"/>',
    "circle": '<circle cx="50" cy="50" r="50"/>',
    "ring": '<circle cx="50" cy="50" r="44" fill="none" stroke="currentColor" stroke-width="12"/>',
    "triangle": '<path d="M50 0L100 100H0Z"/>',
    "line": '<path d="M0 50H100" stroke="currentColor" stroke-width="12"/>',
    "star": '<path d="M50 0L62 34L100 36L70 60L80 98L50 76L20 98L30 60L0 36L38 34Z"/>',
    "sun": '<circle cx="50" cy="50" r="32"/><circle cx="50" cy="50" r="44" fill="none" '
           'stroke="currentColor" stroke-width="11" stroke-dasharray="8 15"/>',
    "cloud": '<path d="M20 95C-5 95 -7 48 18 44C18 4 65 -8 75 35C105 34 110 95 80 95Z"/>',
    "house": '<path d="M10 45H90V100H10Z"/><path fill="#A04C36" d="M0 46L50 0L100 46Z"/>'
             '<path fill="#FFF1C1" d="M23 57H42V76H23Z"/><path fill="#644134" d="M56 59H77V100H56Z"/>',
    "tree": '<path fill="#82553F" d="M43 50H57L60 100H40Z"/><circle cx="50" cy="36" r="36"/>'
            '<circle cx="26" cy="49" r="24"/><circle cx="74" cy="49" r="24"/>',
    "car": '<path d="M2 78V38L20 32L33 5H67L82 33L98 41V78Z"/>'
           '<path fill="#D8EDF7" d="M26 33L37 12H48V33ZM53 12H64L76 33H53Z"/>'
           '<g fill="#253444"><circle cx="22" cy="80" r="16"/><circle cx="78" cy="80" r="16"/></g>',
    "cat": '<path d="M8 45L10 0L37 20H63L90 0L92 45C115 114 -15 114 8 45Z"/>'
           '<g fill="#30231D"><circle cx="32" cy="51" r="5"/><circle cx="68" cy="51" r="5"/>'
           '<path d="M44 64H56L50 71Z"/></g>',
}
DEFAULTS = {"panel": "#FFFAEE", "tree": "#428661", "house": "#DCAE72", "cloud": "#FFFFFF",
            "sun": "#F5B942", "cat": "#E79944", "car": "#CE5340", "star": "#F6B740"}


def label(text, obj, width, height, caption):
    words = " ".join(text.split())[:180]
    if not words:
        return ""
    color = obj.get("color") or ("#FFFFFF" if caption else "#1D2733")
    font = FONTS.get(obj.get("font"), FONTS["sans"])
    size = min(height * .72, width / len(words))
    stroke = ""
    if caption:
        edge = "#131922" if sum(bytes.fromhex(color[1:])) > 400 else "#FFFFFF"
        stroke = f' stroke="{edge}" stroke-width="{size / 10}" paint-order="stroke"'
    return (f'<text y="{size * .35}" text-anchor="middle" font-family="{font}, STHeiti, sans-serif" '
            f'font-size="{size}" font-weight="600" fill="{color}"{stroke}>{escape(words)}</text>')


def layer(obj, spec, p, words=None, *, drawing=None, canvas=None):
    sx, sy = spec["width"] / 1080, spec["height"] / 1920
    w, h = float(obj["w"]) * sx, float(obj["h"]) * sy
    dx, dy, turn, zoom = pose(obj.get("poses"), p)
    x = float(obj["x"]) * sx + float(obj["dx"]) + dx + float(obj.get("travel", 0)) * p
    y = float(obj["y"]) * sy + float(obj["dy"]) + dy + float(obj.get("rise", 0)) * p
    angle = turn + float(obj.get("turn", 0)) * p
    scale = float(obj["scale"]) * zoom
    shape = obj["shape"]
    if drawing is not None:
        rx, ry = spec["width"] / canvas[0], spec["height"] / canvas[1]
        content = f'<g transform="translate({-w/2} {-h/2}) scale({rx} {ry})">{drawing}</g>'
    elif words is not None or shape == "text":
        if words is not None:
            h = min(spec["width"], spec["height"]) * .08
        content = label(words if words is not None else obj["text"], obj, w, h, words is not None)
    else:
        check(shape in SHAPES, "FFrames 不支持此图层类型")
        color = obj.get("color") or DEFAULTS.get(shape, "#3978A1")
        content = (f'<g fill="{color}" color="{color}" transform="scale({w/100} {h/100}) translate(-50 -50)">'
                   f'{SHAPES[shape]}</g>')
    return (f'<g opacity="{float(obj["opacity"])}" transform="translate({x} {y}) rotate({angle}) scale({scale})">'
            f'{content}</g>')


def svg(shot, spec, n, artwork=None):
    w, h = spec["width"], spec["height"]
    frames = round(shot["duration"] * spec["fps"])
    cuts = shot.get("cinema") or [dict(frame=0, camera=shot["camera"], hide=[], focus="", zoom=1)]
    i = next(i for i in reversed(range(len(cuts))) if cuts[i]["frame"] <= n)
    cut = cuts[i]
    end = cuts[i + 1]["frame"] if i + 1 < len(cuts) else frames
    t = (n - cut["frame"]) / max(1, end - cut["frame"] - (0 if shot.get("program") else 1))
    ease = t * t * (3 - 2 * t)
    camera = cut["camera"]
    zoom = cut["zoom"] * {"缓推": 1 + .1 * ease, "快推": 1 + .13 * min(1, t * 3),
                          "拉远": 1.1 - .1 * ease, "横移": 1.15}.get(camera, 1)
    objects = {o["id"]: o for o in shot["objects"]}
    focus = objects.get(cut["focus"], {})
    x = float(focus.get("x", 540)) / 1080 + ((ease - .5) * .12 if camera == "横移" else 0)
    y = float(focus.get("y", 960)) / 1920
    tx = w * max(1 - zoom, min(0, .5 - x * zoom))
    ty = h * max(1 - zoom, min(0, .5 - y * zoom))
    p = n / max(1, frames - 1)
    native = native_art(shot)
    if artwork is not None:
        scene = artwork(n)
    elif native or shot.get("program"):
        scene = f'<image xlink:href="painting" width="{w}" height="{h}"/>'
        if native:
            # The native paper texture and articulated sets already include the camera.
            tx, ty, zoom = 0, 0, 1
    else:
        scene = "".join(layer(o, spec, p) for k, o in objects.items()
                        if k != "caption" and k not in cut["hide"] and not o.get("asset") and not o.get("hidden"))
    sub = objects["caption"]
    if native and not sub.get("color"):
        sub = dict(sub, color="#142E4A")
    words = [sub["text"], *sub.get("following", [])][i]
    subtitle = "" if sub.get("hidden") else layer(sub, spec, p, words)
    return (f'<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="{w}" height="{h}" viewBox="0 0 {w} {h}">'
            f'<g transform="translate({tx} {ty}) scale({zoom})">{scene}</g>{subtitle}</svg>\n')


def encode(folder, shot, spec, frames, args, *, painting=None, artwork=None):
    require()
    command = [BINARY]
    # The worker can only send fixed-size pixel buffers. SVG and paths come from
    # the trusted adapter. Keep the frame schedule on disk, never the raw movie.
    if painting is not None:
        command.extend(["rgb24" if shot.get("program") else "rgba", str(spec["width"]), str(spec["height"])])
        with (folder / "composition.svgline").open("w", encoding="utf-8") as timeline:
            for n in frames:
                timeline.write(svg(shot, spec, n))
    with tempfile.TemporaryFile() as errors, subprocess.Popen(
        command, stdin=painting if painting is not None else subprocess.PIPE,
        stdout=subprocess.PIPE, stderr=errors, cwd=folder
    ) as draw:
        with subprocess.Popen(args, cwd=folder, stdin=draw.stdout, stderr=errors) as encoder:
            draw.stdout.close()
            try:
                if painting is None:
                    with draw.stdin:
                        for n in frames:
                            draw.stdin.write(svg(shot, spec, n, artwork).encode())
                ok = draw.wait(timeout=500) == 0 and encoder.wait(timeout=120) == 0
            except (BrokenPipeError, subprocess.TimeoutExpired):
                ok = False
            finally:
                for process in (draw, encoder):
                    if process.poll() is None:
                        process.kill()
            if not ok:
                errors.seek(max(0, errors.tell() - 900))
                raise ValueError("FFrames 渲染失败 " + errors.read().decode(errors="replace")[-600:])
