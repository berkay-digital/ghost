import { createFileRoute, Link, useNavigate } from "@tanstack/react-router"
import { Check } from "lucide-react"
import { useEffect, useState } from "react"
import { mapLabel } from "@/lib/analysis"
import { MapLines } from "@/components/map/MapLines"
import { Header } from "@/components/site/Header"
import { buttonVariants } from "@/components/ui/button"
import { Switch } from "@/components/ui/switch"
import { seo } from "@/lib/site"
import { useSpoilerFree } from "@/lib/spoiler"
import { cn } from "@/lib/utils"

export const Route = createFileRoute("/process/$job")({
  component: Processing,
  head: () => ({ ...seo("Reading your demo"), meta: [...seo("Reading your demo").meta, { name: "robots", content: "noindex" }] }),
})

type Ev =
  | { stage: "queued"; position: number }
  | { stage: "header"; map: string }
  | { stage: "parsed"; rounds: number; facts: string[] }
  | { stage: "models" }
  | { stage: "done"; rounds: number }
  | { stage: "error"; message: string }

const ORDER = ["queued", "header", "parsed", "models", "done"] as const
const STEPS = [
  { key: "header", label: "Read the demo" },
  { key: "parsed", label: "Rebuild every round" },
  { key: "models", label: "Run the models" },
  { key: "done", label: "Score the calls" },
] as const
// How much of the map has traced itself in light at each stage.
const REVEAL: Record<string, number> = { queued: 0.05, header: 0.45, parsed: 0.8, models: 0.94, done: 1, error: 0.45 }
// How far the wisps have gathered toward the map.
const GATHER: Record<string, number> = { queued: 0, header: 0.25, parsed: 0.6, models: 0.85, done: 1, error: 0 }

// Ten wisps, five per side, scattered around the stage; they drift in as the reading goes on.
const WISPS = Array.from({ length: 10 }, (_, i) => {
  const a = (i / 10) * Math.PI * 2 + 0.4 * Math.sin(i * 7.3)
  const r = 0.5 + 0.12 * Math.sin(i * 3.1)
  return { side: i % 2 ? "T" : "CT", x: Math.cos(a) * r, y: Math.sin(a) * r, home: [Math.cos(a) * 0.16, Math.sin(a) * 0.16], d: 3 + (i % 4) }
})

function Processing() {
  const { job } = Route.useParams()
  const navigate = useNavigate()
  const [map, setMap] = useState<string | null>(null)
  const [rounds, setRounds] = useState<number | null>(null)
  const [facts, setFacts] = useState<string[]>([])
  const [shownFacts, setShownFacts] = useState(0)
  const [stage, setStage] = useState<Ev["stage"]>("queued")
  const [error, setError] = useState<string | null>(null)
  const [queued, setQueued] = useState(0)
  const [spoilerFree, setSpoilerFree] = useSpoilerFree()

  useEffect(() => {
    let redirect: number | undefined
    const es = new EventSource(`/api/jobs/${encodeURIComponent(job)}/events`)
    es.onmessage = (m) => {
      const e = JSON.parse(m.data) as Ev
      setStage(e.stage)
      if (e.stage === "queued") setQueued(Math.max(0, e.position))
      if (e.stage === "header") setMap(e.map)
      if (e.stage === "parsed") {
        setRounds(e.rounds)
        setFacts(e.facts)
      }
      if (e.stage === "error") {
        setError(e.message)
        es.close()
      }
      if (e.stage === "done") {
        es.close()
        redirect = window.setTimeout(() => navigate({ to: "/match/$id", params: { id: job } }), 1400)
      }
    }
    es.onerror = () => {
      // EventSource retries on its own; the server ends the stream once the job is gone.
    }
    return () => {
      es.close()
      window.clearTimeout(redirect)
    }
  }, [job, navigate])

  // Facts land one at a time and stay.
  useEffect(() => {
    if (shownFacts >= facts.length) return
    const id = window.setTimeout(() => setShownFacts((n) => n + 1), shownFacts === 0 ? 300 : 1500)
    return () => window.clearTimeout(id)
  }, [facts, shownFacts])

  const at = ORDER.indexOf(stage as (typeof ORDER)[number])
  // Spoiler-free: drop facts that give away a score.
  const visibleFacts = spoilerFree ? facts.filter((f) => !/\d+\s*(to|-|:)\s*\d+/.test(f) && !/\b(won|wins|win)\b/i.test(f)) : facts
  const activeStep = stage === "queued" && queued > 0 ? -1 : STEPS.findIndex((s) => !(at > ORDER.indexOf(s.key) || stage === "done"))
  const title = error
    ? "That demo could not be read."
    : stage === "done"
      ? "Ready."
      : stage === "queued"
        ? queued > 0
          ? `${queued} demo${queued > 1 ? "s" : ""} ahead of yours.`
          : "Starting."
        : stage === "header"
          ? `Reading ${map ? mapLabel(map) : "the demo"}.`
          : stage === "parsed"
            ? `Rebuilding ${rounds ?? ""} rounds.`
            : "Running the models."
  const gather = GATHER[stage] ?? 0

  return (
    <div className="flex min-h-dvh flex-col">
      <Header />
      <main className="wrap grid flex-1 items-center gap-8 pb-16 pt-2 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)] lg:gap-14">
        <div className="order-2 lg:order-1">
          <h1 className="display glow-ivory text-[clamp(3rem,6.6vw,5.6rem)]" aria-live="polite">
            {title}
          </h1>

          {error ? (
            <div className="mt-6" role="alert">
              <p className="max-w-[48ch] text-lg text-dim">{error}</p>
              <Link to="/" hash="upload" className={cn(buttonVariants({ size: "lg" }), "mt-8 h-12 px-7 text-base")}>
                Try another demo
              </Link>
            </div>
          ) : (
            <>
              <ol className="mt-10 space-y-4">
                {STEPS.map((s, i) => {
                  const idx = ORDER.indexOf(s.key)
                  const done = at > idx || stage === "done"
                  const active = !done && i === activeStep
                  return (
                    <li key={s.key} className={cn("flex items-center gap-4 text-lg transition-colors duration-500", done || active ? "text-ink" : "text-faint")}>
                      <span
                        className={cn(
                          "grid size-7 shrink-0 place-items-center rounded-full border transition-all duration-700",
                          done
                            ? "border-hit/60 text-hit shadow-[0_0_14px_rgba(158,232,198,0.45)]"
                            : active
                              ? "breathe border-ink/60 shadow-[0_0_14px_rgba(239,233,220,0.35)]"
                              : "border-white/15",
                        )}
                      >
                        {done ? <Check className="size-3.5" strokeWidth={2.5} /> : <span className="serif num text-sm">{i + 1}</span>}
                      </span>
                      {s.label}
                    </li>
                  )
                })}
              </ol>
              {visibleFacts.length ? (
                <ul className="mt-10 space-y-2 border-l border-line-strong pl-5 text-dim" aria-live="polite">
                  {visibleFacts.slice(0, shownFacts).map((f) => (
                    <li key={f} className="animate-in fade-in slide-in-from-bottom-1 duration-700">
                      {f}
                    </li>
                  ))}
                </ul>
              ) : null}
              <label className="glass-soft mt-12 flex w-fit cursor-pointer items-center gap-3 rounded-full py-2.5 pl-4 pr-5 text-dim">
                <Switch checked={spoilerFree} onCheckedChange={setSpoilerFree} aria-label="Spoiler-free" />
                <span className="leading-tight">
                  <span className="text-ink">Spoiler-free</span>
                  <span className="block text-sm text-faint">Hide scores and results until you watch them</span>
                </span>
              </label>
            </>
          )}
        </div>

        <div className="relative order-1 aspect-square w-full lg:order-2" aria-hidden={!map}>
          {map ? (
            <MapLines map={map} reveal={REVEAL[stage] ?? 0.45} sites={at >= 2} className="absolute inset-[6%]" label={`${mapLabel(map)} map, tracing itself as the demo is read`} />
          ) : (
            <div className="absolute inset-[22%] rounded-full border border-white/10 shadow-[inset_0_0_60px_rgba(127,227,255,0.08)]">
              <div className="breathe absolute inset-[30%] rounded-full bg-[radial-gradient(closest-side,rgba(127,227,255,0.25),transparent)]" />
            </div>
          )}
          {WISPS.map((w, i) => {
            const x = w.x + (w.home[0] - w.x) * gather
            const y = w.y + (w.home[1] - w.y) * gather
            const rgb = w.side === "CT" ? "127,227,255" : "255,179,92"
            return (
              <span
                key={i}
                className="pointer-events-none absolute left-1/2 top-1/2 transition-transform duration-[2200ms] ease-[cubic-bezier(0.22,0.8,0.24,1)]"
                style={{ transform: `translate(${x * 100}%, ${y * 100}%)`, width: "100%", height: "100%", marginLeft: "-50%", marginTop: "-50%" }}
              >
                <span
                  className="absolute left-1/2 top-1/2 size-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full"
                  style={{
                    background: `rgb(${rgb})`,
                    boxShadow: `0 0 10px 3px rgba(${rgb},0.65), 0 0 34px 10px rgba(${rgb},0.22)`,
                    opacity: error ? 0.25 : 0.55 + 0.45 * gather,
                    animation: `drift ${w.d}s ease-in-out ${i * 0.3}s infinite`,
                    ["--dx" as string]: `${(i % 3) * 4 - 4}px`,
                    ["--dy" as string]: `${(i % 2 ? 1 : -1) * 7}px`,
                  }}
                />
              </span>
            )
          })}
        </div>
      </main>
    </div>
  )
}
