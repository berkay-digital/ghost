import { useCallback, useEffect, useRef, useState } from "react"
import type { Round } from "@/lib/analysis"

/**
 * Round playback. `timeRef` advances every animation frame (the radar reads it directly);
 * `t` is a React copy refreshed ~12 times a second for the rest of the UI.
 */
export function usePlayback(round: Round | undefined, onEnd?: () => void) {
  const timeRef = useRef(0)
  const [t, setT] = useState(0)
  const [playing, setPlaying] = useState(false)
  const [speed, setSpeed] = useState(1)
  const endRef = useRef(onEnd)
  endRef.current = onEnd

  const start = round ? round.frames.time[0] : 0
  const end = round ? round.frames.time[round.frames.time.length - 1] : 0

  // Reset to the start of a newly selected round.
  useEffect(() => {
    timeRef.current = start
    setT(start)
  }, [round, start])

  useEffect(() => {
    if (!playing) return
    let raf = 0
    let last = performance.now()
    let lastUi = 0
    const step = (now: number) => {
      const dt = Math.min(0.1, (now - last) / 1000)
      last = now
      timeRef.current = Math.min(end, timeRef.current + dt * speed)
      if (now - lastUi > 80) {
        lastUi = now
        setT(timeRef.current)
      }
      if (timeRef.current >= end) {
        setT(end)
        setPlaying(false)
        endRef.current?.()
        return
      }
      raf = requestAnimationFrame(step)
    }
    raf = requestAnimationFrame(step)
    return () => cancelAnimationFrame(raf)
  }, [playing, speed, end])

  const seek = useCallback((v: number) => {
    timeRef.current = Math.max(start, Math.min(end, v))
    setT(timeRef.current)
  }, [start, end])

  return { timeRef, t, playing, setPlaying, speed, setSpeed, seek, start, end }
}
