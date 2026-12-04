import { useEffect, useRef } from "react"
import type { Analysis, MapMeta, Round, Side } from "@/lib/analysis"
import { at, placeLabel, sample } from "@/lib/analysis"
import { prefersReducedMotion } from "@/lib/atmosphere"
import type { MapData } from "@/lib/data"
import { linePaths, loadLines } from "@/lib/lines"
import { fontsReady } from "@/components/radar/lineArt"
import { type Box, RadarRenderer } from "@/components/radar/renderer"

/*
 * The home page's replay: one fixed canvas. In the hero the map sits in [data-scene-hero]; scrolling
 * glides it into the sticky [data-scene-story] box, where each story step jumps the round to a moment
 * that shows that prediction. It fades out as [data-scene-end] comes up.
 */

export type StoryStep = "replay" | "ghost" | "win" | "site" | "death" | "nade"

export interface Readout {
  t: number
  win: number | null
  site: { site: "A" | "B"; p: number } | null
  risks: { id: number; side: Side; p: number }[]
  nades: { id: number; side: Side; type: string; p: number; place: string | null }[]
  alive: { CT: number; T: number }
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))
const ease = (e: number) => e * e * (3 - 2 * e)

/** A stretch of the hero round that shows off each step, as [start, end] in round seconds. */
function showcase(round: Round, step: StoryStep): [number, number] {
  const T = round.frames.time
  const end = T[T.length - 1]
  const pred = round.pred
  const w = (a: number, b: number): [number, number] => [Math.max(0, a), Math.min(end, b)]
  const kills = round.events.filter((e) => e.type === "kill")
  const plant = round.events.find((e) => e.type === "planted")
  if (step === "win" && pred?.win_ct && kills.length) {
    let best = kills[0].t
    let bd = -1
    for (const k of kills) {
      const i = clamp(Math.round((k.t - T[0]) * 4), 0, T.length - 1)
      const d = Math.abs(pred.win_ct[Math.min(T.length - 1, i + 4)] - pred.win_ct[Math.max(0, i - 1)])
      if (d > bd) {
        bd = d
        best = k.t
      }
    }
    return w(best - 7, best + 5)
  }
  if (step === "site" && pred?.site) {
    for (let i = 0; i < T.length; i++) {
      if (T[i] < 0 || (plant && T[i] >= plant.t)) continue
      if (Math.max(pred.site.A[i], pred.site.B[i]) >= 0.7) return w(T[i] - 8, T[i] + 8)
    }
  }
  if (step === "death" && kills.length) return w(kills[0].t - 7, kills[0].t + 2.5)
  if (step === "ghost") return w(3, 17)
  if (step === "nade" && pred?.nade) {
    let bt = -1
    let bp = 0
    for (const arr of Object.values(pred.nade)) {
      arr.forEach((c, i) => {
        if (c && c.p > bp && T[i] > 2 && (!plant || T[i] < plant.t)) {
          bp = c.p
          bt = T[i]
        }
      })
    }
    if (bt >= 0) return w(bt - 3, bt + 5)
  }
  return w(1, Math.min(end, 46))
}

function readout(round: Round, rt: number, f: number, meta: MapMeta): Readout {
  const pred = round.pred
  const alive = { CT: 0, T: 0 }
  const risks: Readout["risks"] = []
  const nades: Readout["nades"] = []
  for (const [id, s] of Object.entries(round.players)) {
    if (!at(s.alive, f)) continue
    const side = round.sides[id]
    alive[side]++
    if (pred?.death) risks.push({ id: Number(id), side, p: sample(pred.death[id] ?? [0], f) })
    const nc = pred?.nade?.[id] ? at(pred.nade[id], f) : null
    if (nc && nc.p >= 0.35) {
      let best: string | null = null
      let bd = Infinity
      for (const pl of meta.places) {
        const d = Math.hypot(pl.x - nc.x, pl.y - nc.y)
        if (d < bd) {
          bd = d
          best = pl.name
        }
      }
      nades.push({ id: Number(id), side, type: nc.type, p: nc.p, place: best ? placeLabel(best) : null })
    }
  }
  risks.sort((x, y) => y.p - x.p)
  nades.sort((x, y) => y.p - x.p)
  let site: Readout["site"] = null
  if (pred?.site && rt >= 0) {
    const pa = sample(pred.site.A, f)
    const pb = sample(pred.site.B, f)
    site = pa >= pb ? { site: "A", p: pa } : { site: "B", p: pb }
    const pl = round.events.find((e) => e.type === "planted" && e.t <= rt)
    if (pl && pl.type === "planted" && pl.site) site = { site: pl.site, p: 1 }
  }
  return { t: rt, win: pred?.win_ct ? sample(pred.win_ct, f) : null, site, risks: risks.slice(0, 4), nades: nades.slice(0, 3), alive }
}

export function HeroScene({ hero, stepRef, onReadout }: {
  hero: { analysis: Analysis; map: MapData } | null
  stepRef: React.MutableRefObject<StoryStep>
  onReadout?: (r: Readout) => void
}) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const readRef = useRef(onReadout)
  readRef.current = onReadout

  useEffect(() => {
    const c = canvas.current
    if (!c || !hero) return
    const round = hero.analysis.rounds[0]
    if (!round) return
    const meta = hero.map.meta
    const r = new RadarRenderer(c, meta, null, { callouts: 7, calloutAlpha: 0.42 })
    const reduced = prefersReducedMotion()
    let live = true
    let ready = false
    let born = 0
    Promise.all([loadLines(meta.map), fontsReady()])
      .then(([l]) => {
        if (!live) return
        r.setLines(linePaths(l))
        ready = true
        born = performance.now()
      })
      .catch(() => null)

    let W = 0
    let H = 0
    const resize = () => {
      W = window.innerWidth
      H = window.innerHeight
      r.resize(W, H, Math.min(2, window.devicePixelRatio || 1))
      lastKey = ""
    }
    const el = (sel: string) => document.querySelector<HTMLElement>(sel)
    const rect = (e: HTMLElement | null): Box | null => {
      if (!e) return null
      const b = e.getBoundingClientRect()
      return { x: b.left, y: b.top, w: b.width, h: b.height }
    }

    let raf = 0
    let last = performance.now()
    let replayT = 0
    let curStep: StoryStep | null = null
    let win: [number, number] = [0, 0]
    let lastRead = 0
    let lastKey = ""
    const T = round.frames.time
    const tEnd = T[T.length - 1]

    const frame = (now: number) => {
      raf = requestAnimationFrame(frame)
      if (document.hidden) {
        last = now
        return
      }
      const dt = Math.min(0.1, (now - last) / 1000)
      last = now
      if (!ready || !W) return
      const heroEl = el("[data-scene-hero]")
      const hb = rect(heroEl)
      const sb = rect(el("[data-scene-story]"))
      const endEl = el("[data-scene-end]")
      if (!hb) return
      const sec = heroEl!.closest("section")
      const sr = sec?.getBoundingClientRect()
      const p = sr ? clamp(-sr.top / (sr.height * 0.62), 0, 1) : 0
      const e = ease(p)
      const box: Box = sb ? { x: hb.x + (sb.x - hb.x) * e, y: hb.y + (sb.y - hb.y) * e, w: hb.w + (sb.w - hb.w) * e, h: hb.h + (sb.h - hb.h) * e } : hb
      const endTop = endEl ? endEl.getBoundingClientRect().top : Infinity
      const fadeIn = reduced ? 1 : clamp((now - born) / 1400, 0, 1)
      const alpha = clamp((endTop - H * 0.3) / (H * 0.45), 0, 1) * ease(fadeIn)

      const step: StoryStep = p < 0.5 ? "replay" : stepRef.current
      if (step !== curStep) {
        curStep = step
        win = showcase(round, step)
        replayT = reduced ? (win[0] + win[1]) / 2 : win[0]
      }
      if (!reduced && alpha > 0.02) {
        replayT += dt * (step === "replay" ? 1.15 : 1)
        if (replayT > win[1] + 1.2 || replayT < win[0] - 0.01) replayT = win[0]
      }
      const rt = Math.min(replayT, tEnd)
      const key = `${box.x.toFixed(1)}|${box.y.toFixed(1)}|${box.w.toFixed(1)}|${box.h.toFixed(1)}|${rt.toFixed(3)}|${step}|${alpha.toFixed(3)}`
      r.setView(box, W < 700 ? 6 : 14)
      if (key !== lastKey || r.stale()) {
        lastKey = key
        r.draw({
          analysis: hero.analysis,
          round,
          t: rt,
          selected: null,
          layers: { ghost: true, site: step === "site", nade: step === "nade", risk: false },
          focusGhosts: step === "ghost",
          riskLabels: step === "death",
          alpha,
          backlight: true,
        })
      }
      if (readRef.current && now - lastRead > 160) {
        lastRead = now
        const f = clamp((rt - T[0]) * 4, 0, T.length - 1)
        readRef.current(readout(round, rt, f, meta))
      }
    }

    let resizeTimer = 0
    const onResize = () => {
      window.clearTimeout(resizeTimer)
      resizeTimer = window.setTimeout(resize, 100)
    }
    resize()
    raf = requestAnimationFrame(frame)
    window.addEventListener("resize", onResize)
    return () => {
      live = false
      cancelAnimationFrame(raf)
      window.removeEventListener("resize", onResize)
      window.clearTimeout(resizeTimer)
    }
  }, [hero, stepRef])

  return <canvas ref={canvas} aria-hidden className="pointer-events-none fixed inset-0 z-0 h-full w-full" />
}
