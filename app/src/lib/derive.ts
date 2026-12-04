// Fills match-level and round-level fields that older analysis files do not carry yet
// (calls, economy, impact, clutches, scorecard, final score, extra player stats).
// Every rule mirrors the definitions documented in analysis.ts. Fields already present win.
import type { Analysis, BuyType, Call, Clutch, GameEvent, MapMeta, PlayerStat, Round, Scorecard, Side, TeamEconomy } from "./analysis"
import { placeLabel } from "./analysis"
import { item } from "./items"

const HZ = 4
const UNITS_PER_M = 39.37 // 1 game unit is about an inch
const DUEL_RANGE = 1100

type Kill = Extract<GameEvent, { type: "kill" }>

function frameOf(r: Round, t: number) {
  const t0 = r.frames.time[0]
  const step = r.frames.time[1] - t0 || 1 / HZ
  return Math.max(0, Math.min(r.frames.time.length - 1, Math.round((t - t0) / step)))
}

/** First frame at or after freeze end. */
function startFrame(r: Round) {
  const i = r.frames.time.findIndex((x) => x >= 0)
  return i < 0 ? 0 : i
}

function teamOfSide(a: Analysis, r: Round, side: Side): "team1" | "team2" {
  const id = Object.entries(r.sides).find(([, s]) => s === side)?.[0]
  return a.players.find((p) => String(p.id) === id)?.team ?? (side === "CT" ? "team1" : "team2")
}

function economy(r: Round): Record<Side, TeamEconomy> {
  const f = startFrame(r)
  const out = {} as Record<Side, TeamEconomy>
  for (const side of ["CT", "T"] as Side[]) {
    let money = 0
    let equipment = 0
    let n = 0
    for (const [id, p] of Object.entries(r.players)) {
      if (r.sides[id] !== side) continue
      n++
      money += p.money[f] ?? 0
      equipment += item(p.primary[f] ?? 0).price
      const w = item(p.weapon[f] ?? 0)
      if (w.kind === "pistol" && w.price > 200) equipment += w.price
      if ((p.armor[f] ?? 0) > 0) equipment += p.helmet[f] ? 1000 : 650
      equipment += (p.util.smoke[f] ?? 0) * 300 + (p.util.flash[f] ?? 0) * 200 + (p.util.molotov[f] ?? 0) * 450 + (p.util.he[f] ?? 0) * 300
      if (p.kit[f]) equipment += 400
    }
    const per = equipment / Math.max(1, n)
    const pistolRound = r.number === 1 || r.number === 13
    const buy: BuyType = pistolRound ? "pistol" : per >= 3800 ? "full" : per >= 2000 ? "force" : "eco"
    out[side] = { money, equipment, buy }
  }
  return out
}

function aliveCount(r: Round, side: Side, f: number) {
  let n = 0
  for (const [id, p] of Object.entries(r.players)) if (r.sides[id] === side && p.alive[f]) n++
  return n
}

function clutchOf(r: Round): Clutch | null {
  const win = r.pred?.win_ct
  for (let f = startFrame(r); f < r.frames.time.length; f++) {
    for (const side of ["CT", "T"] as Side[]) {
      const other: Side = side === "CT" ? "T" : "CT"
      const mine = aliveCount(r, side, f)
      const theirs = aliveCount(r, other, f)
      if (mine === 1 && theirs >= 1) {
        const player = Number(Object.entries(r.players).find(([id, p]) => r.sides[id] === side && p.alive[f])?.[0])
        const pct = win ? (side === "CT" ? win[f] : 1 - win[f]) : 0.5
        return { player, vs: theirs, t: r.frames.time[f], p_start: pct, won: r.winner === side }
      }
    }
  }
  return null
}

/** Win % points each player added this round, as the model pipeline computes it. */
function impactOf(r: Round): Record<string, number> {
  const win = r.pred?.win_ct
  const out: Record<string, number> = {}
  if (!win) return out
  const times = r.frames.time
  const add = (pid: number | null | undefined, v: number) => {
    if (pid == null) return
    out[String(pid)] = (out[String(pid)] ?? 0) + v
  }
  const at = (t: number): [number, number] => {
    let i = times.findIndex((x) => x >= t)
    if (i < 0) i = times.length
    return [win[Math.max(0, i - 1)], win[Math.min(win.length - 1, i + 4)]]
  }
  for (const e of r.events) {
    if (e.type !== "kill" && e.type !== "planted" && e.type !== "defused") continue
    const [before, after] = at(e.t)
    const dCt = after - before
    if (e.type === "kill") {
      const sv = r.sides[String(e.victim)]
      if (!sv) continue
      const dv = sv === "CT" ? dCt : -dCt
      if (e.attacker != null && e.attacker !== e.victim && r.sides[String(e.attacker)] !== sv) add(e.attacker, -dv)
      add(e.victim, dv * 0.5)
    } else {
      add(e.player, e.type === "planted" ? -dCt : dCt)
    }
  }
  for (const k of Object.keys(out)) out[k] = Math.round(out[k] * 1000) / 10
  return out
}

function nearestPlace(meta: MapMeta | undefined, x: number, y: number): string | null {
  if (!meta) return null
  let best: string | null = null
  let bd = Infinity
  for (const p of meta.places) {
    const d = Math.hypot(p.x - x, p.y - y)
    if (d < bd) {
      bd = d
      best = p.name
    }
  }
  return best ? placeLabel(best) : null
}

const NADE_WORD: Record<string, string> = { smoke: "smoke", flash: "flash", he: "HE", molotov: "molotov", decoy: "decoy" }

/** The model's calls this round, checked against what happened. */
function callsOf(a: Analysis, r: Round, meta?: MapMeta): Call[] {
  const pred = r.pred
  if (!pred) return []
  const name = (id: number | null | undefined) => a.players.find((p) => p.id === id)?.name ?? "Someone"
  const T = r.frames.time
  const calls: Call[] = []
  const s0 = startFrame(r)
  const plant = r.events.find((e): e is Extract<GameEvent, { type: "planted" | "defused" | "exploded" }> => e.type === "planted")
  const kills = r.events.filter((e): e is Kill => e.type === "kill")

  // Round winner at 30 s.
  if (pred.win_ct) {
    const f = frameOf(r, 30)
    if (T[f] >= 29 && T[T.length - 1] >= 30) {
      const p = pred.win_ct[f]
      const side: Side = p >= 0.5 ? "CT" : "T"
      calls.push({ t: 30, kind: "win", text: `${side} win the round`, p: side === "CT" ? p : 1 - p, hit: r.winner === side })
    }
  }

  // Bomb site: first moment the call reaches 70% before a plant.
  if (pred.site) {
    for (let f = s0; f < T.length; f++) {
      if (plant && T[f] >= plant.t) break
      const pa = pred.site.A[f]
      const pb = pred.site.B[f]
      const p = Math.max(pa, pb)
      if (p >= 0.7) {
        const site = pa >= pb ? "A" : "B"
        calls.push({ t: T[f], kind: "site", text: `Bomb goes to ${site}`, p, hit: plant?.site ? plant.site === site : null })
        break
      }
    }
  }

  // Next death: a player's 5 s death risk first crossing 50%.
  if (pred.death) {
    for (const [id, arr] of Object.entries(pred.death)) {
      const p = r.players[id]
      if (!p) continue
      for (let f = s0; f < T.length; f++) {
        if (!p.alive[f]) break
        if (arr[f] >= 0.5) {
          const died = kills.some((k) => String(k.victim) === id && k.t >= T[f] && k.t <= T[f] + 5)
          const ends = T[T.length - 1] < T[f] + 5
          calls.push({ t: T[f], kind: "death", text: `${name(Number(id))} dies in the next 5 s`, p: arr[f], hit: died ? true : ends ? null : false, player: Number(id) })
          break
        }
      }
    }
  }

  // Grenades: a call at 50% or more, checked against where that player's grenades landed.
  if (pred.nade) {
    for (const [id, arr] of Object.entries(pred.nade)) {
      let prevOn = false
      let prevType = ""
      let lastAt = -99
      for (let f = s0; f < T.length; f++) {
        const c = arr[f]
        const on = !!c && c.p >= 0.5
        if (on && c && (!prevOn || c.type !== prevType) && T[f] - lastAt > 4) {
          const landed = r.events.some(
            (e) =>
              (e.type === "smoke" || e.type === "flash" || e.type === "he" || e.type === "molotov") &&
              String(e.player) === id &&
              e.type === c.type &&
              e.t >= T[f] &&
              e.t <= T[f] + 3 &&
              Math.hypot(e.x - c.x, e.y - c.y) <= 8 * UNITS_PER_M,
          )
          const place = nearestPlace(meta, c.x, c.y)
          calls.push({
            t: T[f],
            kind: "nade",
            text: `${name(Number(id))} throws a ${NADE_WORD[c.type] ?? c.type}${place ? ` at ${place}` : ""}`,
            p: c.p,
            hit: landed ? true : T[T.length - 1] < T[f] + 3 ? null : false,
            player: Number(id),
          })
          lastAt = T[f]
        }
        prevOn = on
        prevType = c?.type ?? ""
      }
    }
  }

  // Duels: closest enemies within range with a 65% favourite.
  if (pred.kill && pred.death) {
    const seen = new Set<string>()
    for (let f = s0; f < T.length; f += 2) {
      const alive = Object.entries(r.players).filter(([, p]) => p.alive[f])
      for (const [ida, pa] of alive) {
        let best: string | null = null
        let bd = DUEL_RANGE
        for (const [idb, pb] of alive) {
          if (r.sides[idb] === r.sides[ida]) continue
          const d = Math.hypot(pa.x[f] - pb.x[f], pa.y[f] - pb.y[f])
          if (d < bd) {
            bd = d
            best = idb
          }
        }
        if (!best) continue
        const key = [ida, best].sort().join("-")
        if (seen.has(key)) continue
        const ka = (pred.kill[ida]?.[f] ?? 0) + (pred.death[best]?.[f] ?? 0)
        const kb = (pred.kill[best]?.[f] ?? 0) + (pred.death[ida]?.[f] ?? 0)
        if (Math.max(ka, kb) < 0.45) continue
        const pA = ka / (ka + kb)
        const fav = pA >= 0.5 ? ida : best
        const dog = fav === ida ? best : ida
        const pf = Math.max(pA, 1 - pA)
        if (pf < 0.65) continue
        seen.add(key)
        const k = kills.find(
          (e) =>
            e.t >= T[f] &&
            e.t <= T[f] + 5 &&
            ((String(e.attacker) === fav && String(e.victim) === dog) || (String(e.attacker) === dog && String(e.victim) === fav)),
        )
        calls.push({
          t: T[f],
          kind: "duel",
          text: `${name(Number(fav))} wins the duel with ${name(Number(dog))}`,
          p: pf,
          hit: k ? String(k.attacker) === fav : null,
          player: Number(fav),
        })
      }
    }
  }
  return calls.sort((x, y) => x.t - y.t)
}

function scorecardOf(rounds: Round[]): Scorecard {
  const sc: Scorecard = { calls: 0, hits: 0, by_kind: {} }
  for (const r of rounds) {
    for (const c of r.calls ?? []) {
      if (c.hit == null) continue
      sc.calls++
      if (c.hit) sc.hits++
      const k = (sc.by_kind[c.kind] ??= { calls: 0, hits: 0 })
      k.calls++
      if (c.hit) k.hits++
    }
  }
  return sc
}

function extraStats(a: Analysis): PlayerStat[] {
  const extra = new Map<number, { ok: number; od: number; mk: number; cw: number; c: number }>()
  for (const p of a.players) extra.set(p.id, { ok: 0, od: 0, mk: 0, cw: 0, c: 0 })
  for (const r of a.rounds) {
    const kills = r.events.filter((e): e is Kill => e.type === "kill")
    const first = kills.find((k) => k.attacker != null && r.sides[String(k.attacker)] !== r.sides[String(k.victim)])
    if (first) {
      const ea = extra.get(first.attacker!)
      if (ea) ea.ok++
      const ev = extra.get(first.victim)
      if (ev) ev.od++
    }
    const byA = new Map<number, number>()
    for (const k of kills) if (k.attacker != null && r.sides[String(k.attacker)] !== r.sides[String(k.victim)]) byA.set(k.attacker, (byA.get(k.attacker) ?? 0) + 1)
    for (const [id, n] of byA) if (n >= 3) extra.get(id)!.mk++
    const c = r.clutch
    if (c) {
      const e = extra.get(c.player)
      if (e) {
        e.c++
        if (c.won) e.cw++
      }
    }
  }
  return a.stats.map((s) => {
    const e = extra.get(s.id)
    if (!e) return s
    return {
      ...s,
      opening_kills: s.opening_kills ?? e.ok,
      opening_deaths: s.opening_deaths ?? e.od,
      multi_kills: s.multi_kills ?? e.mk,
      clutches: s.clutches ?? e.c,
      clutches_won: s.clutches_won ?? e.cw,
    }
  })
}

/** Returns a copy of the analysis with every optional field filled where the raw data allows it. */
export function enrich(a: Analysis, meta?: MapMeta): Analysis {
  const rounds = a.rounds.map((r) => {
    const out: Round = { ...r }
    if (out.economy == null) out.economy = economy(r)
    if (out.pre_win_ct == null && r.pred?.win_ct) out.pre_win_ct = r.pred.win_ct[startFrame(r)]
    if (out.impact == null && r.pred?.win_ct) out.impact = impactOf(r)
    if (out.mvp === undefined && out.impact) {
      const best = Object.entries(out.impact).sort((x, y) => y[1] - x[1])[0]
      out.mvp = best && best[1] > 0 ? Number(best[0]) : null
    }
    if (out.clutch === undefined) out.clutch = clutchOf(r)
    if (out.calls == null) out.calls = callsOf(a, r, meta)
    return out
  })
  const enriched: Analysis = { ...a, rounds }
  if (!enriched.scorecard) enriched.scorecard = scorecardOf(rounds)
  if (!enriched.final && rounds.length) {
    const s = scoresAfter(enriched)
    enriched.final = s[s.length - 1]
  }
  enriched.stats = extraStats(enriched)
  return enriched
}

/** Which team won a round. */
export function roundWinnerTeam(a: Analysis, r: Round): "team1" | "team2" {
  return teamOfSide(a, r, r.winner)
}

/** Win chance of the side that won, at freeze end. Below 0.35 counts as an upset. */
export function winnerPreOdds(r: Round): number | null {
  if (r.pre_win_ct == null) return null
  return r.winner === "CT" ? r.pre_win_ct : 1 - r.pre_win_ct
}

export const UPSET = 0.35

export type TeamScore = { team1: number; team2: number }

/** Team score before a round starts (`round.score` is taken at freeze end, by side). */
export function scoreBefore(a: Analysis, i: number): TeamScore {
  const r = a.rounds[i]
  return teamOfSide(a, r, "CT") === "team1" ? { team1: r.score.ct, team2: r.score.t } : { team1: r.score.t, team2: r.score.ct }
}

/** Team score after each round. */
export function scoresAfter(a: Analysis): TeamScore[] {
  return a.rounds.map((r, i) => {
    if (i + 1 < a.rounds.length) return scoreBefore(a, i + 1)
    const s = scoreBefore(a, i)
    const w = teamOfSide(a, r, r.winner)
    return { ...s, [w]: s[w] + 1 }
  })
}
