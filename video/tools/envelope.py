"""Print loudness per half second of an audio file, plus an estimated tempo."""

import subprocess
import sys

import numpy as np

sr = 22050
raw = subprocess.run(["ffmpeg", "-v", "error", "-i", sys.argv[1], "-ac", "1", "-ar", str(sr), "-f", "f32le", "-"],
                     capture_output=True, check=True).stdout
x = np.frombuffer(raw, np.float32)
print(f"duration {len(x) / sr:.2f}s")
hop = sr // 2
for i in range(0, len(x) - hop + 1, hop):
    rms = np.sqrt(np.mean(x[i:i + hop] ** 2) + 1e-12)
    db = 20 * np.log10(rms)
    print(f"{i / sr:5.1f}s {db:6.1f} dB " + "#" * max(0, int(db + 50)))

# Onset strength autocorrelation for tempo.
frame = 512
n = len(x) // frame
e = np.sqrt((x[: n * frame].reshape(n, frame) ** 2).mean(1))
on = np.maximum(0, np.diff(np.log(e + 1e-6)))
on -= on.mean()
ac = np.correlate(on, on, "full")[len(on) - 1:]
fps = sr / frame
lags = np.arange(len(ac)) / fps
ok = (lags > 0.3) & (lags < 1.5)
best = lags[ok][np.argmax(ac[ok])]
print(f"beat period {best:.3f}s -> {60 / best:.1f} BPM")
