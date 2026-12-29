import json
from copy import deepcopy
import tempfile
import threading
import wave
from io import BytesIO
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

from workbench import film_board, film_previews, film_speech, skill_session
from workbench.article import fetch_article
from workbench.production import Production
from workbench.skill_films import Films, Interrupted, snapshot, split_lines


class ArticleFilmTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        root = Path(temp.name)
        (root / "skill-env/bin").mkdir(parents=True)
        (root / "skill-env/bin/python").touch()
        self.films = Films(root, Mock(), Production())
        self.films.provider.voice_public.return_value = {"model": "cosyvoice-v3-flash"}
        self.url = "https://x.com/user/status/12345?s=20"
        self.tweet = {"id": "12345", "author": {"name": "作者"}, "article": {
            "title": "长文标题", "content": {"blocks": [{"text": "第一段"}, {"text": "第二段"}]}}}
        self.fetch = self.enterContext(patch("workbench.article.fetch_resource",
            return_value=("application/json", json.dumps({"tweet": self.tweet}), "")))
        self.call = self.enterContext(patch.object(self.films, "call", return_value={"lines": ["口播稿"]}))
        start = threading.Thread.start
        self.enterContext(patch("threading.Thread.start", lambda t: None if t._target == self.films.execute else start(t)))

    def create(self, **args):
        return self.films.create({"kind": "url", "text": self.url, "model": True, **args})

    def act(self, p, action, **args):
        return self.films.action(p["id"], dict(action=action, generation=p["generation"],
                                               revision=p["revision"], **args))

    def run_until_review(self, p):
        with self.assertRaises(Interrupted):
            self.films.plan(p, self.films.folder(p["id"]))
        return self.films.detail(p["id"])

    def test_confirm_source_before_model_then_review_and_reuse(self):
        p = self.run_until_review(self.create(creativeAgent=True, seconds=45))
        self.call.assert_not_called()
        self.films.provider.voice_public.assert_not_called()
        self.assertNotIn("voiceConfig", p)
        self.assertNotIn("speechModel", p)
        self.assertEqual(p["seconds"], 45)
        self.assertEqual((p["status"], p["review"], p["script"]), ("review", "article", []))
        self.assertEqual(p["article"], {"text": "第一段\n\n第二段", "byline": "作者",
                                        "url": self.url, "title": "长文标题"})
        with self.assertRaises(ValueError):
            self.act(p, "approve", step="article")
        with self.assertRaises(ValueError):
            self.act(p, "generate_script", seconds=0)
        writing = self.act(p, "generate_script", seconds=60, brief="讲给新手")
        with self.assertRaises(ValueError):
            self.act(p, "generate_script")
        p = self.run_until_review(writing)
        self.assertEqual(p["review"], "script")
        self.assertEqual(p["speechModel"], "cosyvoice-v3-flash")
        self.assertNotIn("voiceConfig", p)
        self.assertEqual(p["script"][0]["text"], "口播稿")
        prompt = self.call.call_args.args[2]
        for part in ("第一段\n\n第二段", "60 秒", "讲给新手"):
            self.assertIn(part, prompt)
        draft = self.act(p, "save_script", lines=["我的稿子"])
        writing = self.act(draft, "generate_script", brief="换个开场")
        self.assertEqual(writing["script"], draft["script"])
        self.call.return_value = {"lines": ["新稿第一句", "新稿第二句"]}
        p = self.run_until_review(writing)
        self.assertEqual(len(p["script"]), 2)
        self.assertIn("换个开场", self.call.call_args.args[2])
        self.assertEqual(self.fetch.call_count, 1)
        with self.assertRaisesRegex(ValueError, "完整配音"):
            self.act(p, "script", lines=["一句", "两句"])

    def speech(self, p, action, lines, **values):
        job = self.act(p, action, lines=lines, **values)
        self.assertEqual(job["review"], "script")
        self.films.execute(job)
        done = self.films.detail(p["id"])
        self.assertEqual((done["status"], done["review"]), ("review", "script"))
        return done

    @staticmethod
    def audio():
        output = BytesIO()
        with wave.open(output, "wb") as wav:
            wav.setparams((1, 2, 24000, 0, "NONE", ""))
            wav.writeframes(b"\x90\x01" * 22560)
        return output.getvalue(), {}

    def test_link_voice_inline_sample_full_reuse_retime_and_approval(self):
        self.call.return_value = {"lines": ["开场", "结束"]}
        lines = ["新开场", "结束"]
        voice = self.enterContext(patch.object(self.films.production, "voice", return_value=self.audio()))
        lib = self.films.lib
        lib.put(dict(lib.get("gouache"), active=1))
        for skill in ("free", "gouache"):
            voice.reset_mock()
            p = self.run_until_review(self.create(skill=skill, creativeAgent=True, voice="longanhuan", speed=1.25))
            p = self.run_until_review(self.act(p, "generate_script"))
            voice.assert_not_called()
            with self.assertRaisesRegex(ValueError, "先.*试听"):
                self.act(p, "full_speech", lines=lines)
            with self.assertRaisesRegex(ValueError, "音色"):
                self.act(p, "preview_speech", lines=lines, voice="bad")
            with self.assertRaisesRegex(ValueError, "完整配音"):
                self.act(p, "approve", step="script")
            p = self.speech(p, "preview_speech", lines)
            voice.assert_called_once_with(lines[0], model="cosyvoice-v3-flash", voice="longanhuan")
            self.assertEqual(p["speechReady"], [True, False])
            sample = self.films.review_audio(p["id"])
            with self.assertRaisesRegex(ValueError, "试听"):
                self.act(p, "full_speech", lines=lines, voice="longanyang")
            p = self.speech(p, "full_speech", lines)
            self.assertEqual(voice.call_count, 2)
            self.assertTrue(p["speechFull"])
            self.assertNotEqual(self.films.review_audio(p["id"]), sample)
            self.assertEqual(self.films.review_audio(p["id"], sample=True), sample)
            changed = ["新开场", "换个结尾"]
            p = self.act(p, "save_script", lines=changed)
            self.assertNotIn("speechFull", p)
            with self.assertRaisesRegex(ValueError, "完整配音"):
                self.act(p, "script", lines=changed)
            p = self.speech(p, "full_speech", changed)
            self.assertEqual(voice.call_count, 3)
            self.assertEqual(voice.call_args.args[0], changed[1])
            original = self.films.review_audio(p["id"], False)
            enhanced = self.films.review_audio(p["id"], True)
            self.assertNotEqual(original, enhanced)
            p = self.act(p, "script", lines=changed, speed=2, voiceEnhanced=True)
            self.assertIn("script", p["approved"])
            with wave.open(str(enhanced)) as wav:
                self.assertAlmostEqual(sum(row["duration"] for row in p["script"]),
                                       wav.getnframes() / wav.getframerate() / 2)
            self.assertEqual(self.films.speech_track(p["id"]), enhanced)
            self.assertEqual(voice.call_count, 3)

    def test_year_zero_reading_preserves_caption_and_old_cache(self):
        line = "同样是二〇二六年，"
        rules = film_speech.readings({"〇": "零"})
        self.assertEqual(film_speech.spoken({}, line), line)
        self.assertEqual(film_speech.spoken({"pronunciations": rules}, line), "同样是二零二六年，")
        self.assertEqual(film_speech.spoken({"pronunciations": film_speech.SUGGESTIONS}, "二〇〇八年AI"), "二零零八年A I")

    def test_english_readings_are_separate_from_script_and_voice_cache(self):
        self.assertEqual(split_lines("一二三四五六七八九十一二三四五六ChatGPT发布"), ["一二三四五六七八九十一二三四五六", "ChatGPT发布"])
        self.assertEqual(film_speech.spoken({"pronunciations": {"AI": "A I"}}, "AI和OpenAI与SAIL"), "A I和OpenAI与SAIL")
        lines = ["ChatGPT发布", "使用OpenAI", "结束"]
        p = self.run_until_review(self.create(kind="script", text="。".join(lines), mode="staged", creativeAgent=True))
        with patch.object(self.films.production, "voice", return_value=self.audio()) as voice:
            p = self.speech(p, "preview_speech", lines)
            p = self.speech(p, "full_speech", lines)
            self.assertEqual(voice.call_args_list[0].args[0], "Chat G P T发布")
            original = self.films.review_audio(p["id"])
            rules = dict(p["pronunciations"], OpenAI="欧盆诶爱")
            p = self.act(p, "save_script", lines=lines, pronunciations=rules)
            self.assertEqual(self.films.detail(p["id"])["speechReady"], [True, False, True])
            self.assertNotIn("speechFull", p)
            p = self.speech(p, "full_speech", lines)
            self.assertEqual(voice.call_count, 4)
            self.assertEqual(voice.call_args.args[0], "使用欧盆诶爱")
            self.assertNotEqual(original, self.films.review_audio(p["id"]))
            self.assertEqual(lines, [line["text"] for line in p["script"]])
            with self.assertRaisesRegex(ValueError, "先.*试听"):
                self.act(p, "full_speech", lines=lines, pronunciations={})
            with self.assertRaisesRegex(ValueError, "英文单词"):
                self.act(p, "save_script", lines=lines, pronunciations={"AI": ""})

    def test_change_readings_after_drawing_is_atomic_and_reversible(self):
        lines = ["开场", "OpenAI发布"]
        p = self.run_until_review(self.create(kind="script", text="。".join(lines), mode="staged", creativeAgent=True))
        p = self.act(p, "save_script", lines=lines, pronunciations={})
        voice = self.enterContext(patch.object(self.films.production, "voice", return_value=self.audio()))
        p = self.speech(p, "preview_speech", lines)
        p = self.speech(p, "full_speech", lines)
        p = self.act(p, "script", lines=lines)
        p.pop("pronunciations")  # A pre-existing board revision.
        rows, frames = skill_session.timeline(p, None)
        plan = dict(bible="讲解", boards=[dict(start=1, end=2, title="开场", action="推镜")])
        _, groups = film_board.parse_plan(plan, rows, frames, p["spec"]["fps"])
        layers = [dict(id="bg", name="背景", shape="panel", x=540, y=700, w=1000, h=1400),
                  dict(id="car", name="车", shape="car", x=400, y=600, w=300, h=180)]
        shot = film_board.assemble(groups[0], dict(layers=layers, cinema=[dict(cue=i, camera="停") for i in (1, 2)]))
        p.update(shots=[shot], boardOutline=film_board.outline(groups), status="review", review="board")
        folder = self.films.folder(p["id"])
        snapshot(p, folder, "初始分镜")
        self.films.update(p)
        self.assertTrue(film_speech.can_revoice(p))
        before = deepcopy(shot)
        key = film_previews.preview_path(folder, p, shot)
        self.assertNotEqual(key, film_previews.preview_path(folder, dict(p, pronunciations={"OpenAI":"Open A I"}), shot))
        voice.side_effect = ValueError("合成中断")
        failed = self.act(p, "revoice", pronunciations={"OpenAI": "Open A I"})
        self.films.execute(failed)
        self.assertIn("合成中断", failed["error"])
        self.assertEqual(failed["shots"][0], before)
        self.assertEqual(failed["revision"], 1)
        voice.side_effect = None
        voice.reset_mock()
        audio = BytesIO()
        with wave.open(audio, "wb") as wav:
            wav.setparams((1, 2, 24000, 0, "NONE", ""))
            wav.writeframes(b"\x90\x01" * 48000)
        voice.return_value = (audio.getvalue(), {})
        self.call.reset_mock()
        updated = self.act(failed, "revoice", pronunciations={"OpenAI": "Open A I"})
        self.films.execute(updated)
        self.call.assert_not_called()
        self.assertEqual(updated["revision"], 2, updated["error"])
        self.assertEqual(voice.call_count, 1)
        self.assertEqual(voice.call_args.args[0], "Open A I发布")
        self.assertTrue(film_speech.can_revoice(updated))
        self.assertGreater(updated["shots"][0]["duration"], before["duration"])
        self.assertEqual(updated["shots"][0]["objects"], before["objects"])
        self.assertEqual(self.films.detail(p["id"])["speechReady"], [True, True])
        restored = self.act(updated, "undo")
        self.assertFalse(restored.get("pronunciations"))
        self.assertEqual(restored["shots"][0], before)
        self.assertEqual(restored["boardOutline"], p["boardOutline"])

    def test_staged_script_defers_voice_to_review(self):
        with patch("workbench.skill_engine.voice_part", side_effect=AssertionError("premature synthesis")):
            p = self.run_until_review(self.create(kind="script", text="开始。结束。", mode="staged", creativeAgent=True))
        self.assertEqual(p["speechModel"], "cosyvoice-v3-flash")
        self.assertNotIn("voiceConfig", p)
        with patch.object(self.films.production, "voice", return_value=self.audio()) as voice:
            p = self.speech(p, "preview_speech", ["开始", "结束"], voice="longanhuan", speed=1.25)
            voice.assert_called_once_with("开始", model=p["speechModel"], voice="longanhuan")
            self.assertEqual(p["speed"], 1.25)

    def test_failed_full_voice_returns_to_review_and_reuses_sample(self):
        self.call.return_value = {"lines": ["开场", "结尾"]}
        p = self.run_until_review(self.create())
        p = self.run_until_review(self.act(p, "generate_script"))
        lines = ["开场", "结尾"]
        with patch.object(self.films.production, "voice", side_effect=[
                self.audio(), ValueError("合成中断"), self.audio()]) as voice:
            p = self.speech(p, "preview_speech", lines)
            p = self.speech(p, "full_speech", lines)
            self.assertIn("合成中断", p["error"])
            self.assertTrue(p["speechSample"])
            self.assertNotIn("speechFull", p)
            p = self.speech(p, "full_speech", lines)
            self.assertTrue(p["speechFull"])
            self.assertEqual([args.args[0] for args in voice.call_args_list], ["开场", "结尾", "结尾"])

    def test_pasted_link_and_plain_notes(self):
        p = self.run_until_review(self.create(kind="article", text="https://mobile.twitter.com/i/web/status/12345"))
        self.assertEqual(p["kind"], "url")
        self.assertEqual(p["article"]["title"], "长文标题")
        p = self.run_until_review(self.create(kind="article", text="今天的笔记\n" + self.url))
        self.assertEqual(p["article"]["text"], p["text"])
        self.assertEqual(self.fetch.call_count, 1)
        self.call.assert_not_called()

    def test_short_post_and_media_link(self):
        tweet = {"id": "12345", "text": "一条短帖"}
        self.fetch.return_value = ("application/json", json.dumps({"tweet": tweet}), "")
        source = fetch_article("https://x.com/name/status/12345/photo/1?s=20", None)
        self.assertEqual(source["text"], "一条短帖")
        self.fetch.assert_called_once_with("https://api.fxtwitter.com/name/status/12345", ("application/json",))

    def test_explicit_auto_skips_source_and_script_reviews(self):
        p = self.create(mode="auto")
        with patch.object(self.films, "narration", side_effect=Interrupted):
            p = self.run_until_review(p)
        self.assertEqual(p["status"], "running")
        self.assertEqual(p["script"][0]["text"], "口播稿")
        self.assertIn("第一段", self.call.call_args.args[2])

    def test_auto_duration_guides_script_and_storyboard(self):
        def model(project, tool, prompt, *args):
            if tool == "plan_storyboard":
                raise Interrupted
            return {"lines": ["开头", "正文", "结尾"]}

        self.call.side_effect = model
        for kind, text, seconds in (("url", self.url, 45), ("article", "我的笔记", 120)):
            with self.subTest(kind=kind):
                self.call.reset_mock()
                p = self.create(kind=kind, text=text, mode="auto", creativeAgent=True, seconds=seconds)
                p = self.run_until_review(p)
                self.assertEqual(p["seconds"], seconds)
                prompts = {call.args[1]: call.args[2] for call in self.call.call_args_list}
                self.assertIn(f"{seconds} 秒", prompts["write_script"])
                self.assertIn(f"成片共 {seconds:.3f} 秒", prompts["plan_storyboard"])

    def test_failed_extract_can_retry_without_charging(self):
        self.fetch.side_effect = ValueError("暂不可用")
        p = self.run_until_review(self.create())
        self.assertEqual(p["status"], "paused")
        self.assertIn("X 帖子", p["error"])
        self.fetch.side_effect = None
        p = self.run_until_review(self.act(p, "resume"))
        self.assertEqual(p["review"], "article")
        self.call.assert_not_called()

    def test_load_legacy_source_preserves_draft_and_generation(self):
        p = self.create(mode="staged")
        self.films.update(p, status="review", review="script", script=[{"text": "原有稿子", "duration": 3}])
        restored = self.act(p, "load_article")
        self.assertEqual(restored["generation"], p["generation"])
        self.assertEqual(restored["script"], p["script"])
        self.assertEqual(restored["article"]["title"], "长文标题")
        self.act(restored, "load_article")
        self.assertEqual(self.fetch.call_count, 1)
        self.call.assert_not_called()

    def test_failed_rewrite_can_return_to_saved_script_and_settings(self):
        source = self.run_until_review(self.create(attempts=0))
        draft = self.run_until_review(self.act(source, "generate_script", seconds=60, brief="原要求"))
        writing = self.act(draft, "generate_script", seconds=120, brief="新要求")
        self.call.side_effect = ValueError("暂不可用")
        self.films.execute(writing)
        paused = self.films.get(draft["id"])
        self.assertEqual(paused["status"], "paused")
        restored = self.act(paused, "cancel_writing")
        self.assertEqual(restored["review"], "script")
        for key in ("script", "brief", "seconds", "article", "scriptVersion"):
            self.assertEqual(restored[key], draft[key])
