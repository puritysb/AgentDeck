"""Check how roster updates enter, change, and leave the dock's alert."""
from pathlib import Path
import sys
import types
import unittest
import zlib
from unittest.mock import patch

sys.modules.setdefault("lvgl", types.ModuleType("lvgl"))
sys.modules.setdefault("peripherals", types.ModuleType("peripherals"))

import AgentDeck as dock


class Widget:
    def __init__(self):
        self.hidden = True
        self.text = ""
        self.position = None
        self.source = None

    def add_flag(self, _):
        self.hidden = True

    def remove_flag(self, _):
        self.hidden = False

    def set_text(self, value):
        self.text = value

    def set_src(self, value):
        self.source = value

    def set_pos(self, x, y):
        self.position = (x, y)


def session(key, name, agent, state="awaiting_option"):
    return dict(id=key, projectName=name, agentType=agent, state=state, alive=True)


class CreatureAssetTests(unittest.TestCase):
    def test_antigravity_keeps_full_color_on_the_dock(self):
        name = dock._creature("antigravity")
        png = (Path(dock.__file__).parent / "resources" / (name + ".png")).read_bytes()
        # generate_assets.py writes one IDAT with unfiltered RGBA scanlines.
        start = png.index(b"IDAT") + 4
        raw = zlib.decompress(png[start:])
        stride = 1 + 48 * 4
        self.assertEqual(len(raw), 48 * stride)
        self.assertEqual(raw[4], 0)  # Transparent top-left corner.
        bands = [0, 0, 0]
        for row in range(0, len(raw), stride):
            self.assertEqual(raw[row], 0)
            for i in range(row + 1, row + stride, 4):
                red, green, blue, alpha = raw[i:i + 4]
                if alpha > 200:
                    bands[0] += red > max(green, blue) + 25
                    bands[1] += green > max(red, blue) + 25
                    bands[2] += blue > max(red, green) + 25
        self.assertGreater(min(bands), 10, "Missing color band: %r" % bands)


class AttentionTests(unittest.TestCase):
    def setUp(self):
        self.widgets = [Widget() for _ in range(6)]
        self.tick = 0
        patches = (
            patch.object(dock, "_attention", None),
            patch.object(dock, "_attention_session", None),
            patch.object(dock, "_attention_agent", None),
            patch.object(dock, "_waiting_ids", []),
            patch.object(dock, "_new_attention_panel", return_value=self.widgets),
            patch.object(dock, "_show"),
            patch.object(dock, "_light"),
            patch.object(dock, "_release_light"),
            patch.object(dock.lv, "obj", types.SimpleNamespace(FLAG=types.SimpleNamespace(HIDDEN=1)), create=True),
            patch.object(dock.time, "ticks_ms", lambda: self.tick, create=True),
            patch.object(dock.time, "ticks_diff", lambda a, b: a - b, create=True),
        )
        for item in patches:
            item.start()
            self.addCleanup(item.stop)

    def test_ascii_font_keeps_project_when_display_name_is_localized(self):
        row = session("a", "AgentDeck", "claude-code")
        row["displayName"] = "AgentDeck 화면 녹화 질문 대기"
        dock._show_sessions([row])
        self.assertEqual(self.widgets[3].text, "AgentDeck")
        row["projectName"] = "한글"
        self.assertEqual(dock._session_name(row), "AgentDeck")
        row["displayName"] = "작업 중"
        self.assertEqual(dock._session_name(row), "claude-code")
        row["displayName"] = "Deploy?"
        self.assertEqual(dock._session_name(row), "Deploy?")

    def test_reordered_roster_keeps_first_wait_and_advances_after_answer(self):
        first = session("b", "First", "codex-app")
        second = session("a", "Second", "claude-code", "awaiting_permission")
        panel, creature, _, name, status, extra = self.widgets
        dock._show_sessions([first])
        self.assertFalse(panel.hidden)
        self.assertTrue(creature.source.endswith("/codex.png"))
        initial_position = creature.position

        self.tick = 275
        dock._show_sessions([second, first])
        self.assertEqual((name.text, status.text, extra.text), ("First", "Answer needed", "+1"))
        dock._animate_creature()
        self.assertNotEqual(creature.position, initial_position)

        first["state"] = "processing"
        dock._show_sessions([first, second])
        self.assertEqual((name.text, status.text, extra.text), ("Second", "Approval needed", ""))
        self.assertTrue(creature.source.endswith("/claude-code.png"))

        first["state"] = "awaiting_diff"
        dock._show_sessions([first, second])
        self.assertEqual((name.text, extra.text), ("Second", "+1"))
        second["alive"] = False
        dock._show_sessions([second, first])
        self.assertEqual((name.text, status.text, extra.text), ("First", "Review needed", ""))

        first["state"] = "idle"
        dock._show_sessions([first, second])
        self.assertTrue(panel.hidden)
        dock._light.assert_called_with(False)
        self.assertEqual(dock._show.call_args.args[0], "1 session")

    def test_disconnect_clears_order_and_releases_light(self):
        first = session("a", "First", "codex")
        second = session("b", "Second", "unknown")
        dock._show_sessions([first, second])
        dock._reset_attention()
        self.assertTrue(self.widgets[0].hidden)
        dock._release_light.assert_called_once()

        dock._show_sessions([second, first])
        panel, creature, fallback, name, _, extra = self.widgets
        self.assertFalse(panel.hidden)
        self.assertTrue(creature.hidden)
        self.assertFalse(fallback.hidden)
        self.assertEqual((name.text, extra.text), ("Second", "+1"))


if __name__ == "__main__":
    unittest.main()
