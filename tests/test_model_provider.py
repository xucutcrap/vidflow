import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from workbench.model_provider import ModelProvider


class ModelSelectionTests(unittest.TestCase):
    url = "https://example.com/v1"

    def setUp(self):
        root = tempfile.TemporaryDirectory()
        self.addCleanup(root.cleanup)
        self.provider = ModelProvider(root.name)

    def test_storyboard_concurrency_range_and_persistence(self):
        p = self.provider
        self.assertEqual(p.storyboard_concurrency(), 3)
        p.config_path.write_text(json.dumps({"baseUrl": self.url, "shotConcurrency": 12}))
        self.assertEqual(p.storyboard_concurrency(), 5)
        for value in range(1, 6):
            p.save_settings({"shotConcurrency": value})
            self.assertEqual(ModelProvider(p.root).settings()["shotConcurrency"], value)
        for invalid in (0, 6, 1.5, True, "2", None):
            with self.assertRaises(ValueError):
                p.save_settings({"shotConcurrency": invalid})
        self.assertEqual(p.storyboard_concurrency(), 5)

    def test_legacy_selection_is_preserved_and_replaced_with_one_model(self):
        self.provider.key_path.write_text("offline-test")
        self.provider.config_path.write_text(json.dumps({
            "baseUrl": self.url, "api": "openai-responses",
            "models": ["first", "second", "third"],
            "visibleModels": ["first", "second"], "defaultModel": "second",
        }))
        self.assertEqual(self.provider.resolve_choice(None, "low")["id"], "second")
        self.provider.save_connection({"baseUrl": self.url, "defaultModel": "third"})
        self.assertEqual(self.provider.resolve_choice(None, "low")["id"], "third")
        self.assertNotIn("visibleModels", json.loads(self.provider.config_path.read_text()))
        self.assertEqual(ModelProvider(self.provider.root).public()["defaultModel"], "third")

    def test_preview_keeps_the_selection_and_refresh_never_picks_a_replacement(self):
        self.provider.save_connection({
            "baseUrl": self.url, "apiKey": "offline-test", "models": ["first"], "defaultModel": "first",
        })
        with patch.object(self.provider, "_fetch_remote_models", return_value=["second"]):
            self.assertEqual(self.provider.discover({"preview": True})["models"], ["second"])
            self.assertEqual(self.provider.public()["defaultModel"], "first")
            self.assertEqual(self.provider.discover()["defaultModel"], "")
        with self.assertRaisesRegex(ValueError, "选择模型"):
            self.provider.resolve_choice(None, "high")
        with self.assertRaisesRegex(ValueError, "模型列表已更新"):
            self.provider.save_connection({"baseUrl": self.url, "defaultModel": "missing"})
        self.provider.save_connection({"baseUrl": self.url, "defaultModel": "second"})
        self.assertEqual(self.provider.public()["defaultModel"], "second")

    def test_module_selection_and_voice_model_are_persisted_independently(self):
        self.provider.save_connection({
            "baseUrl": self.url, "apiKey": "offline-test",
            "models": ["first", "second"], "defaultModel": "first",
        })
        storyboard = self.provider.module("storyboard", create=True)
        storyboard.save_connection({"baseUrl": self.url, "defaultModel": "second"})
        self.assertEqual(self.provider.module("reference").public()["defaultModel"], "first")
        self.assertEqual(self.provider.module("storyboard").public()["defaultModel"], "second")
        self.provider.save_voice_settings({"apiKey": "voice-test"})
        self.provider.save_voice_settings({"model": "cosyvoice-v3-plus"})
        self.assertEqual(ModelProvider(self.provider.root).voice_public()["model"], "cosyvoice-v3-plus")
        self.assertEqual(self.provider.dashscope_key_path.read_text(), "voice-test\n")

    def test_routing_keeps_existing_independent_and_legacy_inheritance(self):
        self.provider.save_connection(dict(baseUrl=self.url, apiKey="local-test", models=["a","b"], defaultModel="a"))
        board = self.provider.module("storyboard", create=True)
        board.save_connection(dict(baseUrl=self.url, defaultModel="b"))
        self.assertNotIn("moduleRoutes", self.provider._read())
        settings = self.provider.settings()
        self.assertEqual(settings["modules"]["agent"]["mode"], "storyboard")
        self.assertEqual(settings["modules"]["storyboard"]["mode"], "independent")
        self.assertNotIn("local-test", json.dumps(settings))
        self.provider.save_settings({"global": dict(baseUrl=self.url, models=["a","c"],defaultModel="c")})
        provider = ModelProvider(self.provider.root)
        for name in ("storyboard", "agent", "auditor"):
            self.assertEqual(provider.module(name).resolve_choice(None, "high")["id"], "b")
        for name in ("script", "reference"):
            self.assertEqual(provider.module(name).public()["defaultModel"], "c")

    def test_transcription_follows_storyboard_and_can_be_detached(self):
        p = self.provider
        p.save_connection(dict(baseUrl=self.url, apiKey="local-test", models=["a", "b"], defaultModel="a"))
        self.assertEqual(p.settings()["modules"]["transcription"]["mode"], "storyboard")
        p.save_settings({"modules": {"storyboard": {"mode": "model", "model": "b"}}})
        self.assertEqual(p.module("transcription").public()["defaultModel"], "b")
        p.save_settings({"modules": {"transcription": {"mode": "independent", "connection": {
            "baseUrl": "https://example.org/v1", "apiKey": "test-key", "api": "openai-completions",
            "models": ["audio-test"], "defaultModel": "audio-test"}}}})
        restored = ModelProvider(p.root)
        self.assertEqual(restored.module("transcription").resolve_choice(None, "high")["id"], "audio-test")
        self.assertEqual(restored.module("storyboard").public()["defaultModel"], "b")
        for mode, name in (("global", "a"), ("storyboard", "b")):
            restored.save_settings({"modules": {"transcription": {"mode": mode}}})
            self.assertEqual(restored.module("transcription").public()["defaultModel"], name)

    def test_batch_switch_model_only_and_restore(self):
        self.provider.save_connection(dict(baseUrl=self.url, apiKey="dummy", models=["a","b"], defaultModel="a"))
        self.provider.save_settings({"modules": {
            "script": {"mode": "model", "model": "b"},
            "agent": {"mode": "model", "model": "b"},
            "auditor": {"mode": "independent", "connection": dict(
                baseUrl="https://other.example/v1", apiKey="local-test", models=["x"], defaultModel="x")},
        }, "shotConcurrency": 4})
        provider = ModelProvider(self.provider.root)
        other = "https://new.example/v1"
        provider.save_settings({"global": dict(baseUrl=other, apiKey="replaced", models=["b","c"], defaultModel="c")})
        self.assertEqual(provider.storyboard_concurrency(), 4)
        for name in ("script", "agent"):
            module = provider.module(name)
            self.assertEqual(module.public()["defaultModel"], "b")
            self.assertEqual(module.resolve_choice(None, "high")["baseUrl"], other)
            self.assertEqual(module.key_path, provider.key_path)
        self.assertEqual(provider.module("auditor").public()["defaultModel"], "x")
        self.assertEqual(provider.module("reference").public()["defaultModel"], "c")
        provider.save_settings({"modules": {name: {"mode": "global"} for name in provider.settings()["modules"]}})
        provider = ModelProvider(self.provider.root)
        for name in provider.settings()["modules"]:
            self.assertEqual(provider.module(name).resolve_choice(None, "high")["id"], "c")
        self.assertEqual(provider.settings()["modules"]["auditor"]["independent"]["defaultModel"], "x")
        provider.save_settings({"modules": {"auditor": {"mode": "independent", "connection": {
            "baseUrl": "https://other.example/v1", "defaultModel": "x"}}}})
        self.assertEqual(provider.module("auditor").resolve_choice(None, "high")["id"], "x")

    def test_invalid_settings_leave_all_connections_unchanged(self):
        self.provider.save_connection(dict(baseUrl=self.url, apiKey="old", models=["a","b"], defaultModel="a"))
        self.provider.save_settings({"modules": {"script": {"mode": "model", "model": "b"}}})
        before = self.provider.settings()
        with self.assertRaisesRegex(ValueError, "缺少模型"):
            self.provider.save_settings({"global": dict(baseUrl=self.url, apiKey="new", models=["a"],defaultModel="a")})
        with self.assertRaises(ValueError):
            self.provider.save_settings({"modules": {"agent": {"mode": "independent", "connection": {
                "baseUrl":self.url, "apiKey":"new", "defaultModel":"a"}}}, "voice": {"model": "invalid"}})
        self.assertEqual(self.provider.key_path.read_text().strip(), "old")
        self.assertEqual(self.provider.settings(), before)
        self.assertFalse((self.provider.root / "model-modules/agent").exists())

    def test_preview_does_not_forward_saved_key_to_a_changed_address(self):
        self.provider.save_connection(dict(baseUrl=self.url, apiKey="old", models=["a"], defaultModel="a"))
        with patch.object(self.provider, "_fetch_remote_models", return_value=["a"]) as fetch:
            with self.assertRaisesRegex(ValueError, "密钥"):
                self.provider.preview_models({"source":"script", "baseUrl":"https://other.example/v1"})
            fetch.assert_not_called()
            self.assertEqual(self.provider.preview_models({"source":"global","baseUrl":self.url}), {"models":["a"]})
        self.assertFalse((self.provider.root / "model-modules").exists())

    def test_failed_multi_file_commit_restores_previous_settings(self):
        self.provider.save_connection(dict(baseUrl=self.url, apiKey="old", models=["a"], defaultModel="a"))
        before = self.provider.settings()
        replace = Path.replace

        def fail_final_write(source, target):
            if target == self.provider.config_path:
                raise OSError("disk error")
            return replace(source, target)

        with patch.object(Path, "replace", fail_final_write), self.assertRaises(OSError):
            self.provider.save_settings({
                "global": dict(baseUrl=self.url, apiKey="new", models=["b"], defaultModel="b"),
                "modules": {"reference": {"mode": "independent", "connection": {
                    "baseUrl": self.url, "defaultModel": "a"}}},
                "voice": {"apiKey": "voice-test"},
            })
        self.assertEqual(self.provider.settings(), before)
        self.assertEqual(self.provider.key_path.read_text().strip(), "old")
        self.assertFalse(self.provider.dashscope_key_path.exists())

    def test_changing_parent_and_detaching_child_in_one_save(self):
        self.provider.save_connection(dict(baseUrl=self.url, apiKey="global", models=["a"], defaultModel="a"))
        self.provider.module("storyboard", create=True).save_connection(dict(baseUrl=self.url, apiKey="prior"))
        self.provider.save_settings({"modules": {
            "storyboard": {"mode": "independent", "connection": dict(baseUrl=self.url, apiKey="new")},
            "agent": {"mode": "independent", "connection": dict(baseUrl=self.url, defaultModel="a")},
        }})
        self.assertEqual(self.provider.module("agent").key_path.read_text().strip(), "prior")
        self.assertEqual(self.provider.module("auditor").key_path.read_text().strip(), "new")
