// Paints a map as luminous line art: walls as glowing ivory lines, traffic contours as faint teal,
// like a long exposure. Meant for a cached layer: glow comes from shadowBlur and layered strokes,
// which is too slow to redo every frame but costs nothing once cached.
import type { MapMeta } from "@/lib/analysis"
import { placeLabel } from "@/lib/analysis"
import type { LinePaths } from "@/lib/lines"

export const SERIF = '"GHOST Serif", "Cormorant Garamond", Garamond, serif'
export const SANS = '"Instrument Sans", system-ui, sans-serif'

let fontsPromise: Promise<unknown> | null = null
/** Canvas text needs its faces loaded first; this loads the ones the drawings use. */
export function fontsReady(): Promise<unknown> {
  if (!fontsPromise) {
    const f = typeof document !== "undefined" ? document.fonts : null
    fontsPromise = f
      ? Promise.all([
          f.load(`italic 500 14px ${SERIF}`),
          f.load(`500 14px ${SERIF}`),
          f.load(`600 14px ${SERIF}`),
          f.load(`italic 600 14px ${SERIF}`),
          f.load(`600 12px ${SANS}`),
        ]).catch(() => null)
      : Promise.resolve()
  }
  return fontsPromise
}

export interface PaintOpts {
  /** Canvas px per image px (CSS px). */
  k: number
  /** Top-left of the map in CSS px. */
  ox: number
  oy: number
  /** Device pixels per CSS px. */
  dpr: number
  /** Overall brightness, 1 is the default look. */
  gain?: number
}

export function paintLineArt(g: CanvasRenderingContext2D, P: LinePaths, o: PaintOpts) {
  const { k, ox, oy, dpr } = o
  const gain = o.gain ?? 1
  const px = 1 / k // one CSS px in image units
  // Thinner lines on small maps so detail does not clot.
  const w = Math.max(0.7, Math.min(1.25, (P.width * k) / 700))
  g.save()
  g.setTransform(dpr * k, 0, 0, dpr * k, ox * dpr, oy * dpr)
  g.lineJoin = "round"
  g.lineCap = "round"

  // The walkable floor: a faint cool sheen so the map reads as a place, not a drawing.
  const grad = g.createRadialGradient(P.width / 2, P.height * 0.45, 0, P.width / 2, P.height / 2, Math.max(P.width, P.height) * 0.65)
  grad.addColorStop(0, `rgba(120, 200, 210, ${0.075 * gain})`)
  grad.addColorStop(1, `rgba(90, 170, 185, ${0.03 * gain})`)
  g.fillStyle = grad
  g.fill(P.floor, "evenodd")

  // Traffic contours, brighter where more players walk.
  P.flow.forEach((f, i) => {
    const u = P.flow.length > 1 ? i / (P.flow.length - 1) : 1
    g.strokeStyle = `rgba(${Math.round(96 + 50 * u)}, ${Math.round(196 + 30 * u)}, ${Math.round(206 + 20 * u)}, ${(0.13 + 0.17 * u) * gain})`
    g.lineWidth = (0.65 + 0.25 * u) * w * px
    g.stroke(f.path)
  })

  // Walls: a wide bloom, a soft glow, then the bright core.
  g.strokeStyle = `rgba(200, 235, 235, ${0.05 * gain})`
  g.lineWidth = 7 * w * px
  g.stroke(P.walls)
  g.shadowColor = `rgba(239, 233, 220, ${0.75 * gain})`
  g.shadowBlur = 9 * w * dpr
  g.strokeStyle = `rgba(239, 233, 220, ${0.42 * gain})`
  g.lineWidth = 2 * w * px
  g.stroke(P.walls)
  g.shadowBlur = 0
  g.strokeStyle = `rgba(255, 250, 238, ${Math.min(1, 0.9 * gain)})`
  g.lineWidth = 0.95 * w * px
  g.stroke(P.walls)
  g.restore()
}

/**
 * Callout names in small serif, the busiest places first, skipping ones that would overlap.
 * `sx`/`sy` map world units to CSS px on the target canvas.
 */
export function paintCallouts(
  g: CanvasRenderingContext2D,
  meta: MapMeta,
  sx: (x: number) => number,
  sy: (y: number) => number,
  opts: { dpr: number; size?: number; alpha?: number; max?: number },
) {
  const size = opts.size ?? 13
  g.save()
  g.setTransform(opts.dpr, 0, 0, opts.dpr, 0, 0)
  g.font = `italic 500 ${size}px ${SERIF}`
  g.textAlign = "center"
  g.textBaseline = "middle"
  const placed: [number, number, number][] = []
  let n = 0
  for (const p of [...meta.places].sort((a, b) => b.n - a.n)) {
    if (opts.max != null && n >= opts.max) break
    const x = sx(p.x)
    const y = sy(p.y)
    const label = placeLabel(p.name)
    const tw = g.measureText(label).width
    if (placed.some(([px, py, pw]) => Math.abs(px - x) < (pw + tw) / 2 + 8 && Math.abs(py - y) < size + 4)) continue
    placed.push([x, y, tw])
    n++
    g.shadowColor = "rgba(4, 20, 26, 0.95)"
    g.shadowBlur = 6 * opts.dpr
    g.fillStyle = `rgba(239, 233, 220, ${opts.alpha ?? 0.62})`
    g.fillText(label, x, y)
  }
  g.restore()
}

/** Stacked floors (Nuke): a faint divider and serif captions for the two panels. */
export function paintLevels(g: CanvasRenderingContext2D, meta: MapMeta, sx: (x: number) => number, sy: (y: number) => number, dpr: number) {
  const lv = meta.levels
  if (!lv) return
  const y = sy(lv.lower_top_y)
  const [x0, , x1] = meta.bounds
  g.save()
  g.setTransform(dpr, 0, 0, dpr, 0, 0)
  const grad = g.createLinearGradient(sx(x0), 0, sx(x1), 0)
  grad.addColorStop(0, "rgba(239,233,220,0)")
  grad.addColorStop(0.2, "rgba(239,233,220,0.2)")
  grad.addColorStop(0.8, "rgba(239,233,220,0.2)")
  grad.addColorStop(1, "rgba(239,233,220,0)")
  g.strokeStyle = grad
  g.setLineDash([2, 6])
  g.beginPath()
  g.moveTo(sx(x0), y)
  g.lineTo(sx(x1), y)
  g.stroke()
  g.setLineDash([])
  g.font = `italic 500 14px ${SERIF}`
  g.textAlign = "left"
  g.fillStyle = "rgba(239,233,220,0.7)"
  g.fillText("Upper floor", sx(x0) + 8, y - 10)
  g.fillText("Lower floor", sx(x0) + 8, y + 18)
  g.restore()
}

const sprites = new Map<string, HTMLCanvasElement>()

/** A soft radial glow, cached per colour. Draw it scaled with drawImage. */
export function glowSprite(rgb: string, falloff: "soft" | "core" = "soft"): HTMLCanvasElement {
  const key = `${rgb}:${falloff}`
  let c = sprites.get(key)
  if (!c) {
    c = document.createElement("canvas")
    const R = 64
    c.width = c.height = R * 2
    const x = c.getContext("2d")!
    const grad = x.createRadialGradient(R, R, 0, R, R, R)
    if (falloff === "core") {
      grad.addColorStop(0, `rgba(${rgb},0.95)`)
      grad.addColorStop(0.12, `rgba(${rgb},0.6)`)
      grad.addColorStop(0.35, `rgba(${rgb},0.16)`)
      grad.addColorStop(0.7, `rgba(${rgb},0.04)`)
      grad.addColorStop(1, `rgba(${rgb},0)`)
    } else {
      grad.addColorStop(0, `rgba(${rgb},0.5)`)
      grad.addColorStop(0.3, `rgba(${rgb},0.22)`)
      grad.addColorStop(0.65, `rgba(${rgb},0.06)`)
      grad.addColorStop(1, `rgba(${rgb},0)`)
    }
    x.fillStyle = grad
    x.fillRect(0, 0, R * 2, R * 2)
    sprites.set(key, c)
  }
  return c
}

/** A soft cloud made of overlapping blobs, for smokes. */
export function cloudSprite(seed: number): HTMLCanvasElement {
  const key = `cloud:${seed}`
  let c = sprites.get(key)
  if (!c) {
    c = document.createElement("canvas")
    const S = 160
    c.width = c.height = S
    const x = c.getContext("2d")!
    const rnd = (i: number) => {
      const v = Math.sin(i * 12.9898 + seed * 78.233) * 43758.5453
      return v - Math.floor(v)
    }
    for (let i = 0; i < 9; i++) {
      const a = rnd(i) * Math.PI * 2
      const d = rnd(i + 20) * S * 0.2
      const cx = S / 2 + Math.cos(a) * d
      const cy = S / 2 + Math.sin(a) * d
      const r = S * (0.22 + rnd(i + 40) * 0.16)
      const grad = x.createRadialGradient(cx, cy, 0, cx, cy, r)
      const tone = 175 + Math.round(rnd(i + 60) * 30)
      grad.addColorStop(0, `rgba(${tone - 10},${tone + 14},${tone + 20},0.3)`)
      grad.addColorStop(0.55, `rgba(${tone - 25},${tone + 2},${tone + 10},0.12)`)
      grad.addColorStop(1, `rgba(${tone - 40},${tone - 10},${tone},0)`)
      x.fillStyle = grad
      x.beginPath()
      x.arc(cx, cy, r, 0, Math.PI * 2)
      x.fill()
    }
    sprites.set(key, c)
  }
  return c
}
