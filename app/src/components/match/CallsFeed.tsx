import type { Analysis, Round } from "@/lib/analysis"
import { cn } from "@/lib/utils"
import { fmtTime, nameOf, SIDE_TEXT } from "./helpers"
import { CALL_KIND, resolvesAt, roundEnd } from "./live"
import { Outcome } from "./Overlays"
import { Section } from "./LivePanel"

/** Every call the models made this round so far; the tick or cross lands when the outcome happens. */
export function CallsFeed({ analysis, round, t, onSeek }: { analysis: Analysis; round: Round; t: number; onSeek: (t: number) => void }) {
  const all = round.calls ?? []
  const made = all.filter((c) => c.t <= t)
  const known = made.filter((c) => c.hit != null && t >= resolvesAt(c, round))
  const hits = known.filter((c) => c.hit).length
  const ended = t >= roundEnd(round) - 0.05
  const mvp = round.mvp

  return (
    <div>
      <section className="px-5 pb-3 pt-5 sm:px-6">
        {all.length ? (
          <p className="display text-[2.6rem] leading-none">
            {known.length ? (
              <>
                <span className="num glow-soft">{hits}</span> <span className="text-dim">of</span> <span className="num">{known.length}</span>{" "}
                <span className="serif text-2xl italic text-dim">right</span>
              </>
            ) : made.length ? (
              <span className="text-3xl">Waiting on the first outcome</span>
            ) : (
              <span className="text-3xl">No calls yet</span>
            )}
          </p>
        ) : (
          <p className="text-dim">The models made no confident calls this round.</p>
        )}
        {made.length < all.length ? <p className="mt-2 text-sm text-faint">{all.length - made.length} more to come this round.</p> : null}
      </section>
      <ol className="px-2 pb-2 sm:px-3" aria-label="Calls">
        {[...made].reverse().map((c) => {
          const done = c.hit != null && t >= resolvesAt(c, round)
          return (
            <li key={`${c.kind}-${c.t}-${c.player ?? ""}`}>
              <button
                type="button"
                onClick={() => onSeek(Math.max(round.frames.time[0], c.t - 1))}
                className="grid w-full grid-cols-[auto_2.6rem_1fr_auto] items-center gap-3 rounded-xl px-3 py-2.5 text-left transition-colors animate-in fade-in slide-in-from-top-1 duration-300 hover:bg-white/[0.05]"
              >
                <Outcome known={done || (ended && c.hit == null)} hit={done ? c.hit : null} />
                <span className="num text-xs text-faint">{fmtTime(c.t)}</span>
                <span className="min-w-0">
                  <span className={cn("block truncate", done && c.hit === false && "text-dim")}>{c.text}</span>
                  <span className="text-xs text-faint">{CALL_KIND[c.kind]}</span>
                </span>
                <span className="num text-sm text-dim">{Math.round(c.p * 100)}%</span>
              </button>
            </li>
          )
        })}
      </ol>
      {ended && mvp != null ? (
        <Section title="Round MVP" className="border-t border-line">
          <p className="text-lg">
            <span className={cn("serif text-2xl font-semibold", SIDE_TEXT[round.sides[String(mvp)]])}>{nameOf(analysis, mvp)}</span>
            {round.impact?.[String(mvp)] != null ? <span className="num text-dim"> added {round.impact[String(mvp)].toFixed(0)}% win chance</span> : null}
          </p>
        </Section>
      ) : null}
    </div>
  )
}
