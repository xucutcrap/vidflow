"""Regression tests for the single production path. No model or media service required."""
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from workbench import direction
from workbench.jobs import Jobs
from workbench.model_provider import ModelProvider
from workbench.production import DRAWING_IDLE_SECONDS, ModelTimeout, Production
from workbench.projects import Projects
from workbench.reference_analyzer import MOTION_FIELDS, _normalize_blueprint, merge_blueprint_edits
from workbench.replica import compile_reference, is_text_shadow
from workbench.scene_design import validate_scene_layers
from workbench.styles import VIDEO_PRESETS, video_preset_snapshot


class VibeMotionTests(unittest.TestCase):
    def test_short_drawing_timeout_or_unusable_response_does_not_fan_out(self):
        profile = dict(analysisVersion=3, analysisMode="multimodal",
                       telemetry=dict(width=720, height=960, keyframes=[{}]),
                       evidence=dict(revision="r", segments=[{}]),
                       visualSystem=dict(palette=dict.fromkeys(
                           ("bg", "body", "paper", "ink", "accent", "metal"), "#123456")))
        scene = dict(title="接入", takeaway="比较", start=1286, end=1374,
                     direction=dict(family="original", captionY=.85, hold=False, assetIds=[]),
                     beats=[dict(frame=f, label="方环", cue="比较", value="移动") for f in (1286, 1313)])
        for failure in (ModelTimeout(["node"], DRAWING_IDLE_SECONDS), ValueError("截断"),
                        {"visuals": []}, {"visuals": [{}, {}]}):
            with self.subTest(failure=failure), patch("workbench.production.node_task", side_effect=[failure]) as call:
                with self.assertRaises((ModelTimeout, ValueError)):
                    Production().replica_scene(scene, profile, spoken="比较")
                self.assertEqual(call.call_count, 1)
                self.assertEqual(call.call_args.args[1]["drawingMaxTokens"], 8192)

    def test_shadow_exemption_is_limited_to_adjacent_same_layer_text(self):
        label = ["text", 360, 282, 62, "#E0FAFF", "AI"]
        shadow = ["text", 360, 285, 62, "#143C5D", "AI"]
        visuals = [{"layers": [{"parts": [shadow, label]}, {"parts": [label]}]}]
        pair = ("0:0", "0:1")
        self.assertTrue(is_text_shadow(visuals, 1, pair))
        self.assertFalse(is_text_shadow(visuals, 1, ("0:0", "1:0")))
        for index, value in [(5, "AGI"), (2, 303), (3, 40), (4, "#143C5D")]:
            with self.subTest(index=index):
                changed = label.copy()
                changed[index] = value
                visuals[0]["layers"][0]["parts"][1] = changed
                self.assertFalse(is_text_shadow(visuals, 1, pair))

    def test_guide_round_trip_excludes_source_timeline_and_indices(self):
        fields = {k: "rule-" + k for k in MOTION_FIELDS}
        raw = {"visualSystem": {"motionGuide": fields, "paperGrain": .37,
                                "sampleIndices": [True, -1, 8, 8, 4, 2, 0, 3, 99]}}
        telemetry = {"keyframes": [{"time": n} for n in range(9)], "width": 900, "height": 1600,
                     "detectedCuts": 7, "avgShotSeconds": 2.5}
        profile = _normalize_blueprint(raw, {}, telemetry)
        updated = merge_blueprint_edits(profile, {"visualSystem": {"motionGuide": {"parts": "hinge"}}})
        updated.update(analysisVersion=3, analysisMode="multimodal",
                       evidence={"segments": [{"id": "source-id", "action": "source-action"}], "revision": "r"})
        self.assertEqual(updated["visualSystem"]["sampleIndices"], [8, 4, 2, 0])
        guide = direction.style_guide(updated)
        self.assertEqual(guide["appearance"]["motionGuide"], {**fields, "parts": "hinge"})
        self.assertNotRegex(json.dumps(guide), r"source-id|source-action|sampleIndices|targetSceneCount|avgShotSeconds|pacingSummary|2\.5")
        self.assertEqual(updated["telemetry"]["avgShotSeconds"], 2.5)
        self.assertEqual(compile_reference(updated)["theme"]["paperGrain"], .37)

    def test_presets_use_procedural_renderers(self):
        for name in VIDEO_PRESETS:
            self.assertIn(compile_reference(video_preset_snapshot(name))["family"],
                          (*direction.FAMILIES, "vibe-motion"), name)

    def test_legacy_draft_keeps_actions_and_real_assets_only(self):
        d = dict(medium="illustration", modes=["mixed"], action="旋转", references=["s2"], intent="展开",
                 artKey="old", artBrief="old", alternative="old", assetIds=["real", "old"])
        board = [dict(direction=d, referenceTrace=["s2"])]
        assets = {"real": {"kind": "image"}, "old": {"kind": "image", "generated": True}}
        projected = direction.normalize_board(board, assets)
        self.assertEqual(projected, [{"direction": dict(medium="vibe-motion", action="旋转",
                                                       intent="展开", assetIds=["real"])}])
        self.assertEqual(d["assetIds"], ["real", "old"])
        self.assertEqual(direction.validate_direction(d, assets)["medium"], "vibe-motion")

    def test_an_image_pan_does_not_count_as_animation(self):
        layer = {"parts": [["asset", 0, 0, 540, 960, "x", 0]],
                 "keys": [[0, 0, 0, 1, 0, 1], [1, 20, 10, 1.2, 0, 1]]}
        with self.assertRaises(ValueError):
            validate_scene_layers({"layers": [layer]}, assets={"x": {"kind": "image"}})
        with self.assertRaises(ValueError):
            validate_scene_layers({"layers": [layer]}, assets={"x": {"generated": True}}, static=True)
        layer["parts"] = [["circle", 40, 20, 20, "#FF0033"]]
        self.assertTrue(validate_scene_layers({"layers": [layer]}, assets={}))

    def test_interrupted_artwork_returns_to_review_and_old_requests_fail(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp) / "jobs"
            key = "a" * 32
            (root / key).mkdir(parents=True)
            state = dict(id=key, stage="storyboard", version=1, status="queued",
                         storyboardPhase="art_generating", artwork={"old": True})
            (root / key / "state.json").write_text(json.dumps(state))
            jobs = Jobs(root, object())
            try:
                job = jobs.read(key)
                self.assertEqual((job["status"], job["storyboardPhase"]), ("review", "text_review"))
                self.assertFalse(jobs.futures)
                self.assertNotIn("artwork", job)
                with self.assertRaisesRegex(ValueError, "Vibe Motion"):
                    jobs.action(key, {"action": "generate_artwork", "version": job["version"]})
                for field in ("external", "artwork"):
                    with self.assertRaisesRegex(ValueError, "Vibe Motion"):
                        Projects(jobs).create({field: True})
            finally:
                jobs.executor.shutdown()
                jobs.ledger.close()


class ReferencePaceTests(unittest.TestCase):
    @staticmethod
    def profile(interval=3.18, legacy=False):
        summary = f"实测变化候选均距{interval}秒、每分钟18.5次。示例快切约0.5—1秒。"
        profile = dict(analysisMode="multimodal", referenceId="r",
                       telemetry=dict(width=720, height=960, keyframes=[{}], detectedCuts=25,
                                      avgShotSeconds=interval, hookCuts5s=3, cutsPerMinute=18.5),
                       visualSystem=dict(motionGuide={"drawing": f"蓝紫渐变。每{interval}秒切镜。"},
                                         palette=dict.fromkeys(("bg", "body", "paper", "ink", "accent", "metal"), "#123456")),
                       editingGrammar=dict(pacingSummary=summary, targetSceneCount=[42, 55], rhythm=summary,
                                           pace="快切", motionLanguage="转动铰链", transitionStyle="闪白0.3秒"),
                       contracts=dict(storyboardPromptBlock=f"严格对标「样片」的剪辑语法：{summary}保持透视。",
                                      cinemaPromptBlock=f"平均镜长{interval}秒，推近0.6秒。"))
        if not legacy:
            profile.update(analysisVersion=3, evidence=dict(revision="r", segments=[
                dict(captionHintY=.82, manualFields=["action"], action=f"每{interval}秒切一次，抬起手臂。")]))
        return profile

    def test_reference_statistics_cannot_change_storyboard_requests(self):
        from workbench.scenarios import LIVE_HOST, REFERENCE_REPLICA

        def prompt(profile, interval=None):
            with patch("workbench.production.node_task", side_effect=InterruptedError) as call:
                with self.assertRaises(InterruptedError):
                    Production().scenario_storyboard(scenario, {"narration": "。".join(f"观点{i}" for i in range(18))},
                        {"text": ""}, {}, model={"fastStoryboard": fast}, feedback=feedback,
                        reference=profile, duration=45.8, requested_interval=interval)
                return call.call_args.args[1]["prompt"]

        for scenario, fast, feedback, legacy in (
                (REFERENCE_REPLICA, True, "", False), (REFERENCE_REPLICA, False, "", False),
                (REFERENCE_REPLICA, True, "突出重点", False), (LIVE_HOST, False, "", False),
                (REFERENCE_REPLICA, False, "", True), (LIVE_HOST, False, "", True)):
            with self.subTest(scenario=scenario.id, fast=fast, feedback=feedback, legacy=legacy):
                profile = self.profile(legacy=legacy)
                original = json.dumps(profile)
                planned = prompt(profile)
                self.assertEqual(planned, prompt(self.profile(9.72, legacy)))
                self.assertRegex(planned, "目标 6 镜|约 6 个连续")
                self.assertNotRegex(planned, r"3\.18|18\.5|快切|avgShotSeconds|hookCuts5s|pacingSummary|targetSceneCount")
                self.assertIn("蓝紫渐变", planned)
                if not fast or feedback:
                    for text in ("转动铰链", "闪白0.3秒", "推近0.6秒", "保持透视", feedback):
                        self.assertIn(text, planned)
                if not legacy:
                    self.assertRegex(prompt(profile, 3.18), "目标 14 镜|约 14 个连续")
                self.assertEqual(json.dumps(profile), original)

    def test_matching_is_an_explicit_per_request_choice(self):
        from workbench.scenarios import REFERENCE_REPLICA
        with tempfile.TemporaryDirectory() as tmp:
            jobs = Jobs(Path(tmp) / "jobs", object())
            self.addCleanup(jobs.executor.shutdown)
            self.addCleanup(jobs.ledger.close)
            key = "c" * 32
            jobs.folder(key).mkdir(parents=True, exist_ok=True)
            jobs.save(dict(id=key, stage="storyboard", version=1, status="review", scenario=REFERENCE_REPLICA.public(),
                           storyboardPhase="text_setup", requestedShotInterval=8))
            data = dict(action="generate_storyboard_text", version=1)
            with patch.object(jobs, "_enqueue", side_effect=lambda job: job):
                for choice in (False, "true", True):
                    job = jobs.action(key, dict(data, matchReferencePace=choice), reference_profile=self.profile())
                    self.assertEqual(job["requestedShotInterval"], 3.18 if choice is True else None)
                self.assertIsNone(jobs.action(key, data)["requestedShotInterval"])
                self.assertEqual(jobs.action(key, dict(data, matchReferencePace=True))["requestedShotInterval"], 3.18)
                for bad in (None, 0, -1, float("inf"), True):
                    with self.assertRaisesRegex(ValueError, "切镜测量"):
                        jobs.action(key, dict(data, matchReferencePace=True), reference_profile=self.profile(bad))

    def test_previous_dense_plan_and_cache_cannot_override_new_choice(self):
        from workbench.scenarios import REFERENCE_REPLICA
        script = {"narration": "。".join(f"观点{i:02}" for i in range(14))}
        output = {"cast": "方块", "shots": [[i, "观点", f"结果{i}", f"移动{i}", "固定"] for i in range(14)]}
        with tempfile.TemporaryDirectory() as tmp, patch("workbench.production.node_task", return_value=output) as model:
            def plan(interval=None):
                return Production().scenario_storyboard(REFERENCE_REPLICA, script, {}, {},
                    model={"fastStoryboard": True}, cache_folder=Path(tmp), duration=45.8,
                    reference=self.profile(), requested_interval=interval)

            self.assertEqual(len(plan(3.18)), 14)
            self.assertEqual(len(plan(3.18)), 14)
            self.assertEqual(model.call_count, 1)
            self.assertLessEqual(len(plan()), 8)
            self.assertEqual(model.call_count, 2)

    def test_new_project_content_is_not_filtered_with_the_reference(self):
        from workbench.scenarios import REFERENCE_REPLICA
        script = {"narration": "这个实验每3.18秒切换一次。"}
        feedback = "解释每分钟18.5次的含义"
        with patch("workbench.production.node_task", side_effect=InterruptedError) as model:
            with self.assertRaises(InterruptedError):
                Production().scenario_storyboard(REFERENCE_REPLICA, script, {}, {}, duration=5,
                                                 feedback=feedback, reference=self.profile())
            context = json.loads(model.call_args.args[1]["prompt"].splitlines()[-1])
            self.assertEqual(context["feedback"], feedback)
            self.assertEqual(context["script"]["narration"], script["narration"])
            self.assertNotIn("3.18", str(context["styleGuide"]))

    def test_related_cast_can_share_one_diagram_without_losing_reading_cues(self):
        part = dict(start=0, end=8, fromSeconds=0, toSeconds=8, words=[])

        def shot(offset, cast, **changes):
            d = direction.validate_direction(dict(castKey=cast, intent="展示", action="展开"))
            d.update(changes)
            return dict(shotType="mechanism", offset=offset, direction=d,
                        beats=[dict(offset=i, cue=str(i), value=str(i)) for i in (offset, offset+1)])

        plan = [shot(0, "角色、轨道"), shot(2, "轨道、角色、铭牌", hold=True)]
        direction.compact_plan(plan, part, 1)
        self.assertEqual(len(plan), 1)
        self.assertTrue(plan[0]["direction"]["hold"])
        self.assertEqual(plan[0]["direction"]["castKey"], "角色、轨道、铭牌")
        self.assertEqual([b["offset"] for b in plan[0]["beats"]], [0, 1, 2, 3])
        for other in (shot(2, "角色、地图"), shot(2, "轨道、角色", split=True),
                      shot(2, "轨道、角色", assetIds=["proof"]), shot(2, "轨道、角色", needs=["录屏"]),
                      shot(2, "轨道、角色", transition="pan-left")):
            plan = [shot(0, "角色、轨道"), other]
            direction.compact_plan(plan, part, 1)
            self.assertEqual(len(plan), 2)


class FastStoryboardTests(unittest.TestCase):
    def test_repeated_streamed_words_and_numeric_readings_match_export(self):
        from workbench import pace
        from workbench.media import build_timeline
        from workbench.scenarios import REFERENCE_REPLICA
        from workbench.styles import directed_style

        script = {"title": "计时", "narration": "先跑100小时。再跑5.37小时。再跑5.37小时。"}
        chunks = ["先跑", "一百", "小时", "再跑", "5.37小时", "再跑", "5.37小时"]
        words = [dict(text=text, begin_time=i*2000, end_time=(i+1)*2000) for i, text in enumerate(chunks)]
        streamed = words[:3] + words
        part, = direction.chapters(script["narration"], 14, pace.aligned_words(script["narration"], streamed, 14))
        self.assertEqual([row[1] for row in pace.clauses(part)], [0, 6, 10])
        style = directed_style(video_preset_snapshot("lemo-swiss"))
        result = {"cast": "计时盘", "shots": [[0, "开始", "记录用时", "表针转动", "推近"],
                                            [2, "再测", "再次测量", "表针复位", "固定"]]}
        with patch("workbench.production.node_task", return_value=result) as call:
            scenes = Production().scenario_storyboard(REFERENCE_REPLICA, script, {}, {}, reference=style,
                duration=14, words=streamed, model={"fastStoryboard": True, "effort": "low"})
        self.assertEqual(call.call_count, 1)
        full = build_timeline(script, scenes, streamed, 14)
        self.assertEqual([(s["start"], s["end"]) for s in full["scenes"]], [(0, 300), (300, 420)])

    def test_fast_batch_persists_successes_and_retries_only_failed_shot(self):
        from workbench.scenarios import REFERENCE_REPLICA, sample_timeline
        from workbench.styles import directed_style
        from workbench import pace
        from workbench.media import build_timeline
        from threading import Barrier

        calls, models, audits = [], [], []
        barrier = Barrier(2)

        class Producer(Production):
            def timeline(self, script, scenes, words, folder):
                return build_timeline(script, scenes, words["words"], 12)

            def audit_layout(self, timeline, folder, **kwargs):
                audits.append(len(timeline["scenes"]))
                return {"framesChecked": 60}

        def draw(mode, payload, model, **kwargs):
            group = json.loads(payload["prompt"].splitlines()[-1])
            calls.append(group["title"])
            models.append(model["id"])
            if len(calls) <= 2:
                barrier.wait(timeout=4)
                if group["title"] == "表盘":
                    raise ModelTimeout(["node"], 90)
            return {"visuals": [{"layers": [{"parts": [["box", 30, 60, 80, 45, 10, "#8090AA"]],
                                              "keys": [[0, 0, 0], [1, 80, 0]]}]}]}

        with tempfile.TemporaryDirectory() as tmp, patch.object(Jobs, "submit"):
            provider = ModelProvider(tmp)
            provider.save_connection({"baseUrl": "https://example.com/v1", "apiKey": "offline-test",
                                      "models": ["first", "second"], "defaultModel": "first"})
            provider.save_storyboard_concurrency({"shotConcurrency": 2})
            storyboard = provider.module("storyboard", create=True)
            jobs = Jobs(Path(tmp)/"jobs", Producer(), provider)
            self.addCleanup(jobs.ledger.close)
            self.addCleanup(jobs.executor.shutdown)
            key = "e"*32
            folder = jobs.folder(key)
            folder.mkdir()
            words = [dict(text=s, begin_time=i*6000, end_time=(i+1)*6000) for i, s in enumerate(["准备", "复位"])]
            script = {"title": "计时", "narration": "准备。复位。"}
            style = directed_style(video_preset_snapshot("lemo-swiss"))
            for name, obj in {"approved": script, "article": {}, "words": {"words": words}, "reference-style": style}.items():
                jobs.write_artifact(folder, name+".json", obj)
            scenes = pace.expand({"cast": "钟表", "shots": [[0, "计时", "开始", "落下", "推近"],
                [1, "表盘", "归零", "复位", "固定"]]}, [(0, 0, "准备"), (2, 6, "复位")])["scenes"]
            jobs.save(dict(id=key, stage="storyboard", version=1, status="review", scenario=REFERENCE_REPLICA.public(),
                           storyboardPhase="text_review", storyboardModelId="historical", fastStoryboard=True,
                           referenceProfile={"analysisVersion": 3}))
            with patch("workbench.production.node_task", side_effect=draw):
                jobs.action(key, dict(version=1, action="approve_storyboard_text", scenes=scenes, produceAll=True))
                self.assertEqual(jobs.read(key)["storyboardModelId"], "first")
                storyboard.save_connection({"baseUrl": "https://example.com/v1", "defaultModel": "second"})
                jobs.run(key)
                state = jobs.read(key)
                self.assertEqual((state["status"], state["savedShots"]["count"]), ("failed", 1))
                self.assertFalse((folder/"key-sample.json").exists())
                jobs.action(key, dict(version=state["version"], action="retry"))
                jobs.run(key)
            self.assertCountEqual(calls, ["计时", "表盘", "表盘"])
            self.assertEqual(models, ["first", "first", "second"])
            self.assertEqual(audits, [2])
            self.assertEqual(jobs.read(key)["stage"], "preview")
            full = jobs._read_optional(key, "timeline.json")
            key_sample = jobs._read_optional(key, "key-sample.json")
            self.assertEqual(key_sample["timeline"], sample_timeline(full, key_sample["sceneIndex"]))
            jobs.check_preview(jobs.read(key), full)

    def test_rotating_parallel_labels_keep_their_spacing_but_collisions_still_fail(self):
        project = {"title": "旋转", "fps": 30, "frames": 3, "captions": [],
                   "scenes": [{"start": 0, "end": 3, "layers": [
                       {"pivot": [270, 400], "keys": [[0, 0, 0, 1, 45, 1], [1, 0, 0, 1, 30, 1]],
                        "parts": [["text", 270, y, 29, "#ffffff", label]
                                  for y, label in [(380, "第一行测试"), (438, "第二行测试")]]}]}]}
        with tempfile.TemporaryDirectory() as tmp:
            producer = Production()
            producer.audit_layout(project, Path(tmp))
            project["scenes"][0]["layers"][0]["parts"][1][2] = 381
            with self.assertRaisesRegex(ValueError, "文字重叠"):
                producer.audit_layout(project, Path(tmp))


class ReferenceAnalysisTests(unittest.TestCase):
    def test_whole_film_parallel_sections_share_one_timeline(self):
        from threading import Barrier
        from workbench import reference_analyzer as analyzer

        keys = [f"k{i}" for i in range(8)]
        sheets = ["first", "last"]
        telemetry = {"keyframes": [{"time": i} for i in range(8)],
                     "_motionGrid": {"columns": 2, "rows": 2, "seconds": [0, 1, 2, 3, 4]}}
        transcript = {"segments": [{"start": 0, "end": 8, "text": "测试口播"}]}
        ready = Barrier(3, timeout=5)

        def gateway(config, prompt, image_paths, label):
            ready.wait()
            self.assertIn("测试口播", prompt)
            if label == "动作与剪辑分析":
                self.assertEqual(image_paths, ["k0", "k4", "k7", *sheets])
                self.assertIn('"keyframeTimestamps": [0, 4, 7]', prompt)
                self.assertIn('"seconds": [0, 1, 2, 3, 4]', prompt)
                return {"editingGrammar": {"motionLanguage": "回弹"},
                        "visualSystem": {"motionGuide": {"animation": "旋转", "drawing": "无关"}},
                        "contracts": {"storyboardPromptBlock": "演示", "cinemaPromptBlock": "跟随"}}
            self.assertNotIn("motionGrid", prompt)
            if label == "全片视觉风格":
                self.assertEqual(image_paths, keys)
                return {"identity": {"name": "测试"}, "visualSystem": {
                    "motionGuide": {"drawing": "线稿", "animation": "无关"}, "sampleIndices": [7]}}
            self.assertEqual(label, "口播表达分析")
            self.assertFalse(image_paths)
            return {"narrationSystem": {"hookFormula": "提问"}, "contracts": {"scriptPromptBlock": "举例"}}

        with patch.object(analyzer, "_call_gateway", side_effect=gateway) as calls:
            raw = analyzer._synthesize({}, {}, telemetry, transcript, keys, sheets, None)
        self.assertEqual(calls.call_count, 3)
        result = _normalize_blueprint(raw, {}, telemetry)
        self.assertEqual(result["visualSystem"]["motionGuide"], {"drawing": "线稿", "animation": "旋转"})
        self.assertEqual(result["visualSystem"]["sampleIndices"], [7])
        self.assertEqual(result["contracts"], {"scriptPromptBlock": "举例", "storyboardPromptBlock": "演示",
                                                "cinemaPromptBlock": "跟随"})
        self.assertNotIn("_motionGrid", result["telemetry"])
        with patch.object(analyzer, "_call_gateway", return_value={}), self.assertRaises(ValueError):
            analyzer._synthesize({}, {}, telemetry, transcript, keys, sheets, None)

    def test_cloud_asr_skips_duplicate_word_timing_and_respects_local_mode(self):
        from workbench import reference_analyzer as analyzer

        telemetry = {"audioWindow": [0, 8], "duration": 8}
        cloud = {"segments": [{"text": "测试"}]}
        with patch.object(analyzer, "_local_speech", return_value={"source": "local"}) as local, \
                patch.object(analyzer, "transcribe_reference", return_value=cloud) as remote:
            with patch.dict("os.environ", VIDEO_FACTORY_REFERENCE_ASR=""):
                self.assertIs(analyzer._reference_speech(telemetry, "test", None, None), cloud)
                local.assert_not_called()
                remote.side_effect = analyzer.MissingASRKey()
                self.assertEqual(analyzer._reference_speech(telemetry, "test", None, None)["source"], "local")
            remote.reset_mock()
            with patch.dict("os.environ", VIDEO_FACTORY_REFERENCE_ASR="local"):
                self.assertEqual(analyzer._reference_speech(telemetry, "test", None, None)["source"], "local")
                self.assertEqual(analyzer._reference_speech({"hasAudio": False}, "test", None, None)["source"], "no-audio")
            remote.assert_not_called()
