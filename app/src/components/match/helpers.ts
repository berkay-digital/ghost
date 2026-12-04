import type { Analysis, PlayerInfo, Round, Side } from "@/lib/analysis"
import { sample } from "@/lib/analysis"

export function frameAt(r: Round, t: number) {
  return Math.max(0, Math.min(r.frames.time.length - 1, (t - r.frames.time[0]) * 4))
}

export function winCT(r: Round, t: number): number | null {
  const w = r.pred?.win_ct
  return w ? sample(w, frameAt(r, t)) : null
}

/** Which team (team1/team2) plays CT in this round. */
/** Which team plays CT this round: the majority of the CT players (robust to a stray sub or bot). */
export function ctTeam(a: Analysis, r: Round): "team1" | "team2" {
  let one = 0
  let two = 0
  for (const [id, s] of Object.entries(r.sides)) {
    if (s !== "CT") continue
    const team = a.players.find((q) => String(q.id) === id)?.team
    if (team === "team1") one++
    else if (team === "team2") two++
  }
  return two > one ? "team2" : "team1"
}

export function sideOfTeam(a: Analysis, r: Round, team: "team1" | "team2"): Side {
  return ctTeam(a, r) === team ? "CT" : "T"
}

export function playersOnSide(a: Analysis, r: Round, side: Side): PlayerInfo[] {
  return a.players.filter((p) => r.sides[String(p.id)] === side)
}

export function nameOf(a: Analysis, id: number | null | undefined): string {
  if (id == null) return "World"
  return a.players.find((p) => p.id === id)?.name ?? `Player ${id + 1}`
}

export function pct(v: number) {
  return `${Math.round(v * 100)}%`
}

export function money(v: number) {
  return `$${Math.round(v).toLocaleString("en-US")}`
}

export function fmtTime(v: number) {
  const s = Math.max(0, v)
  return `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`
}

export const SIDE_TEXT: Record<Side, string> = { CT: "text-ct", T: "text-t" }
export const SIDE_BG: Record<Side, string> = { CT: "bg-ct", T: "bg-t" }
export const SIDE_HEX: Record<Side, string> = { CT: "#7fe3ff", T: "#ffb35c" }

export const BUY_LABEL = { pistol: "Pistol", eco: "Eco", force: "Force buy", full: "Full buy" } as const
