import { useEffect, useRef } from "react"
import { Pause, Play, SkipBack, SkipForward } from "lucide-react"
import type { Analysis } from "@/lib/analysis"
import { cn } from "@/lib/utils"
import { ctTeam, fmtTime } from "./helpers"

const SPEEDS = [0.5, 1, 2, 4]

export function Timeline({ analysis, roundIdx, onRound, playing, onPlay, speed, onSpeed, t, start, end, onSeek, hidden }: {
  analysis: Analysis
  roundIdx: number
  onRound: (i: number) => void
  playing: boolean
  onPlay: (v: boolean) => void
  speed: number
  onSpeed: (v: number) => void
  t: number
  start: number
  end: number
  onSeek: (t: number) => void
  /** Spoiler-free: rounds whose result stays hidden. */
  hidden?: (i: number) => boolean
}) {
  // A gap wherever the teams swap sides (half time, overtime halves).
  const swap = (i: number) => i > 0 && ctTeam(analysis, analysis.rounds[i]) !== ctTeam(analysis, analysis.rounds[i - 1])
  const btn = "grid size-9 place-items-center rounded-full text-dim transition-colors hover:bg-white/10 hover:text-ink"
  const strip = useRef<HTMLDivElement>(null)
  // Keep the current round in view on narrow screens.
  useEffect(() => {
    const el = strip.current?.querySelector<HTMLElement>(`[data-round="${roundIdx}"]`)
    el?.scrollIntoView({ block: "nearest", inline: "center", behavior: "smooth" })
  }, [roundIdx])
  const fill = end > start ? ((t - start) / (end - start)) * 100 : 0
  return (
    <div className="px-1 pb-1 sm:px-3">
      <div ref={strip} className="flex items-end gap-0.5 overflow-x-auto px-2 pb-1 pt-2 scrollbar-none sm:px-3" role="tablist" aria-label="Rounds">
        {analysis.rounds.map((r, i) => {
          const hide = hidden?.(i)
          const cur = i === roundIdx
          return (
            <button
              key={r.idx}
              type="button"
              role="tab"
              data-round={i}
              aria-selected={cur}
              onClick={() => onRound(i)}
              title={hide ? `Round ${r.number}` : `Round ${r.number}: ${r.winner} won`}
              className={cn(
                "group flex h-11 min-w-8 shrink-0 flex-col items-center justify-center gap-1.5 rounded-lg px-1 transition-colors",
                cur ? "bg-white/[0.07]" : "hover:bg-white/[0.04]",
                swap(i) && "ml-4",
              )}
            >
              <span className={cn("serif num text-[1.05rem] leading-none", cur ? "glow-ivory" : "text-dim group-hover:text-ink")}>{r.number}</span>
              <span
                className={cn("h-[2px] w-3.5 rounded-full", hide ? "bg-white/20" : r.winner === "CT" ? "bg-ct" : "bg-t")}
                style={hide ? undefined : { boxShadow: `0 0 6px ${r.winner === "CT" ? "rgba(127,227,255,0.7)" : "rgba(255,179,92,0.7)"}` }}
              />
            </button>
          )
        })}
      </div>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 px-2 pb-2 sm:flex-nowrap sm:px-3">
        <button type="button" className={btn} aria-label="Previous round" onClick={() => onRound(Math.max(0, roundIdx - 1))}>
          <SkipBack className="size-4" />
        </button>
        <button
          type="button"
          className="btn-lumen grid size-11 place-items-center rounded-full transition-transform active:scale-95"
          aria-label={playing ? "Pause" : "Play"}
          onClick={() => onPlay(!playing)}
        >
          {playing ? <Pause className="size-4 fill-current" /> : <Play className="size-4 translate-x-px fill-current" />}
        </button>
        <button type="button" className={btn} aria-label="Next round" onClick={() => onRound(Math.min(analysis.rounds.length - 1, roundIdx + 1))}>
          <SkipForward className="size-4" />
        </button>
        <div className="glass-soft flex rounded-full p-0.5" role="group" aria-label="Playback speed">
          {SPEEDS.map((s) => (
            <button
              key={s}
              type="button"
              aria-pressed={s === speed}
              onClick={() => onSpeed(s)}
              className={cn("num rounded-full px-2.5 py-1 text-xs transition-colors", s === speed ? "bg-white/15 text-ink" : "text-dim hover:text-ink")}
            >
              {s}x
            </button>
          ))}
        </div>
        <input
          type="range"
          min={start}
          max={end}
          step={0.05}
          value={t}
          onChange={(e) => onSeek(Number(e.target.value))}
          aria-label="Round time"
          style={{ ["--fill" as string]: `${fill}%` }}
          className="scrub order-first min-w-0 flex-1 basis-full px-1 sm:order-none sm:mx-2 sm:basis-auto"
        />
        <span className="num ml-auto w-24 text-right text-xs text-dim sm:ml-0">
          {t < 0 ? "-" : ""}
          {fmtTime(Math.abs(t))} / {fmtTime(end)}
        </span>
      </div>
    </div>
  )
}
