"""Compare the original and personalized gates on held-out synthetic phrases."""
import argparse
import ctypes as ct
from pathlib import Path

from ai_edge_litert.interpreter import Interpreter
import numpy as np

from train_observer import audio, frontend, load_frontend


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for arg in ("frontend", "replay", "original", "examples"):
        parser.add_argument(arg, type=Path)
    args = parser.parse_args()
    lib = load_frontend(args.frontend)
    gate = ct.CDLL(str(args.replay.resolve()))
    gate.replay.argtypes = [ct.c_void_p] * 3 + [ct.c_int, ct.c_void_p]
    gate.example.argtypes = [ct.c_void_p, ct.c_int]
    gate.example.restype = None
    models = [Interpreter(model_path=str(path), num_threads=1)
              for path in (args.original, Path(__file__).with_name("openclaw_wake_word.tflite"))]
    for model in models:
        model.allocate_tensors()
    q = models[0].get_input_details()[0]["quantization"]

    def trial(path):
        frames = frontend(lib, q, audio(path))
        scores = np.empty(len(frames), np.uint8)
        embeddings = np.empty((len(frames), 2368), np.int8)
        for model in models:
            model.reset_all_variables()
        for i, frame in enumerate(frames):
            for model in models:
                model.set_tensor(model.get_input_details()[0]["index"], frame[None])
                model.invoke()
            scores[i] = models[0].get_tensor(93)[0, 0]
            if scores[i] != models[1].get_tensor(93)[0, 0]:
                raise RuntimeError(f"Baseline diverged on {path.name} frame {i}")
            embeddings[i] = models[1].get_tensor(88)[0]
        first = np.empty(2, np.int32)
        flags = gate.replay(frames.ctypes.data, scores.ctypes.data, embeddings.ctypes.data,
                            len(scores), first.ctypes.data)
        positive, background = [embeddings[i] if i >= 0 else None for i in first]
        return bool(flags & 1), bool(flags & 2), positive, background, max(scores[50:])

    def clips(prefix):
        files = sorted(args.examples.glob(prefix + "_*.wav"))
        if not files:
            parser.error(f"No {prefix} examples")
        return [trial(p) for p in files]

    # These deliberately simulated outcomes measure capacity under ideal
    # supervision. They do not measure how often a person repeats a miss.
    yes = [x for base, _, x, _, _ in clips("p") if not base and x is not None]
    no = [y for base, _, x, y, _ in clips("n") if not base and x is None and y is not None]
    if len(yes) < 5 or len(no) < 24:
        raise RuntimeError("Insufficient development examples")
    for i in range(2):
        for x in no[i*12:i*12+12]:
            gate.example(x.ctypes.data, 0)
        for x in yes[i*3:min(i*3+3, 5)]:
            gate.example(x.ctypes.data, 1)
    print("Promoted", bool(gate.promoted()))
    for name in ("bp", "bn"):
        rows = clips(name)
        print(name, "total", len(rows), "baseline", sum(r[0] for r in rows),
              "observer", sum(r[2] is not None for r in rows),
              "combined", sum(r[1] for r in rows),
              "recovered from zero", sum(r[1] and r[4] == 0 for r in rows))


if __name__ == "__main__":
    main()
