"""Verify Vobot retains old secrets only for explicit local removal."""

import asyncio
import errno
from pathlib import Path
import sys
import tempfile
import types
import unittest
from unittest.mock import patch

sys.modules.setdefault("lvgl", types.ModuleType("lvgl"))
sys.modules.setdefault("peripherals", types.ModuleType("peripherals"))

import AgentDeck
from AgentDeck import pairing, tls_transport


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
                self.assertFalse(pairing.forget_connection(manager))
                self.assertFalse(path.exists())
                self.assertEqual(manager.config_data["pairing_code"], "")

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
                self.assertTrue(pairing.forget_connection(manager))
                self.assertFalse(pairing.forget_connection(manager))
            self.assertFalse(path.exists())
            self.assertFalse(partial.exists())
            self.assertFalse(secure.exists())
            self.assertFalse(secure_partial.exists())
            self.assertFalse(secure_required.exists())
            self.assertEqual(manager.config_data["forget_pairing"], "")
            self.assertEqual(manager.config_data["pairing_code"], "")

    def test_forget_failure_stays_armed_and_never_connects(self):
        manager = Settings({"forget_pairing": "UNPAIR", "pairing_code": "123456"})
        with patch.object(pairing.os, "remove", side_effect=OSError(errno.EACCES, "denied")), patch("builtins.open") as stored:
            with self.assertRaises(OSError):
                pairing.forget_connection(manager)
            stored.assert_not_called()
        self.assertEqual(manager.config_data["forget_pairing"], "UNPAIR")

    def test_invalid_forget_request_neither_deletes_nor_connects(self):
        for value in ("yes", True):
            with patch.object(pairing, "_forget_pairing") as forget, patch("builtins.open") as stored:
                with self.assertRaises(ValueError):
                    pairing.forget_connection(Settings({"forget_pairing": value}))
                forget.assert_not_called()
                stored.assert_not_called()

    def test_forget_absent_files_is_idempotent(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(pairing, "PAIRING_PATH", str(Path(tmp) / "missing")):
            self.assertTrue(pairing.forget_connection(Settings({"forget_pairing": "UNPAIR"})))

    def test_interrupted_write_cleaned_without_touching_saved_secret(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "pairing.txt"
            path.write_text("127.0.0.1\n" + "b" * 32 + "\n9120\n")
            partial = Path(str(path) + ".new")
            partial.write_text("partial credential")
            with patch.object(pairing, "PAIRING_PATH", str(path)):
                self.assertFalse(pairing.forget_connection(Settings({})))
            self.assertFalse(partial.exists())


class SetupTests(unittest.IsolatedAsyncioTestCase):
    async def test_legacy_settings_never_connect_even_on_matching_host(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "pairing.txt"
            saved = "127.0.0.1\n" + "b" * 32 + "\n9120\n"
            path.write_text(saved)
            tls_path = Path(tmp) / "device-tls.json"
            manager = Settings({"daemon_host": "127.0.0.1", "daemon_port": "9120", "pairing_code": "123456"})
            for content in (None, "{broken", '{"version":1}'):
                if content is not None:
                    tls_path.write_text(content)
                with patch.object(pairing, "PAIRING_PATH", str(path)), \
                     patch.object(tls_transport, "CONFIG_PATH", str(tls_path)), \
                     patch.object(AgentDeck, "_manager", manager), \
                     patch.object(AgentDeck, "_show") as show, \
                     patch.object(asyncio, "open_connection") as plain, \
                     patch.object(tls_transport.socket, "socket") as sock, \
                     patch("builtins.open", wraps=open) as opened:
                    await AgentDeck._listen()
                    show.assert_called_once_with("Set up TLS via USB")
                    plain.assert_not_called()
                    sock.assert_not_called()
                    self.assertEqual([str(call.args[0]) for call in opened.call_args_list], [str(tls_path)])
                self.assertEqual(path.read_text(), saved)
                self.assertEqual(manager.config_data["pairing_code"], "")


if __name__ == "__main__":
    unittest.main()
