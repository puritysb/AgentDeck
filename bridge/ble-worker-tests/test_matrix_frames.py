"""The daemon sends small RGB BMPs. Reject other formats before image decoding."""
import io
import struct
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src" / "pysync"))
from matrix_sync_common import read_matrix_frame


def bmp(side):
    pixels = bytes(side * ((3 * side + 3) & ~3))
    header = struct.pack("<2sIIIIiiHHII16x", b"BM", 54 + len(pixels), 0, 54, 40,
                         side, side, 1, 24, 0, len(pixels))
    return header + pixels


class MatrixFrameTests(unittest.TestCase):
    def test_accepts_padded_micro_native_and_full_frames(self):
        for size in (11, 32, 64):
            frame = bmp(size)
            self.assertEqual(read_matrix_frame(io.BytesIO(frame)), frame)

    def test_rejects_other_formats_layouts_and_incomplete_pixels(self):
        frame = bmp(32)
        for invalid in (b"", b"II" + frame[2:], bmp(16), frame[:-1], frame + b"!",
                        frame[:22] + bytes(4) + frame[26:],
                        frame[:28] + b"\x20" + frame[29:],
                        frame[:30] + b"\x01" + frame[31:]):
            with self.subTest(size=len(invalid)), self.assertRaises(ValueError):
                read_matrix_frame(io.BytesIO(invalid))

    def test_stops_reading_after_the_first_excess_byte(self):
        stream = io.BytesIO(bmp(64) + bytes(2048))
        with self.assertRaises(ValueError):
            read_matrix_frame(stream)
        self.assertEqual(stream.tell(), len(bmp(64)) + 1)
