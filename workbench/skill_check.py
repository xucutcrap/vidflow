"""Decode the actual clips in an isolated environment, including the edited variant."""

import json
import sys
from pathlib import Path

import cv2
import numpy as np


def frames(path, fractions):
    cap = cv2.VideoCapture(str(path))
    try:
        count = int(cap.get(cv2.CAP_PROP_FRAME_COUNT))
        targets = sorted({min(count - 1, int(f * count)) for f in fractions})
        for i in range(targets[-1] + 1):
            if not cap.grab():
                raise ValueError(f"无法解码第 {i} 帧")
            if i in targets:
                ok, image = cap.retrieve()
                if not ok:
                    raise ValueError(f"抽帧失败 {i}")
                yield i, image
    finally:
        cap.release()


def verify(timeline, changed, clips):
    time = 0
    rows = []
    mode = timeline["quality"]
    fps = timeline["spec"]["fps"]
    for index, (shot, clip) in enumerate(zip(timeline["shots"], clips)):
        focus = shot["scene"] == "craft" or index in (0, len(clips) - 1)
        count = round(shot["duration"] * fps)
        if mode == "fine":
            points = [i / count for i in range(count)]
        elif mode == "standard" or focus or shot["id"] == changed:
            points = [0.16, 0.5, 0.84] + ([0.5 + 1 / count, 0.5 + 2 / count] if focus else [])
        else:
            points = [0.5]
        # Sample each camera view even when several cuts share one rendered clip.
        cuts = shot.get("cinema", [])
        if cuts:
            starts = [cut["frame"] for cut in cuts] + [count]
            # Three frames per camera cut, even if a single long board contains
            # many cuts. Keep each cut on the same row for visual inspection.
            sheet_points = {a + int((b - a) * fraction) for a, b in zip(starts, starts[1:])
                            for fraction in (0.18, 0.65, 0.90)}
            if mode != "fine":
                points.extend((i + 0.5) / count for i in sheet_points)
        elif mode == "fine":
            sheet_points = set(range(0, count, max(1, count // 8)))
        else:
            sheet_points = {min(count - 1, int(t * count)) for t in points}
        previous = None
        motion = 0
        samples = 0
        sheet = []
        sub = next(o for o in shot["objects"] if o["id"] == "caption")
        check_caption = (
            sub["text"].strip()
            and not sub.get("hidden")
            and sub.get("opacity", 1) > 0.8
            and not sub.get("dy")
            and not sub.get("color")
        )
        for i, im in frames(clip, points):
            view = cv2.resize(im, (180, 320), interpolation=cv2.INTER_AREA)
            art = view[15:245].astype(float)
            if art.std() < 4:
                raise ValueError(f"{shot['id']} {time + i / fps:.3f}s 画面为空，请增加主体")
            if previous is not None:
                motion = max(motion, float(np.mean(abs(art - previous))))
            previous = art
            samples += 1
            if i in sheet_points:
                sheet.append(view)
            if (
                i == int(count * 0.5)
                and check_caption
                and np.count_nonzero(view[259:286].mean(axis=2) < 165) < 6
            ):
                raise ValueError(f"{shot['id']} {time + i / fps:.2f}s 未检测到字幕，请检查字号和位置")
        columns = min(6, len(sheet))
        while len(sheet) % columns:
            sheet.append(np.full_like(sheet[0], 255))
        grid = [np.concatenate(sheet[k:k + columns], axis=1) for k in range(0, len(sheet), columns)]
        cv2.imwrite(f"{shot['id']}.jpg", np.concatenate(grid, axis=0))
        if samples > 1 and motion < 0.12:
            raise ValueError(f"{shot['id']} {time:.2f}s 未检测到有效动作，需增加位移")
        rows.append({"id": shot["id"], "start": time, "samples": samples, "motion": round(motion, 3)})
        time += shot["duration"]
    result = {"shots": rows, "quality": mode}
    if changed != "-":
        j = next(i for i, s in enumerate(timeline["shots"]) if s["id"] == changed)
        target = Path("changed-object").read_text() if Path("changed-object").exists() else "hammer"
        points = [0.13, 0.49, 0.83]
        cuts = timeline["shots"][j].get("cinema", [])
        if cuts:
            count = round(timeline["shots"][j]["duration"] * fps)
            starts = [cut["frame"] for cut in cuts] + [count]
            spans = [(a,b) for cut,a,b in zip(cuts, starts, starts[1:]) if target not in cut["hide"]]
            if not spans:
                raise ValueError("修改对象在所有子镜头中不可见")
            a, b = max(spans, key=lambda span: span[1] - span[0])
            points = [(a + (b - a)*u)/count for u in points]
        proof = []
        centers = []
        for (i, a), (_, b) in zip(frames(clips[j], points), frames("edited.mp4", points)):
            diff = cv2.absdiff(a, b).max(axis=2) > 50
            if diff.sum() < 80 or diff.mean() > 0.45:
                raise ValueError(f"{changed} 帧 {i} 独立对象位移未通过")
            if changed == "craft" and target == "hammer":

                def head(im):
                    region = im[300:610, 560:1020]
                    mask = (region[:, :, 2] < 65) & (region[:, :, 1] < 90) & (region[:, :, 0] < 120)
                    _, _, stats, centers = cv2.connectedComponentsWithStats(mask.astype("uint8"))
                    if len(stats) < 2 or max(stats[1:, 4]) < 200:
                        raise ValueError("没有定位到锤头")
                    return float(centers[1 + stats[1:, 4].argmax(), 0])

                before, after = head(a), head(b)
                centers.append(before)
                if abs(after - before - 20) > 3 or diff[150:710, 80:550].mean() > 0.002:
                    raise ValueError(f"锤子位移或橘猫稳定性异常 {before} {after}")
                proof.append({"frame": i, "center": round(before + 560, 2), "offset": round(after - before, 2)})
            else:
                proof.append({"frame": i, "pixels": int(diff.sum())})
            cv2.imwrite(f"before-{i}.png", a)
            cv2.imwrite(f"after-{i}.png", b)
        if centers and max(centers) - min(centers) < 15:
            raise ValueError("锤头在三个时点的摆幅不足")
        result.update(proof=proof, editedShot=changed, editedObject=target)
    return result


if __name__ == "__main__":
    print(json.dumps(verify(json.loads(Path(sys.argv[1]).read_text()), sys.argv[2], sys.argv[3:])))
