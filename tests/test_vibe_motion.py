"""Regression tests for the single production path. No model or media service required."""
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from workbench import direction
from workbench.jobs import Jobs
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
        self.assertEqual(guide["avgShotSeconds"], 2.5)
        self.assertNotRegex(json.dumps(guide), r"source-id|source-action|sampleIndices|targetSceneCount")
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
