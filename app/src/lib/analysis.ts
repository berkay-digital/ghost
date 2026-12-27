// The analysis format produced for every match (pro sample or uploaded demo).
// Mirrors ghost/tactical/replay.py; prediction fields are filled by the models.

export type Side = "CT" | "T"
export type Utility = "flash" | "he" | "smoke" | "molotov" | "decoy"

export interface PlayerSeries {
  x: number[]; y: number[]; z: number[]; yaw: number[]
  hp: number[]; armor: number[]; helmet: number[]; alive: number[]
  weapon: number[]; primary: number[]; money: number[]
  bomb: number[]; kit: number[]; flash: number[]; place: number[]
  util: Record<Utility, number[]>
}

export type GameEvent =
  | { t: number; type: "kill"; victim: number; attacker: number | null; assister: number | null; weapon: number | null
      headshot: boolean; through_smoke: boolean; x: number; y: number; ax: number | null; ay: number | null }
  | { t: number; type: "hurt"; victim: number; attacker: number; dmg: number }
  | { t: number; type: "smoke" | "molotov" | "flash" | "he"; player: number | null; x: number; y: number; z: number; duration: number }
  | { t: number; type: "throw"; player: number | null; item: number | null }
  | { t: number; type: "planted" | "defused" | "exploded"; player: number | null; site: "A" | "B" | null; x: number | null; y: number | null }

/** Per-frame model outputs for a round (same length as frames.time). */
export interface RoundPred {
  win_ct?: number[]
  site?: { A: number[]; B: number[] }
  death?: Record<string, number[]>
  kill?: Record<string, number[]>
  /** Expected offset 1, 2 and 3 s ahead: [dx1, dy1, dx2, dy2, dx3, dy3], null while dead. */
  ghost?: Record<string, (number[] | null)[]>
  nade?: Record<string, ({ type: Utility; p: number; x: number; y: number } | null)[]>
}

/**
 * A prediction the model made during the round, checked against what happened.
 * site: first moment the site call reached 70% (hit = bomb planted there).
 * death: a player's 5 s death risk first crossed 50% (hit = died within 5 s).
 * nade: a grenade call at 50% or more (hit = that grenade landed within 3 s, within 8 m).
 * win: the round winner called at 30 s into the round (hit = that side won).
 * duel: a duel favourite at 65% or more when two enemies were close (hit = the favourite got the kill).
 */
export interface Call {
  t: number
  kind: "site" | "death" | "nade" | "win" | "duel"
  text: string
  p: number
  hit: boolean | null
  player?: number
}

export type BuyType = "pistol" | "eco" | "force" | "full"

export interface TeamEconomy { money: number; equipment: number; buy: BuyType }

export interface Clutch { player: number; vs: number; t: number; p_start: number; won: boolean }

export interface Round {
  idx: number
  number: number
  freeze_end_tick: number
  end_tick: number
  winner: Side
  reason: string
  score: { ct: number; t: number }
  sides: Record<string, Side>
  frames: { tick: number[]; time: number[] }
  players: Record<string, PlayerSeries>
  events: GameEvent[]
  pred?: RoundPred
  /** Model calls this round with outcomes. */
  calls?: Call[]
  /** Team money and equipment value at freeze end, with the buy type. */
  economy?: Record<Side, TeamEconomy>
  /** CT win chance at freeze end (before anything happens). */
  pre_win_ct?: number
  /** Win % points each player added this round (kills, plants, defuses; deaths at half weight). */
  impact?: Record<string, number>
  /** Player with the most impact this round. */
  mvp?: number | null
  /** A 1vX that happened this round. */
  clutch?: Clutch | null
}

export interface Scorecard {
  calls: number
  hits: number
  by_kind: Partial<Record<Call["kind"], { calls: number; hits: number }>>
}

/** One entry in /samples/index.json. */
export interface SampleInfo {
  id: string
  map: string
  rounds: number
  score: { team1: number; team2: number }
  mvp: string
  top_swing: { round: number; label: string; delta: number } | null
  scorecard: Scorecard
  upsets: number
}

export interface PlayerInfo { id: number; name: string; team: "team1" | "team2" }

export interface PlayerStat {
  id: number; kills: number; deaths: number; assists: number; damage: number
  adr: number; kast: number; headshots: number
  impact?: number; rating?: number
  opening_kills?: number; opening_deaths?: number
  multi_kills?: number // rounds with 3+ kills
  clutches_won?: number; clutches?: number
}

export interface TurningPoint {
  round: number; t: number; delta: number; label: string
  side: Side | null; before: number; after: number
}

export interface Analysis {
  version: number
  map: string
  tickrate: number
  hz: number
  places: string[]
  teams: Record<"team1" | "team2", { name: string; start_side: Side }>
  players: PlayerInfo[]
  rounds: Round[]
  stats: PlayerStat[]
  turning?: TurningPoint[]
  mvp?: number
  /** How many of the model's calls in this match came true. */
  scorecard?: Scorecard
  /** Final score by team. */
  final?: { team1: number; team2: number }
}

export interface MapMeta {
  map: string
  bounds: [number, number, number, number]
  scale: number
  width: number
  height: number
  z_range: [number, number]
  places: { name: string; x: number; y: number; z: number; n: number }[]
  /** Maps with stacked floors: the lower floor is drawn as a panel below the upper one. */
  levels?: { split_z: number; offset: [number, number]; lower_top_y: number }
}

export const ROUND_TIME = 115 // seconds from freeze end
export const BOMB_TIME = 40

/** Fractional frame index for a time (seconds since freeze end). */
export function frameIndex(r: Round, t: number): number {
  const t0 = r.frames.time[0]
  const hz = 1 / (r.frames.time[1] - t0 || 0.25)
  return Math.max(0, Math.min(r.frames.time.length - 1, (t - t0) * hz))
}

export function lerp(a: number, b: number, u: number) {
  return a + (b - a) * u
}

/** Shortest-arc interpolation of an angle in degrees. */
export function lerpAngle(a: number, b: number, u: number) {
  const d = ((b - a + 540) % 360) - 180
  return a + d * u
}

export function sample(arr: number[], f: number): number {
  const i = Math.floor(f)
  const j = Math.min(arr.length - 1, i + 1)
  return lerp(arr[i], arr[j], f - i)
}

export function at<T>(arr: T[], f: number): T {
  return arr[Math.min(arr.length - 1, Math.max(0, Math.round(f)))]
}

/** The clock shown on the scorebug: round time left, or the bomb timer after a plant. */
export function clock(r: Round, t: number): { text: string; bomb: boolean; frozen: boolean } {
  if (t < 0) return { text: `0:${String(Math.ceil(-t)).padStart(2, "0")}`, bomb: false, frozen: true }
  const plant = r.events.find((e) => e.type === "planted")
  if (plant && t >= plant.t) {
    const left = Math.max(0, BOMB_TIME - (t - plant.t))
    return { text: `${Math.floor(left / 60)}:${String(Math.floor(left % 60)).padStart(2, "0")}`, bomb: true, frozen: false }
  }
  const left = Math.max(0, ROUND_TIME - t)
  return { text: `${Math.floor(left / 60)}:${String(Math.floor(left % 60)).padStart(2, "0")}`, bomb: false, frozen: false }
}

const PLACE_FIX: Record<string, string> = {
  TopofMid: "Top Mid", TRamp: "T Ramp", CTSpawn: "CT Spawn", TSpawn: "T Spawn", BombsiteA: "A Site", BombsiteB: "B Site",
  SnipersNest: "Sniper's Nest", Bombsite: "Site",
}

/** "PalaceAlley" -> "Palace Alley", "BombsiteA" -> "A Site" */
export function placeLabel(s: string): string {
  return PLACE_FIX[s] ?? s.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/([A-Za-z])(\d)/g, "$1 $2").replace(/\bof\b/gi, "of")
}

export function mapLabel(m: string): string {
  const n = m.replace(/^de_/, "")
  return n === "dust2" ? "Dust II" : n.charAt(0).toUpperCase() + n.slice(1)
}

/** Address of a public data file, with the fingerprint of the data this build belongs to. */
export const dataUrl = (path: string) => `${path}?v=${import.meta.env.DATA_VERSION}`

export async function loadAnalysis(url: string): Promise<Analysis> {
  const res = await fetch(url)
  if (!res.ok) throw new Error(`Could not load the match (${res.status})`)
  return res.json()
}

export async function loadMap(map: string): Promise<{ meta: MapMeta }> {
  const res = await fetch(dataUrl(`/maps/${encodeURIComponent(map)}.json`))
  if (!res.ok) throw new Error(`Could not load map metadata (${res.status})`)
  const meta: MapMeta = await res.json()
  return { meta }
}
