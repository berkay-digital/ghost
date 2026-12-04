import { Check, Crosshair, X } from "lucide-react"
import type { Analysis, GameEvent, Round } from "@/lib/analysis"
import { sample } from "@/lib/analysis"
import { shortName } from "@/lib/items"
import { cn } from "@/lib/utils"
import { frameAt, nameOf, SIDE_TEXT, winCT } from "./helpers"
import { resolvesAt, roundEnd } from "./live"

/** Site call: silent below 55%, soft from 55 to 70%, lit above. */
export function CallBadge({ round, t }: { round: Round; t: number }) {
  const site = round.pred?.site
  if (!site || t < 0) return null
  if (round.events.some((e) => e.type === "planted" && e.t <= t)) return null
  const f = frameAt(round, t)
  const a = sample(site.A, f)
  const b = sample(site.B, f)
  const best = a >= b ? "A" : "B"
  const p = Math.max(a, b)
  if (p < 0.55) return null
  const solid = p >= 0.7
  return (
    <div
      className={cn(
        "glass-soft pointer-events-none absolute left-3 top-3 flex items-baseline gap-2 rounded-full px-4 py-1.5 transition-[border-color,box-shadow] duration-500 sm:left-4 sm:top-4",
        solid && "!border-t/60 shadow-[0_0_24px_-4px_rgba(255,179,92,0.5)]",
      )}
    >
      <span className="text-sm text-dim">{solid ? "Bomb goes to" : "Leaning"}</span>
      <span className="serif glow-t text-2xl leading-none">{best}</span>
      <span className="num text-sm text-t">{Math.round(p * 100)}%</span>
    </div>
  )
}

export function KillFeed({ analysis, round, t }: { analysis: Analysis; round: Round; t: number }) {
  const kills = round.events.filter((e): e is Extract<GameEvent, { type: "kill" }> => e.type === "kill" && e.t <= t && t - e.t < 7)
  return (
    <ol className="pointer-events-none absolute right-3 top-3 flex flex-col items-end gap-1.5 sm:right-4 sm:top-4" aria-label="Kill feed">
      {kills.slice(-4).map((k, i) => {
        const aSide = k.attacker != null ? round.sides[String(k.attacker)] : undefined
        const vSide = round.sides[String(k.victim)]
        return (
          <li key={`${k.t}-${i}`} className="glass-soft flex items-center gap-2 rounded-full px-3 py-1 text-xs animate-in fade-in slide-in-from-right-2 duration-300 sm:text-sm">
            <span className={cn("font-medium", aSide ? SIDE_TEXT[aSide] : "text-dim")}>{nameOf(analysis, k.attacker)}</span>
            <span className="hidden text-faint sm:inline">{k.weapon ? shortName(k.weapon) : ""}</span>
            {k.headshot ? <Crosshair className="size-3.5 text-kill" aria-label="Headshot" /> : <span className="h-px w-3 bg-kill/70" aria-hidden />}
            <span className={cn("font-medium opacity-80", vSide ? SIDE_TEXT[vSide] : "text-dim")}>{nameOf(analysis, k.victim)}</span>
          </li>
        )
      })}
    </ol>
  )
}

/** A 1vX starts: who, against how many, and the odds then and now. */
export function ClutchBanner({ analysis, round, t }: { analysis: Analysis; round: Round; t: number }) {
  const c = round.clutch
  if (!c || t < c.t || t > roundEnd(round) - 0.3) return null
  const side = round.sides[String(c.player)]
  const w = winCT(round, t)
  const now = w == null ? null : side === "CT" ? w : 1 - w
  return (
    <div className="pointer-events-none absolute left-1/2 top-14 -translate-x-1/2 text-center animate-in fade-in zoom-in-95 duration-500 sm:top-16" aria-live="polite">
      <p className="display whitespace-nowrap text-3xl sm:text-5xl">
        <span className={side === "CT" ? "glow-ct" : "glow-t"}>{nameOf(analysis, c.player)}</span> <span className="glow-ivory">1v{c.vs}</span>
      </p>
      <p className="num mt-1 text-sm text-dim">
        Started at {Math.round(c.p_start * 100)}%{now != null ? `, now ${Math.round(now * 100)}%` : ""}
      </p>
    </div>
  )
}

/** Round over: who won, how, and the round's MVP. */
export function RoundEnd({ analysis, round, t }: { analysis: Analysis; round: Round; t: number }) {
  if (t < roundEnd(round) - 0.05) return null
  const reason = round.reason.replaceAll("_", " ")
  const mvp = round.mvp
  const impact = mvp != null ? round.impact?.[String(mvp)] : undefined
  const mvpSide = mvp != null ? round.sides[String(mvp)] : undefined
  return (
    <div className="pointer-events-none absolute inset-x-0 bottom-4 flex justify-center px-3 animate-in fade-in slide-in-from-bottom-2 duration-500">
      <div className="glass px-7 py-5 text-center">
        <p className={cn("display text-4xl sm:text-5xl", round.winner === "CT" ? "glow-ct" : "glow-t")}>{round.winner} win round {round.number}</p>
        <p className="mt-1 text-sm capitalize text-dim">{reason}</p>
        {mvp != null && mvpSide ? (
          <p className="mt-3 text-sm">
            Round MVP <span className={cn("font-medium", SIDE_TEXT[mvpSide])}>{nameOf(analysis, mvp)}</span>
            {impact != null ? <span className="num text-dim"> +{impact.toFixed(0)}% win chance</span> : null}
          </p>
        ) : null}
      </div>
    </div>
  )
}

/** The latest model calls, floating over the map with their outcome when it lands. */
export function CallToasts({ round, t }: { round: Round; t: number }) {
  const calls = (round.calls ?? []).filter((c) => c.t <= t && t - c.t < 6.5 && c.kind !== "win").slice(-2)
  if (!calls.length) return null
  return (
    <ol className="pointer-events-none absolute bottom-14 left-3 hidden max-w-[22rem] flex-col gap-1.5 sm:bottom-4 sm:left-4 sm:flex" aria-hidden>
      {calls.map((c) => {
        const known = c.hit != null && t >= resolvesAt(c, round)
        return (
          <li key={`${c.kind}-${c.t}-${c.player ?? ""}`} className="glass-soft flex items-center gap-2.5 rounded-full py-1 pl-3.5 pr-1.5 text-sm animate-in fade-in slide-in-from-left-2 duration-300">
            <span className="truncate">{c.text}</span>
            <span className="num text-faint">{Math.round(c.p * 100)}%</span>
            <Outcome known={known} hit={c.hit} />
          </li>
        )
      })}
    </ol>
  )
}

/** A call's outcome: a soft mint tick, a soft crimson cross, or a faint ring while waiting. */
export function Outcome({ known, hit, className }: { known: boolean; hit: boolean | null; className?: string }) {
  if (!known || hit == null) return <span className={cn("grid size-6 shrink-0 place-items-center rounded-full border border-dashed border-white/20", className)} aria-label="Waiting" />
  return hit ? (
    <span
      className={cn("settle grid size-6 shrink-0 place-items-center rounded-full border border-hit/50 bg-hit/10 text-hit shadow-[0_0_12px_rgba(158,232,198,0.35)]", className)}
      aria-label="Right"
    >
      <Check className="size-3.5" strokeWidth={2.4} />
    </span>
  ) : (
    <span
      className={cn("settle grid size-6 shrink-0 place-items-center rounded-full border border-kill/45 bg-kill/10 text-kill shadow-[0_0_12px_rgba(255,125,134,0.3)]", className)}
      aria-label="Wrong"
    >
      <X className="size-3.5" strokeWidth={2.4} />
    </span>
  )
}
