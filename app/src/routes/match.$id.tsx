import { createFileRoute, Link, useNavigate } from "@tanstack/react-router"
import { useCallback, useEffect, useState } from "react"
import type { Analysis } from "@/lib/analysis"
import { mapLabel } from "@/lib/analysis"
import { MapLines } from "@/components/map/MapLines"
import { Overview } from "@/components/match/Overview"
import { ReplayView } from "@/components/match/ReplayView"
import { Footer } from "@/components/site/Footer"
import { Header } from "@/components/site/Header"
import { buttonVariants } from "@/components/ui/button"
import { loadMatch, type MapData } from "@/lib/data"
import { seo } from "@/lib/site"
import { useSpoilerFree, useWatched } from "@/lib/spoiler"
import { cn } from "@/lib/utils"

interface Search {
  round?: number
  t?: number
  reel?: boolean
}

export const Route = createFileRoute("/match/$id")({
  component: MatchPage,
  validateSearch: (s: Record<string, unknown>): Search => {
    const out: Search = {}
    const r = Number(s.round)
    if (Number.isFinite(r) && r >= 1) out.round = Math.floor(r)
    const t = Number(s.t)
    if (s.t != null && Number.isFinite(t)) out.t = t
    if (s.reel === true || s.reel === "1" || s.reel === 1) out.reel = true
    return out
  },
  head: () => seo("Match", "A Counter-Strike 2 match replayed round by round with live win odds, site calls, next deaths, grenade calls and the model's scorecard."),
})

type Loaded = { analysis: Analysis; map: MapData; sample: boolean }

function MatchPage() {
  const { id } = Route.useParams()
  const search = Route.useSearch()
  const navigate = useNavigate({ from: "/match/$id" })
  const [data, setData] = useState<Loaded | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [spoilerFree, setSpoilerFree] = useSpoilerFree()
  const [watched, addWatched, resetWatched] = useWatched(id)

  useEffect(() => {
    let cancelled = false
    setData(null)
    setError(null)
    loadMatch(id)
      .then((d) => !cancelled && setData(d))
      .catch((e) => !cancelled && setError(e instanceof Error ? e.message : String(e)))
    return () => {
      cancelled = true
    }
  }, [id])

  useEffect(() => {
    if (data) document.title = `${mapLabel(data.analysis.map)}${search.round ? `, round ${search.round}` : ""} · GHOST`
  }, [data, search.round])

  const onRoundChange = useCallback(
    (i: number) => {
      if (search.round !== i + 1) void navigate({ search: (s: Search) => ({ ...s, round: i + 1, t: undefined, reel: undefined }), replace: true })
    },
    [navigate, search.round],
  )

  if (error) return <Missing id={id} />
  if (!data) return <Loading />

  const { analysis, map, sample } = data
  if (search.round != null) {
    const idx = Math.min(analysis.rounds.length - 1, search.round - 1)
    return (
      <ReplayView
        key={id}
        analysis={analysis}
        map={map}
        matchId={id}
        initialRound={idx}
        initialTime={search.t}
        reelStart={!!search.reel}
        watched={watched}
        onWatched={addWatched}
        spoilerFree={spoilerFree}
        onRoundChange={onRoundChange}
      />
    )
  }
  return (
    <Overview
      analysis={analysis}
      matchId={id}
      sample={sample}
      watched={watched}
      spoilerFree={spoilerFree}
      setSpoilerFree={setSpoilerFree}
      onResetWatched={resetWatched}
      onWatch={(round, opts) => {
        window.scrollTo({ top: 0 })
        const r = analysis.rounds[round]
        const t = opts?.t != null ? Math.max(r.frames.time[0], opts.t - 4) : undefined
        void navigate({ search: { round: round + 1, t, reel: opts?.reel ? true : undefined } })
      }}
    />
  )
}

function Loading() {
  return (
    <div className="flex min-h-dvh flex-col">
      <Header />
      <main className="wrap flex flex-1 flex-col items-center justify-center pb-24 text-center" aria-busy>
        <div className="relative size-24" aria-hidden>
          <span className="breathe absolute inset-0 rounded-full bg-[radial-gradient(closest-side,rgba(127,227,255,0.28),transparent)]" />
          <span className="absolute inset-[30%] rounded-full border-[1.5px] border-ink/80 shadow-[0_0_16px_rgba(127,227,255,0.6),inset_0_0_10px_rgba(127,227,255,0.4)]" />
        </div>
        <p className="headline mt-6 text-4xl italic text-dim">Loading the match</p>
      </main>
    </div>
  )
}

function Missing({ id }: { id: string }) {
  return (
    <div className="flex min-h-dvh flex-col">
      <Header />
      <main className="wrap relative flex flex-1 flex-col justify-center py-16">
        <MapLines
          map="de_inferno"
          gain={0.45}
          className="pointer-events-none absolute inset-y-6 right-[var(--gutter)] w-[min(78vw,620px)] opacity-60 [mask-image:radial-gradient(closest-side,black_55%,transparent)]"
        />
        <div className="relative">
          <h1 className="display glow-ivory text-[clamp(3rem,8vw,6rem)]">This match is gone.</h1>
          <p className="mt-5 max-w-[46ch] text-lg text-dim">
            Uploaded matches are kept for 12 hours, then deleted. Upload the demo again to read it, or watch one of the pro matches.
          </p>
          <div className="mt-8 flex flex-wrap gap-3">
            <Link to="/" hash="upload" className={cn(buttonVariants({ size: "lg" }), "h-12 px-7 text-base")}>
              Upload a demo
            </Link>
            <Link to="/matches" className={cn(buttonVariants({ size: "lg", variant: "outline" }), "h-12 px-7 text-base")}>
              Pro matches
            </Link>
          </div>
          <p className="sr-only">Match id {id}</p>
        </div>
      </main>
      <Footer />
    </div>
  )
}
