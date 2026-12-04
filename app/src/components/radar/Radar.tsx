import { useEffect, useRef } from "react"
import type { Analysis, MapMeta, Round } from "@/lib/analysis"
import { atmosphere } from "@/lib/atmosphere"
import { linePaths, loadLines } from "@/lib/lines"
import { fontsReady } from "./lineArt"
import { RadarRenderer, type Layers } from "./renderer"

interface Props {
  analysis: Analysis
  round: Round
  /** Current playback time, read every animation frame without re-rendering React. */
  timeRef: React.MutableRefObject<number>
  meta: MapMeta
  selected: number | null
  layers: Layers
  onSelect?: (id: number | null) => void
  className?: string
}

export function Radar({ analysis, round, timeRef, meta, selected, layers, onSelect, className }: Props) {
  const wrap = useRef<HTMLDivElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const renderer = useRef<RadarRenderer | null>(null)
  const props = useRef({ analysis, round, selected, layers })
  props.current = { analysis, round, selected, layers }

  useEffect(() => {
    const c = canvas.current
    const w = wrap.current
    if (!c || !w) return
    const r = new RadarRenderer(c, meta, null)
    renderer.current = r
    let live = true
    let dirty = true
    Promise.all([loadLines(meta.map), fontsReady()])
      .then(([l]) => {
        if (!live) return
        r.setLines(linePaths(l))
        dirty = true
      })
      .catch(() => null)
    // One animated canvas per view: the haze holds still while the replay runs.
    const release = atmosphere.hold()
    const ro = new ResizeObserver(() => {
      const b = w.getBoundingClientRect()
      r.resize(Math.max(200, b.width), Math.max(200, b.height), Math.min(2, window.devicePixelRatio || 1))
      dirty = true
    })
    ro.observe(w)
    let raf = 0
    let lastKey = ""
    const loop = () => {
      raf = requestAnimationFrame(loop)
      if (document.hidden) return
      const p = props.current
      const t = timeRef.current
      // Redraw only when something on screen can have changed.
      const key = `${p.round.idx}|${t.toFixed(3)}|${p.selected}|${p.layers.ghost}${p.layers.site}${p.layers.nade}${p.layers.risk}`
      if (key === lastKey && !dirty) return
      lastKey = key
      dirty = false
      r.draw({ analysis: p.analysis, round: p.round, t, selected: p.selected, layers: p.layers, numbers: true })
    }
    raf = requestAnimationFrame(loop)
    return () => {
      live = false
      cancelAnimationFrame(raf)
      ro.disconnect()
      release()
    }
  }, [meta, timeRef])

  return (
    <div ref={wrap} className={className}>
      <canvas
        ref={canvas}
        className="absolute inset-0 h-full w-full"
        aria-label="Top-down replay of the round. Each light is a player; the fainter doubles ahead of them are where the model expects them in one, two and three seconds."
        role="img"
        onClick={(e) => {
          const r = renderer.current
          if (!r || !onSelect) return
          const b = e.currentTarget.getBoundingClientRect()
          const p = props.current
          const id = r.pick({ analysis: p.analysis, round: p.round, t: timeRef.current, selected: p.selected, layers: p.layers },
            e.clientX - b.left, e.clientY - b.top)
          onSelect(id === p.selected ? null : id)
        }}
      />
    </div>
  )
}
