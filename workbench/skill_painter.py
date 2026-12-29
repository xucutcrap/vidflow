"""Isolated Python/Pillow worker. Start with -I -B and an empty environment.

Only the trusted bootstrap runs before Seatbelt. Input and output use pipes.
The worker has no project write access, subprocesses or network.
"""

import ctypes
import json
import math
import os
import random
import resource
import sys
from functools import lru_cache

from PIL import Image, ImageColor, ImageDraw, ImageFilter, ImageFont, ImageOps


def isolate(package):
    if sys.platform != "darwin" or not sys.flags.isolated:
        raise RuntimeError("需要 macOS 进程沙箱")
    resource.setrlimit(resource.RLIMIT_CPU, (240, 240))
    resource.setrlimit(resource.RLIMIT_FSIZE, (1048576, 1048576))
    resource.setrlimit(resource.RLIMIT_NOFILE, (64, 64))
    lib = ctypes.CDLL("/usr/lib/libsandbox.dylib")
    paths = [os.path.realpath(os.path.dirname(os.__file__)), "/System/Library/Fonts"]
    if package:
        paths.append(package)
    profile = (
        "(version 1)(deny default)(allow sysctl-read)(allow file-read* "
        + "".join(
            "(subpath " + json.dumps(path, ensure_ascii=False) + ")" for path in paths
        )
        + ")"
    )
    err = ctypes.c_char_p()
    if lib.sandbox_init(profile.encode(), 0, ctypes.byref(err)):
        raise RuntimeError("无法启用绘制沙箱")
    if package:
        sys.path.insert(0, package)


@lru_cache(maxsize=64)
def font(size, face="sans"):
    face = {"song": "Supplemental/Songti.ttc", "kai": "Supplemental/Kaiti.ttc"}.get(
        face, "STHeiti Medium.ttc"
    )
    try:
        return ImageFont.truetype("/System/Library/Fonts/" + face, int(size))
    except OSError:
        return ImageFont.truetype("/System/Library/Fonts/STHeiti Medium.ttc", int(size))


def pose(keys, p):
    if not keys:
        return 0, 0, 0, 1
    left = list(map(float, keys[0]))
    if p <= left[0]:
        return left[1:]
    for key in keys[1:]:
        right = list(map(float, key))
        if p <= right[0]:
            u = (p - left[0]) / (right[0] - left[0])
            ease = u * u * (3 - 2 * u)
            return [a + (b - a) * ease for a, b in zip(left[1:], right[1:])]
        left = right
    return left[1:]


def render(payload):
    isolate(payload.get("package"))
    scope = {
        "Image": Image,
        "ImageDraw": ImageDraw,
        "ImageFilter": ImageFilter,
        "ImageOps": ImageOps,
        "ImageColor": ImageColor,
        "font": font,
        "math": math,
        "random": random,
        "__name__": "scene",
    }
    output = sys.stdout.buffer
    sys.stdout = sys.stderr
    # Only run generated code after isolate() has installed the OS sandbox.
    exec(compile(payload["code"], "scene.py", "exec"), scope)  # noqa: S102
    paint = scope["paint"]
    shot, spec = payload["shot"], payload["spec"]
    width, height = shot["canvas"]
    fps = spec["fps"]
    sx, sy = width / spec["width"], height / spec["height"]
    cuts = shot["cinema"]
    objects = {o["id"]: o for o in shot["objects"]}
    sub = objects["caption"]
    words = [sub["text"], *sub["following"]]
    ends = [c["frame"] for c in cuts[1:]] + [round(shot["duration"] * fps)]
    i = 0
    for n in range(ends[-1]):
        if n >= ends[i]:
            i += 1
        cut = cuts[i]
        t = n / fps
        p = t / shot["duration"]
        u = (n - cut["frame"]) / (ends[i] - cut["frame"])
        frame = {
            "t": t,
            "p": p,
            "u": u,
            "cue": i + 1,
            "text": words[i],
            "width": width,
            "height": height,
            "seconds": shot["duration"],
            "local": (n - cut["frame"]) / fps,
        }
        random.seed(17)
        canvas = Image.new("RGB", (width, height), "#FFFFFF")
        for o in objects.values():
            if (
                o["id"] == "caption"
                or o.get("asset")
                or o.get("hidden")
                or o["id"] in cut["hide"]
            ):
                continue
            w, h = round(o["w"] * width / 1080), round(o["h"] * height / 1920)
            layer = Image.new("RGBA", (max(1, w), max(1, h)))
            move = paint(layer, ImageDraw.Draw(layer), dict(o), dict(frame))
            dx, dy, angle, zoom = move if move is not None else (0, 0, 0, 1)
            px, py, turn, factor = pose(o.get("poses"), p)
            scale = o["scale"] * zoom * factor
            if not 0 < scale <= 12 or w * h * scale**2 > 18000000:
                raise ValueError("对象缩放超出可绘制范围 " + o["id"])
            if scale != 1:
                layer = layer.resize(
                    (max(1, round(w * scale)), max(1, round(h * scale))),
                    Image.Resampling.BICUBIC,
                )
            angle += turn + o.get("turn", 0) * p
            if angle:
                layer = layer.rotate(
                    -angle, resample=Image.Resampling.BICUBIC, expand=True
                )
            if o["opacity"] != 1:
                layer.putalpha(
                    layer.getchannel("A").point(
                        lambda x, opacity=o["opacity"]: x * opacity
                    )
                )
            x = (
                o["x"] * width / 1080
                + (o["dx"] + px + p * o.get("travel", 0)) * sx
                + dx
            )
            y = o["y"] * height / 1920 + (o["dy"] + py + p * o.get("rise", 0)) * sy + dy
            canvas.paste(
                layer, (round(x - layer.width / 2), round(y - layer.height / 2)), layer
            )
        cam = cut["camera"]
        ease = u * u * (3 - 2 * u)
        zoom = cut["zoom"] * {
            "缓推": 1 + 0.1 * ease,
            "快推": 1 + 0.13 * min(1, u * 3),
            "拉远": 1 + 0.1 * (1 - ease),
            "横移": 1.15,
        }.get(cam, 1)
        if zoom > 1:
            target = objects.get(cut["focus"], {})
            w, h = width / zoom, height / zoom
            x = width * (
                target.get("x", 540) / 1080
                + ((ease - 0.5) * 0.12 if cam == "横移" else 0)
            )
            y = height * target.get("y", 960) / 1920
            a, b = min(width - w, max(0, x - w / 2)), min(height - h, max(0, y - h / 2))
            canvas = canvas.resize(
                (width, height), Image.Resampling.BICUBIC, box=(a, b, a + w, b + h)
            )
        if words[i] and not sub.get("hidden") and sub["opacity"]:
            draw = ImageDraw.Draw(canvas, "RGBA")
            size = max(12, round(min(width, height) * 0.055 * sub["scale"]))
            face = font(size, sub["font"])
            size = max(
                9, int(size * min(1, 0.90 * width / max(1, face.getlength(words[i]))))
            )
            pos = (
                width * sub["x"] / 1080 + sub["dx"] * sx,
                height * sub["y"] / 1920 + sub["dy"] * sy,
            )
            alpha = round(255 * sub["opacity"])
            fill = ImageColor.getrgb(sub["color"] or "#FFFFFF")
            edge = (15, 20, 30) if sum(fill) > 400 else (255, 255, 255)
            draw.text(
                pos,
                words[i],
                font=font(size, sub["font"]),
                anchor="mm",
                fill=(*fill, alpha),
                stroke_width=max(1, size // 16),
                stroke_fill=(*edge, alpha),
            )
        if canvas.size != (spec["width"], spec["height"]):
            canvas = canvas.resize(
                (spec["width"], spec["height"]), Image.Resampling.BILINEAR
            )
        output.write(canvas.tobytes())


if __name__ == "__main__":
    render(json.load(sys.stdin))
