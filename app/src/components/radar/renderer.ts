// Canvas 2D replay: the map as luminous line art, players as wisps with comet trails, and their ghosts,
// translucent doubles where the model expects them 1, 2 and 3 s ahead. Utility, kills, the bomb and
// model overlays are drawn as light. The static map is cached; everything else is cheap per frame.
import type { Analysis, GameEvent, MapMeta, Round } from "@/lib/analysis"
import { at, lerp, sample } from "@/lib/analysis"
import type { LinePaths } from "@/lib/lines"
import { cloudSprite, glowSprite, paintCallouts, paintLevels, paintLineArt, SANS, SERIF } from "./lineArt"

export interface Layers {
  ghost: boolean
  site: boolean
  nade: boolean
  risk: boolean
}

export interface RadarFrame {
  analysis: Analysis
  round: Round
  t: number // seconds since freeze end
  selected: number | null
  layers: Layers
  /** Draw the ghosts brighter (the home page's ghost scene). */
  focusGhosts?: boolean
  /** Player numbers beside each wisp. */
  numbers?: boolean
  /** Name and percentage next to players in danger. */
  riskLabels?: boolean
  /** Overall opacity, for fading the whole scene. */
  alpha?: number
  /** A soft light behind the map, so it floats in the haze. */
  backlight?: boolean
}

export interface Box {
  x: number
  y: number
  w: number
  h: number
}

const RGB = {
  CT: "127,227,255",
  T: "255,179,92",
  ivory: "239,233,220",
  kill: "255,125,134",
  smoke: "201,214,220",
  fire: "255,140,70",
  flash: "255,241,184",
  he: "255,143,177",
  hit: "158,232,198",
}
const HEX = { CT: "#7fe3ff", T: "#ffb35c", kill: "#ff7d86", ivory: "#efe9dc" }

const SMOKE_R = 144 // game units
const MOLLY_R = 120
const TRAIL_S = 1.5 // seconds of comet trail
const HZ = 4
const M = 28 // cache margin around the map, CSS px

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))
const hash = (i: number) => {
  const v = Math.sin(i * 127.1 + 311.7) * 43758.5453
  return v - Math.floor(v)
}

/** Catmull-Rom through the 4 Hz samples, so motion has no corners at sample points. */
function smooth(arr: number[], f: number): number {
  const n = arr.length
  const i = Math.floor(f)
  const u = f - i
  const c = (j: number) => arr[Math.max(0, Math.min(n - 1, j))]
  const p0 = c(i - 1)
  const p1 = c(i)
  const p2 = c(i + 1)
  const p3 = c(i + 2)
  return 0.5 * (2 * p1 + (-p0 + p2) * u + (2 * p0 - 5 * p1 + 4 * p2 - p3) * u * u + (-p0 + 3 * p1 - 3 * p2 + p3) * u * u * u)
}

function aliveAt(alive: number[], f: number) {
  const i = Math.floor(f)
  return !!alive[Math.max(0, Math.min(alive.length - 1, i))] && !!alive[Math.max(0, Math.min(alive.length - 1, Math.ceil(f)))]
}

export class RadarRenderer {
  private ctx: CanvasRenderingContext2D
  private w = 0
  private h = 0
  private dpr = 1
  private k = 1 // CSS px per image px
  private ox = 0
  private oy = 0
  private box: Box | null = null
  private pad = 24
  private cache: HTMLCanvasElement | null = null
  private cacheK = 0
  private kChangedAt = 0
  private lastK = 0
  private A = 1
  private U = 1 // size unit for marks, follows the map's size on screen
  private small = false

  constructor(
    private canvas: HTMLCanvasElement,
    private meta: MapMeta,
    private lines: LinePaths | null,
    private opts: { callouts?: number | "all"; calloutAlpha?: number } = {},
  ) {
    this.ctx = canvas.getContext("2d")!
  }

  setLines(lines: LinePaths | null) {
    this.lines = lines
    this.cache = null
  }

  resize(w: number, h: number, dpr: number) {
    this.w = w
    this.h = h
    this.dpr = dpr
    this.small = Math.min(w, h) < 520
    this.canvas.width = Math.round(w * dpr)
    this.canvas.height = Math.round(h * dpr)
    this.cache = null
    this.fit()
  }

  /** Fit the map inside a box on the canvas (CSS px); null fits the whole canvas. */
  setView(box: Box | null, pad = 24) {
    const b = this.box
    if (b && box && b.x === box.x && b.y === box.y && b.w === box.w && b.h === box.h && pad === this.pad) return
    this.box = box
    this.pad = pad
    this.fit()
  }

  private fit() {
    const b = this.box ?? { x: 0, y: 0, w: this.w, h: this.h }
    const mw = this.meta.width
    const mh = this.meta.height
    this.k = Math.max(0.05, Math.min((b.w - 2 * this.pad) / mw, (b.h - 2 * this.pad) / mh))
    this.ox = b.x + (b.w - mw * this.k) / 2
    this.oy = b.y + (b.h - mh * this.k) / 2
    this.U = clamp((Math.min(mw, mh) * this.k) / 620, 0.78, 1.3)
    if (this.k !== this.lastK) {
      this.lastK = this.k
      this.kChangedAt = performance.now()
    }
  }

  /** World (game units) to canvas CSS pixels. */
  sx(x: number) {
    return this.ox + (x - this.meta.bounds[0]) * this.meta.scale * this.k
  }
  sy(y: number) {
    return this.oy + (this.meta.bounds[3] - y) * this.meta.scale * this.k
  }
  /** Game units to CSS pixels. */
  su(u: number) {
    return u * this.meta.scale * this.k
  }

  /** True while the cached map was drawn at a different size than it is shown now. */
  stale() {
    return !!this.lines && (!this.cache || this.k !== this.cacheK)
  }

  /** The map rectangle on screen (CSS px). */
  mapRect(): Box {
    return { x: this.ox, y: this.oy, w: this.meta.width * this.k, h: this.meta.height * this.k }
  }

  private buildCache() {
    if (!this.lines) return
    const { k, dpr } = this
    const mw = this.meta.width * k
    const mh = this.meta.height * k
    const c = document.createElement("canvas")
    c.width = Math.max(1, Math.round((mw + 2 * M) * dpr))
    c.height = Math.max(1, Math.round((mh + 2 * M) * dpr))
    const g = c.getContext("2d")!
    paintLineArt(g, this.lines, { k, ox: M, oy: M, dpr })
    const sx = (x: number) => M + (x - this.meta.bounds[0]) * this.meta.scale * k
    const sy = (y: number) => M + (this.meta.bounds[3] - y) * this.meta.scale * k
    const co = this.opts.callouts ?? "all"
    if (co === "all" || co > 0) {
      paintCallouts(g, this.meta, sx, sy, {
        dpr,
        size: this.small ? 11.5 : clamp(12 * this.U + 1.5, 12, 15),
        alpha: this.opts.calloutAlpha ?? 0.6,
        max: co === "all" ? undefined : co,
      })
    }
    paintLevels(g, this.meta, sx, sy, dpr)
    this.cache = c
    this.cacheK = k
  }

  private alpha(a: number) {
    this.ctx.globalAlpha = clamp(a * this.A, 0, 1)
  }

  draw(fr: RadarFrame) {
    const { ctx, dpr } = this
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    ctx.globalCompositeOperation = "source-over"
    ctx.globalAlpha = 1
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height)
    this.A = fr.alpha ?? 1
    if (this.A <= 0.004) return

    // Rebuild the cached map when its size settles (or jumps a lot).
    const now = performance.now()
    if (this.lines) {
      const drift = this.cacheK ? Math.abs(this.k - this.cacheK) / this.cacheK : 1
      if (!this.cache || (drift > 0.001 && (now - this.kChangedAt > 220 || drift > 0.45))) this.buildCache()
    }
    if (fr.backlight) {
      const mr = this.mapRect()
      const R = Math.max(mr.w, mr.h) * 0.82
      ctx.globalAlpha = 0.55 * this.A
      ctx.drawImage(glowSprite("70,150,162"), (mr.x + mr.w / 2 - R) * dpr, (mr.y + mr.h / 2 - R) * dpr, R * 2 * dpr, R * 2 * dpr)
    }
    if (this.cache) {
      const s = this.k / this.cacheK
      this.alpha(1)
      ctx.drawImage(this.cache, (this.ox - M * s) * dpr, (this.oy - M * s) * dpr, this.cache.width * s, this.cache.height * s)
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)

    const r = fr.round
    const t = fr.t
    const T = r.frames.time
    const f = clamp((t - T[0]) * HZ, 0, T.length - 1)

    if (fr.layers.site) this.drawSiteCall(fr, f)
    this.drawUtilityUnder(r.events, t)
    this.drawKillMarks(fr, t)
    if (fr.layers.nade) this.drawNadeCalls(fr, f)
    if (fr.layers.risk) this.drawDuels(fr, f)

    const ids = Object.keys(r.players)
    const sel = fr.selected
    ctx.globalCompositeOperation = "lighter"
    for (const id of ids) this.drawTrail(fr, id, f, sel)
    if (fr.layers.ghost) for (const id of ids) this.drawGhosts(fr, id, f, sel)
    for (const id of ids) this.drawWisp(fr, id, f, sel)
    this.drawDeaths(fr, t)
    this.drawUtilityOver(r.events, t)
    ctx.globalCompositeOperation = "source-over"
    this.drawBomb(r.events, t)
    if (fr.layers.risk || fr.riskLabels) this.drawRisk(fr, f)
    this.drawLabels(fr, f)
    this.drawSwings(fr, t)
    ctx.globalAlpha = 1
  }

  private pos(id: string, r: Round, f: number): [number, number] {
    const p = r.players[id]
    return [this.sx(smooth(p.x, f)), this.sy(smooth(p.y, f))]
  }

  private dimFor(sel: number | null, id: string) {
    return sel != null && sel !== Number(id) ? 0.32 : 1
  }

  // A comet tail: the last 1.5 s, tapering and fading, with a wider soft pass for glow.
  private drawTrail(fr: RadarFrame, id: string, f: number, sel: number | null) {
    const r = fr.round
    const p = r.players[id]
    if (!aliveAt(p.alive, f)) return
    const ctx = this.ctx
    const rgb = RGB[r.sides[id]]
    const step = 0.25
    const n = Math.round((TRAIL_S * HZ) / step)
    const xs: number[] = []
    const ys: number[] = []
    let px = 0
    let py = 0
    for (let i = 0; i <= n; i++) {
      const ff = f - i * step
      if (ff < 0 || !aliveAt(p.alive, ff)) break
      const x = this.sx(smooth(p.x, ff))
      const y = this.sy(smooth(p.y, ff))
      if (i > 0 && Math.hypot(x - px, y - py) > this.su(500)) break
      xs.push(x)
      ys.push(y)
      px = x
      py = y
    }
    if (xs.length < 2) return
    const dim = this.dimFor(sel, id)
    const U = this.U
    ctx.lineCap = "round"
    ctx.strokeStyle = `rgb(${rgb})`
    // Soft wide glow, every other segment.
    for (let i = 0; i < xs.length - 2; i += 2) {
      const u = i / n
      this.alpha(0.14 * (1 - u) ** 1.3 * dim)
      ctx.lineWidth = (12 - 8 * u) * U
      ctx.beginPath()
      ctx.moveTo(xs[i], ys[i])
      ctx.lineTo(xs[i + 2], ys[i + 2])
      ctx.stroke()
    }
    for (let i = 0; i < xs.length - 1; i++) {
      const u = i / n
      this.alpha(0.78 * (1 - u) ** 1.5 * dim)
      ctx.lineWidth = Math.max(0.4, (4.4 - 3.9 * u) * U)
      ctx.beginPath()
      ctx.moveTo(xs[i], ys[i])
      ctx.lineTo(xs[i + 1], ys[i + 1])
      ctx.stroke()
    }
  }

  /** Ghost offsets at a fractional frame, eased over neighbouring frames so the doubles glide. */
  private ghostAt(arr: (number[] | null)[], f: number): number[] | null {
    const out = [0, 0, 0, 0, 0, 0]
    let wsum = 0
    for (const [df, w] of [[-1, 0.2], [-0.5, 0.2], [0, 0.2], [0.5, 0.2], [1, 0.2]] as const) {
      const ff = clamp(f + df, 0, arr.length - 1)
      const i = Math.floor(ff)
      const j = Math.min(arr.length - 1, i + 1)
      const a = arr[i]
      const b = arr[j] ?? a
      if (!a || !b) continue
      const u = ff - i
      for (let k = 0; k < 6; k++) out[k] += w * lerp(a[k], b[k], u)
      wsum += w
    }
    if (wsum < 0.35) return null
    return out.map((v) => v / wsum)
  }

  // The signature: translucent doubles at +1, +2 and +3 s on a faint curve.
  private drawGhosts(fr: RadarFrame, id: string, f: number, sel: number | null) {
    const r = fr.round
    const p = r.players[id]
    const gArr = r.pred?.ghost?.[id]
    if (!gArr || !aliveAt(p.alive, f) || fr.t < 0) return
    const g = this.ghostAt(gArr, f)
    if (!g) return
    const ctx = this.ctx
    const rgb = RGB[r.sides[id]]
    const wx = smooth(p.x, f)
    const wy = smooth(p.y, f)
    const x0 = this.sx(wx)
    const y0 = this.sy(wy)
    const pts: [number, number][] = [[x0, y0]]
    for (let k = 0; k < 3; k++) pts.push([this.sx(wx + g[k * 2]), this.sy(wy + g[k * 2 + 1])])
    const len = Math.hypot(pts[3][0] - x0, pts[3][1] - y0)
    if (len < 4 * this.U) return
    const dim = this.dimFor(sel, id)
    const boost = (fr.focusGhosts ? 1.45 : 1) * dim * Math.min(1, len / (26 * this.U))
    const U = this.U

    // Faint curve through the doubles (Catmull-Rom through the four points).
    const curve: [number, number][] = []
    const P = (i: number) => pts[Math.max(0, Math.min(3, i))]
    for (let s = 0; s < 3; s++) {
      for (let q = 0; q < 8; q++) {
        const u = q / 8
        const a = P(s - 1)
        const b = P(s)
        const c = P(s + 1)
        const d = P(s + 2)
        const cr = (k: 0 | 1) => 0.5 * (2 * b[k] + (-a[k] + c[k]) * u + (2 * a[k] - 5 * b[k] + 4 * c[k] - d[k]) * u * u + (-a[k] + 3 * b[k] - 3 * c[k] + d[k]) * u * u * u)
        curve.push([cr(0), cr(1)])
      }
    }
    curve.push(pts[3])
    ctx.strokeStyle = `rgb(${rgb})`
    ctx.lineCap = "round"
    for (let i = 0; i < curve.length - 1; i++) {
      const u = i / (curve.length - 1)
      this.alpha((0.34 - 0.24 * u) * boost)
      ctx.lineWidth = (1.3 - 0.5 * u) * U
      ctx.beginPath()
      ctx.moveTo(curve[i][0], curve[i][1])
      ctx.lineTo(curve[i + 1][0], curve[i + 1][1])
      ctx.stroke()
    }
    // The doubles: soft copies of the wisp, each with a short smear toward where it came from,
    // fading the further into the future they are.
    const glow = glowSprite(rgb)
    const core = glowSprite(rgb, "core")
    const AL = [0.75, 0.52, 0.34]
    for (let k = 0; k < 3; k++) {
      const [gx, gy] = pts[k + 1]
      const [bx, by] = pts[k]
      const a = AL[k] * boost
      const R = (20 + 4 * k) * U
      this.alpha(a * 0.75)
      ctx.drawImage(glow, gx - R, gy - R, R * 2, R * 2)
      const dx = bx - gx
      const dy = by - gy
      const dl = Math.hypot(dx, dy)
      if (dl > 1) {
        const L = Math.min(dl * 0.55, 16 * U)
        const ux = dx / dl
        const uy = dy / dl
        for (let q = 0; q < 6; q++) {
          const u0 = q / 6
          const u1 = (q + 1) / 6
          this.alpha(a * 0.7 * (1 - u0) ** 1.4)
          ctx.lineWidth = (3.2 - 2.6 * u0) * U
          ctx.beginPath()
          ctx.moveTo(gx + ux * L * u0, gy + uy * L * u0)
          ctx.lineTo(gx + ux * L * u1, gy + uy * L * u1)
          ctx.stroke()
        }
      }
      const cr = (9 - k) * U
      this.alpha(a * 0.8)
      ctx.drawImage(core, gx - cr, gy - cr, cr * 2, cr * 2)
      this.alpha(a * 0.5)
      ctx.lineWidth = 1 * U
      ctx.beginPath()
      ctx.arc(gx, gy, (4.6 + 0.6 * k) * U, 0, Math.PI * 2)
      ctx.stroke()
    }
  }

  private drawWisp(fr: RadarFrame, id: string, f: number, sel: number | null) {
    const r = fr.round
    const p = r.players[id]
    if (!aliveAt(p.alive, f)) return
    const ctx = this.ctx
    const side = r.sides[id]
    const rgb = RGB[side]
    const [x, y] = this.pos(id, r, f)
    const dim = this.dimFor(sel, id)
    const isSel = sel === Number(id)
    const U = this.U * (isSel ? 1.18 : 1)

    // Faint facing cone.
    const fi = Math.floor(f)
    const fj = Math.min(p.yaw.length - 1, fi + 1)
    const d = ((p.yaw[fj] - p.yaw[fi] + 540) % 360) - 180
    const yaw = p.yaw[fi] + d * (f - fi)
    const a = (-yaw * Math.PI) / 180
    const glow = glowSprite(rgb)
    ctx.save()
    ctx.beginPath()
    ctx.moveTo(x, y)
    ctx.arc(x, y, 40 * U, a - 0.42, a + 0.42)
    ctx.closePath()
    ctx.clip()
    this.alpha(0.32 * dim)
    ctx.drawImage(glow, x - 40 * U, y - 40 * U, 80 * U, 80 * U)
    ctx.restore()

    // A wide aura, a halo, the core and a hot centre.
    const aura = (isSel ? 64 : 48) * U
    this.alpha(0.4 * dim)
    ctx.drawImage(glow, x - aura, y - aura, aura * 2, aura * 2)
    const halo = (isSel ? 34 : 26) * U
    this.alpha(dim)
    ctx.drawImage(glow, x - halo, y - halo, halo * 2, halo * 2)
    const core = glowSprite(rgb, "core")
    const cr = 15 * U
    this.alpha(dim)
    ctx.drawImage(core, x - cr, y - cr, cr * 2, cr * 2)
    ctx.fillStyle = `rgb(${rgb})`
    ctx.beginPath()
    ctx.arc(x, y, 3.8 * U, 0, Math.PI * 2)
    ctx.fill()
    this.alpha(0.95 * dim)
    ctx.fillStyle = "rgb(255,253,246)"
    ctx.beginPath()
    ctx.arc(x, y, 1.8 * U, 0, Math.PI * 2)
    ctx.fill()

    // Flashed: a white bloom.
    const fl = sample(p.flash, f)
    if (fl > 0.15) {
      const b = (18 + 14 * fl) * U
      this.alpha(Math.min(1, fl) * 0.8 * dim)
      ctx.drawImage(glowSprite(RGB.flash), x - b, y - b, b * 2, b * 2)
    }

    // Health as a thin arc, only once hurt.
    const hp = sample(p.hp, f)
    if (hp < 99.5) {
      this.alpha(0.55 * dim)
      ctx.strokeStyle = hp > 20 ? `rgb(${RGB.ivory})` : HEX.kill
      ctx.lineWidth = 1
      ctx.beginPath()
      ctx.arc(x, y, 7.5 * U, -Math.PI / 2, -Math.PI / 2 + (Math.PI * 2 * Math.max(0, hp)) / 100)
      ctx.stroke()
    }
    if (isSel) {
      this.alpha(0.7)
      ctx.strokeStyle = `rgb(${rgb})`
      ctx.lineWidth = 1
      ctx.beginPath()
      ctx.arc(x, y, 12 * U, 0, Math.PI * 2)
      ctx.stroke()
    }
  }

  // A wisp that dies drifts apart into particles; a short crimson flare marks the moment.
  private drawDeaths(fr: RadarFrame, t: number) {
    const ctx = this.ctx
    const r = fr.round
    const N = this.small ? 12 : 22
    const LIFE = 1.9
    r.events.forEach((e, ei) => {
      if (e.type !== "kill") return
      const dt = t - e.t
      if (dt < 0 || dt > LIFE) return
      const x = this.sx(e.x)
      const y = this.sy(e.y)
      const rgb = RGB[r.sides[String(e.victim)]] ?? RGB.ivory
      const U = this.U
      if (dt < 0.6) {
        const k = dt / 0.6
        this.alpha((1 - k) * 0.9)
        const R = (10 + 40 * k) * U
        ctx.drawImage(glowSprite(RGB.kill), x - R, y - R, R * 2, R * 2)
      }
      const life = 1 - dt / LIFE
      for (let j = 0; j < N; j++) {
        const h1 = hash(ei * 97 + j)
        const h2 = hash(ei * 31 + j * 7 + 3)
        const h3 = hash(ei * 13 + j * 11 + 5)
        const ang = h1 * Math.PI * 2
        const speed = (14 + 34 * h2) * U
        const ease = 1 - (1 - Math.min(1, dt / LIFE)) ** 2
        const swirl = Math.sin(dt * 2.2 + h3 * 9) * 6 * U * ease
        const px = x + Math.cos(ang) * speed * ease * 1.6 + swirl
        const py = y + Math.sin(ang) * speed * ease * 1.2 - 16 * U * ease * h3
        const size = (0.8 + 1.6 * h3) * U * (0.6 + 0.4 * life)
        this.alpha(life ** 1.4 * (0.45 + 0.55 * h2))
        ctx.fillStyle = j % 3 === 0 ? `rgb(${RGB.ivory})` : `rgb(${rgb})`
        ctx.beginPath()
        ctx.arc(px, py, size, 0, Math.PI * 2)
        ctx.fill()
      }
      // Tracer from the killer, briefly.
      if (dt < 0.5 && e.ax != null && e.ay != null) {
        this.alpha(0.7 * (1 - dt / 0.5))
        ctx.strokeStyle = HEX.kill
        ctx.lineWidth = 1
        ctx.beginPath()
        ctx.moveTo(this.sx(e.ax), this.sy(e.ay))
        ctx.lineTo(x, y)
        ctx.stroke()
      }
    })
  }

  /** Where someone fell: a small crimson cross that stays for the round. */
  private drawKillMarks(fr: RadarFrame, t: number) {
    const ctx = this.ctx
    const U = this.U
    for (const e of fr.round.events) {
      if (e.type !== "kill" || t < e.t) continue
      const x = this.sx(e.x)
      const y = this.sy(e.y)
      const a = Math.min(1, (t - e.t) / 1.2)
      this.alpha(0.55 * a)
      ctx.strokeStyle = HEX.kill
      ctx.lineWidth = 1.2
      const s = 3.6 * U
      ctx.beginPath()
      ctx.moveTo(x - s, y - s)
      ctx.lineTo(x + s, y + s)
      ctx.moveTo(x + s, y - s)
      ctx.lineTo(x - s, y + s)
      ctx.stroke()
    }
  }

  private drawSwings(fr: RadarFrame, t: number) {
    const ctx = this.ctx
    const win = fr.round.pred?.win_ct
    if (!win) return
    for (const e of fr.round.events) {
      if (e.type !== "kill") continue
      const dt = t - e.t
      if (dt < 0 || dt > 2.4) continue
      const i = Math.round((e.t - fr.round.frames.time[0]) * HZ)
      const before = win[Math.max(0, i - 1)]
      const after = win[Math.min(win.length - 1, i + 3)]
      const d = after - before
      if (Math.abs(d) < 0.15) continue
      const x = this.sx(e.x)
      const y = this.sy(e.y)
      const label = `${d > 0 ? "CT" : "T"} +${Math.round(Math.abs(d) * 100)}%`
      const rise = 12 * (1 - (1 - Math.min(1, dt / 0.6)) ** 2)
      const fade = dt < 1.8 ? Math.min(1, dt / 0.2) : 1 - (dt - 1.8) / 0.6
      ctx.font = `600 ${Math.round(19 * Math.max(0.85, this.U))}px ${SERIF}`
      ctx.textAlign = "left"
      ctx.textBaseline = "alphabetic"
      ctx.shadowColor = d > 0 ? "rgba(127,227,255,0.7)" : "rgba(255,179,92,0.7)"
      ctx.shadowBlur = 12
      this.alpha(fade)
      ctx.fillStyle = d > 0 ? HEX.CT : HEX.T
      ctx.fillText(label, x + 12, y - 10 - rise)
      ctx.shadowBlur = 0
    }
  }

  private drawSiteCall(fr: RadarFrame, f: number) {
    const site = fr.round.pred?.site
    if (!site || fr.t < 0) return
    if (fr.round.events.some((e) => e.type === "planted" && e.t <= fr.t)) return
    const pa = sample(site.A, f)
    const pb = sample(site.B, f)
    const best = pa >= pb ? "A" : "B"
    const p = Math.max(pa, pb)
    if (p < 0.55) return
    const place = this.meta.places.find((q) => q.name === `Bombsite${best}`)
    if (!place) return
    const ctx = this.ctx
    const x = this.sx(place.x)
    const y = this.sy(place.y)
    const strong = clamp((p - 0.55) / 0.3, 0, 1)
    const R = this.su(560)
    ctx.globalCompositeOperation = "lighter"
    this.alpha(0.25 + 0.35 * strong)
    ctx.drawImage(glowSprite(RGB.T), x - R, y - R, R * 2, R * 2)
    const rr = this.su(260)
    ctx.strokeStyle = HEX.T
    this.alpha(0.12 + 0.12 * strong)
    ctx.lineWidth = 6
    ctx.beginPath()
    ctx.arc(x, y, rr, 0, Math.PI * 2)
    ctx.stroke()
    this.alpha(0.45 + 0.45 * strong)
    ctx.lineWidth = 1.3
    ctx.stroke()
    ctx.globalCompositeOperation = "source-over"
    ctx.font = `600 ${Math.round(clamp(20 * this.U, 15, 24))}px ${SERIF}`
    ctx.textAlign = "left"
    ctx.textBaseline = "middle"
    ctx.shadowColor = "rgba(255,179,92,0.6)"
    ctx.shadowBlur = 14
    this.alpha(0.7 + 0.3 * strong)
    ctx.fillStyle = HEX.T
    ctx.fillText(`${best} ${Math.round(p * 100)}%`, x + rr * 0.74 + 6, y - rr * 0.74)
    ctx.shadowBlur = 0
  }

  // Smokes as slow volumetric clouds and fires as an ember glow: drawn under the players.
  private drawUtilityUnder(evs: GameEvent[], t: number) {
    const ctx = this.ctx
    evs.forEach((e, i) => {
      if (e.type !== "smoke" && e.type !== "molotov") return
      const dt = t - e.t
      if (dt < 0 || dt > e.duration) return
      const x = this.sx(e.x)
      const y = this.sy(e.y)
      if (e.type === "smoke") {
        const grow = 1 - (1 - Math.min(1, dt / 1.1)) ** 3
        const fade = Math.min(1, (e.duration - dt) / 2)
        const R = this.su(SMOKE_R) * (0.45 + 0.6 * grow)
        for (let l = 0; l < 3; l++) {
          const spr = cloudSprite((i * 3 + l) % 6)
          const rot = (l % 2 ? -1 : 1) * (t * (0.05 + 0.03 * l)) + l * 2.1
          const s = R * (1.3 + 0.2 * l)
          ctx.save()
          ctx.translate(x, y)
          ctx.rotate(rot)
          this.alpha(0.42 * fade)
          ctx.drawImage(spr, -s, -s, s * 2, s * 2)
          ctx.restore()
        }
      } else {
        const fade = Math.min(1, (e.duration - dt) / 1.2) * Math.min(1, dt / 0.3)
        const R = this.su(MOLLY_R)
        const flick = 0.82 + 0.1 * Math.sin(t * 13 + i) + 0.08 * Math.sin(t * 29 + i * 3)
        ctx.globalCompositeOperation = "lighter"
        this.alpha(0.9 * fade * flick)
        ctx.drawImage(glowSprite(RGB.fire), x - R * 1.5, y - R * 1.5, R * 3, R * 3)
        this.alpha(0.6 * fade)
        ctx.drawImage(glowSprite("255,200,120", "core"), x - R * 0.7, y - R * 0.7, R * 1.4, R * 1.4)
        // Embers lifting off.
        const n = this.small ? 5 : 9
        for (let j = 0; j < n; j++) {
          const h = hash(i * 17 + j)
          const life = (t * (0.6 + h * 0.5) + h * 7) % 1
          const ex = x + (hash(i * 5 + j * 3) - 0.5) * R * 1.4 + Math.sin(t * 2 + j) * 2
          const ey = y + (hash(i * 9 + j * 7) - 0.5) * R * 1.0 - life * 14 * this.U
          this.alpha(fade * (1 - life) * 0.9)
          ctx.fillStyle = j % 2 ? "rgb(255,210,140)" : "rgb(255,140,70)"
          ctx.beginPath()
          ctx.arc(ex, ey, 1.1 * this.U, 0, Math.PI * 2)
          ctx.fill()
        }
        ctx.globalCompositeOperation = "source-over"
      }
    })
  }

  // Flashes as a brief bloom, HEs as a ring of light.
  private drawUtilityOver(evs: GameEvent[], t: number) {
    const ctx = this.ctx
    for (const e of evs) {
      if (e.type !== "flash" && e.type !== "he") continue
      const dt = t - e.t
      if (dt < 0 || dt > 0.75) continue
      const k = dt / 0.75
      const x = this.sx(e.x)
      const y = this.sy(e.y)
      if (e.type === "flash") {
        const R = this.su(60) + this.su(200) * (1 - (1 - k) ** 3)
        this.alpha((1 - k) ** 1.8 * 0.6)
        ctx.drawImage(glowSprite(RGB.flash, "core"), x - R, y - R, R * 2, R * 2)
      } else {
        const R = 4 + this.su(190) * (1 - (1 - k) ** 2)
        this.alpha((1 - k) * 0.6)
        ctx.drawImage(glowSprite(RGB.he), x - R, y - R, R * 2, R * 2)
        this.alpha((1 - k) * 0.85)
        ctx.strokeStyle = `rgb(${RGB.he})`
        ctx.lineWidth = 1.4
        ctx.beginPath()
        ctx.arc(x, y, R * 0.7, 0, Math.PI * 2)
        ctx.stroke()
      }
    }
  }

  // The bomb: a slow pulse that quickens as the timer runs down.
  private drawBomb(evs: GameEvent[], t: number) {
    const plant = evs.find((e) => e.type === "planted")
    if (!plant || plant.type !== "planted" || plant.x == null || plant.y == null || t < plant.t) return
    const end = evs.find((e) => (e.type === "defused" || e.type === "exploded") && e.t >= plant.t)
    if (end && t > end.t + 1.5) return
    const ctx = this.ctx
    const x = this.sx(plant.x)
    const y = this.sy(plant.y)
    const el = t - plant.t
    const rate = el > 30 ? 2.2 : el > 20 ? 1.3 : 0.7
    const pulse = 0.5 + 0.5 * Math.sin(el * Math.PI * 2 * rate)
    const defused = end?.type === "defused" && t >= end.t
    const rgb = defused ? RGB.CT : RGB.kill
    const U = this.U
    ctx.globalCompositeOperation = "lighter"
    const R = (26 + 12 * pulse) * U
    this.alpha(0.55 + 0.4 * pulse)
    ctx.drawImage(glowSprite(rgb), x - R, y - R, R * 2, R * 2)
    this.alpha(0.35 * (1 - pulse))
    ctx.strokeStyle = `rgb(${rgb})`
    ctx.lineWidth = 1
    ctx.beginPath()
    ctx.arc(x, y, (10 + 16 * pulse) * U, 0, Math.PI * 2)
    ctx.stroke()
    ctx.globalCompositeOperation = "source-over"
    this.alpha(1)
    ctx.fillStyle = `rgb(${rgb})`
    ctx.save()
    ctx.translate(x, y)
    ctx.rotate(Math.PI / 4)
    ctx.fillRect(-3.2 * U, -3.2 * U, 6.4 * U, 6.4 * U)
    ctx.restore()
  }

  private drawNadeCalls(fr: RadarFrame, f: number) {
    const nade = fr.round.pred?.nade
    if (!nade) return
    const ctx = this.ctx
    for (const [id, arr] of Object.entries(nade)) {
      const c = at(arr, f)
      const p = fr.round.players[id]
      if (!c || !p || c.p < 0.55 || !aliveAt(p.alive, f)) continue
      const [x0, y0] = this.pos(id, fr.round, f)
      const x1 = this.sx(c.x)
      const y1 = this.sy(c.y)
      const mx = (x0 + x1) / 2
      const my = (y0 + y1) / 2 - Math.hypot(x1 - x0, y1 - y0) * 0.28
      const rgb = c.type === "smoke" || c.type === "decoy" ? RGB.smoke : c.type === "molotov" ? RGB.fire : c.type === "flash" ? RGB.flash : RGB.he
      const strong = c.p >= 0.7 ? 1 : 0.6
      ctx.strokeStyle = `rgb(${rgb})`
      ctx.lineCap = "round"
      const N = 16
      for (let i = 0; i < N; i++) {
        const u0 = i / N
        const u1 = (i + 0.55) / N
        const q = (u: number, a: number, b: number, m: number) => (1 - u) * (1 - u) * a + 2 * (1 - u) * u * m + u * u * b
        this.alpha((0.25 + 0.55 * u0) * strong)
        ctx.lineWidth = 1.4
        ctx.beginPath()
        ctx.moveTo(q(u0, x0, x1, mx), q(u0, y0, y1, my))
        ctx.lineTo(q(u1, x0, x1, mx), q(u1, y0, y1, my))
        ctx.stroke()
      }
      ctx.globalCompositeOperation = "lighter"
      const R = 18 * this.U
      this.alpha(0.7 * strong)
      ctx.drawImage(glowSprite(rgb), x1 - R, y1 - R, R * 2, R * 2)
      ctx.globalCompositeOperation = "source-over"
      this.alpha(0.9 * strong)
      ctx.lineWidth = 1.2
      ctx.beginPath()
      ctx.arc(x1, y1, 5.5 * this.U, 0, Math.PI * 2)
      ctx.stroke()
    }
  }

  /** Likely duels: a faint crimson thread between close enemies, with the favourite's odds. */
  private drawDuels(fr: RadarFrame, f: number) {
    const r = fr.round
    const kill = r.pred?.kill
    const death = r.pred?.death
    if (!kill || !death) return
    const ctx = this.ctx
    const alive = Object.entries(r.players).filter(([, p]) => aliveAt(p.alive, f))
    const seen = new Set<string>()
    for (const [a, pa] of alive) {
      const sa = r.sides[a]
      let best: string | null = null
      let bd = 1100
      for (const [b, pb] of alive) {
        if (r.sides[b] === sa) continue
        const d = Math.hypot(sample(pa.x, f) - sample(pb.x, f), sample(pa.y, f) - sample(pb.y, f))
        if (d < bd) {
          bd = d
          best = b
        }
      }
      if (!best) continue
      const key = [a, best].sort().join("-")
      if (seen.has(key)) continue
      seen.add(key)
      const ka = sample(kill[a] ?? [0], f) + sample(death[best] ?? [0], f)
      const kb = sample(kill[best] ?? [0], f) + sample(death[a] ?? [0], f)
      if (Math.max(ka, kb) < 0.45) continue
      const pA = ka / (ka + kb)
      const fav = pA >= 0.5 ? a : best
      const pf = Math.max(pA, 1 - pA)
      const [x0, y0] = this.pos(a, r, f)
      const [x1, y1] = this.pos(best, r, f)
      this.alpha(0.3 + 0.35 * Math.min(1, Math.max(ka, kb)))
      ctx.strokeStyle = HEX.kill
      ctx.setLineDash([2, 4])
      ctx.lineWidth = 1.1
      ctx.beginPath()
      ctx.moveTo(x0, y0)
      ctx.lineTo(x1, y1)
      ctx.stroke()
      ctx.setLineDash([])
      if (pf >= 0.55) {
        const [fx, fy] = this.pos(fav, r, f)
        ctx.font = `600 ${Math.round(clamp(16 * this.U, 13, 18))}px ${SERIF}`
        ctx.textAlign = "center"
        ctx.textBaseline = "alphabetic"
        ctx.shadowColor = "rgba(4,20,26,0.9)"
        ctx.shadowBlur = 6
        this.alpha(1)
        ctx.fillStyle = r.sides[fav] === "CT" ? HEX.CT : HEX.T
        ctx.fillText(`${Math.round(pf * 100)}%`, fx, fy - 15 * this.U)
        ctx.shadowBlur = 0
      }
    }
  }

  /** Players in danger: a soft crimson halo that breathes, brighter the likelier the death. */
  private drawRisk(fr: RadarFrame, f: number) {
    const r = fr.round
    const death = r.pred?.death
    if (!death) return
    const ctx = this.ctx
    const minRisk = fr.riskLabels ? 0.3 : 0.5
    for (const [id, p] of Object.entries(r.players)) {
      if (!aliveAt(p.alive, f)) continue
      const risk = sample(death[id] ?? [0], f)
      if (risk < minRisk) continue
      const [x, y] = this.pos(id, r, f)
      const breath = 0.5 + 0.5 * Math.sin(fr.t * 3 + Number(id))
      const U = this.U
      ctx.globalCompositeOperation = "lighter"
      const R = (20 + 10 * risk + 3 * breath) * U
      this.alpha(0.35 + 0.45 * risk)
      ctx.drawImage(glowSprite(RGB.kill), x - R, y - R, R * 2, R * 2)
      ctx.globalCompositeOperation = "source-over"
      this.alpha(0.45 + 0.5 * risk)
      ctx.strokeStyle = HEX.kill
      ctx.lineWidth = 1.2
      ctx.beginPath()
      ctx.arc(x, y, (11 + 2 * breath) * U, 0, Math.PI * 2)
      ctx.stroke()
      if (fr.riskLabels) {
        const num = fr.analysis.players.findIndex((q) => String(q.id) === id) + 1
        ctx.font = `600 ${Math.round(clamp(16 * U, 13, 18))}px ${SERIF}`
        ctx.textAlign = "left"
        ctx.textBaseline = "middle"
        ctx.shadowColor = "rgba(4,20,26,0.95)"
        ctx.shadowBlur = 6
        this.alpha(1)
        ctx.fillStyle = HEX.kill
        ctx.fillText(`Player ${num}  ${Math.round(risk * 100)}%`, x + 16 * U, y - 12 * U)
        ctx.shadowBlur = 0
      }
    }
  }

  private drawLabels(fr: RadarFrame, f: number) {
    const r = fr.round
    const ctx = this.ctx
    for (const [id, p] of Object.entries(r.players)) {
      if (!aliveAt(p.alive, f)) continue
      const [x, y] = this.pos(id, r, f)
      const isSel = fr.selected === Number(id)
      const dim = this.dimFor(fr.selected, id)
      if (at(p.bomb, f)) {
        this.alpha(0.95 * dim)
        ctx.fillStyle = HEX.kill
        ctx.save()
        ctx.translate(x + 8 * this.U, y - 8 * this.U)
        ctx.rotate(Math.PI / 4)
        ctx.fillRect(-2.4, -2.4, 4.8, 4.8)
        ctx.restore()
      }
      if (fr.numbers && !isSel) {
        const num = fr.analysis.players.findIndex((q) => String(q.id) === id) + 1
        ctx.font = `600 ${this.small ? 9.5 : 10.5}px ${SANS}`
        ctx.textAlign = "left"
        ctx.textBaseline = "middle"
        ctx.shadowColor = "rgba(4,20,26,0.95)"
        ctx.shadowBlur = 4
        this.alpha(0.78 * dim)
        ctx.fillStyle = "rgb(239,233,220)"
        ctx.fillText(String(num), x + 7 * this.U, y + 8 * this.U)
        ctx.shadowBlur = 0
      }
      if (isSel) {
        const info = fr.analysis.players.find((q) => String(q.id) === id)
        const label = info?.name ?? `Player ${id}`
        ctx.font = `italic 600 ${Math.round(clamp(19 * this.U, 15, 21))}px ${SERIF}`
        ctx.textAlign = "center"
        ctx.textBaseline = "top"
        ctx.shadowColor = r.sides[id] === "CT" ? "rgba(127,227,255,0.75)" : "rgba(255,179,92,0.75)"
        ctx.shadowBlur = 12
        this.alpha(1)
        ctx.fillStyle = "#fbf6ea"
        ctx.fillText(label, x, y + 16 * this.U)
        ctx.shadowBlur = 0
      }
    }
  }

  /** Nearest living player to a canvas point, for click selection. */
  pick(fr: RadarFrame, px: number, py: number): number | null {
    const r = fr.round
    const f = clamp((fr.t - r.frames.time[0]) * HZ, 0, r.frames.time.length - 1)
    let best: number | null = null
    let bestD = 22
    for (const [id, p] of Object.entries(r.players)) {
      if (!aliveAt(p.alive, f)) continue
      const [x, y] = this.pos(id, r, f)
      const d = Math.hypot(x - px, y - py)
      if (d < bestD) {
        bestD = d
        best = Number(id)
      }
    }
    return best
  }
}
