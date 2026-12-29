import tempfile
import threading
import unittest
from pathlib import Path
from unittest.mock import Mock, patch
from xml.etree import ElementTree

from workbench import film_board, film_fframes, film_previews, film_rust, gouache_board, skill_canvas, skill_engine, skill_session
from workbench.skill_films import Films, Interrupted, validate


def drawing():
    return dict(layers=[
        dict(id="bg", name="背景", shape="panel", x=540, y=960, w=1080, h=1920, color="#15345A"),
        dict(id="sun", name="太阳", shape="sun", x=420, y=630, w=380, h=380, travel=100),
        dict(id="title", name="标题", shape="text", x=540, y=1100, w=790, h=130, text="日出 & <晨光>", color="#FDF6DF"),
    ], cinema=[dict(cue=1, camera="缓推", focus="sun"), dict(cue=2, camera="切", hide=["title"])])


def painted():
    return dict(code="""def paint(im,d,o,f):
    if o['id']=='sky':
        d.rectangle((0,0,*im.size),fill='#15345A')
    else:
        d.ellipse((0,0,*im.size),fill='#F5B942')
        return (160*f['p'],-70*f['p'],0,1)
""", objects=[dict(id="sky", name="天空", box=[540, 960, 1080, 1920]),
              dict(id="sun", name="太阳", box=[480, 710, 380, 380])],
                cinema=[dict(cue=1, camera="缓推", focus="sun"), dict(cue=2, camera="切")])


def rust_drawing():
    return dict(painted(), code="""pub fn paint(c:&mut Canvas, o:&Object, f:&Frame) {
    if o.id=="sky" {
        c.rect(0.,0.,o.w,o.h,0.,0x15345A);
        c.text(500.,1200.,55.,"日出 & <晨光>",0xffffff);
    } else {
        c.push(f.p*160.,-70.*f.p,0.,1.,1.);
        c.circle(o.w/2.,o.h/2.,180.,0xF5B942);
        c.pop();
    }
}""")


def example():
    group = dict(cues=[[1, 0, "第一句"], [2, 12, "第二句"]], title="日出", action="向右移动", duration=1, offset=0)
    return film_board.assemble(group, drawing())


class RendererTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        (self.root / "skill-env/bin").mkdir(parents=True)
        (self.root / "skill-env/bin/python").touch()
        self.films = Films(self.root, Mock(), Mock())
        self.films.provider.storyboard_concurrency.return_value = 1
        self.data = dict(kind="idea", text="太阳", seconds=3, model=True, creativeAgent=True, mode="staged")
        start = threading.Thread.start
        self.enterContext(patch("threading.Thread.start", lambda t: None if t._target == self.films.execute else start(t)))

    def act(self, p, action, **options):
        return self.films.action(p["id"], dict(generation=p["generation"], revision=p["revision"],
                                               action=action, lines=["第一句", "第二句"], **options))

    def test_checks_before_creation(self):
        with patch.object(film_fframes, "available", return_value=False):
            with self.assertRaisesRegex(ValueError, "未就绪"):
                self.films.create(dict(self.data, renderEngine="fframes"))
            with self.assertRaisesRegex(ValueError, "未知"):
                self.films.create(dict(self.data, renderEngine="other"))
            self.assertNotIn("renderEngine", self.films.create(self.data)["spec"])

    def test_trial_checks_engine_without_changing_style(self):
        request = dict(skill="gouache", number=1, trial=True, seconds=15, speed=1, model=False)
        with patch.object(film_fframes, "available", return_value=False):
            with self.assertRaisesRegex(ValueError, "未就绪"):
                self.films.create(dict(request, renderEngine="fframes"))
            default = self.films.create(request)
            self.assertNotIn("renderEngine", default["spec"])
        with patch.object(film_fframes, "available", return_value=True):
            p = self.films.create(dict(request, renderEngine="fframes", mode="staged"))
            self.assertTrue(p["sample"])
            self.assertFalse(p["model"])
            self.assertEqual(self.films.get(p["id"])["spec"], dict(default["spec"], renderEngine="fframes"))
            self.films.update(p, status="review", review="script", script=[
                dict(text=text, duration=7.5) for text in ["第一句", "第二句"]])
            p = self.act(p, "save_script", renderEngine="default")
            self.assertEqual(p["spec"], default["spec"])
            p = self.act(p, "script", renderEngine="fframes")
            self.assertEqual(p["spec"]["renderEngine"], "fframes")
            self.films.record(p, False)
            entry = self.films.lib.get("gouache")
            self.assertEqual(entry["versions"][0]["tests"][-1]["renderEngine"], "fframes")
            self.assertIsNone(entry["active"])

    @patch.object(film_fframes, "available", return_value=True)
    @patch.object(film_rust, "require")
    def test_select_save_reopen_and_confirm(self, *_):
        p = self.films.create(self.data)
        self.assertEqual(p["boardProtocol"], "canvas-1")
        self.films.update(p, status="review", review="script", script=[
            dict(text=text, duration=1.5) for text in ["第一句", "第二句"]])
        style = (p["skill"], p["number"], p["skillName"])
        p = self.act(p, "save_script", renderEngine="fframes")
        p = self.films.get(p["id"])
        self.assertEqual(p["spec"]["renderEngine"], "fframes")
        p = self.act(p, "save_script", renderEngine="default")
        self.assertNotIn("renderEngine", p["spec"])
        self.assertEqual(p["boardProtocol"], "canvas-1")
        p = self.act(p, "script", renderEngine="fframes")
        results = {"probe": {}, "plan_storyboard": dict(bible="日出", boards=[
            dict(start=1, end=2, title="日出", action="升起")]), "paint_board": rust_drawing(),
                   "review_board": dict(blocking=False, issues=[])}
        with patch.object(film_previews, "render", return_value="preview.mp4"), \
                patch("workbench.skill_session.sheets", return_value=[b"frame"]), \
                patch.object(self.films, "call", side_effect=lambda p, tool, *a, **kw: results[tool]), \
                self.assertRaises(Interrupted):
            self.films.plan(p, self.films.folder(p["id"]))
        p = self.films.get(p["id"])
        self.assertEqual((p["review"], p["boardProtocol"]), ("board", "rust-1"))
        self.assertEqual((p["skill"], p["number"], p["skillName"]), style)
        self.assertEqual(p["shots"][0]["cinema"][1]["frame"], 45)
        self.assertIn("program", p["shots"][0])

    @patch.object(film_fframes, "available", return_value=True)
    @patch.object(film_rust, "require")
    def test_auto_selects_rust_without_changing_script(self, *_):
        p = self.films.create(dict(self.data, mode="auto", renderEngine="fframes"))
        self.assertEqual(p["spec"]["renderEngine"], "fframes")
        prompts = {}

        def call(project, tool, prompt, *args, **kwargs):
            prompts[tool] = prompt
            if tool == "plan_storyboard":
                raise Interrupted
            return {"lines": ["日出"]}

        with patch.object(self.films, "call", side_effect=call), self.assertRaises(Interrupted):
            self.films.plan(p, self.films.folder(p["id"]))
        vector = prompts.copy()
        p = self.films.create(dict(self.data, mode="auto"))
        with patch.object(self.films, "call", side_effect=call), self.assertRaises(Interrupted):
            self.films.plan(p, self.films.folder(p["id"]))
        self.assertIn("最多含 5 条字幕", vector.pop("plan_storyboard"))
        prompts.pop("plan_storyboard")
        self.assertEqual(vector, prompts)
        self.assertEqual(p["boardProtocol"], "canvas-1")

    @patch.object(film_fframes, "available", return_value=True)
    @patch.object(film_rust, "require")
    def test_each_board_uses_locked_style_without_changing_library(self, *_):
        lib = self.films.lib
        entry = lib.get("gouache")
        with self.assertRaisesRegex(ValueError, "已上架"):
            self.films.create(dict(self.data, skill="gouache", renderEngine="fframes"))
        lib.put(dict(entry, active=1))
        p = self.films.create(dict(self.data, skill="gouache", renderEngine="fframes"))
        folder = self.films.folder(p["id"])
        # Changing the live style must not change an existing project.
        (lib.source("gouache", 1) / "references/style.md").write_text("新版规则")
        self.films.update(p, boardProtocol="fframes-2", script=[
            dict(text=text, duration=1, offset=i) for i, text in enumerate(["日出", "晨光"])])
        prompts = []

        def call(project, tool, prompt, *args, **kwargs):
            if tool == "plan_storyboard":
                return dict(bible="日出", boards=[dict(start=i, end=i, title="日出", action="升起")
                                                for i in (1, 2)])
            self.assertEqual(tool, "write_storyboard")
            prompts.append(prompt)
            result = drawing()
            result["cinema"] = result["cinema"][:1]
            return result

        with patch.object(self.films, "call", side_effect=call):
            self.films.recorded_board(p, [60, 60], "", [])
        self.assertEqual(len(prompts), 2)
        for prompt in prompts:
            self.assertIn("水粉叙事动画", prompt)
            self.assertIn("#FFFCF5", prompt)
            self.assertIn("#DE4835", prompt)
            self.assertNotIn("新版规则", prompt)
        self.assertTrue((folder / "skill-snapshot/references/style.md").is_file())

    @unittest.skipUnless(film_fframes.available(), "build FFrames first")
    @patch.object(film_rust, "require")
    def test_program_preview_keeps_painted_background_and_subject(self, _):
        p = self.films.create(dict(self.data, renderEngine="fframes", music=False))
        p["tracks"].update(fx=False, voice=False)
        folder = self.films.folder(p["id"])
        group = dict(cues=[[1, 0, "日出"], [2, 15, "晨光"]], title="日出", action="升起", duration=1, offset=0)
        shot = skill_canvas.assemble(folder, p["spec"], group, painted())
        validate([shot], p["spec"])
        with patch.object(skill_engine, "compile_engine", side_effect=AssertionError):
            preview = folder / "clips" / film_previews.render(folder, p, shot)
        rgb = skill_engine.run([*skill_engine.FF, "-i", preview, "-frames:v", "1", "-vf", "scale=54:96",
                                "-pix_fmt", "rgb24", "-f", "rawvideo", "-"])
        self.assertLess(rgb[0], 50)
        self.assertGreater(rgb[2], 65)
        self.assertGreater(rgb[(35 * 54 + 24) * 3], 210)
        self.assertFalse(shot["objects"][-1]["hidden"])
        self.assertEqual(shot["cinema"][0]["camera"], "缓推")

    @unittest.skipUnless(film_fframes.available(), "build FFrames first")
    def test_gouache_fidelity_and_camera(self):
        group = dict(cues=[[1, 0, "晨光"]], title="日出", action="升起", duration=.5, offset=0)
        shot = gouache_board.assemble(group, dict(layers=[], cinema=[
            dict(cue=1, camera="停", scene="dig")]), 24)
        spec = dict(width=540, height=960, fps=24)
        vector = dict(spec, renderEngine="fframes")
        validate([shot], vector)
        src = skill_engine.compile_engine(self.root, cinema=True)
        original, _ = skill_engine.render_shot(self.root, spec, shot, src)
        composed, _ = skill_engine.render_shot(self.root, vector, shot, src)
        self.assertNotEqual(original, composed)
        self.assertTrue(skill_engine.video_matches(composed, vector, 12))

        def art(path):
            return skill_engine.run([*skill_engine.FF, "-i", path, "-frames:v", "1", "-vf",
                "crop=540:720:0:0,scale=90:120", "-pix_fmt", "rgb24", "-f", "rawvideo", "-"])

        a, b = art(original), art(composed)
        self.assertGreater(max(b) - min(b), 100)
        self.assertLess(sum(abs(x - y) for x, y in zip(a, b)) / len(a), 4)
        self.assertTrue((self.root / "clips" / film_previews.render_poster(
            self.root, dict(spec=vector, speed=1, tracks={}), shot)).is_file())

    def test_svg_timing_escaping_and_edit(self):
        shot = example()
        spec = dict(width=540, height=960, fps=24, renderEngine="fframes")
        validate([shot], spec)
        start = film_fframes.svg(shot, spec, 0)
        ElementTree.fromstring(start)
        self.assertIn("日出 &amp; &lt;晨光&gt;", start)
        self.assertIn("第一句", start)
        second = film_fframes.svg(shot, spec, 12)
        self.assertIn("第二句", second)
        self.assertNotIn("日出", second)
        shot["objects"][1]["hidden"] = True
        self.assertNotIn("#F5B942", film_fframes.svg(shot, spec, 0))

    @unittest.skipUnless(film_fframes.available(), "build FFrames first")
    def test_native_render_preview_poster_cache_and_edit(self):
        shot = example()
        spec = dict(width=540, height=960, fps=24, renderEngine="fframes")
        validate([shot], spec)
        p = dict(spec=spec, speed=1, tracks=dict(voice=False, music=False, fx=False), script=[dict(duration=1)])
        (self.root / "assets").mkdir()
        with patch.object(skill_engine, "compile_engine", side_effect=AssertionError):
            poster = film_previews.render_poster(self.root, p, shot)
            self.assertTrue((self.root / "clips" / poster).is_file())
            preview = film_previews.render(self.root, p, shot)
            self.assertTrue(skill_engine.video_matches(self.root / "clips" / preview,
                                                       dict(width=270, height=480, fps=24), 24))
            path, hit = skill_engine.render_shot(self.root, spec, shot, None)
            self.assertFalse(hit)
            self.assertTrue(skill_engine.video_matches(path, spec, 24))
            self.assertEqual(skill_engine.render_shot(self.root, spec, shot, None), (path, True))
            output = self.root / "export"
            output.mkdir()
            p.update(shots=[shot], engine="layers")
            skill_engine.soundtrack(self.root, output, p)
            video = skill_engine.export(self.root, output, p, [path], "film.mp4")
            picture, audio = skill_engine.streams(video)[:2]
            self.assertEqual((picture["codec_name"], audio["codec_name"]), ("h264", "aac"))
            self.assertAlmostEqual(float(audio["duration"]), 1, delta=1 / 24)
            shot["objects"][1]["dx"] += 30
            changed, hit = skill_engine.render_shot(self.root, spec, shot, None)
            self.assertFalse(hit)
            self.assertNotEqual(path.read_bytes(), changed.read_bytes())

    @patch.object(film_fframes, "available", return_value=True)
    def test_rust_trial_keeps_locked_gouache_and_free_sample(self, _):
        request = dict(skill="gouache", number=1, trial=True, seconds=10, renderEngine="fframes")
        with patch.object(film_rust, "require", side_effect=ValueError("Rust 未安装")):
            local = self.films.create(dict(request, model=False))
            self.assertNotIn("boardProtocol", local)
            with self.assertRaisesRegex(ValueError, "Rust 未安装"):
                self.films.create(dict(request, model=True))
        with patch.object(film_rust, "require"):
            for text in ("", "新主题"):
                p = self.films.create(dict(request, model=True, text=text))
                self.assertEqual(p["boardProtocol"], "rust-1")
                self.assertEqual(p["sample"], not text)
                session = skill_session.Session(self.films, p)
                self.assertIn("水粉叙事动画", session.paint)
                self.assertIn("#FFFCF5", session.paint)
                self.assertIn("pub fn paint", session.paint)
                self.assertNotIn("Python/Pillow", session.paint)

    @unittest.skipUnless(film_fframes.available() and film_rust.available(), "requires local Rust and FFrames")
    def test_rust_repair_preview_poster_cache_source_and_revise(self):
        p = self.films.create(dict(self.data, renderEngine="fframes", attempts=1, music=False))
        p["tracks"].update(fx=False, voice=False)
        folder = self.films.folder(p["id"])
        self.films.update(p, approved=["script"], script=[dict(text=t, duration=.5) for t in ["日出", "晨光"]])
        requests = []
        def call(project, tool, prompt, *args, **kwargs):
            if tool == "paint_board":
                requests.append(prompt)
                if len(requests) == 1:
                    return dict(rust_drawing(), code="pub fn paint(c:&mut Canvas, o:&Object, f:&Frame) {missing();}")
                return rust_drawing()
            if tool == "plan_storyboard":
                return dict(bible="日出", boards=[dict(start=1, end=2, title="拂晓", action="升起")])
            return dict(blocking=False, issues=[])

        with patch.object(self.films, "call", side_effect=call), \
                patch.object(skill_engine, "compile_engine", side_effect=AssertionError), \
                patch.object(skill_canvas, "encode", side_effect=AssertionError), self.assertRaises(Interrupted):
            self.films.plan(p, folder)
        self.assertEqual(len(requests), 2)
        self.assertIn("Rust 编译失败", requests[1])
        self.assertIn("missing", requests[1])
        shot = p["shots"][0]
        self.assertEqual(shot["language"], "rust")
        src = self.films.rust_source(p["id"], shot["id"])
        self.assertEqual(src.read_text(), rust_drawing()["code"])
        with self.assertRaises(FileNotFoundError):
            self.films.rust_source(p["id"], "../secret")
        with patch.object(film_rust.sp, "Popen", side_effect=AssertionError):
            self.assertTrue(film_rust.compile_scene(folder, shot["program"]).exists())
        poster = film_previews.render_poster(folder, p, shot)
        self.assertTrue((folder / "clips" / poster).stat().st_size)
        preview = folder / "clips" / film_previews.render(folder, p, shot)
        self.assertTrue(skill_engine.video_matches(preview, dict(width=540, height=960, fps=24), 24))
        rgb = skill_engine.run([*skill_engine.FF, "-i", preview, "-frames:v", "1", "-vf", "scale=54:96",
                                "-pix_fmt", "rgb24", "-f", "rawvideo", "-"])
        self.assertLess(rgb[0], 50)
        self.assertGreater(rgb[(35 * 54 + 24) * 3], 210)
        original = shot["program"]
        session = skill_session.Session(self.films, p)
        replacement = src.read_text().replace("0xF5B942", "0x33AAFF")
        with patch.object(session, "ask", side_effect=[dict(code="broken"), dict(code=replacement)]) as ask:
            session.revise([shot], "换成蓝色", shot["id"], "edit_objects")
            self.assertIn(src.read_text(), ask.call_args.args[1])
        self.assertNotEqual(original, shot["program"])
        self.assertNotEqual(preview.read_bytes(), (folder / "clips" / film_previews.render(folder, p, shot)).read_bytes())
        with self.assertRaisesRegex(ValueError, "未确认"):
            self.act(p, "edit", shots=[shot])
        with self.assertRaisesRegex(ValueError, "未确认"):
            self.act(p, "edit", shots=[{k:v for k,v in dict(shot,program=original).items() if k != "language"}])
        src.write_text("changed")
        with self.assertRaisesRegex(ValueError, "发生变化"):
            film_rust.compile_scene(folder, original)

    @unittest.skipUnless(film_fframes.available() and film_rust.available(), "requires local Rust and FFrames")
    def test_rust_isolation_and_timeout(self):
        secret = self.root / "outside.txt"
        secret.write_text("fixture")
        group = dict(cues=[[1, 0, "日出"], [2, 6, "晨光"]], title="日出", action="升起", duration=.5, offset=0)
        spec = dict(width=1080, height=1920, fps=24, renderEngine="fframes")
        for body, error in [
            (f'c.text(2.,3.,5.,include_str!("{secret}"),0);', "Rust 编译失败"),
            ('c.path("M0 0<image/>",0);', "路径仅允许"),
            ("loop {}", "执行超时"),
        ]:
            code = "pub fn paint(c:&mut Canvas,o:&Object,f:&Frame) { " + body + " }"
            shot = skill_canvas.assemble(self.root, spec, group, dict(rust_drawing(), code=code), "rust")
            with self.subTest(body=body), patch.object(film_rust, "FRAME_TIMEOUT", 2), self.assertRaisesRegex(ValueError,error):
                skill_engine.render_shot(self.root, spec, shot, None)

