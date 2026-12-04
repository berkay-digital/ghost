import { Link } from "@tanstack/react-router"
import { useId } from "react"
import { Download, Play } from "lucide-react"
import type { Analysis, Call, PlayerStat } from "@/lib/analysis"
import { mapLabel } from "@/lib/analysis"
import { MapLines } from "@/components/map/MapLines"
import { Footer } from "@/components/site/Footer"
import { Header } from "@/components/site/Header"
import { buttonVariants } from "@/components/ui/button"
import { Switch } from "@/components/ui/switch"
import { UPSET, winnerPreOdds } from "@/lib/derive"
import { cn } from "@/lib/utils"
import { fmtTime, SIDE_TEXT } from "./helpers"
import { CALL_KIND } from "./live"
import { MatchFlow } from "./MatchFlow"
import { downloadMvpCard } from "./mvpCard"

export function Overview({ analysis, matchId, sample, watched, spoilerFree, setSpoilerFree, onWatch, onResetWatched }: {
  analysis: Analysis
  matchId: string
  sample: boolean
  watched: Set<number>
  spoilerFree: boolean
  setSpoilerFree: (v: boolean) => void
  onWatch: (round: number, opts?: { reel?: boolean; t?: number }) => void
  onResetWatched: () => void
}) {
  const n = analysis.rounds.length
  const allWatched = watched.size >= n
  const revealed = (i: number) => !spoilerFree || watched.has(i)
  const showResults = !spoilerFree || allWatched
  const final = analysis.final
  const t1 = analysis.teams.team1
  const t2 = analysis.teams.team2
  const firstUnwatched = analysis.rounds.findIndex((_, i) => !watched.has(i))
  const upsets = analysis.rounds.filter((r) => (winnerPreOdds(r) ?? 1) < UPSET).length

  return (
    <div className="flex min-h-dvh flex-col">
      <Header />
      <main className="flex-1">
        <section className="wrap relative grid gap-6 pb-16 pt-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,0.95fr)] lg:items-center lg:gap-10 lg:pt-8">
          <div className="relative z-10 order-2 lg:order-1">
            <h1 className="display glow-ivory text-[clamp(4.4rem,12vw,9.5rem)]">{mapLabel(analysis.map)}</h1>
            <div className="mt-6 flex flex-wrap items-end gap-x-8 gap-y-3">
              <Score name={t1.name} side={t1.start_side} value={showResults ? final?.team1 : undefined} won={!!final && final.team1 > final.team2} />
              <span className="display pb-4 text-5xl text-faint">:</span>
              <Score name={t2.name} side={t2.start_side} value={showResults ? final?.team2 : undefined} won={!!final && final.team2 > final.team1} />
            </div>
            <p className="mt-6 max-w-[46ch] text-dim">
              {sample ? "A pro match the models never saw. " : "Your demo. "}
              {n} rounds.{" "}
              {showResults ? (
                <>
                  {upsets ? `${upsets} upset${upsets > 1 ? "s" : ""}. ` : "No upsets. "}
                  {analysis.scorecard?.calls ? `The models made ${analysis.scorecard.calls} checkable calls and got ${analysis.scorecard.hits} right.` : null}
                </>
              ) : (
                "Spoiler-free is on: results show up as you watch."
              )}
            </p>
            <div className="mt-8 flex flex-wrap items-center gap-3">
              <button type="button" onClick={() => onWatch(spoilerFree && firstUnwatched > 0 ? firstUnwatched : 0)} className={cn(buttonVariants({ size: "lg" }), "h-12 px-7 text-base")}>
                <Play className="size-4 fill-current" />
                {spoilerFree && firstUnwatched > 0 ? `Continue from round ${analysis.rounds[firstUnwatched].number}` : "Watch from round 1"}
              </button>
              {analysis.turning?.length && showResults ? (
                <button type="button" onClick={() => onWatch(analysis.turning![0].round, { reel: true })} className={cn(buttonVariants({ size: "lg", variant: "outline" }), "h-12 px-7 text-base")}>
                  Play the {analysis.turning.length} biggest swings
                </button>
              ) : null}
            </div>
            <label className="glass-soft mt-8 flex w-fit cursor-pointer items-center gap-3 rounded-full py-2.5 pl-4 pr-5 text-dim">
              <Switch checked={spoilerFree} onCheckedChange={setSpoilerFree} aria-label="Spoiler-free" />
              <span className="text-ink">Spoiler-free</span>
              {spoilerFree && watched.size ? (
                <button type="button" onClick={onResetWatched} className="text-link ml-2 text-sm">
                  Forget what I watched
                </button>
              ) : null}
            </label>
          </div>
          <MapLines map={analysis.map} sites callouts={10} trail={t1.start_side} className="order-1 aspect-square w-full lg:order-2 lg:-my-6" label={`${mapLabel(analysis.map)} map with the bomb sites lit`} />
        </section>

        <section className="wrap pt-16" aria-labelledby="flow-title">
          <SectionHead id="flow-title" title="How the match swung" text="Each column is a round, read left to right. The line is the chance to win from the first second to the last. Click a round to watch it." />
          <div className="mt-10">
            <MatchFlow analysis={analysis} revealed={revealed} onRound={(i) => onWatch(i)} />
          </div>
        </section>

        <TurningPoints analysis={analysis} revealed={revealed} onWatch={onWatch} />

        {showResults ? <Players analysis={analysis} /> : <Hidden title="Players" text="Ratings, impact and the MVP show up once you have watched every round." />}

        {showResults ? <Scorecard analysis={analysis} /> : <Hidden title="How often the models were right" text="The scorecard shows up once you have watched every round." />}
      </main>
      <Footer />
      <p className="sr-only">Match id {matchId}</p>
    </div>
  )
}

function Score({ name, side, value, won }: { name: string; side: "CT" | "T"; value: number | undefined; won: boolean }) {
  return (
    <div>
      <p className="text-sm text-dim">
        {name} <span className={SIDE_TEXT[side]}>started {side}</span>
      </p>
      <p className={cn("display num mt-1 text-[clamp(4.6rem,9vw,7rem)] leading-none", value == null ? "text-faint" : won ? "glow-ivory" : "text-dim")}>{value ?? "?"}</p>
    </div>
  )
}

function SectionHead({ id, title, text }: { id: string; title: string; text?: string }) {
  return (
    <div className="max-w-3xl">
      <h2 id={id} className="headline text-[clamp(2.5rem,5vw,4rem)]">
        {title}
      </h2>
      {text ? <p className="mt-4 max-w-[60ch] text-lg text-dim">{text}</p> : null}
    </div>
  )
}

function Hidden({ title, text }: { title: string; text: string }) {
  return (
    <section className="wrap pt-28">
      <h2 className="headline text-[clamp(2.5rem,5vw,4rem)] text-faint">{title}</h2>
      <p className="mt-4 text-lg text-dim">{text}</p>
    </section>
  )
}

function TurningPoints({ analysis, revealed, onWatch }: { analysis: Analysis; revealed: (i: number) => boolean; onWatch: (r: number, opts?: { reel?: boolean; t?: number }) => void }) {
  const list = [...(analysis.turning ?? [])].sort((a, b) => a.round - b.round || a.t - b.t)
  if (!list.length) return null
  return (
    <section className="wrap pt-28" aria-labelledby="swings-title">
      <SectionHead id="swings-title" title="Turning points" text="The kills and plants that moved a round's odds the most." />
      <ol className="mt-10 grid gap-3 sm:grid-cols-2 lg:grid-cols-3 lg:gap-4">
        {list.map((s) => {
          const r = analysis.rounds[s.round]
          const show = revealed(s.round)
          const ct = s.delta > 0
          const side = ct ? "CT" : "T"
          const before = ct ? s.before : 1 - s.before
          const after = ct ? s.after : 1 - s.after
          return (
            <li key={`${s.round}-${s.t}-${s.label}`}>
              <button
                type="button"
                onClick={() => onWatch(s.round, { t: s.t })}
                className="glass block h-full w-full p-5 text-left transition-[border-color,box-shadow] duration-500 hover:border-[rgba(239,233,220,0.28)] sm:p-6"
              >
                <p className="num text-sm text-faint">
                  Round {r.number}, {fmtTime(s.t)}
                </p>
                {show ? (
                  <>
                    <p className="serif mt-2 text-[1.45rem] leading-snug">{s.label}</p>
                    <div className="mt-5 flex items-center gap-3">
                      <span className="num w-10 text-dim">{Math.round(before * 100)}%</span>
                      <span className="relative h-px flex-1 bg-white/12">
                        <span
                          className={cn("absolute -top-px h-[2px] rounded-full", ct ? "bg-ct" : "bg-t")}
                          style={{ left: `${before * 100}%`, width: `${(after - before) * 100}%`, boxShadow: `0 0 10px ${ct ? "rgba(127,227,255,0.7)" : "rgba(255,179,92,0.7)"}` }}
                        />
                        <span className="absolute top-1/2 size-1.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-white/50" style={{ left: `${before * 100}%` }} />
                        <span
                          className={cn("absolute top-1/2 size-2 -translate-x-1/2 -translate-y-1/2 rounded-full", ct ? "bg-ct" : "bg-t")}
                          style={{ left: `${after * 100}%`, boxShadow: `0 0 10px 2px ${ct ? "rgba(127,227,255,0.7)" : "rgba(255,179,92,0.7)"}` }}
                        />
                      </span>
                      <span className={cn("display num w-14 text-right text-2xl", ct ? "glow-ct" : "glow-t")}>{Math.round(after * 100)}%</span>
                    </div>
                    <p className="mt-2 text-sm text-faint">{side} win chance</p>
                  </>
                ) : (
                  <p className="serif mt-2 text-[1.45rem] italic text-faint">Hidden until you watch round {r.number}</p>
                )}
              </button>
            </li>
          )
        })}
      </ol>
    </section>
  )
}

/** Win chance added per round as a thread of light: ivory above the line, crimson below. */
function Spark({ values, className }: { values: number[]; className?: string }) {
  const id = useId().replace(/[:«»]/g, "")
  const max = Math.max(8, ...values.map((v) => Math.abs(v)))
  const W = 300
  const H = 40
  const n = values.length
  const x = (i: number) => (n <= 1 ? W / 2 : (i / (n - 1)) * W)
  const y = (v: number) => H / 2 - (v / max) * (H / 2 - 2)
  const line = values.map((v, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join("")
  const area = `${line}L${x(n - 1)},${H / 2}L${x(0)},${H / 2}Z`
  return (
    <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className={cn("block w-full overflow-visible", className)} aria-hidden>
      <defs>
        <clipPath id={`up-${id}`}>
          <rect x="0" y="-4" width={W} height={H / 2 + 4} />
        </clipPath>
        <clipPath id={`down-${id}`}>
          <rect x="0" y={H / 2} width={W} height={H / 2 + 4} />
        </clipPath>
      </defs>
      <line x1="0" x2={W} y1={H / 2} y2={H / 2} stroke="rgba(239,233,220,0.14)" vectorEffect="non-scaling-stroke" />
      <path d={area} fill="rgba(239,233,220,0.12)" clipPath={`url(#up-${id})`} />
      <path d={area} fill="rgba(255,125,134,0.16)" clipPath={`url(#down-${id})`} />
      <g clipPath={`url(#up-${id})`}>
        <path d={line} fill="none" stroke="#efe9dc" strokeWidth="1.3" vectorEffect="non-scaling-stroke" style={{ filter: "drop-shadow(0 0 3px rgba(239,233,220,0.6))" }} />
      </g>
      <g clipPath={`url(#down-${id})`}>
        <path d={line} fill="none" stroke="#ff7d86" strokeWidth="1.3" vectorEffect="non-scaling-stroke" style={{ filter: "drop-shadow(0 0 3px rgba(255,125,134,0.6))" }} />
      </g>
    </svg>
  )
}

/** One hairline per call in match order: tall and mint when it came true, short and crimson when not. */
function CallStrip({ calls }: { calls: Call[] }) {
  return (
    <div className="flex flex-wrap items-end gap-x-[3px] gap-y-2" aria-hidden>
      {calls.map((c, i) => (
        <span
          key={i}
          title={c.text}
          className={cn("w-[2px] rounded-full", c.hit ? "h-6 bg-hit shadow-[0_0_6px_rgba(158,232,198,0.7)]" : "h-2.5 bg-kill/70")}
        />
      ))}
    </div>
  )
}

function Players({ analysis }: { analysis: Analysis }) {
  const name = (id: number) => analysis.players.find((p) => p.id === id)?.name ?? `Player ${id + 1}`
  const teamOf = (id: number) => analysis.players.find((p) => p.id === id)?.team ?? "team1"
  const perRound = (id: number) => analysis.rounds.map((r) => r.impact?.[String(id)] ?? 0)
  const stats = [...analysis.stats].sort((a, b) => (b.rating ?? 0) - (a.rating ?? 0))
  const mvp = analysis.stats.find((s) => s.id === analysis.mvp) ?? stats[0]
  if (!mvp) return null
  const mvpSide = analysis.teams[teamOf(mvp.id)].start_side
  const hasImpact = analysis.rounds.some((r) => r.impact)

  return (
    <section className="wrap pt-28" aria-labelledby="players-title">
      <SectionHead id="players-title" title="Players" text="Rating mixes kills, damage, rounds with an impact and win chance added. Impact is how much a player's kills, plants and defuses moved their team's odds, per round." />

      <div className="glass mt-12 grid gap-10 p-6 sm:p-10 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] lg:items-end">
        <div>
          <p className="serif text-xl italic text-dim">Match MVP</p>
          <p className={cn("display mt-2 text-[clamp(3.6rem,8.5vw,6.8rem)]", mvpSide === "CT" ? "glow-ct" : "glow-t")}>{name(mvp.id)}</p>
          <button type="button" onClick={() => void downloadMvpCard(analysis, mvp, true)} className={cn(buttonVariants({ variant: "outline" }), "mt-7 h-11 px-5")}>
            <Download className="size-4" />
            Save the MVP card
          </button>
        </div>
        <div>
          <dl className="grid grid-cols-3 gap-x-4 gap-y-6 sm:grid-cols-6 sm:gap-x-6 lg:grid-cols-3">
            <Stat label="Rating" value={mvp.rating?.toFixed(2) ?? "n/a"} big />
            <Stat label="Impact" value={`${(mvp.impact ?? 0) >= 0 ? "+" : ""}${(mvp.impact ?? 0).toFixed(1)}%`} big />
            <Stat label="Kills / deaths" value={`${mvp.kills} / ${mvp.deaths}`} big />
            <Stat label="ADR" value={mvp.adr.toFixed(0)} />
            <Stat label="Opening kills" value={String(mvp.opening_kills ?? 0)} />
            <Stat label="Clutches won" value={`${mvp.clutches_won ?? 0} of ${mvp.clutches ?? 0}`} />
          </dl>
          {hasImpact ? (
            <div className="mt-8">
              <p className="text-sm text-dim">Win chance added, round by round</p>
              <Spark values={perRound(mvp.id)} className="mt-3 h-16" />
            </div>
          ) : null}
        </div>
      </div>

      <div className="mt-20 grid gap-12 lg:grid-cols-2">
        {(["team1", "team2"] as const).map((team) => (
          <div key={team}>
            <h3 className="serif text-2xl">
              {analysis.teams[team].name} <span className={cn("font-sans text-sm", SIDE_TEXT[analysis.teams[team].start_side])}>started {analysis.teams[team].start_side}</span>
            </h3>
            <ul className="glass mt-4 divide-y divide-line px-5">
              {stats
                .filter((s) => teamOf(s.id) === team)
                .map((s) => (
                  <PlayerRow key={s.id} s={s} name={name(s.id)} isMvp={s.id === analysis.mvp} spark={hasImpact ? perRound(s.id) : null} onSave={() => void downloadMvpCard(analysis, s, s.id === analysis.mvp)} />
                ))}
            </ul>
          </div>
        ))}
      </div>
    </section>
  )
}

function Stat({ label, value, big }: { label: string; value: string; big?: boolean }) {
  return (
    <div>
      <dt className="text-sm text-dim">{label}</dt>
      <dd className={cn("num mt-1 whitespace-nowrap", big ? "display text-[2.1rem] sm:text-5xl" : "serif text-2xl sm:text-3xl")}>{value}</dd>
    </div>
  )
}

function PlayerRow({ s, name, isMvp, spark, onSave }: { s: PlayerStat; name: string; isMvp: boolean; spark: number[] | null; onSave: () => void }) {
  return (
    <li className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-2 py-4 sm:grid-cols-[9rem_minmax(0,1fr)_auto]">
      <div className="min-w-0">
        <p className="truncate font-medium">
          {name}
          {isMvp ? <span className="serif ml-2 text-base italic text-t">MVP</span> : null}
        </p>
        <p className="num mt-0.5 text-sm text-dim">
          {s.kills} / {s.deaths} / {s.assists} <span className="text-faint">K / D / A</span>
        </p>
      </div>
      {spark ? <Spark values={spark} className="order-last col-span-2 h-8 sm:order-none sm:col-span-1" /> : <span className="hidden sm:block" />}
      <div className="flex items-center gap-4 text-right">
        <div>
          <p className="display num text-4xl leading-none">{s.rating?.toFixed(2) ?? "n/a"}</p>
          <p className={cn("num text-xs", (s.impact ?? 0) >= 0 ? "text-dim" : "text-kill")}>
            {(s.impact ?? 0) >= 0 ? "+" : ""}
            {(s.impact ?? 0).toFixed(1)}% impact
          </p>
        </div>
        <button type="button" onClick={onSave} className="grid size-9 place-items-center rounded-full text-dim transition-colors hover:bg-white/10 hover:text-ink" aria-label={`Save ${name}'s card`}>
          <Download className="size-4" />
        </button>
      </div>
    </li>
  )
}

function Scorecard({ analysis }: { analysis: Analysis }) {
  const sc = analysis.scorecard
  if (!sc || !sc.calls) return null
  const calls: Call[] = analysis.rounds.flatMap((r) => (r.calls ?? []).filter((c) => c.hit != null))
  const kinds = (Object.keys(CALL_KIND) as Call["kind"][]).filter((k) => sc.by_kind[k]?.calls)
  return (
    <section className="wrap pt-28" aria-labelledby="score-title">
      <SectionHead id="score-title" title={`Called ${sc.hits} of ${sc.calls} right.`} text="Every confident call the models made in this match, checked against what happened next. One stroke per call, in match order: tall and mint came true, short and crimson did not." />
      <div className="glass mt-12 divide-y divide-line px-5 sm:px-8">
        {kinds.map((k) => {
          const b = sc.by_kind[k]!
          const list = calls.filter((c) => c.kind === k)
          return (
            <div key={k} className="grid gap-4 py-6 md:grid-cols-[11rem_13rem_minmax(0,1fr)] md:items-center">
              <p className="serif text-2xl">{CALL_KIND[k]}</p>
              <p className="num whitespace-nowrap text-dim">
                <span className="display glow-soft mr-2 text-5xl text-ink">{Math.round((b.hits / b.calls) * 100)}%</span> {b.hits} of {b.calls}
              </p>
              <CallStrip calls={list} />
            </div>
          )
        })}
      </div>
      <p className="mt-6 text-sm text-dim">
        <Link to="/how-it-works" className="text-link">
          What each call means and how it is checked
        </Link>
      </p>
    </section>
  )
}
