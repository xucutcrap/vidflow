"""Render editable shots with bundled engines or isolated project drawing programs."""

import hashlib
import json
import math
import re
import shutil
import subprocess as sp
import tempfile
import threading
import wave
from functools import lru_cache
from itertools import groupby
from pathlib import Path

from . import film_fframes, film_rust, film_sound, recording, skill_canvas
from .skill_library import GOUACHE, check, copy, save, upload

HERE = Path(__file__).parent
FF = ["ffmpeg", "-nostdin", "-v", "error", "-y"]
BUILD = threading.Lock()
AUDIO_VERSION = "v2"
SHAPES = [
    "native",
    "panel",
    "rect",
    "circle",
    "ring",
    "star",
    "cat",
    "car",
    "house",
    "tree",
    "sun",
    "cloud",
    "text",
    "triangle",
    "line",
    "asset",
    "illustration",
    "paint",
]
CAMERAS = ["切", "停", "缓推", "快推", "横移", "拉远", "淡入", "淡出"]


def run(args, cwd=None, **kw):
    result = sp.run(args, cwd=cwd, capture_output=True, check=False, timeout=900, **kw)
    return tool_output(result)


def tool_output(result):
    if result.returncode:
        args = result.args
        tool = Path(args[0]).name
        if len(args) > 1 and str(args[1]).endswith(".py"):
            tool = Path(args[1]).name
        reason = result.stderr.decode(errors="replace").strip()[-900:]
        raise ValueError(reason or f"{tool} 运行失败（退出码 {result.returncode}）")
    return result.stdout


def streams(path):
    return json.loads(run(["ffprobe", "-v", "error", "-show_streams", "-of", "json", path]))["streams"]


def adapt(engine):
    film = engine / "film.cpp"
    body = film.read_text()

    def patch(a, b):
        nonlocal body
        check(a in body, "引擎接口发生变化，请检查 " + a[:40])
        body = body.replace(a, b, 1)

    patch("void draw(double tm)", '#include "skill_layers.hpp"\nvoid draw(double tm)')
    patch("map<pair<string,int>", "extern string face;\nmap<pair<string,int>")
    patch("cache[{m,", 'cache[{face+"|"+m,')
    patch(
        'bold?CFSTR("PingFangSC-Semibold"):CFSTR("PingFangSC-Medium")',
        'face=="song"?CFSTR("SongtiSC-Bold"):face=="kai"?CFSTR("KaitiSC-Bold"):bold?CFSTR("PingFangSC-Semibold"):CFSTR("PingFangSC-Medium")',
    )
    patch("t*=1.08;", "camera=sc;applyCinema(tm);")
    scenes = engine / "scenes.hpp"
    # The cat example and case 82 both use the ID "build".
    scenes.write_text(scenes.read_text().replace("if(custom(n))return;",
        'if(n.rfind("original_",0)==0)n.erase(0,9);else if(custom(n))return;'))
    patch(
        'if(sub[i].second!="_")txt(sub[i].second,270,820+3*(1-u),32,K,480);',
        'camera=1; if(sub[i].second!="_")titleLayer(sub[i].second,820+3*(1-u));',
    )
    patch('ifstream ff("shots")', 'loadLayers();ifstream ff("shots")')
    patch("i/60.", "i/atof(argv[3])")
    patch('#include "skill_layers.hpp"', '#include "skill_layers.hpp"\n#include "skill_pixels.hpp"')
    start = body.index(" for(int y=0;y<H;y++)for(int x=0;x<W;x++){")
    end = body.index("fwrite(out,1,sizeof(out),stdout);", start)
    body = body[:start] + " emitFrame();" + body[end + len("fwrite(out,1,sizeof(out),stdout);"):]
    patch(' auto space=CGColorSpaceCreateDeviceRGB()', ' prepareRaster(argc,argv);prepareTexture();auto space=CGColorSpaceCreateDeviceRGB()')
    patch("raw,W,H,8,W*4", "raw,rasterW,rasterH,8,rasterW*4")
    patch("c,0,H);CGContextScaleCTM(c,2,-2)", "c,0,rasterH);CGContextScaleCTM(c,rasterW/540.,-rasterH/960.)")
    patch("draw(i/atof(argv[3]));", 'draw(i/atof(argv[3]));if(measuring)printf("%.4f\\n",pending);')
    film.write_text(body)
    body = (GOUACHE / "references/example-cat/custom.hpp").read_text()
    patch("bool custom(", '#include "skill_shapes.hpp"\nbool custom(')
    patch(' if(n=="craft"){', ' if(n=="layers"){drawLayers();return true;}\n if(n=="craft"){')
    patch(
        "panel(G,18,32,504,362); dust(14,F,295);",
        '{Transform a("bg");panel(a.shade(G),18,32,504,362); dust(14,F,295);panel(Y,18,411,504,345);}',
    )
    patch("cat(215,253,1.1,false,-.14+.26*p);", '{Transform a("cat");cat(215,253,1.1,false,-.14+.26*p);}')
    patch(
        "push(335,340,.93,.34+.33*sin(3.14*(t-.72)/.4));",
        '{Transform a("hammer");push(335,340,.93,.34+.33*sin(3.14*(t*a.o.beat-.72)/.4));',
    )
    patch("box(I,-44,-149,88,41);", "box(a.shade(I),-44,-149,88,41);")
    patch("end();\n panel(Y,18,411,504,345);", "end();}")
    patch("timber(269", '{Transform a("board"+to_string(j));timber(269')
    patch("if(d>.9){oval", '}if(d>.9){Transform a("number"+to_string(j));oval')
    patch("txt(to_string(j+1)", "txt(a.o.label")
    patch("blueHills(delta);", '{Transform a("bg");blueHills(delta);}')
    patch(
        "for(int i=0;i<5;i++)islandHouse(140+243*i-delta,444,1.53,i%2?Y:R);",
        'for(int i=0;i<5;i++){Transform a("house"+to_string(i));islandHouse(140+243*i-delta,444,1.53,a.shade(i%2?Y:R));}',
    )
    patch("double x=115", 'Transform a("board"+to_string(i));double x=115')
    for car in [
        "autoCar(212+124*u,439+3*sin(14*t),1.32,-.02*z);",
        "autoCar(x,452+sin(27*t),.49,-.01*z);",
        "autoCar(270-part*155-40,451,.49,0);",
    ]:
        patch(car, '{Transform a("car");' + car + "}")
    patch("blueHills(187*p);", '{Transform a("bg");blueHills(187*p);}')
    patch("push(x,500);", '{Transform a(sign<0?"bank0":"bank1");push(x,500);')
    patch(
        "islandHouse(59,-63,.91,sign<0?R:Y);islandHouse(159,-64,1.13,sign<0?Y:R);",
        'end();}\n for(int j=0;j<2;j++){Transform a("house"+to_string((sign<0?0:2)+j));push(x,500);if(sign<0)CGContextScaleCTM(c,-1,1);islandHouse(59+100*j,-63-j,j?1.13:.91,a.shade((sign<0)^j?R:Y));',
    )
    patch(" end();\n }\n if(!open)", " end();}\n }\n if(!open)")
    patch("box(I,x-9,501", 'Transform a(x==218?"post0":"post1");box(I,x-9,501')
    patch("timber(166", 'Transform a("board"+to_string(j));timber(166')
    patch("if(p>.48){", 'if(p>.48){Transform a("question");')
    patch('txt("?",161', "txt(a.o.label,161")
    (engine / "custom.hpp").write_text(body)
    for name in ("skill_layers.hpp", "skill_shapes.hpp", "skill_pixels.hpp"):
        shutil.copyfile(HERE / name, engine / name)


def compile_engine(root, *, motion=False, cinema=False):
    with BUILD:
        folder = root / ("source-cinema-v3" if cinema else "source-motion" if motion else "source")
        if not (folder / "film.cpp").exists():
            with tempfile.TemporaryDirectory(dir=root) as temp:
                src = Path(temp) / "engine"
                copy(GOUACHE / "assets/engine", src)
                adapt(src)
                src.rename(folder)
        if not (folder / "film").exists():
            run(
                [
                    "clang++",
                    "-O3",
                    "-std=c++17",
                    "-ffast-math",
                    "-framework",
                    "CoreGraphics",
                    "-framework",
                    "CoreFoundation",
                    "-framework",
                    "CoreText",
                    "film.cpp",
                    "-o",
                    "film.tmp",
                ],
                folder,
            )
            (folder / "film.tmp").replace(folder / "film")
    return folder


def obj(key, name, x, y, w, h, shape="native", color="", text="", **extra):
    return dict(
        id=key,
        name=name,
        x=x,
        y=y,
        w=w,
        h=h,
        shape=shape,
        color=color,
        text=text,
        dx=0,
        dy=0,
        scale=1,
        opacity=1,
        font="sans",
        hidden=False,
        **extra,
    )


def native_objects(scene):
    items = [obj("bg", "背景", 540, 780, 1008, 1450)]
    if scene == "craft":
        items += [
            obj("cat", "橘猫", 430, 490, 520, 580),
            obj("hammer", "锤子", 752, 524, 214, 374, animation="swing"),
        ]
        for j in range(3):
            items += [
                obj(f"board{j}", f"木板 {j + 1}", 538, 964 + 194 * j, 484, 150),
                obj(f"number{j}", f"编号 {j + 1}", 540, 982 + 194 * j, 100, 100, text=str(j + 1)),
            ]
    else:
        wheels = scene == "wheels"
        if not wheels:
            items.extend(obj(f"bank{j}", f"河岸 {j + 1}", 100 + 880 * j, 1200, 300, 600) for j in range(2))
        items.extend(
            obj(
                f"house{j}",
                f"房屋 {j + 1}",
                (280 + 486 * j - 420 if wheels else [112, -88, 968, 1168][j]),
                740,
                220,
                260,
            )
            for j in range(5 if wheels else 4)
        )
        if not wheels and scene != "divide":
            items.extend(obj(f"post{j}", f"桥墩 {j + 1}", 436 + 208 * j, 1140, 55, 280) for j in range(2))
        if scene != "divide":
            items.extend(
                obj(
                    f"board{j}",
                    f"桥板 {j + 1}",
                    (230 + 424 * j - 619 if wheels else 332 + 208 * j),
                    1096 if wheels else 988,
                    410 if wheels else 210,
                    90,
                )
                for j in range(8 if wheels else 3)
            )
        if scene != "build":
            items.append(
                obj(
                    "car",
                    "红色小车",
                    {"wheels": 548, "home": 750, "divide": 160}[scene],
                    895,
                    380 if wheels else 165,
                    180,
                )
            )
        if scene == "divide":
            items.append(obj("question", "问号", 322, 724, 132, 132, text="?"))
    return items


def caption(text):
    return obj("caption", "字幕", 540, 1640, 960, 140, text=text)


def motion_lines(o, spec):
    keys = o.get("poses", [])
    check(isinstance(keys, list) and len(keys) <= 120, "每个对象最多 120 个动作节点")
    last = -1
    rows = []
    for key in keys:
        check(isinstance(key, list) and len(key) == 5, "动作节点需要进度、横移、纵移、旋转和缩放")
        at, x, y, angle, scale = map(float, key)
        check(
            last < at <= 1
            and at >= 0
            and 0 < scale <= 10
            and all(math.isfinite(n) and abs(n) <= 10000 for n in (x, y, angle)),
            "动作时间须递增且在 0 到 1 之间，请检查位移和缩放",
        )
        last = at
        rows.append(f"{o['id']} {at} {x * 1080 / spec['width']} {y * 1920 / spec['height']} {angle} {scale}")
    return rows


def layer_line(o, spec):
    check(o["shape"] in SHAPES and re.fullmatch("[a-zA-Z0-9_-]+", o["id"]), "绘图对象不支持")
    if o["shape"] == "illustration":
        from .gouache_board import CASES
        check(o.get("illustration") in CASES, "原生场景不支持")
    color = o.get("color", "")
    check(not color or re.fullmatch("#[a-fA-F0-9]{6}", color), "颜色须为六位色值")
    nums = [
        float(o.get(k, default))
        for k, default in [
            ("dx", 0),
            ("dy", 0),
            ("scale", 1),
            ("opacity", 1),
            ("x", 0),
            ("y", 0),
            ("w", 1),
            ("h", 1),
            ("travel", 0),
            ("rise", 0),
            ("turn", 0),
            ("beat", 1),
        ]
    ]
    check(
        all(math.isfinite(n) and abs(n) <= 10000 for n in nums)
        and 0 < nums[2] <= 10
        and 0 <= nums[3] <= 1
        and 0 < nums[6] <= 6000
        and 0 < nums[7] <= 6000,
        "请检查对象大小、位置与透明度",
    )
    if o.get("hidden") or o.get("asset"):
        nums[3] = 0
    for i in (0, 8):
        nums[i] *= 1080 / spec["width"]
    for i in (1, 9):
        nums[i] *= 1920 / spec["height"]
    return " ".join(
        map(
            str,
            [
                o["id"],
                o["shape"],
                *nums,
                int(color[1:], 16) if color else -1,
                o.get("font") if o.get("font") in ("song", "kai") else "sans",
                o["illustration"] if o["shape"] == "illustration" else " ".join(o.get("text", "").split())[:180],
            ],
        )
    )


def caption_cues(shot, fps):
    sub = next(o for o in shot["objects"] if o["id"] == "caption")
    if "cinema" not in shot:
        return [(0, sub["text"])]
    cuts = shot["cinema"]
    check(isinstance(sub.get("following"), list), "请保留分镜内的字幕列表")
    texts = [sub["text"], *sub["following"]]
    check(isinstance(cuts, list) and len(cuts) == len(texts), "子镜头与字幕数量不一致")
    ids = {o["id"] for o in shot["objects"] if o["shape"] not in ("asset", "native")}
    staged = any("stage" in cut for cut in cuts)
    if staged:
        stages = {o["id"]: o["stage"] for o in shot["objects"] if "stage" in o}
        check(set(stages) == ids - {"paper"}, "布景图层不完整")
    previous = -1
    cues = []
    for i, (cut, text) in enumerate(zip(cuts, texts)):
        frame = cut["frame"]
        check(type(frame) is int and (i or frame == 0) and previous < frame < round(shot["duration"] * fps)
              and isinstance(text, str), "分镜时长须覆盖所有子镜头，请检查字幕时间点")
        check(cut["camera"] in CAMERAS[:6], "子镜头运镜无效")
        check(type(cut["zoom"]) in (int, float) and 1 <= cut["zoom"] <= 3, "子镜头景别须为 1–3 倍")
        check(isinstance(cut["hide"], list) and set(cut["hide"]) <= ids
              and shot["objects"][0]["id"] not in cut["hide"], "请保留背景，隐藏列表只能引用本分镜图层")
        check(isinstance(cut["focus"], str) and (not cut["focus"] or cut["focus"] in ids - set(cut["hide"])),
              "焦点须为子镜头中可见的对象")
        if staged:
            stage = cut.get("stage")
            check(stage in stages.values() and set(cut["hide"]) == {k for k, v in stages.items() if v != stage},
                  "子镜头不能混入其他布景")
        cues.append((frame / fps, text))
        previous = frame
    return cues


def write_timeline(folder, shot, fps, frames):
    cues = caption_cues(shot, fps)
    (folder / "captions").write_text("".join(
        f"{at} {' '.join(text.split()) or '_'}\n" for at, text in cues
    ))
    if not shot.get("cinema"):
        (folder / "shots").write_text(f"0 {frames / fps} {shot['scene']} {shot['camera']}\n")
        return
    objects = {o["id"]: o for o in shot["objects"]}
    timeline, views = [], []
    for cut, (at, _), (stop, _) in zip(shot["cinema"], cues, cues[1:] + [(frames / fps, "")]):
        timeline.append(f"{at} {stop} layers {cut['camera']}\n")
        target = objects.get(cut["focus"])
        x, y = (target["x"] / 2, target["y"] / 2) if target else (270, 395)
        hidden = cut["hide"]
        views.append(f"{x} {y} {cut['zoom']} {len(hidden)} {' '.join(hidden)}\n")
    (folder / "shots").write_text("".join(timeline))
    (folder / "cinema").write_text("".join(views))
    if "stage" in shot["cinema"][0]:
        # The scene clock spans adjacent cues in the same set. Camera and
        # subtitle cuts keep their own times, independent of the paint clock.
        clocks = []
        for _, group in groupby(shot["cinema"], key=lambda cut: cut["stage"]):
            count = len(list(group))
            start, end = len(clocks), len(clocks) + count
            stop = cues[end][0] if end < len(cues) else frames / fps
            clocks.extend([f"{cues[start][0]} {stop}\n"] * count)
        (folder / "clocks").write_text("".join(clocks))
        (folder / "parents").write_text("".join(
            f"{o['id']} {o['parent']}\n" for o in shot["objects"] if o.get("parent")))


def prepare_scene(folder, shot, spec, engine):
    (folder / "paint").symlink_to(engine / "paint")
    fps = spec["fps"]
    write_timeline(folder, shot, fps, round(shot["duration"] * fps))
    poses = [line for obj in shot["objects"] for line in motion_lines(obj, spec)]
    if poses:
        (folder / "motion").write_text("\n".join(poses))
    (folder / "layers").write_text("\n".join(layer_line(obj, spec) for obj in shot["objects"]))


@lru_cache(maxsize=2048)
def verified_video(path, signature):
    """Only skip ffprobe while this exact file has not changed on disk."""
    stream = streams(path)[0]
    return (int(stream["nb_frames"]), stream["width"], stream["height"], stream["avg_frame_rate"])


def video_matches(path, spec, frames):
    st = path.stat()
    signature = (st.st_dev, st.st_ino, st.st_size, st.st_mtime_ns, st.st_ctime_ns)
    return verified_video(path, signature) == (frames, spec["width"], spec["height"], f"{spec['fps']}/1")


def render_shot(root, spec, shot, engine, force=False, *, poster=None):
    fps = spec["fps"]
    frames = round(shot["duration"] * fps)
    w, h = spec["width"], spec["height"]
    cache = root / "clips"
    cache.mkdir(exist_ok=True)
    inputs = [spec, {k: v for k, v in shot.items() if k != "fx"}]
    vector = film_fframes.selected(spec)
    if vector:
        inputs.append(film_fframes.version())
    if shot.get("program"):
        inputs.append(skill_canvas.version(shot))
    key = hashlib.sha256(json.dumps(inputs, sort_keys=True, ensure_ascii=False).encode()).hexdigest()[:24]
    dest = cache / (key + ".mp4")
    candidates = [dest]
    if shot.get("cinema") and not shot.get("program"):
        # Replaying a paid receipt generates a new editor ID. It must not
        # invalidate identical pixels. Still recognize older projects' files.
        picture = {k: v for k, v in inputs[1].items()
                   if k not in ("id", "voice", "title", "action", "beat")}
        key = hashlib.sha256(json.dumps([spec, picture, *inputs[2:]], sort_keys=True).encode()).hexdigest()[:24]
        dest = cache / (key + ".mp4")
        candidates.insert(0, dest)
    if poster is None and not force:
        for path in candidates:
            try:
                if video_matches(path, spec, frames):
                    return path, True
            except (OSError, ValueError, KeyError, IndexError):
                pass
    with tempfile.TemporaryDirectory(dir=root) as tmp:
        folder = Path(tmp)
        items = shot["objects"]
        if (vector and not film_fframes.native_art(shot)) or shot.get("program"):
            args = [*FF, "-f", "rawvideo", "-s", f"{w}x{h}", "-pix_fmt",
                    "rgba" if vector else "rgb24", "-r", str(fps), "-i", "-"]
        else:
            if shot.get("cinema") and not (engine / "skill_pixels.hpp").exists():
                engine = compile_engine(root, cinema=True)
            elif any(o.get("poses") for o in items) and "samplePose" not in (engine / "skill_layers.hpp").read_text():
                engine = compile_engine(root, motion=True)
            prepare_scene(folder, film_fframes.without_caption(shot) if vector else shot, spec, engine)
            small = (w, h) == (540, 960) and (engine / "skill_pixels.hpp").exists() and (poster is None or vector)
            args = [*FF, "-f", "rawvideo", "-s", ("540x960" if small else "1080x1920"), "-pix_fmt", "rgba", "-r", str(fps), "-i", "-"]
        filters = [f"[0:v]scale={w}:{h}:out_color_matrix=bt709,setsar=1[v0]"]
        n = 0
        for o in items:
            if not o.get("asset") or o.get("hidden"):
                continue
            file = root / "assets" / o["asset"]
            check(file.parent == root / "assets" and file.is_file(), "素材不存在")
            n += 1
            args += [
                "-stream_loop",
                "-1",
                "-ss",
                str(shot.get("offset", 0) if o["id"] == "host" else 0),
                "-i",
                file,
            ]
            x = o["x"] * w / 1080 + o["dx"]
            y = o["y"] * h / 1920 + o["dy"]
            width = max(2, round(o["w"] * o["scale"] * w / 1080))
            timing = f"setpts=(PTS-STARTPTS)/{float(shot.get('hostSpeed', 1))}," if o["id"] == "host" else ""
            enable = ""
            if any(o["id"] in cut["hide"] for cut in shot.get("cinema", [])):
                cuts = shot["cinema"]
                stops = [cut["frame"] for cut in cuts[1:]] + [frames]
                visible = [f"between(n,{cut['frame']},{stop - 1})" for cut, stop in zip(cuts, stops)
                           if o["id"] not in cut["hide"]]
                enable = ":enable='" + ("+".join(visible) or "0") + "'"
            filters.extend(
                [
                    f"[{n}:v]{timing}scale={width}:-2,format=rgba,colorchannelmixer=aa={o['opacity']}[a{n}]",
                    f"[v{n - 1}][a{n}]overlay={x}-overlay_w/2:{y}-overlay_h/2{enable}[v{n}]",
                ]
            )
        fade = None if shot.get("cinema") else {"淡入": "in", "淡出": "out"}.get(shot["camera"])
        effect = (
            f"fade={fade}:s={0 if fade == 'in' else frames - min(frames, fps // 3)}:n={min(frames, fps // 3)},"
            if fade
            else ""
        )
        filters.append(f"[v{n}]" + effect + "format=yuv420p[out]")
        if poster is not None:
            # Keep the full movement and caption clocks, rendering just one
            # representative frame in the first cut before encoding the video.
            first = shot["cinema"][1]["frame"] if len(shot["cinema"]) > 1 else frames
            at = 0 if n else first // 3
            args += ["-filter_complex", ";".join(filters), "-map", "[out]", "-frames:v", "1",
                     "-q:v", "3", "poster.jpg"]
            if shot.get("language") == "rust":
                film_rust.encode(root, folder, shot, spec, args, at=at)
            elif vector and film_fframes.native_art(shot):
                command = [engine / "film", str(at), str(at + 1), str(fps)]
                if small:
                    command.append("preview")
                with sp.Popen(command, cwd=folder, stdout=sp.PIPE) as draw:
                    film_fframes.encode(folder, shot, spec, [at], args, painting=draw.stdout)
                    check(draw.wait() == 0, "海报绘制失败")
            elif vector:
                film_fframes.encode(folder, shot, spec, [at], args)
            else:
                rgba = run([engine / "film", str(at), str(at + 1), str(fps)], folder)
                run(args, folder, input=rgba)
            (folder / "poster.jpg").replace(poster)
            return poster, False
        args += [
            "-filter_complex",
            ";".join(filters),
            "-map",
            "[out]",
            "-frames:v",
            str(frames),
            "-colorspace",
            "bt709",
            "-color_trc",
            "bt709",
            "-color_primaries",
            "bt709",
            "-c:v",
            "libx264",
            "-threads",
            "3",
            "-preset",
            "veryfast",
            "-crf",
            "15",
            "-an",
            "clip.mp4",
        ]
        if shot.get("language") == "rust":
            film_rust.encode(root, folder, shot, spec, args)
        elif shot.get("program"):
            skill_canvas.encode(root, folder, shot, spec, args)
        elif vector and not film_fframes.native_art(shot):
            film_fframes.encode(folder, shot, spec, range(frames), args)
        else:
            command = [engine / "film", "0", str(frames), str(fps)]
            if small:
                command.append("preview")
            with sp.Popen(command, cwd=folder, stdout=sp.PIPE) as draw:
                try:
                    if vector:
                        film_fframes.encode(folder, shot, spec, range(frames), args, painting=draw.stdout)
                    else:
                        run(args, folder, stdin=draw.stdout)
                finally:
                    draw.stdout.close()
                check(draw.wait() == 0, "镜头绘制失败")
        check(video_matches(folder / "clip.mp4", spec, frames), "镜头帧数、尺寸或帧率不符")
        (folder / "clip.mp4").replace(dest)
    return dest, False


CAT_LINES = [
    "小河把村子分成了两半",
    "橘猫挥起锤子敲木板",
    "三块木板搭成了一座桥",
    "红色的小车开上了桥",
    "这下终于能到对岸了",
]


def example(seconds=15):
    shots = []
    for i, (line, (_, scene, camera, fx)) in enumerate(
        zip(CAT_LINES, json.loads((GOUACHE / "references/example-cat/plan.json").read_text())["shots"])
    ):
        if scene == "craft":
            fx = [[round(0.92 + 0.8 * j, 2), "按键"] for j in range(3) if 0.92 + 0.8 * j < seconds / 5]
        shots.append(
            {
                "id": scene,
                "scene": scene,
                "camera": camera,
                "duration": seconds / 5,
                "fx": fx,
                "voice": line,
                "objects": native_objects(scene) + [caption(line)],
                "depends": [],
            }
        )
    return shots


def stamp(s):
    ms = round(s * 1000)
    return f"{ms // 3600000:02}:{ms // 60000 % 60:02}:{ms // 1000 % 60:02},{ms % 1000:03}"


def speech_path(root, config, text):
    key = hashlib.sha256(json.dumps([config["model"], config["voice"], text]).encode()).hexdigest()
    return root / "speech" / (key + ".wav")


def speech_duration(path):
    # Avoid launching ffprobe for every cached line on resume and during mixing.
    try:
        with wave.open(str(path), "rb") as source:
            return source.getnframes() / source.getframerate()
    except (wave.Error, EOFError):
        return float(streams(path)[0]["duration"])


def voice_part(root, shot, speed, fit=False):
    assets = root / "speech"
    assets.mkdir(exist_ok=True)
    line = shot["voice"]
    rate = 145
    while True:
        key = hashlib.sha256(json.dumps([line, rate]).encode()).hexdigest()[:20]
        dest = assets / (key + ".aiff")
        if not dest.exists():
            run(["say", "-v", "Tingting", "-r", str(rate), "-o", dest, "--", line])
        duration = float(streams(dest)[0]["duration"]) / speed
        if not fit or duration <= shot["duration"]:
            return dest, duration
        rate += 15
        check(rate <= 290, "旁白超出镜头时长，请缩短文案或增加时长")


def loudness(file):
    r = sp.run(
        [
            "ffmpeg",
            "-nostdin",
            "-hide_banner",
            "-nostats",
            "-i",
            file,
            "-vn",
            "-af",
            "ebur128=peak=true:framelog=verbose",
            "-f",
            "null",
            "-",
        ],
        stderr=sp.PIPE,
        text=True,
        check=True,
        timeout=180,
    )
    return tuple(float(re.findall(key + r":\s+([-\d.inf]+)", r.stderr)[-1]) for key in [" I", "Peak"])


def voice_audio(root, key, enhanced):
    """Share sample-aligned, full-rate audio between review and final mixing."""
    return cached_audio(root, upload(root / "assets", key), key, enhanced)


def cached_audio(root, source, key, enhanced):
    cache = root / "voice-cache"
    cache.mkdir(exist_ok=True)
    original = cache / f"{key}.original.wav"
    result = cache / f"{key}.enhanced-{AUDIO_VERSION}.wav" if enhanced else original
    if result.is_file():
        return result
    # Publish only complete WAVs, including when the player requests byte ranges.
    with tempfile.TemporaryDirectory(dir=cache) as temp:
        output = Path(temp) / "voice.wav"
        if not original.is_file():
            recording.decode_voice(source, output, lambda: False, lambda _: None)
            output.replace(original)
        if enhanced:
            with wave.open(str(original), "rb") as wav:
                samples = wav.getnframes()
            recording.enhance_voice(original, output, samples, lambda: False, lambda _: None, gentle=True)
            output.replace(result)
    return result


def synthesize_score(folder, python, frames, plan):
    save(folder / "score.json", {"frames": frames, "shots": plan})
    run([python, "-I", "-c",
         'import runpy,json,sys;runpy.run_path(sys.argv[1])["play"](json.load(open("score.json")),137)',
         GOUACHE / "scripts/score.py"], folder)


def music_bed(root, python, frames):
    # A single score for the entire timeline keeps the melody and ending
    # continuous even while later boards have not been drawn yet.
    path = root / "clips" / f"music-{AUDIO_VERSION}-{frames}.wav"
    if not path.exists():
        path.parent.mkdir(exist_ok=True)
        with tempfile.TemporaryDirectory(dir=root) as tmp:
            synthesize_score(Path(tmp), python, frames, [])
            (Path(tmp) / "music.wav").replace(path)
    return path


def soundtrack(root, folder, project, narration=None, *, preview_start=None):
    shots = project["shots"]
    tracks = project["tracks"]
    speed = project["speed"]
    total = 0
    plan = []
    srt = []
    parts = []
    # An intact recording can be stretched in one pass. Cutting and stretching
    # each sentence separately would trim or repeat audio at rounded frame edges.
    timed = tracks.get("voiceFile") and project.get("timedVoice") == tracks["voiceFile"]
    # Keep voiceFile pointing to the upload for host video and timing decisions.
    voice_source = None
    if tracks["voice"] and tracks.get("voiceFile"):
        voice_source = root / "assets" / tracks["voiceFile"]
        if tracks.get("voiceEnhanced"):
            voice_source = voice_audio(root, tracks["voiceFile"], True)
    continuous = bool(timed)
    elapsed = 0
    if timed:
        fps = project["spec"]["fps"]
        for shot in shots:
            if round(shot["offset"] / speed * fps) != elapsed:
                continuous = False
                break
            elapsed += round(shot["duration"] * fps)
    for s in shots:
        seconds = s["duration"]
        plan.append([total, s["scene"], s["camera"], film_sound.events(s, project["spec"]["fps"])])
        sub = next(o for o in s["objects"] if o["id"] == "caption")
        if not sub.get("hidden"):
            cues = caption_cues(s, project["spec"]["fps"])
            for (start, text), (stop, _) in zip(cues, cues[1:] + [(seconds, "")]):
                if text:
                    srt.append(f"{len(srt) + 1}\n{stamp(total + start)} --> {stamp(total + stop)}\n{text}\n\n")
        if tracks["voice"] and (not tracks.get("voiceFile") or (timed and not continuous)):
            # Keep synthesized speech aligned with each cut, even when the board spans several lines.
            segments = [(s, seconds)]
            if s.get("cinema") and not tracks.get("voiceFile"):
                cues = caption_cues(s, project["spec"]["fps"])
                segments = [({"voice": text, "duration": stop - start}, stop - start)
                            for (start, text), (stop, _) in zip(cues, cues[1:] + [(seconds, "")])]
            for segment, length in segments:
                tempo = speed
                filename = f"{len(parts)}.wav"
                if tracks.get("voiceFile"):
                    args = [
                        "-ss",
                        str(s.get("offset", 0)),
                        "-t",
                        str(length * speed),
                        "-i",
                        voice_source,
                    ]
                elif segment.get("voice"):
                    if narration:
                        voice, duration = narration(segment["voice"])
                        # Fixed-length trials and manually shortened shots must keep the entire line.
                        if not project.get("speechTiming") or duration > length + 1 / project["spec"]["fps"]:
                            tempo = max(speed, speed * duration / (length - 0.04))
                        check(tempo <= 2 * speed, "旁白超出镜头时长，请缩短文案或增加时长")
                    else:
                        voice, _ = voice_part(root, segment, speed, fit=True)
                    args = ["-i", voice]
                else:
                    args = ["-f", "lavfi", "-i", "anullsrc=cl=mono:r=48000"]
                run(
                    [
                        *FF,
                        *args,
                        "-af",
                        f"atempo={tempo},aresample=48000,apad,atrim=end_sample={round(length * 48000)}",
                        "-ac",
                        "1",
                        filename,
                    ],
                    folder,
                )
                parts.append(f"file '{filename}'\n")
        total += seconds
    (folder / "subtitles.srt").write_text("".join(srt))
    if parts:
        (folder / "audio.list").write_text("".join(parts))
        run([*FF, "-f", "concat", "-i", "audio.list", "-c", "copy", "speech.wav"], folder)
    generated_fx = tracks["fx"] and not tracks.get("fxFile") and any(row[3] for row in plan)
    generated_music = tracks["music"] and not tracks.get("musicFile")
    music = folder / "music.wav"
    frames = math.ceil(round(total * 48000) / 800)
    if preview_start is not None and generated_music:
        length = max(preview_start + total, project.get("timelineDuration", 0))
        music = music_bed(root, project["python"], math.ceil(round(length * 48000) / 800))
    if generated_fx or (generated_music and preview_start is None):
        synthesize_score(folder, project["python"], frames, plan)
        if generated_fx:
            film_sound.verify_effects(folder / "fx.wav", plan)
    else:
        save(folder / "score.json", {"frames": frames, "shots": plan})
    inputs = []
    filters = []
    for kind, filename, base in [
        ("voice", "speech.wav", 0),
        ("music", "music.wav", -16),
        ("fx", "fx.wav", -14),
    ]:
        if not tracks[kind] or (kind == "fx" and not generated_fx and not tracks.get("fxFile")):
            continue
        asset = None if kind == "voice" and parts else tracks.get(kind + "File")
        path = root / "assets" / asset if asset else folder / filename
        if kind == "music" and not asset:
            path = music
        check(path.is_file() and (not asset or path.parent == root / "assets"), "音轨文件缺失")
        if kind == "voice" and asset:
            path = voice_source
        n = len(filters)
        if asset and kind == "music":
            inputs += ["-stream_loop", "-1"]
        if preview_start and kind != "voice" and (kind == "music" or asset):
            inputs += ["-ss", str(preview_start)]
        inputs += ["-i", path]
        tempo = f"atempo={speed}," if asset and kind == "voice" else ""
        filters.append(
            f"[{n}:a]{tempo}aresample=48000,volume={base + tracks[kind + 'Db']}dB,apad,atrim=end_sample={round(total * 48000)}[a{n}]"
        )
    if not inputs:
        run([*FF, "-f", "lavfi", "-i", "anullsrc=cl=stereo:r=48000", "-t", str(total), "mix.m4a"], folder)
    else:
        n = len(filters)
        # loudnorm and alimiter can leave discontinuous packet timestamps even
        # after sample-accurate trimming. Rebuild the clock from the output samples.
        output_clock = f"apad,atrim=end_sample={round(total * 48000)},asetpts=N/SR/TB"
        # Without narration the master must not raise an isolated click or
        # the bed to speech level. Preserve the requested faders instead.
        master = ("loudnorm=I=-11.2:TP=-1.6:LRA=7,aresample=48000"
                  if tracks["voice"] else "alimiter=limit=0.84:level=false:latency=true")
        filters.append(
            "".join(f"[a{i}]" for i in range(n))
            + f"amix=inputs={n}:normalize=0,{master},{output_clock}[mix]"
        )
        run(
            [
                *FF,
                *inputs,
                "-filter_complex",
                ";".join(filters),
                "-map",
                "[mix]",
                "-ac",
                "2",
                "-c:a",
                "aac",
                "-b:a",
                "256k",
                "mix.m4a",
            ],
            folder,
        )

        if preview_start is None and project["engine"] == "gouache" and tracks["voice"]:
            mixed = folder / "mix.m4a"
            for _ in range(3):
                level, peak = loudness(mixed)
                check(math.isfinite(level) and level > -65, "旁白或混音过低")
                if abs(level + 11.2) <= 0.4 and peak <= -1:
                    break
                run(
                    [
                        *FF,
                        "-i",
                        mixed,
                        "-af",
                        f"volume={-11.2 - level}dB,alimiter=limit=0.81:level=false:latency=1,{output_clock}",
                        "-c:a",
                        "aac",
                        "-b:a",
                        "256k",
                        "corrected.m4a",
                    ],
                    folder,
                )
                (folder / "corrected.m4a").replace(mixed)


def export(root, folder, project, clips, filename):
    (folder / "video.list").write_text("".join(f"file '../{c.relative_to(root)}'\n" for c in clips))
    dest = folder / filename
    run(
        [
            *FF,
            "-f",
            "concat",
            "-safe",
            "0",
            "-i",
            "video.list",
            "-i",
            "mix.m4a",
            "-map",
            "0:v",
            "-map",
            "1:a",
            "-c",
            "copy",
            "-movflags",
            "+faststart",
            filename,
        ],
        folder,
    )
    video, audio = streams(dest)[:2]
    spec = project["spec"]
    fps = spec["fps"]
    check(
        (video["width"], video["height"], video["avg_frame_rate"], audio["sample_rate"], audio["channels"])
        == (spec["width"], spec["height"], f"{fps}/1", "48000", 2),
        "画幅、帧率或混音规格异常",
    )
    check(
        abs(float(audio["duration"]) - float(video["duration"])) <= 1 / fps
        and int(video["nb_frames"]) == sum(round(s["duration"] * fps) for s in project["shots"]),
        "音画时长或总帧数不符",
    )
    run([*FF, "-xerror", "-i", dest, "-f", "null", "-"])
    return dest


class FilmGateError(ValueError):
    """A measured quality failure requires changed pictures before another check."""


class MotionGateError(FilmGateError):
    """A measured fast-motion failure on the encoded master."""


def check_gate(gate):
    if gate["verdict"] == "red":
        explanation = gate["explain"]
        message = "成片质检未通过。" + explanation["summary"] + "。"
        if gate["lights"].get("fast_ratio") == "red":
            window = explanation.get("worst_window")
            if window:
                message += f"请重点检查 {window['start_s']:g}–{window['end_s']:g} 秒。"
            message += "可增加主体动作或调整运镜，切换镜头不计入快速运动。"
            raise MotionGateError(message)
        raise FilmGateError(message)
    check(gate["verdict"] == "pass", "无法识别成片质检结论")


def film_gate(python, folder, *, allow_low_motion=False):
    args = [python, GOUACHE / "scripts/film_gate.py", "film.mp4", "--json", "--no-template"]
    result = sp.run(args, cwd=folder, capture_output=True, check=False, timeout=900)
    # Exit 2 also covers CLI errors. Only a JSON red verdict is a quality finding.
    if result.returncode == 2:
        try:
            gate = json.loads(result.stdout)
        except (json.JSONDecodeError, UnicodeDecodeError):
            gate = None
        if isinstance(gate, dict) and gate.get("verdict") == "red":
            lights = gate.get("lights", {})
            red = {k for k in gate.get("gate_metrics", lights) if lights.get(k) == "red"}
            if allow_low_motion and red == {"fast_ratio"}:
                gate["motionWarning"] = f"成片镜内快动占比 {gate['fast_ratio']:.1%}，动作偏少，已保留成片。"
                return gate
            check_gate(gate)
    gate = json.loads(tool_output(result))
    check_gate(gate)
    return gate


def quality(root, folder, project, clips, changed):
    save(
        folder / "timeline.json",
        {"shots": project["shots"], "quality": project["quality"], "spec": project["spec"]},
    )
    report = json.loads(
        run(
            [project["python"], HERE / "skill_check.py", folder / "timeline.json", changed or "-", *clips],
            folder,
        )
    )
    level, peak = loudness(folder / "film.mp4")
    report["loudness"] = level if math.isfinite(level) else None
    report["truePeak"] = peak if math.isfinite(peak) else None
    if project["engine"] == "gouache":
        if project["tracks"]["voice"]:
            check(abs(level + 11.2) <= 0.4 and peak <= -1, "水粉混音响度或真峰值超限")
        gate = film_gate(project["python"], folder, allow_low_motion=True)
        if gate.get("motionWarning"):
            report["motionWarning"] = gate["motionWarning"]
        report["gate"] = gate["explain"]
        report["fastRatio"] = gate["fast_ratio"]
    return report
