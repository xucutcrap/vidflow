"""Expand optional drawing shortcuts before the ordinary Vibe Motion validator."""
from math import cos, pi, sin

from .scene_design import COLOR, bounded


def guide(width, height, bottom):
    return f"""为这一镜设计可直接播放的原创分层矢量动画。画布 {width}×{height}，左上为原点。按 styleGuide 和样帧统一造型与光色，按照 direction、spoken 和 drawBeats 表演，遵守词戳。
只返回紧凑 JSON {{"visuals":[{{"layers":[{{"parts":[["circle",120,200,80,"#ED7451"]],"pivot":[120,200],"keys":[[0,0,0],[0.6,60,0],[1,48,0]]}}]}}]}}。每拍一项。
一次构建场景，各层按遮挡顺序绘制。每拍总共约 25–40 个图元，5–9 层。细节用复合路径和 box 合并。主体占画宽约七成。用复合路径绘出具体物件、环境和细节，避免仅文字、方框和箭头。活动部件独立分层，支点在关节，主动作、碰触、反应错开并贯穿本拍。不要重复播放器的运镜。
parts 支持 ["rect",x,y,宽,高,圆角,色]、["circle",x,y,r,色]、["ellipse",x,y,rx,ry,色]、["path",SVG路径,填色,描边,线宽]（无描边可省末两项，每条最多460字符）、["text",中心x,基线y,字号,色,文字]。
立体物件可用 ["box",左,上,宽,高,厚度,色] 自动生成顶面和右侧面。刻度盘可用 ["dial",中心x,中心y,半径,色]，指针另画。颜色 #RRGGBB 或 none。
静止层省略 keys。运动层给 pivot:[x,y] 和 2–6 个 keys，每个 [时间比例,位移x,位移y,缩放,旋转度数,透明度]，时间0到1严格递增，末三项默认1,0,1。至少两个非文字部件有实质运动。只写必要专名、数字与单位，文字保持在 x=40–{width-40}、y=45–{bottom-32}，两个标签间隔至少两个字号，短词不换行，不得重复字幕或解释句。"""


def tint(color, factor):
    return "#" + "".join(f"{min(255, round(int(color[i:i+2], 16)*factor)):02x}" for i in (1, 3, 5))


def parts(item):
    if not isinstance(item, list) or not item or item[0] not in ("box", "dial"):
        return [item]
    if (len(item) != (7 if item[0] == "box" else 5) or not isinstance(item[-1], str)
            or not COLOR.fullmatch(item[-1]) or not all(bounded(n, -960, 1920) for n in item[1:-1])
            or min(item[3:-1]) <= 0):
        raise ValueError("立体块或刻度盘的参数无效。")
    if item[0] == "box":
        _, x, y, w, h, d, color = item
        return [["rect", x, y, w, h, 0, color],
                ["path", f"M{x} {y}l{d} {-d}h{w}l{-d} {d}z", tint(color, 1.22)],
                ["path", f"M{x+w} {y}l{d} {-d}v{h}l{-d} {d}z", tint(color, .73)]]
    _, x, y, r, color = item
    marks = []
    for i in range(12):
        angle = pi*i/6
        marks.append("M%d %dL%d %d" % tuple(v for length in (r*.76, r*.9)
                     for v in (x + sin(angle)*length, y + cos(angle)*length)))
    return [["circle", x, y, r, color], ["path", "".join(marks), "none", tint(color, .55), max(1, r*.035)]]


def expand(output):
    if not isinstance(output, dict) or not isinstance(output.get("visuals"), list):
        return output
    for visual in output["visuals"]:
        if not isinstance(visual, dict) or not isinstance(visual.get("layers"), list):
            continue
        for layer in visual["layers"]:
            if not isinstance(layer, dict):
                continue
            if isinstance(layer.get("parts"), list):
                layer["parts"] = [p for item in layer["parts"] for p in parts(item)]
            if isinstance(layer.get("keys"), list):
                layer["keys"] = [k + [1, 0, 1][len(k)-3:] if isinstance(k, list) and 3 <= len(k) < 6 else k
                                 for k in layer["keys"]]
    return output
