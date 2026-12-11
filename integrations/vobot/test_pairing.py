"""Verify Vobot keeps existing bindings without making new plaintext enrollments."""

import errno
from pathlib import Path
import sys
import tempfile
import types
import unittest
from unittest.mock import patch

sys.modules.setdefault("lvgl", types.ModuleType("lvgl"))
sys.modules.setdefault("peripherals", types.ModuleType("peripherals"))

from AgentDeck import pairing


class Settings:
    def __init__(self, config):
        self.config_data = config

    def config(self, new_config=None):
        if new_config is not None:
            self.config_data = new_config.copy()
        return self.config_data.copy()


class PairingTests(unittest.TestCase):
    def test_fresh_install_discards_old_pairing_code_without_saving_a_binding(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "pairing.txt"
            manager = Settings({"daemon_host": "127.0.0.1", "pairing_code": "123 456"})
            with patch.object(pairing, "PAIRING_PATH", str(path)):
                self.assertIsNone(pairing.connection_settings(manager))
                self.assertFalse(path.exists())
                self.assertEqual(manager.config_data["pairing_code"], "")

    def test_legacy_binding_cannot_be_replaced_by_a_new_address(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "pairing.txt"
            saved = "127.0.0.1\n" + "b" * 32 + "\n9120\n"
            path.write_text(saved)
            manager = Settings({"daemon_host": "192.0.2.1", "pairing_code": "123456"})
            with patch.object(pairing, "PAIRING_PATH", str(path)):
                self.assertIsNone(pairing.connection_settings(manager))
                self.assertEqual(path.read_text(), saved)
                self.assertEqual(manager.config_data["pairing_code"], "")
                manager.config_data["daemon_host"] = "127.0.0.1"
                self.assertEqual(pairing.connection_settings(manager), ("127.0.0.1", 9120, "b" * 32))

    def test_forget_removes_both_files_without_pairing(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "pairing.txt"
            path.write_text("127.0.0.1\n" + "b" * 32 + "\n9120\n")
            partial = Path(str(path) + ".new")
            partial.write_text("old partial credential")
            secure = Path(tmp) / "device-tls.json"
            secure.write_text("private secure credential")
            secure_partial = Path(str(secure) + ".new")
            secure_partial.write_text("partial secure credential")
            secure_required = Path(str(secure) + ".required")
            secure_required.touch()
            manager = Settings({"forget_pairing": " unpair ", "pairing_code": "123456"})
            with patch.object(pairing, "PAIRING_PATH", str(path)):
                self.assertIsNone(pairing.connection_settings(manager))
                self.assertIsNone(pairing.connection_settings(manager))
            self.assertFalse(path.exists())
            self.assertFalse(partial.exists())
            self.assertFalse(secure.exists())
            self.assertFalse(secure_partial.exists())
            self.assertFalse(secure_required.exists())
            self.assertEqual(manager.config_data["forget_pairing"], "")
            self.assertEqual(manager.config_data["pairing_code"], "")

    def test_forget_failure_stays_armed_and_never_connects(self):
        manager = Settings({"forget_pairing": "UNPAIR", "pairing_code": "123456"})
        with patch.object(pairing.os, "remove", side_effect=OSError(errno.EACCES, "denied")), patch.object(pairing, "_stored_pairing") as stored:
            with self.assertRaises(OSError):
                pairing.connection_settings(manager)
            stored.assert_not_called()
        self.assertEqual(manager.config_data["forget_pairing"], "UNPAIR")

    def test_invalid_forget_request_neither_deletes_nor_connects(self):
        for value in ("yes", True):
            with patch.object(pairing, "_forget_pairing") as forget, patch.object(pairing, "_stored_pairing") as stored:
                with self.assertRaises(ValueError):
                    pairing.connection_settings(Settings({"forget_pairing": value}))
                forget.assert_not_called()
                stored.assert_not_called()

    def test_forget_absent_files_is_idempotent(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(pairing, "PAIRING_PATH", str(Path(tmp) / "missing")):
            self.assertIsNone(pairing.connection_settings(Settings({"forget_pairing": "UNPAIR"})))

    def test_interrupted_write_cleaned_before_saved_connection(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "pairing.txt"
            path.write_text("127.0.0.1\n" + "b" * 32 + "\n9120\n")
            partial = Path(str(path) + ".new")
            partial.write_text("partial credential")
            with patch.object(pairing, "PAIRING_PATH", str(path)):
                self.assertEqual(pairing.connection_settings(Settings({})), ("127.0.0.1", 9120, "b" * 32))
            self.assertFalse(partial.exists())

if __name__ == "__main__":
    unittest.main()
