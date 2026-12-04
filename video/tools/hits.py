"""Find the strongest onsets near given rough times (seconds) in an audio file."""

import subprocess
import sys

import numpy as np

path = sys.argv[1]
rough = [float(x) for x in sys.argv[2].split(",")]
sr = 22050
raw = subprocess.run(["ffmpeg", "-v", "error", "-i", path, "-ac", "1", "-ar", str(sr), "-f", "f32le", "-"],
                     capture_output=True, check=True).stdout
x = np.frombuffer(raw, np.float32)
hop = 256
n = len(x) // hop
e = np.sqrt((x[: n * hop].reshape(n, hop) ** 2).mean(1)) + 1e-6
onset = np.maximum(0, np.diff(np.log(e)))
for t in rough:
    a, b = int((t - 0.6) * sr / hop), int((t + 0.6) * sr / hop)
    i = a + int(np.argmax(onset[a:b]))
    print(f"{t:6.2f}s -> onset at {(i + 1) * hop / sr:6.3f}s (strength {onset[i]:.2f})")
