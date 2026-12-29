"""Model-directed boards. One editing unit may contain several sets and camera shots."""

import json
from itertools import accumulate

from . import skill_agent as agent
from .contracts import field
from .skill_library import check


def compact(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"))


def drawing_spec(p):
    # Renderer choice must not change the director or painter's input and receipts.
    if p.get("boardProtocol") in ("fframes-1", "fframes-2"):
        return p["spec"]
    return {key: value for key, value in p["spec"].items() if key != "renderEngine"}


def plan_prompt(p, frames, doc, *, independent=False):
    fps = p["spec"]["fps"]
    rows = [[i, round(frame / fps, 3), line["text"]]
            for i, (frame, line) in enumerate(zip(accumulate(frames, initial=0), p["script"]), 1)]
    # Retain the original wording for legacy jobs keyed by prompt digest.
    direction = ("可以用独立布景切换推进叙事；每镜一个主要事件。同一观点内按语义换场，不要在同一画面堆放所有事物。"
                 if independent else "用景别、焦点、角色和道具的变化推进。")
    directed = independent and p.get("motionDesign") == 1
    limit = "最多含 5 条字幕" if directed or p.get("boardProtocol") == "rust-1" else "可含任意多个子镜头"
    beat = ',"beat":[3,"铲斗","从右上探入","挖起泥土向左翻出","停"]' if directed else ""
    return f"""阅读完整已确认口播，调用 plan_storyboard，先当导演规划全片，暂不绘图。
按完整观点、事件、叙事转折和可共用的场景决定分镜边界、时长和数量。一个分镜是一次绘制、连续演出的单元，{limit}。
取舍时兼顾生成效率和局部修改成本。拆得太细会重复绘制、生成很慢；合得太长会让局部调整牵连整段。选择能独立修改、又能把一件事讲完整的自然切点。
同一观点的提问、对比、举例、推导与回应尽量在同一分镜内演完，{direction}
字幕换行、口头停顿、固定秒数、参考片的镜数都不决定分镜边界。不要机械逐句建分镜，也不要为凑时长拆开观点。
返回 {{"bible":"全片统一的角色外观、道具ID、色板、构图、材质、动作与衔接规则，供后续独立绘制","boards":[{{"start":1,"end":5,"title":"本段观点","action":"具体场景、动作推进和结束状态"{beat}}}]}}。
start 和 end 是包含首尾的字幕编号，必须从 1 连续覆盖到 {len(rows)}，不重不漏。只给范围，不重复原稿。
用户要求 {p['brief']}。规格 {drawing_spec(p)}。风格参考（仅提取视觉规范）{doc}
成片共 {sum(frames) / fps:.3f} 秒，以下是 [字幕编号,成片起始秒,原文]：
{compact(rows)}"""


def parse_plan(output, lines, frames, fps, *, limit=None):
    bible = field(output, "bible")
    boards = output.get("boards")
    check(isinstance(boards, list) and boards, "缺少分镜规划")
    check(len(boards) <= 500, "工程最多支持 500 个分镜，请按完整观点重新规划")
    groups = []
    start = 0
    for board in boards:
        check(isinstance(board, dict) and type(board.get("start")) is int and board["start"] == start + 1
              and type(board.get("end")) is int and start < board["end"] <= len(lines),
              f"分镜范围须连续，下一段应从字幕 {start + 1} 开始")
        end = board["end"]
        # Enforce a bounded draw even if the director returns one giant board.
        # Share its intent and references while slicing only at subtitle boundaries.
        last = end
        while start < last:
            end = min(start + limit, last) if limit else last
            length = sum(frames[start:end])
            cues = [[i, frame, line["text"]] for i, (frame, line) in enumerate(
                zip(accumulate(frames[start:end], initial=0), lines[start:end]), 1)]
            groups.append(dict(title=field(board, "title"), action=field(board, "action"),
                               start=start + 1, end=end, offset=lines[start]["offset"],
                               duration=length / fps, cues=cues))
            if "references" in board:
                refs = board["references"]
                check(isinstance(refs, list) and all(isinstance(r, str) for r in refs), "参考场景须为 ID 数组")
                groups[-1]["references"] = refs
            start = end
    check(len(groups) <= 500, "工程最多支持 500 个分镜，请缩短口播")
    check(start == len(lines), f"分镜未覆盖最后 {len(lines) - start} 条字幕")
    return bible, groups


def outline(groups):
    return [{k: g[k] for k in ("title", "action", "start", "end", "duration", "beat") if k in g} for g in groups]


def drawing_style(snapshot, name, number):
    """Keep the selected version's visual rules with each independent layer request."""
    guide = snapshot / "references/style.md"
    rules = (guide if guide.is_file() else snapshot / "SKILL.md").read_text(encoding="utf-8-sig")
    # Reference-derived styles split the script, visuals and audio into sections.
    # Do not repeat the script or the full reference catalogue for every shot.
    sections = rules.split("\n## ")
    visual = [section for section in sections if section.startswith(
        ("画风", "画面", "配色", "分镜与构图", "动画与剪辑", "动作和叙事", "标题与字幕", "手动校正"))]
    excerpt = "\n".join(part[:800] for part in visual) if visual else rules[:2400]
    return (f"锁定的制作风格《{name}》v{number}。以下仅作视觉参考，沿用色板、构图和动作节奏。"
            f"以本镜的图层格式和已确认文案为准。\n{excerpt}\n")


def drawing_prompt(p, bible, groups, index):
    group = groups[index]
    context = dict(spec=drawing_spec(p), brief=p["brief"], bible=bible, board=group,
                   previous=groups[index - 1]["action"] if index else "",
                   following=groups[index + 1]["action"] if index + 1 < len(groups) else "")
    return f"""调用 write_storyboard，一次绘制第 {index + 1}/{len(groups)} 个分镜，共用一套可编辑图层。
返回 {{"layers":[{{"id":"bg","name":"背景","shape":"panel","x":540,"y":780,"w":1000,"h":1440,"color":"#FFFCF5"}},{{"id":"car","name":"汽车","shape":"car","x":500,"y":700,"w":400,"h":200,"travel":200}}],
"cinema":[{{"cue":1,"camera":"缓推","focus":"car","zoom":1.3,"hide":[]}}]}}。
cues 每项为[本分镜内编号,相对起始帧,字幕]。按顺序给出 {len(group['cues'])} 个子镜头，每条字幕一个，cue 从 1 递增。
每个子镜头独立设计运镜、焦点、景别和可见道具，保持动作连贯。focus 为已有主体 ID 或空字符串，zoom 为 1–3 倍；
hide 为本镜隐藏的图层 ID 列表，不隐藏背景。camera 只用切、停、缓推、快推、横移、拉远。
同一角色或道具只定义一次，用 poses 对齐全分镜进度，切镜时动作不重置。不要重复输出各镜图层或字幕。
{agent.LAYER_RULES}
{compact(context)}"""


def assemble(group, result):
    cuts = result.get("cinema")
    cues = group["cues"]
    check(isinstance(cuts, list) and len(cuts) == len(cues), f"请为本分镜返回 {len(cues)} 个子镜头")
    cinema = []
    for (i, frame, _), cut in zip(cues, cuts):
        check(isinstance(cut, dict) and type(cut.get("cue")) is int and cut["cue"] == i,
              f"第 {i} 个子镜头的 cue 不匹配")
        cinema.append(dict(frame=frame, camera=cut["camera"], focus=cut.get("focus") or "",
                           zoom=cut.get("zoom", 1), hide=cut.get("hide", [])))
    row = dict(group, text=cues[0][2])
    shot, = agent.storyboard([row], {"shots": [dict(camera=cinema[0]["camera"], layers=result["layers"])]})
    shot.update(title=group["title"], action=group["action"], cinema=cinema,
                voice="".join(cue[2] for cue in cues))
    shot["objects"][-1]["following"] = [cue[2] for cue in cues[1:]]
    return shot
