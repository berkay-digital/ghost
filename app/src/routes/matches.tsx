import { createFileRoute, Link } from "@tanstack/react-router"
import { useEffect, useState } from "react"
import type { SampleInfo } from "@/lib/analysis"
import { mapLabel } from "@/lib/analysis"
import { MapLines } from "@/components/map/MapLines"
import { Footer } from "@/components/site/Footer"
import { Header } from "@/components/site/Header"
import { Switch } from "@/components/ui/switch"
import { loadIndex } from "@/lib/data"
import { seo } from "@/lib/site"
import { useSpoilerFree } from "@/lib/spoiler"
import { cn } from "@/lib/utils"

export const Route = createFileRoute("/matches")({
  component: Matches,
  head: () => seo("Matches", "Pro Counter-Strike 2 matches GHOST has never seen, one per map, replayed with live win odds, site calls and the model's scorecard.", "/matches"),
})

function Matches() {
  const [list, setList] = useState<SampleInfo[] | null>(null)
  const [failed, setFailed] = useState(false)
  const [spoilerFree, setSpoilerFree] = useSpoilerFree()

  useEffect(() => {
    loadIndex()
      .then(setList)
      .catch(() => setFailed(true))
  }, [])

  return (
    <div className="flex min-h-dvh flex-col">
      <Header />
      <main className="wrap flex-1 pt-8 sm:pt-14">
        <div className="flex flex-col gap-8 md:flex-row md:items-end md:justify-between">
          <div>
            <h1 className="display glow-ivory text-[clamp(4rem,11vw,8.5rem)]">Matches</h1>
            <p className="mt-6 max-w-[50ch] text-lg text-dim">
              Pro matches the models never saw while training, one on each map. Open one to see how it swung and what GHOST called along the way.
            </p>
          </div>
          <label className="glass-soft flex w-fit cursor-pointer items-center gap-3 rounded-full py-2.5 pl-4 pr-5 text-dim">
            <Switch checked={spoilerFree} onCheckedChange={setSpoilerFree} aria-label="Spoiler-free" />
            <span className="leading-tight">
              <span className="text-ink">Spoiler-free</span>
              <span className="block text-sm text-faint">Hide scores until you watch</span>
            </span>
          </label>
        </div>

        {failed ? <p className="mt-16 text-lg text-dim">The match list did not load. Refresh to try again.</p> : null}
        {list && !list.length ? <p className="mt-16 text-lg text-dim">No sample matches are available right now.</p> : null}

        <ul className="mt-14 grid gap-5 md:grid-cols-2 md:gap-7">
          {(list ?? Array.from({ length: 2 }, () => null)).map((s, i) =>
            s ? <MatchCard key={s.id} s={s} spoilerFree={spoilerFree} index={i} /> : <li key={i} className="glass aspect-[4/3] animate-pulse" aria-hidden />,
          )}
        </ul>
      </main>
      <Footer />
    </div>
  )
}

function MatchCard({ s, spoilerFree, index }: { s: SampleInfo; spoilerFree: boolean; index: number }) {
  const t1Won = s.score.team1 > s.score.team2
  const rate = s.scorecard.calls ? s.scorecard.hits / s.scorecard.calls : null
  const swingSide = s.top_swing ? (s.top_swing.delta > 0 ? "CT" : "T") : null
  return (
    <li>
      <Link
        to="/match/$id"
        params={{ id: s.id }}
        className="group glass block h-full p-5 transition-[border-color,box-shadow,transform] duration-500 hover:-translate-y-0.5 hover:border-[rgba(239,233,220,0.28)] hover:shadow-[inset_0_1px_0_rgba(239,233,220,0.12),inset_0_0_50px_rgba(127,227,255,0.07),0_30px_70px_-30px_rgba(0,6,10,0.8)] focus-visible:outline-offset-4 sm:p-7"
      >
        <div className="relative -mx-1 sm:-mx-2">
          <MapLines
            map={s.map}
            sites
            trail={index % 2 ? "CT" : "T"}
            gain={0.85}
            className="aspect-[4/3] transition-opacity duration-500 group-hover:opacity-100 md:opacity-90"
            label={`${mapLabel(s.map)} map`}
          />
        </div>
        <div className="mt-5 flex items-end justify-between gap-6">
          <h2 className="display text-[clamp(2.8rem,5.6vw,4.2rem)]">{mapLabel(s.map)}</h2>
          <p className="display num pb-1 text-[clamp(2.4rem,4.6vw,3.4rem)]" aria-label={spoilerFree ? "Score hidden" : `Final score ${s.score.team1} to ${s.score.team2}`}>
            {spoilerFree ? (
              <span className="text-faint">? : ?</span>
            ) : (
              <>
                <span className={t1Won ? "glow-soft text-ink" : "text-faint"}>{s.score.team1}</span>
                <span className="px-2 text-faint">:</span>
                <span className={!t1Won ? "glow-soft text-ink" : "text-faint"}>{s.score.team2}</span>
              </>
            )}
          </p>
        </div>
        <div className="rule mt-5" />
        <dl className="mt-5 grid grid-cols-3 gap-4 text-sm">
          <div>
            <dt className="text-faint">Rounds</dt>
            <dd className="num mt-1 text-lg">{s.rounds}</dd>
          </div>
          <div>
            <dt className="text-faint">Calls right</dt>
            <dd className="num mt-1 text-lg">{spoilerFree || rate == null ? "Hidden" : `${s.scorecard.hits} of ${s.scorecard.calls}`}</dd>
          </div>
          <div>
            <dt className="text-faint">Upsets</dt>
            <dd className="num mt-1 text-lg">{spoilerFree ? "Hidden" : s.upsets}</dd>
          </div>
        </dl>
        {s.top_swing && !spoilerFree ? (
          <p className="mt-5 text-dim">
            Biggest swing in round {s.top_swing.round}: {s.top_swing.label},{" "}
            <span className={cn("num", swingSide === "CT" ? "text-ct" : "text-t")}>
              {swingSide} +{Math.round(Math.abs(s.top_swing.delta) * 100)}%
            </span>
            . MVP {s.mvp}.
          </p>
        ) : null}
      </Link>
    </li>
  )
}
