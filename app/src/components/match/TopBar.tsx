import { Link } from "@tanstack/react-router"
import { ArrowLeft } from "lucide-react"
import type { Analysis, Round } from "@/lib/analysis"
import { clock, mapLabel } from "@/lib/analysis"
import { scoreBefore } from "@/lib/derive"
import { WordmarkText } from "@/components/site/Header"
import { cn } from "@/lib/utils"
import { ctTeam, winCT } from "./helpers"

/** Replay header: back to the overview, the score going into this round, live odds and the clock. */
export function TopBar({ analysis, round, roundIdx, t, matchId }: { analysis: Analysis; round: Round; roundIdx: number; t: number; matchId: string }) {
  const ct = ctTeam(analysis, round)
  const s = scoreBefore(analysis, roundIdx)
  const left = ct
  const right = ct === "team1" ? "team2" : "team1"
  const w = winCT(round, t)
  const c = clock(round, t)
  return (
    <div className="relative flex h-16 items-center gap-3 px-3 sm:gap-6 sm:px-6">
      <Link
        to="/match/$id"
        params={{ id: matchId }}
        search={{}}
        className="group flex items-center gap-2.5 text-dim transition-colors hover:text-ink"
        aria-label="Back to the match overview"
      >
        <ArrowLeft className="size-4" />
        <span className="hidden text-ink sm:inline">
          <WordmarkText />
        </span>
      </Link>
      <span className="headline hidden text-2xl italic text-dim lg:inline">{mapLabel(analysis.map)}</span>

      <div className="flex min-w-0 flex-1 items-center justify-center gap-3 sm:gap-5">
        <span className="hidden truncate text-sm text-dim md:inline">{analysis.teams[left].name}</span>
        <span className="display num glow-ct text-[2rem] leading-none sm:text-[2.4rem]">{s[left]}</span>
        <div className="relative w-[min(34vw,20rem)]" aria-label={w != null ? `CT ${Math.round(w * 100)}% to win the round` : undefined}>
          {w != null ? (
            <>
              <div className="num flex justify-between text-xs font-medium">
                <span className="text-ct">{Math.round(w * 100)}%</span>
                <span className="text-t">{Math.round((1 - w) * 100)}%</span>
              </div>
              <div className="relative mt-1.5 h-[2px] rounded-full bg-t/70 shadow-[0_0_8px_rgba(255,179,92,0.4)]">
                <span className="absolute inset-y-0 left-0 rounded-full bg-ct shadow-[0_0_8px_rgba(127,227,255,0.6)] transition-[width] duration-300" style={{ width: `${w * 100}%` }} />
                <span
                  className="absolute top-1/2 size-[7px] -translate-x-1/2 -translate-y-1/2 rounded-full bg-[#fffaf0] shadow-[0_0_10px_3px_rgba(239,233,220,0.55)] transition-[left] duration-300"
                  style={{ left: `${w * 100}%` }}
                />
              </div>
            </>
          ) : null}
        </div>
        <span className="display num glow-t text-[2rem] leading-none sm:text-[2.4rem]">{s[right]}</span>
        <span className="hidden truncate text-sm text-dim md:inline">{analysis.teams[right].name}</span>
      </div>

      <div className="flex w-[4.6rem] flex-col items-end leading-none sm:w-28">
        <span className={cn("display num text-[1.9rem] leading-none sm:text-[2.2rem]", c.bomb ? "text-kill" : "glow-soft")}>{c.text}</span>
        <span className="mt-1 text-[11px] text-faint">{c.frozen ? "Freeze time" : c.bomb ? "Bomb planted" : `Round ${round.number}`}</span>
      </div>
    </div>
  )
}
