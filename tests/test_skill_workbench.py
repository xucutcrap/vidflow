"""Build the state machine against a temporary library. Never contact a paid model."""

import json
import subprocess
import sys
import tempfile
import threading
import unittest
import wave
from copy import deepcopy
from io import BytesIO
from pathlib import Path
from unittest.mock import Mock, patch
from zipfile import ZipFile

from workbench import film_transcript as speech
from workbench import skill_agent as agent
from workbench import skill_engine as engine
from workbench.douyin import DouyinLibrary
from workbench.model_provider import ModelProvider
from workbench.skill_films import Films, Interrupted, NarrationError, usage_rows, validate, voice_frames
from workbench.usage import summary
from workbench.skill_library import Library, digest, receive, save


class ReferenceSkillTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.lib = Library(self.root)
        self.key = "a" * 32
        self.analysis = {
            "identity": {"name": "纸片", "tagline": "暖色纸面"},
            "analysisMode": "multimodal",
            "telemetry": {"keyframes": [{"filename": "kf_01.jpg"}]},
            "visualSystem": {"motionGuide": {"drawing": "细墨线勾边"}},
            "contracts": {"scriptPromptBlock": "旁白短句"},
        }
        self.refs = DouyinLibrary(self.root / "douyin", analyzer=lambda *a, **kw: deepcopy(self.analysis))
        self.addCleanup(self.refs.ledger.close)
        self.addCleanup(self.refs.shutdown)
        self.folder = self.refs.items_root / self.key
        save(self.folder / "state.json", {"id": self.key, "status": "completed"})
        (self.folder / "video.mp4").touch()
        (self.folder / "keyframes").mkdir()
        (self.folder / "keyframes/kf_01.jpg").write_bytes(b"sample")

    def test_analysis_creates_portable_skill_and_updates_without_overwriting(self):
        self.refs.bind_skills(self.lib)
        with patch.object(agent, "invoke", side_effect=AssertionError("unexpected paid call")):
            self.refs.start_analysis(self.key)
            self.refs.analysis_executor.submit(lambda: None).result(timeout=10)
        item = self.refs.get_download(self.key)
        self.assertEqual(item["analysisStatus"], "completed", item.get("analysisError"))
        self.assertIsNone(item["skillError"])
        key = item["skillId"]
        entry = self.lib.get(key)
        self.assertIsNone(entry["active"])
        first = entry["versions"][0]
        self.assertIn("细墨线勾边", first["rules"])
        self.assertIn("旁白短句", first["rules"])
        self.lib.manage(key, {"action": "edit", "number": 1, "rules": "手动修改"})
        self.refs.bind_skills(Library(self.root))
        self.assertEqual(len(self.lib.get(key)["versions"]), 2)
        self.refs.update_analysis(self.key, {"identity": {"name": "新名称"}})
        versions = self.lib.get(key)["versions"]
        self.assertEqual(len(versions), 3)
        self.assertEqual(versions[1]["rules"], "手动修改")
        self.assertEqual(versions[2]["name"], "新名称")
        self.refs.delete_download(self.key)
        self.assertEqual((self.lib.source(key, 1) / "references/frame-01.jpg").read_bytes(), b"sample")

    def test_backfill_ignores_incomplete_and_deleted_skills(self):
        save(self.folder / "analysis.json", {**self.analysis, "analysisMode": "telemetry-text"})
        self.refs.bind_skills(self.lib)
        self.assertIsNone(self.refs.get_download(self.key)["skillId"])
        save(self.folder / "analysis.json", self.analysis)
        self.refs.bind_skills(self.lib)
        key = self.refs.get_download(self.key)["skillId"]
        self.lib.manage(key, {"action": "delete", "number": 1})
        self.refs.bind_skills(Library(self.root))
        self.assertIsNone(self.refs.get_download(self.key)["skillId"])

    def test_local_failure_keeps_paid_result_for_recovery(self):
        self.refs.bind_skills(self.lib)
        with patch.object(self.lib, "sync_reference", side_effect=OSError("磁盘已满")):
            self.refs._run_analysis(self.key)
        item = self.refs.get_download(self.key)
        self.assertTrue(item["hasAnalysis"])
        self.assertEqual(item["skillError"], "磁盘已满")
        self.refs.bind_skills(self.lib)
        self.assertTrue(self.refs.get_download(self.key)["skillId"])
        self.assertIsNone(self.refs.get_download(self.key)["skillError"])


class WorkbenchTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.temp = tempfile.TemporaryDirectory()
        cls.addClassCleanup(cls.temp.cleanup)
        cls.data = Path(cls.temp.name)
        (cls.data / "skill-env/bin").mkdir(parents=True)
        (cls.data / "skill-env/bin/python").touch()
        cls.models = ModelProvider(cls.data)
        cls.films = Films(cls.data, cls.models)
        cls.lib = cls.films.lib

    def file(self, name, body):
        key = receive(self.lib.uploads, BytesIO(body), len(body), name)["key"]
        return {"key": key, "name": name}

    def draft(self):
        return self.lib.create(
            {"name": "测试", "files": [self.file("SKILL.md", b"# Test\n[ref](references/cat.png)")]}
        )

    def publish(self, entry, num=1):
        path = self.data / "films" / "proof" / "exports" / "test.mp4"
        path.parent.mkdir(exist_ok=True, parents=True)
        engine.run([*engine.FF, "-f", "lavfi", "-i", "color=c=green:s=48x64:d=3", "-c:v", "libx264", path])
        v = entry["versions"][num - 1]
        v.update(
            state="confirm",
            tests=[{"project": "proof", "file": path.name, "passed": True, "sha256": digest(path)}],
        )
        self.lib.put(entry)
        return self.lib.manage(
            entry["id"], {"action": "publish", "number": num, "confirm": True, "file": path.name}
        )

    def project(self, **kw):
        with patch("threading.Thread.start"):
            return self.films.create(dict(kind="script", text="A", model=True, **kw))

    def test_missing_files_and_immutable_fix(self):
        e = self.draft()
        self.assertEqual(e["versions"][0]["state"], "draft")
        patch_file = self.file("references/cat.png", b"cat")
        fixed = self.lib.manage(e["id"], {"action": "edit", "number": 1, "files": [patch_file]})
        self.assertEqual([v["state"] for v in fixed["versions"]], ["draft", "ready"])
        self.assertFalse((self.lib.source(e["id"], 1) / patch_file["name"]).exists())
        with ZipFile(self.lib.export(e["id"], 2)) as z:
            self.assertEqual(z.read("references/cat.png"), b"cat")
            self.assertIn("SKILL.md", z.namelist())

    def test_directory_keeps_extensionless_engine_files(self):
        item = self.lib.create(
            {
                "files": [
                    self.file("SKILL.md", b"# Brush\n[tool](scripts/go)"),
                    self.file("scripts/go", b"hello"),
                    self.file("assets/paint", b"paint"),
                ]
            }
        )
        src = self.lib.source(item["id"], 1)
        self.assertEqual((src / "scripts/go").read_bytes(), b"hello")
        self.assertEqual((src / "assets/paint").read_bytes(), b"paint")
        self.assertEqual(item["versions"][0]["gaps"], [])

    def test_directory_zip_and_paths(self):
        for name in ("dir/../file", "/tmp/file", "dir/.env"):
            with self.assertRaises(ValueError):
                self.lib.create({"files": [self.file(name, b"input")]})
        for name in ["demo/refs/item.png", "../bad.png"]:
            archive = BytesIO()
            with ZipFile(archive, "w") as z:
                z.writestr("demo/SKILL.md", "[test](refs/item.png)")
                z.writestr(name, b"image")
            d = {"files": [self.file("demo.zip", archive.getvalue())]}
            if name.startswith(".."):
                with self.assertRaises(ValueError):
                    self.lib.create(d)
            else:
                e = self.lib.create(d)
                self.assertFalse(e["versions"][0]["gaps"])

    def test_github_selects_only_named_skill_and_records_commit(self):
        fixture = BytesIO()
        with ZipFile(fixture, "w") as z:
            z.comment = b"c" * 40
            z.writestr("repo-main/demo/SKILL.md", "# Selected")
            z.writestr("repo-main/demo/assets/brush.txt", "brush")
            z.writestr("repo-main/other/SKILL.md", "# Not selected")
        fixture.seek(0)
        with patch("workbench.skill_library.urlopen", return_value=fixture) as archive:
            item = self.lib.create({"github": "https://github.com/demo/repo/blob/main/demo/SKILL.md"})
        self.assertEqual(archive.call_args.args[0], "https://codeload.github.com/demo/repo/zip/main")
        v = item["versions"][0]
        self.assertEqual(v["files"], ["SKILL.md", "assets/brush.txt"])
        self.assertTrue(v["origin"].endswith("c" * 40))
        with self.assertRaises(ValueError):
            self.lib.create({"github": "https://example.org/not-a-repo"})

    def test_stage_progress_is_scoped_to_active_generation(self):
        with patch("threading.Thread.start"):
            p = self.films.create(dict(skill="gouache", number=1, trial=True, model=False))
        folder = self.films.folder(p["id"])
        self.films.update(p, stage="本地转写录音")
        progress = folder / f"asr-{p['generation']}.json"
        save(progress, dict(done=28.38, total=42, segments=13))
        self.assertEqual(self.films.detail(p["id"])["stageProgress"]["percent"], 67)
        row = next(row for row in self.films.summaries() if row["id"] == p["id"])
        self.assertEqual((row["filmStage"], row["progress"]), ("本地转写录音", 67))
        self.assertNotIn("stageProgress", self.films.get(p["id"]))
        self.assertEqual(self.films.progress(dict(p, status="review")), {})
        self.assertEqual(self.films.progress(dict(p, generation=p["generation"] + 1)), {})
        self.films.update(p, stage="渲染镜头", shots=[{}, {}], previews={"a": "a.mp4"},
                          log=[dict(stage="复用镜头", shot="a")])
        detail = self.films.detail(p["id"])
        self.assertEqual((detail["stage"], detail["stageProgress"]["percent"]), ("高清渲染", 50))
        self.assertEqual(detail["log"][0], dict(stage="高清渲染", shot="a", cached=True))
        self.assertEqual(self.films.get(p["id"])["log"][0]["stage"], "复用镜头")
        self.assertEqual(self.films.progress(dict(p, stage="生成旁白", script=[{}, {}, {}], linesDone=1))["percent"], 33)
        self.films.update(p, status="paused")

    def test_hd_progress_counts_cached_boards_without_changing_stage(self):
        p = self.project(mode="auto")
        shots = [dict(id="s1", cinema=[{}, {}]), dict(id="s2", cinema=[{}], depends=["s1"])]
        self.films.update(p, shots=shots)
        seen = []

        def render(folder, spec, shot, src, force):
            seen.append((p["stage"], self.films.progress(p)))
            return folder / (shot["id"] + ".mp4"), shot["id"] == "s1"

        with patch.object(engine, "render_shot", side_effect=render):
            self.films.clips(p, self.films.folder(p["id"]), None)
        self.assertEqual([stage for stage, info in seen], ["高清渲染", "高清渲染"])
        self.assertEqual(seen[0][1]["percent"], 0)
        self.assertEqual(seen[1][1], dict(done=1, total=2, unit="个分镜", percent=50))
        self.assertEqual(self.films.progress(p)["percent"], 100)
        self.assertEqual([row["cached"] for row in p["log"][-2:]], [True, False])
        self.films.update(p, status="paused")

    def test_motion_director_binds_action_to_correct_cue_and_set(self):
        from workbench import film_board, film_motion, gouache_board
        lines = [dict(text=str(i), offset=i) for i in range(5)]
        output = dict(bible="小车", boards=[
            dict(start=1, end=2, title="等待", action="看路", beat=None),
            dict(start=3, end=5, title="出发", action="越过桥面", beat=[4, "车", "起步", "驶过桥", "横移"])])
        _, groups = film_board.parse_plan(output, lines, [60]*5, 60)
        film_motion.direct(output, groups, 60)
        self.assertEqual(groups[1]["beat"][0], 2)
        self.assertEqual(output["boards"][1]["beat"][0], 4)
        cuts = [dict(cue=i, camera="切", scene="layers", set="road") for i in (1, 2, 3)]
        layers = [["road", "sky", "天空", "panel", 540, 790, 1008, 1450, "#91D6EF"],
                  ["road", "car", "车", "car", 540, 800, 500, 220, "#DE4835"]]
        result = dict(cinema=cuts, layers=layers)
        with self.assertRaisesRegex(ValueError, "lead"):
            gouache_board.assemble(groups[1], result)
        cuts[1].update(lead="car", path=[[0,-240,0,0,1], [1,240,0,0,1]])
        shot = gouache_board.assemble(groups[1], result)
        validate([shot], dict(width=1080, height=1920, fps=60))
        self.assertEqual(shot["cinema"][1]["camera"], "横移")
        self.assertEqual([k[0] for k in shot["objects"][2]["poses"]], [1/3, 2/3])
        for broken in (None, [6, "车", "左", "右", "横移"], [4, "车", "左", "左", "停"],
                       [4, "车", "左", "右", "切"]):
            output["boards"][1]["beat"] = broken
            with self.assertRaises(ValueError):
                film_motion.direct(output, groups, 60)

    def test_motion_preflight_warns_on_red(self):
        from workbench import film_motion
        p = self.project(skill="gouache", number=1, trial=True, mode="auto")
        shots = engine.example(25)
        self.films.update(p, trial=False, history=[{}], shots=shots, script=[dict(text="保留")],
                          approved=["script", "board", "key"], attempts=3)
        # Fast frames before each cut, isolated flashes and a few quiet holds.
        values = [-1, 20, -1, 0, 12, 0] * 10
        self.assertEqual(film_motion.ratio(film_motion.classify(values)), 0)
        with (patch.object(film_motion, "sample", return_value=values) as sample,
              patch.object(self.films, "call", side_effect=AssertionError("paid request")),
              patch.object(self.films, "clips", side_effect=AssertionError("HD started")),
              patch.object(engine, "soundtrack", side_effect=AssertionError("mix started"))):
            self.films.preflight(p, self.films.folder(p["id"]))
        self.assertEqual(sample.call_count, 5)
        self.assertIn("继续制作", p["motionWarning"])
        self.assertEqual(p["motionReport"]["verdict"], "red")
        self.assertEqual(p["shots"], shots)
        self.assertFalse(p["failures"])
        self.assertEqual(film_motion.report(shots[:1], [values])["verdict"], "yellow")
        moving = [-1, 0, 10, 11, 14, 0] * 10
        self.assertEqual(film_motion.report(shots, [moving]*5)["verdict"], "green")

    def test_motion_prefix_recovers_after_one_redraw(self):
        self.check_motion_retry(2, True)

    def test_motion_prefix_limits_retries_across_resume(self):
        self.check_motion_retry(2, False)

    def test_weak_beat_limits_retries_across_resume(self):
        self.check_motion_retry(0, False)

    def check_motion_retry(self, speed, recover):
        from workbench import film_motion
        p = self.project(skill="gouache", number=1, trial=True, mode="staged")
        lines = [dict(text=f"字幕{i}", duration=5, offset=i*5) for i in range(6)]
        self.films.update(p, script=lines, motionDesign=1, trial=False, approved=["script"])
        calls = []
        plan = dict(bible="小车", boards=[dict(start=i, end=i, title=str(i), action="铲起泥土",
                    beat=[i, "铲斗", "下落", "铲起泥土", "停"]) for i in range(1, 7)])

        def invoke(provider, role, tool, prompt, images):
            if tool == "plan_storyboard":
                self.assertIn('"beat"', prompt)
                calls.append("plan")
                result = plan
            else:
                self.assertIn("lead", prompt)
                calls.append("retry" if "动作重绘" in prompt else p["boardProgress"]["start"])
                result = dict(cinema=[dict(cue=1, scene="dig", camera="停")])
            return dict(result=result, model="offline", tokens=1)

        def measure(folder, spec, shot):
            if len(calls) <= 5 or not recover:
                return [-1]+[speed]*59
            return [-1]+[12]*16+[2]*43

        with (patch.object(self.models, "storyboard_concurrency", return_value=1),
              patch.object(agent, "jpeg", return_value=b"reference"),
              patch.object(agent, "invoke", side_effect=invoke),
              patch.object(film_motion, "inspect_board", side_effect=measure)):
            shots, _ = self.films.recorded_board(p, [300]*6, "规则", [])
            self.assertEqual(len(shots), 6)
            if recover:
                self.assertEqual(calls, ["plan", 1, 2, 3, 4, "retry", 5, 6])
                self.assertFalse(p["motionWarning"])
            else:
                self.assertIn("重绘 2 次", p["motionWarning"])
                self.assertEqual(calls.count("retry"), 2 if speed else 12)
                before = list(calls)
                self.films.recorded_board(p, [300]*6, "规则", [])
                self.assertEqual(calls, before)
        self.films.update(p, status="paused")

    @unittest.skipUnless(sys.platform == "darwin", "CoreGraphics")
    def test_native_motion_probe_excludes_subtitle_and_set_cuts_and_reuses_pixels(self):
        from workbench import film_motion, gouache_board
        spec = dict(width=1080, height=1920, fps=60)
        group = dict(title="驱动", action="滑动", duration=3, offset=0,
                     cues=[[1, 0, "一"], [2, 60, "二"], [3, 120, "三"]])
        result = dict(cinema=[dict(cue=i, scene="layers", set=name, camera="停")
                              for i, name in enumerate(("sky", "sky", "road"), 1)], layers=[])
        for name, color in [("sky", "#FFFFFF"), ("road", "#000000")]:
            result["layers"].extend([[name, "bg", "背景", "panel", 540, 789, 1008, 1450, color],
                                     [name, "box", "箱子", "rect", 540, 780, 440, 980, "#142E4A"]])
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            still = gouache_board.assemble(group, result)
            row = film_motion.sample(root, spec, still)
            self.assertEqual(film_motion.ratio(film_motion.classify(row)), 0)
            self.assertEqual([i for i, v in enumerate(row) if v == -1], [0, 12, 24])
            group["beat"] = [2, "箱子", "左侧", "右侧", "停"]
            result["cinema"][1].update(lead="box", path=[[0,-250,0,0,1],[.8,250,0,0,1]])
            shot = gouache_board.assemble(group, result)
            row = film_motion.verify_direction(root, spec, shot)
            self.assertGreater(film_motion.ratio(film_motion.classify(row)), film_motion.TARGET)
            self.assertEqual(max(row[:12]), 0)
            with patch.object(engine, "run", side_effect=AssertionError("unnecessary render")):
                self.assertEqual(film_motion.sample(root, spec, dict(shot, id="new")), row)

    def test_film_gate_distinguishes_red_verdict_from_command_error(self):
        gate = dict(verdict="red", lights=dict(fast_ratio="red"),
                    explain=dict(summary="快速运动不足", worst_window=dict(start_s=36, end_s=66)))
        args = ["python", "film_gate.py"]
        with patch.object(engine.sp, "run") as run:
            run.return_value = subprocess.CompletedProcess(args, 2, json.dumps(gate).encode(), b"")
            with self.assertRaisesRegex(engine.FilmGateError, "快速运动不足.*36–66 秒"):
                engine.film_gate("python", self.data)
            gate["fast_ratio"] = .01
            run.return_value = subprocess.CompletedProcess(args, 2, json.dumps(gate).encode(), b"")
            self.assertIn("motionWarning", engine.film_gate("python", self.data, allow_low_motion=True))
            gate["lights"]["blank_run_s"] = "red"
            run.return_value = subprocess.CompletedProcess(args, 2, json.dumps(gate).encode(), b"")
            with self.assertRaises(engine.FilmGateError):
                engine.film_gate("python", self.data, allow_low_motion=True)
            run.return_value = subprocess.CompletedProcess(args, 2, b"", b"invalid argument")
            with self.assertRaisesRegex(ValueError, "invalid argument"):
                engine.film_gate("python", self.data)
            run.return_value = subprocess.CompletedProcess(args, 1, b"", b"")
            with self.assertRaisesRegex(ValueError, "film_gate.py.*退出码 1"):
                engine.film_gate("python", self.data)
            run.return_value = subprocess.CompletedProcess(args, 0, b'{"verdict":"pass"}', b"")
            self.assertEqual(engine.film_gate("python", self.data)["verdict"], "pass")

    def test_encoded_motion_failure_requires_new_pictures_before_retry(self):
        from workbench import film_motion
        p = self.project(skill="gouache", number=1, trial=True, mode="auto")
        self.films.update(p, trial=False, history=[{}], shots=engine.example(25),
                          script=[dict(text="保留")], approved=["script", "board", "key"], attempts=3)
        with (patch.object(self.films, "produce", side_effect=engine.MotionGateError("动作不足")) as produce,
              patch.object(self.films, "call", side_effect=AssertionError("paid repair"))):
            self.films.execute(p)
        self.assertEqual(produce.call_count, 1)
        folder = self.films.folder(p["id"])
        with patch.object(film_motion, "sample", return_value=[-1]+[12]*59) as sample:
            p["shots"][0]["fx"] = []
            with self.assertRaisesRegex(film_motion.MotionError, "已跳过重复渲染"):
                self.films.preflight(p, folder)
            sample.assert_not_called()
            p["shots"][0]["objects"][0]["dx"] += 10
            self.films.preflight(p, folder)
            self.assertEqual(sample.call_count, 5)

    def test_red_gate_does_not_recheck_unchanged_film(self):
        for model in (False, True):
            p = self.project(attempts=3)
            self.films.update(p, model=model, history=[{}], shots=[dict(id="a")])
            with (patch.object(self.films, "produce", side_effect=engine.FilmGateError("质检发现问题")) as produce,
                  patch.object(self.films, "call", side_effect=ValueError("无法修改")) as repair):
                self.films.execute(p)
            self.assertEqual(produce.call_count, 1)
            self.assertEqual(repair.call_count, int(model))
            self.assertEqual((p["status"], p["error"]), ("paused", "质检发现问题"))

    def test_direct_audio_uses_transcription_module_and_retains_timing(self):
        local = [dict(offset=0, duration=1, text="连维奇冠军"), dict(offset=1.2, duration=2, text="也输了")]
        media = self.file("voice.wav", b"recording")["key"]
        with patch("threading.Thread.start"):
            p = self.films.create(dict(kind="audio", mode="staged", media=media, model=True,
                                       audioInput=True, speed=1.2))
        folder = self.films.folder(p["id"])
        self.films.update(p, script=local, voiceDuration=3.6)
        service = Mock()
        service.resolve_choice.return_value = {"id": "test", "api": "openai-completions"}
        response = dict(choices=[{"message": {"content": "连围棋冠军，也输了。"}}], usage={"total_tokens": 29})
        with (patch.object(self.models, "module", return_value=service) as module,
              patch.object(speech, "clip", return_value=b"mp3") as clip,
              patch.object(agent, "send_request", return_value=response) as send):
            self.films.listen(p, folder)
            module.assert_called_once_with("transcription")
            clip.assert_called_once_with(folder / "assets" / media, 0, 3.6)
            parts = send.call_args.args[-1]["messages"][0]["content"]
            self.assertNotIn("维奇", parts[0]["text"])
            self.assertEqual(parts[1]["input_audio"], {"data": "bXAz", "format": "mp3"})
            self.assertEqual(p["script"], [dict(local[0], text="连围棋冠军，"), dict(local[1], text="也输了。")])
            self.assertEqual(p["transcriptionSource"], "model")
            self.films.listen(p, folder)
            self.assertEqual(send.call_count, 1)
            self.assertEqual(p["tokens"], 29)

    def test_failed_audio_never_overwrites_review_text(self):
        p = self.project()
        rows = [dict(offset=0, duration=2, text="本地识别文字")]
        self.films.update(p, script=rows, timedVoice="voice.wav", audioInput=True)
        with (patch.object(speech, "clip", return_value=b"audio"),
              patch.object(self.films, "call", side_effect=ValueError("没有音频")),
              self.assertRaisesRegex(NarrationError, "第 1–1 段")):
            self.films.listen(p, self.films.folder(p["id"]))
        self.films.update(p, status="paused")
        p = self.films.action(p["id"], dict(action="review_local", generation=p["generation"], revision=p["revision"]))
        self.assertEqual(p["script"], rows)
        self.assertEqual(p["review"], "script")
        self.assertFalse(p["audioInput"])

    def test_transcription_rejects_missing_audio_and_unrelated_text(self):
        with (patch.object(agent, "send_request", return_value={"choices": [{"message": {"content": "NO_AUDIO"}}]}),
              self.assertRaisesRegex(ValueError, "未收到有效转写")):
            agent.listen(None, {"id": "test", "api": "openai-completions"}, speech.PROMPT, b"audio")
        with self.assertRaisesRegex(ValueError, "不匹配"):
            speech.align([{"text": "真实录音"}], "抱歉，没有收到音频。")
        self.assertEqual(list(speech.batches([0, 15, 30, 45, 48])), [(0, 3), (3, 4)])

    def test_save_transcript_without_advancing_or_retiming(self):
        with patch("threading.Thread.start"):
            p = self.films.create(dict(skill="gouache", number=1, trial=True, model=False))
        self.films.update(p, status="review", review="script",
                          script=[dict(text="原文", duration=1.5, offset=0.0)])
        request = dict(action="save_script", generation=p["generation"], revision=p["revision"])
        with self.assertRaises(ValueError):
            self.films.action(p["id"], dict(request, lines=[" "]))
        saved = self.films.action(p["id"], dict(request, lines=["校对稿"]))
        self.assertEqual(saved["status"], "review")
        self.assertNotIn("script", saved["approved"])
        self.assertEqual(saved["script"], [dict(text="校对稿", duration=1.5, offset=0.0)])
        with self.assertRaises(ValueError):
            self.films.action(p["id"], dict(request, lines=["过期稿"]))
        with self.assertRaises(ValueError):
            self.films.review_audio(p["id"])

    def test_review_speed_round_trip_and_absolute_frame_boundaries(self):
        media = self.file("test.wav", b"source")["key"]
        starts = [0, 1.013, 2.026, 3.039, 4.052]
        srt = "".join(f"{i + 1}\n{engine.stamp(t)} --> {engine.stamp(t + 1)}\n第{i}句\n\n"
                      for i, t in enumerate(starts))
        with patch("threading.Thread.start"):
            p = self.films.create(dict(kind="audio", mode="staged", model=True, fps=60,
                                       speed=1.08, media=media, audioInput=True,
                                       srt=self.file("test.srt", srt.encode())["key"]))
        self.assertFalse(p["audioInput"])
        folder = self.films.folder(p["id"])
        with patch.object(agent, "sources", return_value=("", [])), patch.object(self.films, "call", return_value={}), \
                patch.object(engine, "streams", return_value=[dict(codec_type="audio", duration="5.065")]), \
                self.assertRaises(Interrupted):
            self.films.plan(p, folder)
        self.assertEqual(p["voiceDuration"], 5.065)
        # Simulate a recording transcribed before voiceDuration was introduced.
        p.pop("voiceDuration")
        self.films.update(p)
        lines = [s["text"] for s in p["script"]]
        lines[1] = "校对文字"

        def change(speed, action="save_script"):
            return self.films.action(p["id"], dict(action=action, generation=p["generation"],
                                                   revision=p["revision"], speed=speed, lines=lines))

        for invalid in [True, "2", None, 0.49, 2.01]:
            with self.assertRaisesRegex(ValueError, "口播速度"):
                change(invalid)
        self.assertEqual(self.films.get(p["id"])["generation"], p["generation"])
        for rate in [1.25, 0.9, 1, 1.08]:
            p = change(rate)
            self.assertEqual(p["status"], "review")
            self.assertEqual(p["speed"], rate)
            self.assertEqual([s["text"] for s in p["script"]], lines)
            self.assertEqual([s["offset"] for s in p["script"]], starts)
            self.assertAlmostEqual(sum(s["duration"] for s in p["script"]), 5.065 / rate)
        with patch("threading.Thread.start"):
            p = change(1.25, "script")
        self.assertIn("script", p["approved"])
        plan = dict(bible="蓝色小车", boards=[dict(start=1, end=3, title="起步", action="出发"),
                                             dict(start=4, end=5, title="到达", action="停下")])
        with patch.object(agent, "sources", return_value=("", [])), patch.object(
            self.films, "call", side_effect=[{}, plan, self.drawn(3), self.drawn(2)]
        ), self.assertRaises(Interrupted):
            self.films.plan(p, folder)
        self.assertEqual([shot["offset"] for shot in p["shots"]], [0, starts[3]])
        frames, subtitles = 0, []
        for shot in p["shots"]:
            for at, text in engine.caption_cues(shot, 60):
                subtitles.append((frames + round(at * 60), text))
            frames += round(shot["duration"] * 60)
        self.assertEqual(subtitles, [(round(t / 1.25 * 60), text) for t, text in zip(starts, lines)])
        self.assertEqual(frames, round(5.065 / 1.25 * 60))
        self.assertEqual(p["review"], "board")
        with self.assertRaisesRegex(ValueError, "文案已确认"):
            change(1)

    @staticmethod
    def drawn(count):
        layers = [dict(id="bg", name="背景", shape="panel", x=540, y=700, w=1000, h=1400),
                  dict(id="car", name="小车", shape="car", x=400, y=600, w=300, h=180, travel=120)]
        return dict(layers=layers, cinema=[dict(cue=i + 1, camera="缓推" if i else "切",
                                               focus="car", zoom=1.2) for i in range(count)])

    def test_saved_board_parallelism(self):
        with tempfile.TemporaryDirectory() as root:
            provider = ModelProvider(root)
            with patch.object(self.films, "provider", provider):
                for limit in range(1, 6):
                    provider.save_settings({"shotConcurrency": limit})
                    p = self.project(mode="staged")
                    lines = [dict(text=f"字幕{i}", offset=i, duration=1) for i in range(6)]
                    self.films.update(p, script=lines)
                    barrier = threading.Barrier(limit, timeout=5)
                    lock = threading.Lock()
                    active = peak = started = 0

                    def invoke(provider, role, tool, prompt, images):
                        nonlocal active, peak, started
                        if tool == "plan_storyboard":
                            result = dict(bible="小车", boards=[
                                dict(start=i, end=i, title=str(i), action="行驶") for i in range(1, 7)])
                        else:
                            with lock:
                                started += 1
                                first = started <= limit
                                active += 1
                                peak = max(peak, active)
                            if first:
                                barrier.wait()
                            result = self.drawn(1)
                            with lock:
                                active -= 1
                        return dict(model="test", tokens=1, result=result)

                    with patch.object(agent, "invoke", side_effect=invoke):
                        shots, _ = self.films.recorded_board(p, [60]*6, "规则", [])
                    self.assertEqual((peak, started, len(shots)), (limit, 6, 6))
                    self.films.update(p, status="paused")

    def test_parallel_board_order_billing_and_resume(self):
        p = self.project(mode="staged")
        lines = [dict(text=f"第{i}句", offset=i, duration=1) for i in range(4)]
        self.films.update(p, script=lines, timedVoice="test.wav", voiceDuration=4, speed=1, approved=["script"])
        meet = threading.Barrier(3, timeout=5)
        order = []
        failed = {1, 2}

        def invoke(provider, role, tool, prompt, images):
            if tool == "plan_storyboard":
                result = dict(bible="蓝色", boards=[dict(start=i, end=i, title=f"场景{i}", action="行驶")
                                                   for i in range(1, 5)])
            else:
                i = next(i for i in range(1, 5) if f"第 {i}/4 个分镜" in prompt)
                order.append(i)
                if len(order) <= 3:
                    meet.wait()
                if i in failed:
                    raise agent.Uncertain("HTTP 524")
                result = self.drawn(1)
            return dict(model="test", tokens=10, result=result)

        with patch.object(self.models, "storyboard_concurrency", return_value=3), patch.object(
            agent, "sources", return_value=("", [])), patch.object(
            agent, "probe", return_value=dict(result={}, model="test", tokens=1)
        ), patch.object(agent, "invoke", side_effect=invoke):
            self.films.execute(p)
            self.assertEqual(p["status"], "billing", p["error"])
            self.assertEqual(len(p["pending"]), 2)
            self.assertTrue(self.films.detail(p["id"])["needsCharge"])
            self.assertGreaterEqual(p["boardProgress"]["done"], 1)
            failed.clear()
            with patch("threading.Thread.start"):
                p = self.films.action(p["id"], dict(action="resume", confirmCharge=True,
                                                     generation=p["generation"], revision=0))
            self.films.execute(p)
        self.assertEqual(p["status"], "review", p["error"])
        self.assertFalse(p["pending"])
        self.assertEqual(sorted(order), [1, 1, 2, 2, 3, 4])
        self.assertEqual([s["title"] for s in p["shots"]], [f"场景{i}" for i in range(1, 5)])
        self.assertEqual(p["tokens"], 51)
        self.assertEqual(sorted(e["board"] for e in p["log"] if e.get("tool") == "write_storyboard"), [1,2,3,4])

    def test_gouache_reserved_ids_and_zero_scale(self):
        from workbench import gouache_board
        group = dict(cues=[[1, 0, "出场"], [2, 60, "换景"]], title="动作", action="出现", duration=2, offset=0)
        layers = []
        for name in ("desk", "road"):
            layers.extend([[name, "paper", "纸", "panel", 540, 780, 1000, 1400, "#91D6EF"],
                           [name, "car", "车", "car", 420, 680, 360, 210, "#DE4835",
                            {"parent": "paper", "poses": [[0, 0, 0, 0, 0], [1, 0, 0, 0, 1]]}]])
        result = dict(layers=layers, cinema=[dict(cue=i, scene="layers", set=name, camera="切")
                                              for i, name in enumerate(("desk", "road"), 1)])
        shot = gouache_board.assemble(group, result)
        spec = dict(width=1080, height=1920, fps=60)
        validate([shot], spec)
        for i in (2, 4):
            self.assertEqual(shot["objects"][i]["parent"], shot["objects"][i-1]["id"])
        layers[1][-1]["poses"][0][4] = -1
        with self.assertRaisesRegex(ValueError, "缩放"):
            validate([gouache_board.assemble(group, result)], spec)

    def test_recorded_board_reuses_valid_parts_after_service_interruption(self):
        self.enterContext(patch.object(self.models, "storyboard_concurrency", return_value=1))
        p = self.project(mode="staged")
        lines = [dict(text=f"第{i}句。", offset=i * 2, duration=2) for i in range(32)]
        self.films.update(p, script=lines, timedVoice="test.wav", voiceDuration=64, speed=1, approved=["script"])
        states = []
        plan = dict(bible="蓝色小车", boards=[dict(start=a, end=b, title="出发", action="行驶")
                                            for a, b in [(1, 12), (13, 29), (30, 32)]])

        def invoke(provider, role, tool, prompt, images):
            info = self.films.detail(p["id"])["stageProgress"]
            states.append((tool, info.get("done"), info.get("total"), info.get("percent")))
            if tool == "plan_storyboard":
                self.assertIn("第31句。", prompt)
                result = plan
            else:
                if info["done"] == 1 and len(states) == 3:
                    raise agent.Uncertain("模型服务中断，可能已计费")
                self.assertIn("蓝色小车", prompt)
                result = self.drawn(info["end"] - info["start"] + 1)
            return dict(result=result, tokens=10, model="test")

        with patch.object(agent, "sources", return_value=("", [])), patch.object(
            agent, "probe", return_value=dict(result={}, model="test", tokens=1)
        ), patch.object(agent, "invoke", side_effect=invoke):
            self.films.execute(p)
            self.assertEqual(p["status"], "billing", p["error"])
            self.assertIn("第 2 个分镜", p["error"])
            self.assertEqual(p["log"][-1]["reason"], p["error"])
            self.assertEqual(p["boardProgress"]["done"], 1)
            self.assertFalse(p["shots"])
            with patch("threading.Thread.start"):
                p = self.films.action(p["id"], dict(action="resume", confirmCharge=True,
                                                     generation=p["generation"], revision=0))
            self.films.execute(p)
        self.assertEqual(states, [("plan_storyboard", None, None, None),
                                  ("write_storyboard", 0, 3, 0), ("write_storyboard", 1, 3, 33),
                                  ("write_storyboard", 1, 3, 33), ("write_storyboard", 2, 3, 66)])
        self.assertEqual(p["status"], "review", p["error"])
        self.assertEqual(p["review"], "board")
        self.assertEqual(p["tokens"], 41)
        self.assertEqual([len(s["cinema"]) for s in p["shots"]], [12, 17, 3])
        self.assertEqual(p["script"], lines)
        self.assertEqual([s["offset"] for s in p["shots"]], [0, 24, 58])
        self.assertNotIn("boardProgress", p)

    def test_narrated_film_streams_and_resumes_at_incomplete_board(self):
        self.enterContext(patch.object(self.models, "storyboard_concurrency", return_value=1))
        p = self.project(skill="gouache", number=1, trial=True, mode="staged")
        lines = [dict(text=f"字幕{i % 10}", duration=1) for i in range(12)]
        self.films.update(p, script=lines, trial=False, approved=["script"],
                          voiceConfig=dict(model="offline", voice="test"), speed=1)
        audio = BytesIO()
        with wave.open(audio, "wb") as wav:
            wav.setparams((1, 2, 24000, 0, "NONE", ""))
            # 940 ms voiced, plus the provider's leading/trailing padding.
            wav.writeframes(bytes(16800) + b"\x90\x01" * 22560 + bytes(16800))
        production = Mock()
        production.voice.return_value = (audio.getvalue(), {})
        requests = []

        def invoke(provider, role, tool, prompt, images):
            details = self.films.detail(p["id"])
            self.assertEqual(details["speechReady"], [True] * 12)
            if tool == "plan_storyboard":
                requests.append("plan")
                data = dict(bible="橘猫", boards=[dict(start=1, end=12, title="抬头", action="推镜")])
            else:
                progress = details["boardProgress"]
                requests.append(progress["start"])
                self.assertIn("橘猫", prompt)
                self.assertEqual(len(details["boardOutline"]), 3)
                if len(requests) == 3:
                    raise agent.Uncertain("HTTP 524")
                data = dict(cinema=[dict(cue=i + 1, camera="停", scene="typing")
                                    for i in range(progress["end"] - progress["start"] + 1)])
            return dict(result=data, model="offline", tokens=10)

        with patch.object(self.films, "preview_pool", Mock()), patch.object(self.films, "production", production), patch.object(
            agent, "jpeg", side_effect=lambda path, **kw: path.name.encode()
        ), patch.object(agent, "probe", return_value=dict(result={}, model="offline", tokens=1)), patch.object(
            agent, "invoke", side_effect=invoke
        ):
            self.films.execute(p)
            self.assertEqual(p["status"], "billing", p["error"])
            self.assertEqual(p["boardProgress"]["done"], 1)
            self.assertEqual(p["speechTiming"], "paced-v2")
            partial = self.films.detail(p["id"])
            self.assertFalse(partial["shots"])
            self.assertEqual(partial["revision"], 0)
            first = partial["boardPreviews"][0]["shot"]
            self.assertEqual(len(first["cinema"]), 5)
            self.assertEqual(first["objects"][-1]["text"], lines[0]["text"])
            clip = self.films.speech_clip(p["id"], 1)
            self.assertEqual(clip.parent.name, p["speechTiming"])
            self.assertEqual(engine.speech_duration(clip), 1)
            self.assertEqual((clip.parent.parent / clip.name).read_bytes(), audio.getvalue())
            for bad in (-1, 12):
                with self.assertRaises(FileNotFoundError):
                    self.films.speech_clip(p["id"], bad)
            resume = dict(action="resume", generation=p["generation"], revision=0)
            with self.assertRaisesRegex(ValueError, "重复计费"):
                self.films.action(p["id"], resume)
            with patch("threading.Thread.start"):
                p = self.films.action(p["id"], dict(resume, confirmCharge=True))
            self.films.execute(p)
        self.assertEqual(production.voice.call_count, 10)
        self.assertEqual(requests, ["plan", 1, 6, 6, 11])
        self.assertEqual(self.films.detail(p["id"])["speechReady"], [True] * 12)
        self.assertEqual(p["status"], "review", p["error"])
        self.assertEqual(p["review"], "board")
        self.assertEqual([len(s["cinema"]) for s in p["shots"]], [5, 5, 2])
        self.assertEqual(dict(first, id=p["shots"][0]["id"]), p["shots"][0])
        previews = self.films.detail(p["id"])["boardPreviews"]
        self.assertEqual(len(previews), 3)
        self.assertTrue(all("shot" not in row for row in previews))
        self.assertEqual(p["tokens"], 41)
        self.assertAlmostEqual(sum(s["duration"] for s in p["shots"]), 12, delta=.01)

    def test_speech_padding_and_continuous_audition(self):
        from workbench import film_speech
        p = self.project()
        root = self.films.folder(p["id"])
        (root / "speech").mkdir(exist_ok=True)
        config = dict(model="local", voice="test")
        texts = ["同一句的前半", "短停，", "句末。"]
        original = {}
        # Quiet consonants and the internal pause must be bit-exact.
        body = b"\x06\x00" * 800 + bytes(600) + b"\x90\x01" * 900
        for text in texts:
            path = engine.speech_path(root, config, text)
            with wave.open(str(path), "wb") as wav:
                wav.setparams((1, 2, 8000, 0, "NONE", ""))
                wav.writeframes(bytes(5600) + body + bytes(5600))
            original[path] = path.read_bytes()
        self.films.update(p, voiceConfig=config, speechTiming="paced-v1", script=[dict(text=t) for t in texts])
        chunks = []
        for i in range(len(texts)):
            with wave.open(str(self.films.speech_clip(p["id"], i))) as wav:
                chunks.append(wav.readframes(wav.getnframes()))
            self.assertIn(body, chunks[-1])
        self.assertLess(len(chunks[0]), len(chunks[1]))
        self.assertLess(len(chunks[1]), len(chunks[2]))
        self.assertLess(len(chunks[2]), 8000 * 2 * .6)
        with wave.open(str(self.films.speech_track(p["id"]))) as wav:
            self.assertEqual(wav.readframes(wav.getnframes()), b"".join(chunks))
        self.assertEqual(film_speech.audition(root, p), self.films.speech_track(p["id"]))
        self.assertTrue(all(path.read_bytes() == data for path, data in original.items()))

    def test_speech_pacing_preserves_words_and_short_pauses_and_bounds_long_gaps(self):
        from workbench import film_speech
        root = self.data / "test-speech"
        root.mkdir()
        # Nonzero noise between words, a short breath and a soft consonant.
        noise = b"\x0c\x00"
        first = b"\xb8\x0b" * 1600 + noise * 800 + b"\x90\x01" * 800
        last = b"\x80\x00" * 400 + b"\x50\x05" * 1600
        src = noise * 2800 + first + noise * 6400 + last + noise * 2800
        for i, (text, tail) in enumerate([("继续", 40), ("短停，", 75), ("“结束。”", 150)]):
            path = root / f"{i}.wav"
            with wave.open(str(path), "wb") as out:
                out.setparams((1, 2, 8000, 0, "NONE", ""))
                out.writeframes(src)
            old = film_speech.paced(path, text, "paced-v1")
            new = film_speech.paced(path, text)
            self.assertNotEqual(old, new)
            with wave.open(str(new)) as wav:
                pcm = wav.readframes(wav.getnframes())
            expected = noise * (20 * 8) + first + noise * (130 * 8) + last
            self.assertTrue(pcm.startswith(expected))
            self.assertEqual(len(pcm) - len(expected), tail * 8 * 2)
            self.assertEqual(film_speech.paced(path, text), new)
            with wave.open(str(path)) as wav:
                self.assertEqual(wav.readframes(wav.getnframes()), src)

    def test_silent_synthesis_is_not_published_or_automatically_retried(self):
        from workbench import film_speech
        p = self.project(skill="gouache", number=1, trial=True)
        self.films.update(p, trial=False, script=[dict(text="第二句", duration=1)],
                          voiceConfig=dict(voice="offline", model="test"))
        root = self.films.folder(p["id"])
        audio = BytesIO()
        with wave.open(audio, "wb") as wav:
            wav.setparams((1, 2, 24000, 0, "NONE", ""))
            wav.writeframes(bytes(48000))
        production = Mock()
        production.voice.return_value = (audio.getvalue(), {})
        with patch.object(self.films, "production", production):
            with self.assertRaisesRegex(NarrationError, "第二句.*无声"):
                self.films.prepare_voice(p, root, self.films.narration(p, root))
        self.assertEqual(production.voice.call_count, 1)
        self.assertEqual(p["speechTiming"], film_speech.PACING)
        self.assertEqual(self.films.detail(p["id"])["speechReady"], [False])
        self.assertFalse(list((root / "speech").rglob("*.wav")))

    def test_editor_preview_survives_pause_without_committing_partial_revision(self):
        from workbench import film_previews
        p = self.project()
        folder = self.films.folder(p["id"])
        pool = Mock()
        group = dict(title="出发", start=1, end=5, duration=8)
        self.films.update(p, previewGeneration=p["generation"],
                          boardProgress=dict(done=1, total=2, stage="绘制分镜"))
        film_previews.enqueue(pool, folder, p, group, {"id": "first"}, 0)
        job, *args = pool.submit.call_args.args
        self.assertEqual(self.films.detail(p["id"])["boardPreviews"][0]["file"], "")
        paused = self.films.action(p["id"], dict(action="pause", generation=p["generation"], revision=0))
        with patch.object(film_previews, "render", return_value="preview-test.mp4"):
            job(*args)
        self.assertEqual(self.films.get(p["id"]), paused)
        detail = self.films.detail(p["id"])
        self.assertEqual(detail["boardPreviews"][0]["file"], "preview-test.mp4")
        self.assertEqual(detail["boardPreviews"][0]["shot"]["id"], "first")
        self.assertEqual(detail["shots"], [])
        self.assertEqual(detail["previews"], {})
        with patch.object(film_previews, "render") as render:
            self.films.update(paused, previewGeneration=paused["generation"])
            job(*args)
            render.assert_not_called()
        self.assertEqual(self.films.detail(p["id"])["boardPreviews"], [])

    def test_board_previews_follow_unchanged_shots_across_revisions(self):
        from workbench import film_previews
        p = self.project()
        folder = self.films.folder(p["id"])
        shots = [dict(id=str(i), title=str(i), duration=2) for i in range(3)]
        p.update(previewGeneration=1, revision=2, voiceConfig={"voice": "test"}, shots=shots)
        boards = [dict(id=s["id"], file=film_previews.preview_path(folder, p, s).name,
                       poster=s["id"] + ".jpg") for s in shots]
        reel = dict(file="reel.mp4", count=3)
        save(film_previews.manifest(folder, 1), dict(generation=1, boards=boards, reel=reel))
        self.assertEqual(film_previews.gallery(folder, p)["reel"], reel)
        shots.reverse()
        gallery = film_previews.gallery(folder, p)
        self.assertNotIn("reel", gallery)
        self.assertEqual(gallery["boards"], boards[::-1])
        shots[1]["duration"] = 4
        self.assertEqual(film_previews.available(folder, p), [boards[2], {}, boards[0]])
        changed = deepcopy(p)
        changed["tracks"]["voiceDb"] = -20
        self.assertEqual(film_previews.gallery(folder, changed), {})
        save(folder / "project.json", p)
        new_reel = dict(file="updated.mp4", count=3)
        with (patch.object(film_previews, "render_poster", return_value="new.jpg"),
              patch.object(film_previews, "render", return_value="new.mp4") as render,
              patch.object(film_previews, "reel", return_value=new_reel) as join):
            film_previews.refresh_revision(folder, p)
            film_previews.refresh_revision(folder, p)
            render.assert_called_once_with(folder, p, shots[1])
            join.assert_called_once()
        updated = film_previews.gallery(folder, p)
        self.assertEqual(updated["reel"], new_reel)
        self.assertEqual(updated["boards"][1]["file"], "new.mp4")
        self.assertEqual(film_previews.gallery(folder, dict(p, revision=1))["reel"], reel)

    def test_early_preview_failure_does_not_restart_drawing(self):
        from workbench import film_previews
        p = self.project()
        folder = self.films.folder(p["id"])
        self.films.update(p, previewGeneration=p["generation"])
        pool = Mock()
        pool.submit.side_effect = lambda func, *args: func(*args)
        with patch.object(film_previews, "render", side_effect=[ValueError("bad clip"), "ready.mp4"]), \
                self.assertLogs(level="ERROR"):
            for i in range(2):
                group = dict(title=f"镜{i}", start=i+1, end=i+1, duration=2)
                film_previews.enqueue(pool, folder, p, group, dict(id=str(i)), i)
        detail = self.films.detail(p["id"])
        self.assertIn("失败", detail["boardPreviews"][0]["error"])
        self.assertEqual(detail["boardPreviews"][1]["file"], "ready.mp4")
        self.assertEqual(self.films.get(p["id"]), p)

    def test_model_owns_cuts_and_must_cover_script(self):
        from workbench import film_board
        lines = [dict(text="句。", offset=i, duration=1) for i in range(12)]
        def plan(*ranges):
            output = dict(bible="小车", boards=[dict(start=a, end=b, title="行驶", action="车轮转动")
                                               for a, b in ranges])
            return film_board.parse_plan(output, lines, [30] * 12, 30)[1]
        for ranges in [((1, 2), (4, 12)), ((1, 8), (8, 12)), ((1, 11),), ((1, 13),)]:
            with self.assertRaises(ValueError):
                plan(*ranges)
        groups = plan((1, 1), (2, 12))
        self.assertEqual([g["duration"] for g in groups], [1, 11])
        with self.assertRaisesRegex(ValueError, "子镜头"):
            film_board.assemble(groups[1], self.drawn(1))
        board = film_board.assemble(groups[1], self.drawn(11))
        validate([board], dict(width=1080, height=1920, fps=30))
        with tempfile.TemporaryDirectory() as tmp:
            engine.write_timeline(Path(tmp), board, 30, 330)
            self.assertEqual(len((Path(tmp) / "cinema").read_text().splitlines()), 11)
            self.assertIn("10.0 11.0 layers 缓推", (Path(tmp) / "shots").read_text())
        board["cinema"][1]["frame"] = 0
        with self.assertRaisesRegex(ValueError, "字幕时间点"):
            validate([board], dict(width=1080, height=1920, fps=30))

    def test_voice_speed_limits_before_board(self):
        p = dict(script=[dict(offset=0, duration=12)], spec=dict(fps=30), trial=True, speed=1)
        self.assertEqual(voice_frames(p, 1.2), [300])
        with self.assertRaisesRegex(ValueError, "试片"):
            voice_frames(p, 1.5)
        p.update(trial=False, script=[dict(offset=i * 1.013, duration=1.013) for i in range(174)])
        self.assertEqual(sum(voice_frames(p, 1.08)), round(174 * 1.013 / 1.08 * 30))
        p["script"][1]["offset"] = 0.35
        with self.assertRaisesRegex(ValueError, "第 1 段"):
            voice_frames(p, 2)

    def test_voice_enhancement_is_optional_and_persists_with_script(self):
        with self.assertRaisesRegex(ValueError, "人声增强"):
            self.films.create(dict(kind="script", text="讲稿", model=True, voiceEnhanced=True))
        media = self.file("voice.wav", b"fixture")["key"]
        with patch("threading.Thread.start"):
            p = self.films.create(dict(kind="audio", media=media, model=True, mode="staged"))
        self.assertFalse(p["tracks"]["voiceEnhanced"])
        self.films.update(p, status="review", review="script", speed=1,
                          script=[dict(text="录音", offset=0, duration=2)])
        def change(value, action="save_script"):
            return self.films.action(p["id"], dict(action=action, generation=p["generation"],
                revision=p["revision"], lines=["录音"], voiceEnhanced=value))
        with self.assertRaisesRegex(ValueError, "人声增强"):
            change("false")
        p = change(True)
        self.assertTrue(self.films.get(p["id"])["tracks"]["voiceEnhanced"])
        with patch("threading.Thread.start"):
            p = change(False, "script")
        self.assertFalse(p["tracks"]["voiceEnhanced"])
        self.assertEqual(p["timedVoice"], media)
        self.assertEqual(p["tracks"]["voiceFile"], media)

    def test_enhanced_video_audio_matches_review_and_survives_reordering(self):
        with tempfile.TemporaryDirectory() as tmp:
            video = Path(tmp) / "test.mp4"
            engine.run([*engine.FF, "-f", "lavfi", "-i", "color=s=48x64:r=30:d=2.5",
                        "-f", "lavfi", "-i", "anoisesrc=r=48000:d=2.5:a=0.02:seed=42",
                        "-c:v", "libx264", "-c:a", "aac", video])
            media = self.file(video.name, video.read_bytes())["key"]
        with patch("threading.Thread.start"):
            p = self.films.create(dict(kind="video", media=media, model=True, voiceEnhanced=True, speed=1.25))
        root = self.films.folder(p["id"])
        self.films.update(p, status="review", review="script")
        original = self.films.review_audio(p["id"], False)
        enhanced = self.films.review_audio(p["id"])
        with wave.open(str(original)) as a, wave.open(str(enhanced)) as b:
            self.assertEqual(a.getparams(), b.getparams())
            self.assertEqual(b.getframerate(), 48000)
            self.assertNotEqual(a.readframes(a.getnframes()), b.readframes(b.getnframes()))
        self.assertFalse((root / "asr.wav").exists())
        mix = root / "mix"
        mix.mkdir()
        (root / "source").mkdir()
        p["shots"] = [dict(s, duration=1, offset=i * 1.25) for i, s in enumerate(engine.example()[:2])]
        p["tracks"].update(music=False, fx=False)
        with patch.object(engine.recording, "enhance_voice", side_effect=AssertionError("cache miss")):
            for reordered in (False, True):
                if reordered:
                    p["shots"].reverse()
                with patch.object(engine, "run", wraps=engine.run) as run:
                    engine.soundtrack(root, mix, p)
                inputs = [arg for call in run.call_args_list for arg in call.args[0]]
                self.assertIn(enhanced, inputs)
                self.assertNotIn(root / "assets" / media, inputs)
                self.assertEqual((mix / "audio.list").exists(), reordered)
                self.assertAlmostEqual(float(engine.streams(mix / "mix.m4a")[0]["duration"]), 2, delta=1/30)
        self.assertEqual(p["tracks"]["voiceFile"], media)

    def test_canvas_narrates_each_cut_separately(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            mix = root / "mix"
            mix.mkdir()
            wav = root / "speech-test.wav"
            engine.run([*engine.FF, "-f", "lavfi", "-i", "sine=frequency=440:duration=0.3", wav])
            shot = dict(engine.example()[0], duration=2, program="test")
            shot["objects"][-1].update(text="第一句", following=["第二句"])
            shot["cinema"] = [dict(frame=i, camera="切", zoom=1, focus="", hide=[]) for i in (0, 18)]
            tracks = dict(voice=True, voiceFile="", voiceDb=0, fx=False, music=False)
            project = dict(tracks=tracks, shots=[shot], speed=1, engine="layers", spec=dict(fps=24))
            with patch.object(engine, "voice_part", return_value=(wav, 0.3)) as speak:
                engine.soundtrack(root, mix, project)
            self.assertEqual([call.args[1] for call in speak.call_args_list], [
                dict(voice="第一句", duration=0.75), dict(voice="第二句", duration=1.25)])
            self.assertAlmostEqual(float(engine.streams(mix / "mix.m4a")[0]["duration"]), 2, delta=1/24)

    def test_timed_audio_and_subtitles_follow_speed(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            for sub in ["assets", "source", "mix"]:
                (root / sub).mkdir()
            wav = root / "assets/voice.wav"
            engine.run([*engine.FF, "-f", "lavfi", "-i", "sine=frequency=440:duration=4.458", wav])
            tracks = dict(voice=True, voiceFile=wav.name, voiceDb=0, fx=False, music=False)
            shots = [dict(s, duration=1, offset=i * 1.25) for i, s in enumerate(engine.example()[:2])]
            # Fractional seconds expose extra encoder timestamps after loudness normalization.
            shots[1]["duration"] = 154 / 60
            shots[0]["objects"][-1]["following"] = ["镜内第二句"]
            shots[0]["cinema"] = [dict(frame=i, camera="切", zoom=1, focus="", hide=[]) for i in (0, 24)]
            p = dict(tracks=tracks, shots=shots, speed=1.25, engine="layers", spec=dict(fps=60), timedVoice=wav.name)
            mix = root / "mix"
            engine.soundtrack(root, mix, p)
            self.assertFalse((mix / "audio.list").exists())
            self.assertAlmostEqual(float(engine.streams(mix / "mix.m4a")[0]["duration"]), 214 / 60, delta=1 / 60)
            srt = (mix / "subtitles.srt").read_text()
            self.assertIn("00:00:00,000 --> 00:00:00,400", srt)
            self.assertIn("00:00:00,400 --> 00:00:01,000\n镜内第二句", srt)
            self.assertIn("00:00:01,000 --> 00:00:03,567", srt)
            shots.reverse()
            engine.soundtrack(root, mix, p)
            self.assertTrue((mix / "audio.list").exists())

    def test_gouache_plans_and_paints_with_matching_references(self):
        from workbench import gouache_board
        self.assertEqual(len(gouache_board.CASES), 84)
        p = self.project(skill="gouache", number=1, trial=True, mode="staged")
        lines = [dict(text="论力气，人比不过挖掘机。", offset=0, duration=3),
                 dict(text="你天天坐在书桌前敲电脑，", offset=3, duration=2),
                 dict(text="猫就在一旁蹲着。", offset=5, duration=2)]
        self.films.update(p, script=lines)
        plan = dict(bible="橘猫", boards=[dict(start=1, end=3, title="比较", action="切到键盘",
                                              references=["typing", "invalid"])])
        result = dict(cinema=[dict(cue=i+1, scene=scene, camera="停")
                              for i, scene in enumerate(["dig", "typing", "typing"])])
        with patch.object(agent, "jpeg", side_effect=lambda path, width: path.name.encode()), patch.object(
            self.films, "call", side_effect=[plan, result]
        ) as calls:
            shots, _ = self.films.recorded_board(p, [180, 120, 120], "规则", [])
        self.assertEqual(p["boardProtocol"], "gouache-2")
        self.assertEqual(len(calls.call_args_list[0].args[3]), 5)
        _, tool, prompt, refs = calls.call_args_list[1].args
        self.assertEqual(tool, "write_storyboard")
        self.assertIn("finale", prompt)
        self.assertIn(b"02-dig.jpg", refs)
        self.assertIn(b"08-typing.jpg", refs)
        self.assertIn(b"motion.jpg", refs)
        shot, = shots
        self.assertEqual(shot["cinema"][0]["hide"], ["art_typing"])
        self.assertEqual(shot["cinema"][1]["hide"], ["art_dig"])
        with tempfile.TemporaryDirectory() as tmp:
            engine.write_timeline(Path(tmp), shot, 60, 420)
            spans = (Path(tmp) / "clocks").read_text().splitlines()
            self.assertEqual(spans, ["0.0 3.0", "3.0 7.0", "3.0 7.0"])
        shot["cinema"][0]["hide"] = []
        with self.assertRaisesRegex(ValueError, "混入其他布景"):
            validate(shots, p["spec"])

    def test_gouache_custom_set_cannot_detach_or_cycle_parents(self):
        from workbench import gouache_board
        group = dict(cues=[[1, 0, "举手"]], title="动作", action="举手", duration=2, offset=0)
        layers = [dict(layer, set="desk") for layer in self.drawn(1)["layers"]]
        layers.append(dict(id="hand", name="手", shape="circle", x=460, y=500, w=50, h=60,
                           parent="car", set="desk"))
        result = dict(layers=layers, cinema=[dict(cue=1, camera="切", scene="layers", set="desk")])
        shot = gouache_board.assemble(group, result)
        spec = dict(width=1080, height=1920, fps=30)
        validate([shot], spec)
        with tempfile.TemporaryDirectory() as tmp:
            engine.write_timeline(Path(tmp), shot, 30, 60)
            self.assertEqual((Path(tmp)/"parents").read_text(), "hand car\n")
        shot["objects"][2]["parent"] = "hand"
        with self.assertRaisesRegex(ValueError, "父层"):
            validate([shot], spec)
        result["cinema"][0]["scene"] = "not_in_catalog"
        with self.assertRaisesRegex(ValueError, "未知"):
            gouache_board.assemble(group, result)

    @unittest.skipUnless(sys.platform == "darwin", "CoreGraphics")
    def test_render_native_preview_without_model(self):
        from workbench import film_previews, gouache_board
        group = dict(cues=[[1, 0, "打字"], [2, 15, "建房"]], title="切镜", action="切", duration=1, offset=0)
        shot = gouache_board.assemble(group, dict(cinema=[
            dict(cue=1, scene="typing", camera="停"), dict(cue=2, scene="build", camera="切")]))
        p = dict(spec=dict(width=1080, height=1920, fps=30), speed=1, tracks=dict(voice=False))
        validate([shot], p["spec"])
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            name = film_previews.render(root, p, shot)
            stream = engine.streams(root / "clips" / name)[0]
            self.assertEqual((stream["nb_frames"], stream["width"], stream["height"]), ("24", 540, 960))
            self.assertEqual(shot["cinema"][1]["frame"], 15)
            # A provisional poster is independent of the full-resolution clip
            # cache. Narration comes from the two original lines, never joined TTS.
            p.update(voiceConfig=dict(voice="test", model="offline"), timelineDuration=1,
                     tracks=dict(voice=True))
            (root / "speech").mkdir()
            for text in ("打字", "建房"):
                # A silent fixture has no finite loudness for the speech normalizer.
                engine.run([*engine.FF, "-f", "lavfi", "-i", "sine=frequency=410:duration=0.375",
                            "-ar", "24000", engine.speech_path(root, p["voiceConfig"], text)])
            poster = film_previews.preview_path(root, p, shot).with_suffix(".jpg")
            engine.render_shot(root, p["spec"], shot, engine.compile_engine(root, cinema=True), poster=poster)
            self.assertEqual(engine.streams(poster)[0]["width"], 1080)
            with patch.object(engine, "voice_part", side_effect=AssertionError("unexpected synthesis")):
                mixed = film_previews.render(root, p, shot)
            self.assertNotEqual(mixed, name)
            streams = engine.streams(root / "clips" / mixed)
            self.assertEqual([s["codec_type"] for s in streams], ["video", "audio"])
            self.assertAlmostEqual(float(streams[1]["duration"]), 1, delta=.04)
            p.update(tracks=dict(voice=True, music=False, fx=False, voiceDb=0), timelineDuration=2)
            for partial in (True, False):
                joined = film_previews.reel(root, p, [shot, shot], [{"file": mixed}] * 2, partial=partial)
                self.assertEqual(joined["count"], 2)
                path = root / "clips" / joined["file"]
                video, audio = engine.streams(path)[:2]
                self.assertEqual(video["nb_frames"], "48")
                self.assertAlmostEqual(float(audio["duration"]), 2, delta=.025)
                engine.run([*engine.FF, "-xerror", "-i", path, "-f", "null", "-"])

    def test_session_reference_boundaries_and_media(self):
        from workbench.skill_session import References
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            pack = root / "skill-snapshot"
            pack.mkdir()
            save(root / "manifest.json", {"engine":"layers"})
            (pack / "SKILL.md").write_text("规则" * 12200 + "末尾要求")
            (pack / "story.txt").write_text("a" * 16500 + "附录")
            (root / "outside.txt").write_text("包外内容")
            (pack / "link.txt").symlink_to(root / "outside.txt")
            engine.run([*engine.FF, "-f", "lavfi", "-i", "color=red:s=80x80:d=1", pack / "example.mp4"])
            refs = References(root)
            self.assertIn("末尾要求", refs.context())
            self.assertIn("附录", refs.load(dict(path="story.txt",offset=16000))[0])
            self.assertTrue(refs.load(dict(path="example.mp4",time=.4))[1].startswith(b"\xff\xd8"))
            for path in ["../outside.txt", "link.txt", "/outside.txt", "missing.md"]:
                with self.assertRaises(ValueError):
                    refs.load(path)

    @unittest.skipUnless(sys.platform=="darwin","macOS sandbox")
    def test_unknown_skill_renders_reviews_repairs_and_resumes(self):
        from workbench import skill_canvas, skill_session, film_previews
        entry=self.lib.create(dict(rules="# 版画",files=[
            self.file("references/ink.md","使用靛蓝".encode()),
            self.file("scripts/palette.py",b"INK='#192545'")]))
        self.lib.manage(entry["id"],dict(action="grant",number=1,script=True))
        p=self.project(skill=entry["id"],number=1,trial=True,mode="staged",fps=24)
        root=self.films.folder(p["id"])
        self.films.update(p,script=[dict(text="月",duration=.5),dict(text="亮",duration=.5)],trial=False,
                          approved=["script"],quality="fine")
        calls=[]
        code="""from scripts.palette import INK
def paint(im,d,o,f):
    w,h=im.size
    if o['id']=='bg':
        d.rectangle((0,0,w,h),fill=INK)
    else:
        d.ellipse((0,0,w,h),fill=o['color'])
        return (60*f['p'],0,0,1)
"""
        def invoke(provider,role,tool,prompt,images):
            calls.append(tool)
            if tool=="plan_storyboard":
                if "使用靛蓝" not in prompt:
                    result=dict(read=["references/ink.md"])
                else:
                    result=dict(bible="木刻",boards=[dict(start=1,end=2,title="升起",action="移动",
                                                     references=["scripts/palette.py"])])
            elif tool=="paint_board":
                self.assertIn("INK='#192545'",prompt)
                if "使用靛蓝" not in prompt:
                    return dict(result=dict(read=["references/ink.md"]),model="offline",tokens=1)
                retry="月亮出框" in prompt
                self.assertEqual(bool(images),retry)
                result=dict(code=code,objects=[dict(id="bg",name="天空",box=[540,960,1080,1920]),
                          dict(id="moon",name="月亮",color="#FFFFFF",box=[500 if retry else 0,700,260,260])],
                          cinema=[dict(cue=1,camera="切"),dict(cue=2,camera="停")])
            else:
                self.assertEqual(tool,"review_board")
                self.assertEqual(role,"auditor")
                self.assertIn("使用靛蓝", prompt)
                self.assertTrue(images[-1].startswith(b"\xff\xd8"))
                result=dict(blocking=calls.count(tool)==1,issues=["月亮出框"])
            return dict(result=result,model="offline",tokens=7)
        with patch.object(agent,"invoke",side_effect=invoke),patch.object(agent,"probe",return_value=dict(
            result={},model="offline",tokens=1)):
            session=skill_session.Session(self.films,p)
            shots,_=session.produce(None)
            self.assertEqual(calls,["plan_storyboard"]*2+["paint_board"]+["paint_board","review_board"]*2)
            self.assertEqual(shots[0]["objects"][1]["x"],500)
            self.assertEqual(skill_canvas.source(root,shots[0]["program"]),code)
            before=p["tokens"]
            with patch.object(agent,"invoke",side_effect=AssertionError("duplicate paid call")):
                self.assertEqual(session.produce(None)[0],shots)
            self.assertEqual(before,p["tokens"])
            data=film_previews.available(root,p)
            self.assertTrue((root/"clips"/data[0]["file"]).is_file())
            self.assertEqual(len(shots[0]["cinema"]),2)
            self.assertEqual(len(shots),1)
            with patch.object(session, "ask", return_value={"changes": [
                dict(shot=shots[0]["id"], object="moon", patch={"dx": 20})
            ]}) as redraw:
                self.assertEqual(session.revise(shots, "向右移", shots[0]["id"], "edit_objects"), {shots[0]["id"]})
                self.assertIn(code, redraw.call_args.args[1])
                self.assertTrue(redraw.call_args.args[3])
                self.assertEqual(shots[0]["objects"][1]["dx"], 20)

    @unittest.skipUnless(sys.platform=="darwin","macOS sandbox")
    def test_script_authorization_and_isolation(self):
        from workbench import skill_canvas, film_previews
        group=dict(title="月",action="发光",offset=0,duration=.3,cues=[[1,0,"月"]])
        spec=dict(width=1080,height=1920,fps=24)
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp)
            (root/"skill-snapshot").mkdir()
            (root/"skill-snapshot"/"example.py").write_text("DATA='test'")
            save(root/"manifest.json",dict(engine="layers",grants=[]))
            for code in ["import example", "open('outside.txt','w')"]:
                result=dict(code=code+"\ndef paint(im,d,o,f): pass",
                            objects=[dict(id="bg",name="背景",box=[540,960,1080,1920]),
                                     dict(id="star",name="星星",box=[450,700,80,80])],
                            cinema=[dict(cue=1,camera="停")])
                shot=skill_canvas.assemble(root,spec,group,result)
                with self.assertRaisesRegex(ValueError,"ModuleNotFoundError|PermissionError"):
                    film_previews.render(root,dict(spec=spec,tracks=dict(voice=False),speed=1),shot)
            self.assertFalse(list((root/"clips").glob("*.mp4")))

    def test_watercolor_native_spec_priority(self):
        with patch("threading.Thread.start"):
            project = self.films.create(
                {"skill": "gouache", "number": 1, "trial": True, "model": False, "speed": 1}
            )
        self.assertTrue(project["sample"])
        self.assertEqual(project["speed"], 1)
        self.assertEqual(project["spec"], {"width": 1080, "height": 1920, "fps": 60})
        with self.assertRaisesRegex(ValueError, "画幅"):
            self.films.create({"skill": "gouache", "number": 1, "trial": True, "ratio": "16:9"})

    def test_gouache_speech_after_review_and_cache(self):
        with patch("threading.Thread.start"):
            p = self.films.create(dict(skill="gouache", number=1, trial=True, text="测试",
                                       mode="staged", model=True, speed=1.25))
        folder = self.films.folder(p["id"])
        production = Mock()
        production.voice.return_value = (b"wav", {})
        with patch.object(self.films, "production", production), patch.object(
            self.models, "voice_public", return_value={"model": "cosyvoice-v3-plus"}
        ), patch.object(engine, "streams", return_value=[{"duration": "2.5"}]), patch.object(
            agent, "sources", return_value=("", [])
        ), patch.object(self.films, "call", return_value={}):
            with self.assertRaises(Interrupted):
                self.films.plan(p, folder)
            production.voice.assert_not_called()
            p["approved"].append("script")
            p["script"][0]["text"] = "校对后"
            with patch.object(agent, "storyboard", return_value=engine.example(15)), self.assertRaises(Interrupted):
                self.films.plan(p, folder)
            self.assertAlmostEqual(p["script"][0]["duration"], 2.16)
            narrate = self.films.narration(p, folder)
            self.assertEqual(narrate("校对后")[1], 2)
            production.voice.assert_called_once_with("校对后", model="cosyvoice-v3-plus", voice="longanyang")
            production.voice.side_effect = ValueError("服务异常")
            with self.assertRaisesRegex(NarrationError, "服务异常"):
                narrate("又改了一句")

    def test_no_cloud_speech_for_local_sample_recording_or_muted_track(self):
        for model, enabled, file in [(False, True, ""), (True, True, "voice.wav"), (True, False, "")]:
            p = dict(engine="gouache", model=model, tracks=dict(voice=enabled, voiceFile=file))
            self.assertIsNone(self.films.narration(p, self.data))

    def test_flat_output_never_published(self):
        e = self.lib.create({"rules": "# Test\n仅输出整片 MP4，不可编辑"})
        self.assertEqual(e["versions"][0]["state"], "draft")
        with self.assertRaises(ValueError):
            self.lib.manage(e["id"], {"action": "publish", "number": 1, "confirm": True})
        with self.assertRaises(ValueError):
            self.project(skill=e["id"], number=1)

    def test_rollback_delete_and_snapshot(self):
        e = self.publish(self.lib.create({"name": "第一版", "rules": "first"}))
        key = e["id"]
        p = self.project(skill=key, number=1)
        e = self.lib.manage(key, {"action": "edit", "number": 1, "rules": "second"})
        self.assertEqual(e["active"], 1)
        with self.assertRaises(ValueError):
            self.lib.manage(key, {"action": "rollback", "number": 2})
        self.publish(e, 2)
        self.assertEqual(self.lib.manage(key, {"action": "rollback", "number": 1})["active"], 1)
        for action in ["disable", "delete"]:
            self.lib.manage(key, {"action": action, "number": 1})
            with self.assertRaises(ValueError):
                self.project(skill=key, number=1)
            self.assertEqual((self.films.folder(p["id"]) / "skill-snapshot/SKILL.md").read_text(), "first")

    def test_trial_history_usage_and_delete(self):
        entry = self.lib.create({"name": "试验", "rules": "test"})
        p = self.project(skill=entry["id"], number=1, trial=True)
        key = p["id"]
        with self.assertRaises(ValueError):
            self.films.delete(key)
        folder = self.films.folder(key)
        (folder / "exports").mkdir(exist_ok=True)
        (folder / "exports/test-film.mp4").write_bytes(b"sample")
        p["log"] = [
            dict(time=1, stage="开始"),
            dict(time=3, stage="审核", model="test", seconds=1, tokens=123),
            dict(time=5, stage="导出", file="test-film.mp4"),
            dict(time=40, stage="修改"),
            dict(time=42, stage="暂停", stop=True),
        ]
        p["output"] = "test-film.mp4"
        self.films.complete(p)
        item = next(item for item in self.films.summaries() if item["id"] == key)
        self.assertTrue(item["sourceTitle"].endswith("试片"))
        self.assertEqual(item["usage"]["processing"], 6000)
        stats = summary(usage_rows(p), 50000, detail=True)
        self.assertEqual((stats["calls"], stats["units"]["totalTokens"]), (1, 123))
        self.films.delete(key)
        self.assertFalse(folder.exists())
        self.assertEqual(self.lib.get(entry["id"])["versions"][0]["state"], "ready")
        with self.assertRaises(Interrupted):
            self.films.update(p)

    def test_delete_published_trial_keeps_approved_sample(self):
        entry = self.lib.create({"name": "试验", "rules": "test"})
        p = self.project(skill=entry["id"], number=1, trial=True)
        folder = self.films.folder(p["id"])
        (folder / "exports").mkdir(exist_ok=True)
        sample = folder / "exports/test-film.mp4"
        sample.write_bytes(b"approved")
        p["output"] = sample.name
        self.films.complete(p)
        self.lib.manage(entry["id"], dict(action="publish", number=1, confirm=True, file=sample.name))
        self.films.delete(p["id"])
        self.assertEqual(sample.read_bytes(), b"approved")
        self.assertFalse((folder / "project.json").exists())
        self.assertTrue(self.lib.get(entry["id"])["versions"][0]["baseline"]["detached"])

    def test_late_completion_cannot_commit(self):
        p = self.project()
        updated = self.films.action(p["id"], {"action": "pause", "generation": p["generation"], "revision": 0})
        with self.assertRaises(Interrupted):
            self.films.update(p, output="stale.mp4")
        self.assertEqual(self.films.get(p["id"]), updated)

    def test_cross_scene_move(self):
        shots = engine.example()
        old = deepcopy(shots)
        changes = agent.local_edit(shots, "红色小车向右移动20像素", "")
        self.assertEqual(agent.apply_changes(shots, changes), {"divide", "wheels", "home"})
        self.assertEqual(old[1:3], shots[1:3])
        agent.apply_changes(shots, agent.local_edit(shots, "锤子向右移动20像素", "craft"))
        self.assertEqual(shots[1]["objects"][1], old[1]["objects"][1])
        self.assertEqual(shots[1]["objects"][2], dict(old[1]["objects"][2], dx=20))
        validate(shots, {"width": 1080, "height": 1920, "fps": 60})
        shots[1]["objects"].pop(2)
        with self.assertRaises(ValueError):
            validate(shots, {"width": 1080, "height": 1920, "fps": 60})

    def test_repair_limits_and_uncapped_token_accounting(self):
        p = self.project(attempts=1)
        with (
            patch.object(self.films, "produce", side_effect=ValueError("render error")) as produce,
            patch("time.sleep"),
        ):
            self.films.execute(p)
            self.assertEqual(produce.call_count, 2)
            self.assertEqual(p["status"], "paused")
        p = self.project(budget=1)
        self.assertNotIn("budget", p)
        self.films.update(p, budget=80000, tokens=80000, status="paused")
        with patch("threading.Thread.start"):
            p = self.films.action(p["id"], dict(action="resume", generation=p["generation"], revision=p["revision"]))
        with patch.object(agent, "probe", return_value={"result": {}, "model": "test", "tokens": 2}) as probe:
            self.films.call(p, "probe", "test")
            self.films.call(p, "probe", "test")
            self.assertEqual(p["status"], "running")
            self.assertEqual(probe.call_count, 1)
            self.assertEqual(p["tokens"], 80002)

    def test_uncertain_billing_and_local_recovery(self):
        p = self.project()
        self.films.update(p, pending="request.json")
        local = self.project()
        with patch("threading.Thread.start"):
            restored = Films(self.data, self.models)
            self.assertEqual(restored.get(p["id"])["status"], "billing")
            self.assertGreater(restored.get(local["id"])["generation"], local["generation"])
            with self.assertRaises(ValueError):
                restored.action(p["id"], {"action": "resume", "generation": p["generation"], "revision": 0})
            save(restored.folder(p["id"]) / "calls/request.json", {"tokens": 2, "result": {}})
            restarted = restored.action(
                p["id"], {"action": "resume", "generation": p["generation"], "revision": 0}
            )
            self.assertEqual(restarted["status"], "running")

    def test_adapter_permission_resets_on_edit(self):
        entry = self.lib.create(
            {
                "name": "JS",
                "rules": "Draw",
                "files": [
                    self.file("scripts/vidflow.js", b"function storyboard(input){return {shots:input.lines}}")
                ],
            }
        )
        key = entry["id"]
        self.assertEqual(entry["versions"][0]["engine"], "javascript")
        with self.assertRaisesRegex(ValueError, "授权"):
            self.project(skill=key, number=1, trial=True)
        self.lib.manage(key, {"action": "grant", "number": 1, "script": True})
        p = self.project(skill=key, number=1, trial=True)
        self.assertEqual(agent.run_adapter(self.films.folder(p["id"]), ["test"], {}, ""), {"shots": ["test"]})
        entry = self.lib.manage(key, {"action": "edit", "number": 1, "rules": "Draw again"})
        self.assertEqual(entry["versions"][1]["grants"], [])

    def test_model_inheritance(self):
        with tempfile.TemporaryDirectory() as tmp:
            m = ModelProvider(tmp)
            board = m.module("storyboard", create=True)
            self.assertIs(m.module("agent"), board)
            self.assertIs(m.module("auditor"), board)
            self.assertIsNot(m.module("agent", create=True), board)



class FilmAudioTest(unittest.TestCase):
    def test_native_effects_follow_scene_clock_and_allow_quiet_scenes(self):
        from workbench import film_sound, gouache_board
        group = dict(cues=[[1, 0, "算"], [2, 24, "术"], [3, 48, "棋"], [4, 96, "停"]],
                     title="测试", action="动作", duration=5, offset=0)
        cuts = [dict(cue=i, scene=scene, camera="切")
                for i, scene in enumerate(("calc", "calc", "go", "valley"), 1)]
        shot = gouache_board.assemble(group, dict(cinema=cuts), 24)
        self.assertEqual([x[0] for x in shot["fx"] if x[1] == "按键"], [.34, .61, .88, 1.15, 1.42, 1.69])
        self.assertIn([2.16, "落子"], shot["fx"])
        self.assertTrue(all(at < 4 for at, _ in shot["fx"]))
        self.assertEqual(shot["fx"], film_sound.events(dict(shot, fx=[]), 24))
        self.assertEqual(film_sound.events(dict(shot, fx=[[.21, "翻页"]]), 24), [[.21, "翻页"]])
        for scene, kind in film_sound.SOUNDS.items():
            fx = film_sound.events(dict(cinema=[dict(frame=0, stage="art_" + scene)], duration=3), 60)
            self.assertEqual({e[1] for e in fx}, set() if kind == "留白" else {kind}, scene)
        with self.assertRaisesRegex(ValueError, "音效"):
            film_sound.events(dict(shot, fx=[[.1, "错误"]]), 24)

    def test_missing_effect_pcm_cannot_pass(self):
        from workbench import film_sound
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "fx.wav"
            with wave.open(str(path), "wb") as out:
                out.setparams((2, 2, 48000, 0, "NONE", "NONE"))
                out.writeframes(bytes(48000 * 4))
            with self.assertRaisesRegex(ValueError, "音效为空"):
                film_sound.verify_effects(path, [[0, "layers", "切", [[.1, "按键"]]]])

    def test_enhancement_tames_bright_uploads_and_invalidates_old_cache(self):
        from array import array
        import math
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "assets").mkdir()
            cache = root / "voice-cache"
            cache.mkdir()
            key = "1234567890abcdef.wav"
            (cache / (key + ".enhanced.wav")).write_bytes(b"old")
            engine.run([*engine.FF, "-f", "lavfi", "-i",
                        "aevalsrc=0.22*sin(2*PI*500*t)+0.06*sin(2*PI*12000*t):s=48000:d=1", root / "assets" / key])
            new = engine.voice_audio(root, key, True)
            with wave.open(str(new)) as sound:
                self.assertEqual(sound.getnframes(), 48000)
                samples = array("h", sound.readframes(48000))[12000:36000]
            def strength(freq):
                return abs(sum(x * math.sin(2 * math.pi * freq * i / 48000) for i, x in enumerate(samples)))
            self.assertLess(strength(12000) / strength(500), .19)

    @unittest.skipUnless(sys.platform == "darwin", "CoreGraphics")
    def test_new_mixed_preview_tracks_and_cache(self):
        from workbench import film_previews, gouache_board
        import importlib.util
        if not importlib.util.find_spec("numpy"):
            self.skipTest("score needs NumPy")
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp) / "films/test"
            (root / "assets").mkdir(parents=True)
            interpreter = Path(tmp) / "skill-env/bin/python"
            interpreter.parent.mkdir(parents=True)
            interpreter.symlink_to(sys.executable)
            group = dict(cues=[[1, 0, "算术"]], title="计算器", action="按键", duration=1, offset=1.1)
            shot = gouache_board.assemble(group, dict(cinema=[dict(cue=1, scene="calc", camera="停")]), 30)
            spec = dict(width=1080, height=1920, fps=30)
            key = "abcdef1234567890.wav"
            engine.run([*engine.FF, "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=2.2",
                        root / "assets" / key])
            tracks = dict(voice=True, voiceFile=key, voiceDb=0, music=True, musicDb=0, fx=True, fxDb=0)
            p = dict(tracks=tracks, speed=1.1, timedVoice=key, spec=spec, voiceDuration=2.2)
            clips = root / "clips"
            name = film_previews.render(root, p, shot)
            audio = engine.streams(clips / name)[1]
            self.assertEqual((audio["sample_rate"], audio["channels"]), ("48000", 2))
            self.assertGreater(int(audio["bit_rate"]), 128000)
            self.assertAlmostEqual(float(audio["duration"]), 1, delta=.025)
            for k in ("voiceDb", "musicDb", "fxDb"):
                changed = dict(p, tracks={**tracks, k: -6})
                self.assertNotEqual(name, film_previews.preview_path(root, changed, shot).name)
            tracks.update(voice=False, music=False)
            fx_only = film_previews.render(root, p, shot)
            self.assertNotEqual(name, fx_only)
            data = engine.run([*engine.FF, "-i", clips / fx_only, "-vn", "-ac", "1", "-f", "s16le", "-"])
            pcm = memoryview(data).cast("h")
            self.assertLess(max(map(abs, pcm[:12000])), 10)
            self.assertGreater(max(map(abs, pcm[16000:18500])), 300)
            tracks.update(fx=False)
            silent = film_previews.render(root, p, shot)
            self.assertEqual(len(engine.streams(clips / silent)), 1)


class BoardTransportTest(unittest.TestCase):
    @staticmethod
    def stream(*events):
        import json
        return BytesIO(b"".join(b"data: " + json.dumps(e).encode() + b"\n\n" for e in events))

    def invoke(self, stream, api="openai-completions"):
        import json
        provider = Mock()
        module = provider.module.return_value
        module.resolve_choice.return_value = dict(id="test", api=api, baseUrl="https://example.test/v1")
        module.key_path.read_text.return_value = "fixture"
        with patch.object(agent, "urlopen", return_value=stream) as send:
            result = agent.invoke(provider, "agent", "write_storyboard", "分镜")
            self.assertTrue(json.loads(send.call_args.args[0].data)["stream"])
            return result

    def test_chat_stream_fragments_usage_and_dropped_trailer(self):
        import json
        args = json.dumps(dict(result='{"scene":"typing"}'))
        start = dict(choices=[dict(delta=dict(tool_calls=[dict(index=0, function=dict(
            name="write_storyboard", arguments=args[:6]))]))])
        finish = dict(choices=[dict(finish_reason="tool_calls", delta=dict(tool_calls=[
            dict(index=0, function=dict(arguments=args[6:]))]))])
        self.assertEqual(self.invoke(self.stream(start, finish, dict(usage=dict(total_tokens=17), choices=[]))),
                         dict(result=dict(scene="typing"), model="test", tokens=17))
        self.assertEqual(self.invoke(self.stream(start, finish))["result"]["scene"], "typing")
        del finish["choices"][0]["finish_reason"]
        self.assertEqual(self.invoke(self.stream(start, finish))["result"]["scene"], "typing")
        with self.assertRaises(agent.Uncertain):
            self.invoke(self.stream(start))

    def test_rejected_usage_option_falls_back_to_stream_only(self):
        import json
        from urllib.error import HTTPError
        rejection = HTTPError("https://example.test", 400, "Bad Request", {},
                              BytesIO(b'{"error":"unsupported stream_options"}'))
        service = Mock()
        service.key_path.read_text.return_value = "fixture"
        with patch.object(agent, "urlopen", side_effect=[rejection, BytesIO(b'{"choices":[]}')]) as send:
            data = agent.send_request(service, dict(baseUrl="https://example.test", api="openai-completions"),
                                      "agent", dict(stream=True, stream_options=dict(include_usage=True)))
            self.assertEqual(data, {"choices": []})
            self.assertEqual(json.loads(send.call_args.args[0].data), dict(stream=True))

    def test_responses_completion_and_ordinary_json(self):
        import json
        fn = dict(type="function_call", name="write_storyboard", arguments='{"result":{"scene":"typing"}}')
        response = dict(output=[fn], usage=dict(total_tokens=21))
        for stream in (self.stream(dict(type="response.completed", response=response)),
                       BytesIO(json.dumps(response, indent=2).encode())):
            self.assertEqual(self.invoke(stream, "openai-responses")["tokens"], 21)
        done = self.stream(dict(type="response.output_item.done", item=fn))
        self.assertEqual(self.invoke(done, "openai-responses")["result"]["scene"], "typing")

    def test_no_automatic_repost_on_502(self):
        from urllib.error import HTTPError
        failure = HTTPError("https://example.test", 502, "Bad Gateway", {}, BytesIO())
        service = Mock()
        service.key_path.read_text.return_value = "fixture"
        with patch.object(agent, "urlopen", side_effect=failure) as send:
            with self.assertRaisesRegex(agent.Uncertain, "502"):
                agent.send_request(service, dict(baseUrl="https://example.test", api="openai-completions"),
                                   "agent", dict(stream=True))
            self.assertEqual(send.call_count, 1)

    def test_compact_gouache_matches_normal_drawing(self):
        from workbench import gouache_board as board
        group = dict(cues=[[1, 0, "行驶"]], title="路", action="开车", duration=2, offset=0)
        layers = [["road", "sky", "天空", "panel", 540, 780, 1000, 1400, "#91D6EF"],
                  ["road", "car", "小车", "car", 420, 680, 360, 210, "#DE4835", {"travel": 130}]]
        result = dict(layers=layers, cinema=[dict(cue=1, scene="layers", set="road", camera="停")])
        shot = board.assemble(group, result)
        validate([shot], dict(width=1080, height=1920, fps=60))
        self.assertEqual(shot["objects"][2]["travel"], 130)
        with self.assertRaises(ValueError):
            board.unpack_layer(layers[0]+[{"shape": "asset"}])


if __name__ == "__main__":
    unittest.main()
