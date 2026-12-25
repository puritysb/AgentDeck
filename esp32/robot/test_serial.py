"""Exercise Robot's serial keywords without opening a physical port."""

import unittest
from unittest.mock import patch

from robot.api import SkipExecution
from libraries.ESP32Serial import ESP32Serial
from resources.variables import BOARDS, PROJECT_DIR
from pathlib import Path


class SerialTests(unittest.TestCase):
    def setUp(self):
        serial = patch("libraries.ESP32Serial.serial.Serial")
        self.port = serial.start().return_value
        self.addCleanup(serial.stop)
        self.device = ESP32Serial()
        self.device.open_esp32_serial("test")

    def test_banner_is_not_ready_and_boot_heap_is_in_bytes(self):
        self.port.readline.side_effect = [
            b"AgentDeck v2", b"[HEAP] boot internal free=123KB largest=99KB",
            b"[Serial] JSON listener ready",
        ]
        self.assertEqual(self.device.wait_for_boot_message(), "[Serial] JSON listener ready")
        self.assertEqual(self.device.collect_boot_info()["heap"], 123 * 1024)

    def test_reopen_discards_previous_boot(self):
        self.port.readline.return_value = b"Boot OK!"
        self.device.wait_for_boot_message()
        self.device.open_esp32_serial("next")
        with self.assertRaises(SkipExecution):
            self.device.get_boot_time()
        with self.assertRaises(TimeoutError):
            self.device.wait_for_boot_message(timeout=0)

    def test_running_fallback_does_not_hide_serial_errors(self):
        self.port.readline.side_effect = OSError("disconnected")
        with self.assertRaises(OSError):
            self.device.wait_for_boot_message(allow_running=True)

    def test_device_info_requires_a_fresh_matching_reply(self):
        self.port.reset_mock()
        self.port.readline.side_effect = [
            b"debug", b'{"type":"unrelated"}', b'{"type":"device_info","board":"86box"}',
        ]
        self.assertEqual(self.device.get_device_info()["board"], "86box")
        self.port.reset_input_buffer.assert_called_once()
        self.port.write.assert_called_once_with(b'{"type": "device_info_request"}\n')

    def test_inventory_build_environments_exist(self):
        config = Path(PROJECT_DIR, "platformio.ini").read_text().splitlines()
        for board in BOARDS.values():
            self.assertIn(f"[env:{board['env']}]", config)
