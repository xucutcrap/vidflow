"""Exercise the real media path without contacting an image provider."""
import base64
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import Mock, patch

from workbench import usage
from workbench.media import ffprobe
from workbench.publication import COVER_FORMATS
from workbench.skill_films import Films
from workbench.skill_library import save


class FilmCoverTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name)
        provider = Mock()
        provider.read_image_connection.return_value = dict(baseUrl="https://example.invalid", apiKey="test", model="gpt-image-2")
        self.films = Films(root, provider)
        self.ledger = usage.Ledger(root, "job")
        self.addCleanup(self.ledger.close)
        self.key = "test-film"
        self.project = dict(id=self.key, name="测试主题", script=[dict(text="第一句")], spec=dict(width=96, height=128),
                            status="completed", stage="已交付", log=[], shots=[dict(id="one", duration=1, title="开头")],
                            output="v1-first-film.mp4", revision=1, trial=False, created=1, number=1)
        folder = self.films.folder(self.key)
        self.state = folder / "project.json"
        self.exports = folder / "exports"
        self.exports.mkdir(parents=True)
        save(self.state, self.project)
        self.video = self.exports / self.project["output"]
        subprocess.run(["ffmpeg", "-v", "error", "-f", "lavfi", "-i", "color=blue:s=96x128:d=1",
                        "-c:v", "libx264", str(self.video)], check=True)
        self.image = self.films.cover(self.key).read_bytes()
        self.data = dict(output=self.video.name, format="portrait", notes="短标题", assetIds=["one"],
                         reference=dict(name="reference.jpg", data=base64.b64encode(self.image).decode()))

    def design(self, **values):
        return self.films.design_cover(self.key, {**self.data, **values}, self.ledger)

    def test_both_formats_survive_reload_and_remain_bound_to_the_export(self):
        with patch("workbench.cover_design.request_image", return_value=self.image) as model:
            for style, spec in COVER_FORMATS.items():
                result = self.design(format=style)
                self.assertEqual(result["coverFormat"], style)
                path = self.films.cover(self.key, style)
                self.assertEqual(self.films.cover(self.key), path)
                self.assertEqual(path.read_bytes()[:2], bytes.fromhex("ffd8"))
                details = ffprobe(path)["streams"][0]
                self.assertEqual((details["width"], details["height"]), (spec["width"], spec["height"]))
                _, prompt, _, images = model.call_args.args
                self.assertEqual(len(images), 4)
                for word in ("测试主题", "第一句", "短标题", "分镜 1 · 开头"):
                    self.assertIn(word, prompt)
        info = self.films.detail(self.key)["publication"]
        self.assertEqual(set(info["coverVariants"]), set(COVER_FORMATS))
        self.assertEqual(next(self.films.summaries())["coverRevision"], info["coverRevision"])
        self.project["output"] = "v1-second-film.mp4"
        (self.exports / self.project["output"]).write_bytes(self.video.read_bytes())
        save(self.state, self.project)
        self.assertFalse(self.films.detail(self.key)["publication"]["coverVariants"])
        with self.assertRaises(FileNotFoundError):
            self.films.cover(self.key, "portrait")

    def test_invalid_inputs_and_changed_output_cannot_commit(self):
        with patch("workbench.skill_films.generate_cover") as render:
            for data in [dict(output="stale"), dict(assetIds=["missing"]), dict(format="square"),
                         dict(reference=None), dict(materials=[{}] * 4)]:
                with self.assertRaises(ValueError):
                    self.design(**data)
            render.assert_not_called()

            def replace_video(video, title, narration, work, *args):
                with self.assertRaisesRegex(ValueError, "正在生成"):
                    self.design()
                with self.assertRaisesRegex(ValueError, "封面生成"):
                    self.films.delete(self.key)
                save(self.state, dict(self.project, output="v2-other-film.mp4"))
                return work / "uncommitted.jpg"

            render.side_effect = replace_video
            with self.assertRaisesRegex(ValueError, "成片已更新"):
                self.design()
        self.assertFalse(self.films.cover_generations)
        self.assertFalse(self.films.cover_info(self.project)["cover"])
