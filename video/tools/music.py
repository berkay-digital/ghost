"""Compose the soundtrack with ElevenLabs Music. Run once; output is kept in video/assets/audio.

Usage: uv run --with elevenlabs python video/tools/music.py OUT.mp3
"""

import os
import sys
from pathlib import Path

from elevenlabs.client import ElevenLabs

PROMPT = """Instrumental hybrid cinematic trailer music for an esports AI showcase, strict 120 BPM, 4/4, key of D minor, no vocals.
0:00-0:08 dark tense intro: low sub pulse on every beat, glitchy digital ticks, a filtered synth arpeggio slowly opening up, rising tension.
0:08 big drop: punchy trap drums, distorted 808 bass, aggressive saw synth stabs, huge energy, keep a steady driving groove through 0:38 with small fills every 8 bars.
0:38-0:40 short riser.
0:40 hard stop: one full second of silence, then a massive cinematic impact hit with long reverb tail.
0:42-0:55 triumphant outro: wide supersaw chords over the beat at half intensity, ending on a final impact and fade out by 0:55."""


def main() -> None:
    out = Path(sys.argv[1])
    if out.exists():
        sys.exit(f"{out} exists; refusing to regenerate")
    api_key = os.environ.get("ELEVENLABS_API_KEY")
    if not api_key:
        sys.exit("Set ELEVENLABS_API_KEY before running this script.")
    client = ElevenLabs(api_key=api_key)
    # 55 s was requested; the service returned a 73 s track, and the film is cut to that
    # (scene starts sit on measured hits, see video/tools/hits.py).
    audio = client.music.compose(prompt=PROMPT, music_length_ms=55_000, force_instrumental=True)
    out.parent.mkdir(parents=True, exist_ok=True)
    with open(out, "wb") as f:
        for chunk in audio:
            f.write(chunk)
    out.chmod(0o600)
    print("wrote", out, out.stat().st_size)


if __name__ == "__main__":
    main()
