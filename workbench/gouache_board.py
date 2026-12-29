"""Bind model-selected shots to reviewed drawings, or to separate original sets."""

import re

from . import film_board, film_motion, film_sound, skill_agent as agent, skill_engine as engine
from .skill_library import check, ident, uid


CASES = film_sound.CASES


def director(snapshot, doc, refs):
    cases = (snapshot / "references/cases.md").read_text()
    # Keep all 84 entries, including the end of the index omitted by sources().
    doc = doc.replace(cases[:4500], cases)
    doc += """
分镜是编辑和提交的单位，内部可以切到完全独立的场景。每镜只演一件事，不把一整段的例子都塞进同一个布景。
每个 board 可增加 references 字段，按语义选最有帮助的案例场景 ID 数组，供绘制时调取对应参考帧。
原稿若与案例吻合，优先沿用原版角色、动作、构图，勿额外加入主持人和展示屏。新题材重新设计，不沿用无关文字和数字。"""
    pictures = [agent.jpeg(path, width=1400) for path in sorted((snapshot / "references/boards").glob("sheet-*.jpg"))]
    motion = snapshot / "references/motion.jpg"
    if motion.exists():
        pictures.append(agent.jpeg(motion, width=1080))
    return doc, pictures or refs


def drawing(snapshot, p, bible, groups, index):
    group = groups[index]
    selected = [k for k in group.get("references", []) if k in CASES]
    words = "".join(cue[2] for cue in group["cues"])
    def clean(text):
        return re.sub(r"\W", "", text).lower()

    words = clean(words)
    # Exact matches supplement a missing director hint. They never select a scene.
    matches = [key for key, row in CASES.items() if clean(row[-1]) in words]
    names = list(dict.fromkeys(matches + selected))
    compact = p.get("compactDrawing")
    frames = snapshot / "references/frames"
    images, labels = [], []
    for key in names:
        path = frames / f"{CASES[key][0]:02d}-{key}.jpg"
        if path.exists():
            images.append(agent.jpeg(path, width=640))
            labels.append(key)
        if len(images) == (3 if compact else 5):
            break
    for page in dict.fromkeys([(CASES[k][0] - 1) // 21 + 1 for k in names if k not in labels] or [1]):
        path = snapshot / f"references/boards/sheet-{page}.jpg"
        if path.exists() and len(images) < (1 if compact else 6):
            images.append(agent.jpeg(path, width=1260))
            labels.append(f"拼图{page}")
    motion = snapshot / "references/motion.jpg"
    if motion.exists():
        images.append(agent.jpeg(motion, width=960))
        labels.append("连续动作")
    style = (snapshot / "references/style.md").read_text().split("## 画面")[-1].split("## 声音")[0]
    instructions = (snapshot / "SKILL.md").read_text()
    direction = next((line for line in instructions.splitlines() if "语义分镜" in line), "")
    context = dict(board=group, bible=bible, brief=p["brief"], spec=film_board.drawing_spec(p),
                   previous=groups[index - 1]["action"] if index else "",
                   following=groups[index + 1]["action"] if index + 1 < len(groups) else "")
    # The director already has the full index. Send the painter just the
    # matching cases and let it omit repeated JSON field names in long drawings.
    candidates = names if compact else CASES
    prompt = f"""调用 write_storyboard，完成第 {index+1}/{len(groups)} 个分镜。参考图依次为 {labels}。遵守本次文案和已锁定的水粉风格。
{style}
原 Skill 的分镜要求如下。其中自定义绘图通过下方原创布景接口完成，无需提交代码。
{direction}
返回 {{"cinema":[{{"cue":1,"scene":"dig","camera":"切"}},{{"cue":2,"scene":"layers","set":"road","camera":"停"}}],
"layers":[{{"set":"road","id":"sky","name":"天空","shape":"panel","x":540,"y":790,"w":1008,"h":1450,"color":"#91D6EF"}},{{"set":"road","id":"car","name":"汽车","shape":"car","x":500,"y":760,"w":430,"h":260,"travel":130}}]}}。
cues 是 [编号,起始帧,字幕]，逐条给出 {len(group['cues'])} 个子镜头。运镜只用 切 停 缓推 快推 横移 拉远。
每镜按语义独立选择，不要把所有道具放进同一块屏幕。只在比较或总结时有意分格。禁止裁字、倒字和无来源的手。
1. 原生整景：下列索引每项为 [ID,用途,动作,运镜,旧旁白]。只有旧旁白语义、屏上文字、数字和限定语适合当前内容时才选用，直接填 scene 为对应 ID，无需重画或加图层。不要按编号套播。连续同场景会延续动作，续镜用停。完全使用原生时 layers 为空数组。
{film_board.compact([[k,*CASES[k][1:]] for k in candidates])}
2. 原创：scene 填 layers，set 填布景英文标识。只显示同 set 图层，不同事件可以完全换景。每个 set 独立满幅背景和主体，动作进度按连续同布景时间。图层 id 全段唯一。连接部件用 parent 指向本布景先定义的父层 ID，初始坐标都用画布绝对位置，位移旋转由父层带动，禁止给袖口、手掌、手指各写独立漂移。优先用整体角色或道具动作。
{agent.LAYER_RULES}
{film_board.compact(context)}"""
    if compact:
        prompt += """
本次请用紧凑格式提交 layers。每层为 [set,id,中文名,shape,x,y,w,h,color,附加属性]，末项可省略，附加属性对象只写非默认的 text、parent、travel、rise、turn 或 poses。
示例 ["road","car","汽车","car",500,760,430,260,"#DE4835",{"travel":130}]。同景复用图层，省略零值、空值和说明。原生索引为空时全部原创。"""
    if "beat" in group:
        prompt += film_motion.DRAWING
    return prompt, images


def unpack_layer(item):
    if isinstance(item, dict):
        return item
    check(isinstance(item, list) and len(item) in (9, 10), "紧凑图层字段数不正确")
    extra = item[9] if len(item) == 10 else {}
    check(isinstance(extra, dict) and extra.keys() <= {"text", "parent", "travel", "rise", "turn", "poses"},
          "请检查附加图层属性")
    return dict(zip(("set", "id", "name", "shape", "x", "y", "w", "h", "color"), item[:9]), **extra)


def assemble(group, result, fps=60):
    cuts, layers = result["cinema"], result.get("layers", [])
    check(isinstance(cuts, list) and len(cuts) == len(group["cues"]),
          f"请逐条返回子镜头，cinema 必须恰好有 {len(group['cues'])} 项，每条字幕只能对应一项")
    check(isinstance(layers, list), "图层须为数组")
    # A single neutral background keeps the existing editor's background invariant.
    objects = [engine.obj("paper", "纸底", 540, 789, 1008, 1450, "rect", "#FFFCF5")]
    sets = {}
    for item in layers:
        layer = unpack_layer(item)
        name = ident(layer["set"])
        sets.setdefault(name, []).append(layer)
    # Names in different sets are independent. Keep valid IDs stable, but
    # disambiguate collisions with the editor's own layers and earlier sets.
    reserved = {"paper", "caption", "material", "host"} | {"art_" + key for key in CASES}
    original = {ident(item["id"]) for items in sets.values() for item in items}
    layer_ids = {}
    for name, items in sets.items():
        check(items[0]["shape"] == "panel", "每个原创布景需要独立背景")
        row = dict(text="", duration=group["duration"])
        shot, = agent.storyboard([row], {"shots": [dict(camera="切", layers=items)]})
        ids = layer_ids[name] = {}
        for item, obj in zip(items, shot["objects"]):
            key = obj["id"]
            check(key not in ids, "同一布景内对象标识重复")
            if key in reserved:
                number = len(objects)
                while f"layer_{number}" in reserved | original:
                    number += 1
                obj["id"] = f"layer_{number}"
            reserved.add(obj["id"])
            ids[key] = obj["id"]
            obj["stage"] = "set_" + name
            if "parent" in item:
                parent = ident(item["parent"])
                check(parent in ids and parent != key, "父层须在同布景内先定义")
                obj["parent"] = ids[parent]
            # Models use exactly zero for entrance/exit poses. Keep the
            # transform invertible at subpixel size; reject other bad poses.
            if isinstance(obj.get("poses"), list):
                obj["poses"] = [
                    [*pose[:4], .0001] if isinstance(pose, list) and len(pose) == 5
                    and type(pose[4]) in (int, float) and pose[4] == 0 else pose
                    for pose in obj["poses"]
                ]
            objects.append(obj)
    views, used = [], set()
    for (cue, frame, _), cut in zip(group["cues"], cuts):
        check(type(cut["cue"]) is int and cut["cue"] == cue, "子镜头编号与字幕不一致")
        scene = cut["scene"]
        if scene == "layers":
            check(cut.get("set") in sets, "请指定已绘制的布景")
            stage = "set_" + cut["set"]
        else:
            check(scene in CASES, "未知的原生场景")
            stage = "art_" + scene
            if stage not in used:
                objects.append(engine.obj(stage, CASES[scene][2], 540, 789, 1008, 1450, "illustration",
                                          illustration=scene, stage=stage))
        used.add(stage)
        views.append(dict(frame=frame, camera=cut["camera"], stage=stage, zoom=1, focus=""))
    check(all("set_" + name in used for name in sets), "存在未使用的布景")
    for view in views:
        view["hide"] = [o["id"] for o in objects[1:] if o["stage"] != view["stage"]]
    sub = engine.caption(group["cues"][0][2])
    sub["following"] = [text for _, _, text in group["cues"][1:]]
    shot = dict(id=uid(), scene="layers", camera=views[0]["camera"], cinema=views, objects=objects + [sub],
                duration=group["duration"], offset=group["offset"], title=group["title"], action=group["action"],
                voice="".join(cue[2] for cue in group["cues"]), depends=[], fx=result.get("fx", []))
    film_motion.stage(group, shot, cuts, layer_ids, fps)
    shot["fx"] = film_sound.events(shot, fps)
    return shot
