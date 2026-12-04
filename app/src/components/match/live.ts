// What the models say at one moment of a round, shared by the panel and the overlays.
import type { Analysis, Call, GameEvent, MapMeta, Round, Side } from "@/lib/analysis"
import { at, placeLabel, sample } from "@/lib/analysis"
import { frameAt } from "./helpers"

type Kill = Extract<GameEvent, { type: "kill" }>

export interface Duel {
  a: number
  b: number
  fav: number
  p: number
  dist: number
}

/** Each living player's closest enemy within range, with who the models favour. */
export function duelsAt(r: Round, t: number): Duel[] {
  const kill = r.pred?.kill
  const death = r.pred?.death
  if (!kill || !death) return []
  const f = frameAt(r, t)
  const alive = Object.entries(r.players).filter(([, p]) => at(p.alive, f))
  const seen = new Set<string>()
  const out: Duel[] = []
  for (const [a, pa] of alive) {
    let best: string | null = null
    let bd = 1100
    for (const [b, pb] of alive) {
      if (r.sides[b] === r.sides[a]) continue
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
    out.push({ a: Number(a), b: Number(best), fav: pA >= 0.5 ? Number(a) : Number(best), p: Math.max(pA, 1 - pA), dist: bd })
  }
  return out.sort((x, y) => y.p - x.p)
}

export interface NadeCall {
  player: number
  side: Side
  type: string
  p: number
  place: string | null
}

export function nadesAt(r: Round, t: number, meta: MapMeta): NadeCall[] {
  const nade = r.pred?.nade
  if (!nade) return []
  const f = frameAt(r, t)
  const out: NadeCall[] = []
  for (const [id, arr] of Object.entries(nade)) {
    const c = at(arr, f)
    const p = r.players[id]
    if (!c || !p || c.p < 0.4 || !at(p.alive, f)) continue
    let best: string | null = null
    let bd = Infinity
    for (const pl of meta.places) {
      const d = Math.hypot(pl.x - c.x, pl.y - c.y)
      if (d < bd) {
        bd = d
        best = pl.name
      }
    }
    out.push({ player: Number(id), side: r.sides[id], type: c.type, p: c.p, place: best ? placeLabel(best) : null })
  }
  return out.sort((x, y) => y.p - x.p)
}

export function risksAt(r: Round, t: number): { id: number; side: Side; p: number; alive: boolean }[] {
  const death = r.pred?.death
  const f = frameAt(r, t)
  return Object.entries(r.players)
    .map(([id, p]) => ({ id: Number(id), side: r.sides[id], alive: !!at(p.alive, f), p: death?.[id] ? sample(death[id], f) : 0 }))
    .sort((x, y) => Number(y.alive) - Number(x.alive) || y.p - x.p)
}

export function aliveAt(r: Round, t: number): Record<Side, number> {
  const f = frameAt(r, t)
  const out = { CT: 0, T: 0 }
  for (const [id, p] of Object.entries(r.players)) if (at(p.alive, f)) out[r.sides[id]]++
  return out
}

export function roundEnd(r: Round) {
  return r.frames.time[r.frames.time.length - 1]
}

/** When the outcome of a call is known, in round seconds. */
export function resolvesAt(c: Call, r: Round): number {
  const kills = r.events.filter((e): e is Kill => e.type === "kill")
  const end = roundEnd(r)
  if (c.kind === "win") return end
  if (c.kind === "site") {
    const plant = r.events.find((e) => e.type === "planted")
    return plant ? Math.max(c.t, plant.t) : end
  }
  if (c.kind === "death") {
    const k = kills.find((e) => e.victim === c.player && e.t >= c.t && e.t <= c.t + 5.5)
    return k ? k.t : Math.min(end, c.t + 5)
  }
  if (c.kind === "duel") {
    const k = kills.find((e) => e.t >= c.t && e.t <= c.t + 5.5 && (e.attacker === c.player || e.victim === c.player))
    return k ? k.t : Math.min(end, c.t + 5)
  }
  const thrown = r.events.find(
    (e) => (e.type === "smoke" || e.type === "flash" || e.type === "he" || e.type === "molotov") && e.player === c.player && e.t >= c.t && e.t <= c.t + 3.5,
  )
  return thrown ? thrown.t : Math.min(end, c.t + 3)
}

export const CALL_KIND: Record<Call["kind"], string> = {
  win: "Round winner",
  site: "Bomb site",
  death: "Next death",
  nade: "Grenade",
  duel: "Duel",
}

export function playerNumber(a: Analysis, id: number) {
  return a.players.findIndex((p) => p.id === id) + 1
}
