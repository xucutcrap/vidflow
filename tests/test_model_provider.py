import json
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
