import { createFileRoute, Link, useNavigate } from "@tanstack/react-router"
import { useEffect, useRef, useState } from "react"
import type { Analysis, SampleInfo } from "@/lib/analysis"
import { clock, mapLabel } from "@/lib/analysis"
import { Dropzone } from "@/components/landing/Dropzone"
import { HeroScene, type Readout, type StoryStep } from "@/components/landing/HeroScene"
import { MapLines } from "@/components/map/MapLines"
import { Footer } from "@/components/site/Footer"
import { GlowMeter } from "@/components/site/GlowMeter"
import { Header } from "@/components/site/Header"
import { buttonVariants } from "@/components/ui/button"
import type { ModelCard } from "@/lib/data"
import { loadCard, loadHero, loadIndex, MAPS, type MapData } from "@/lib/data"
import { seo } from "@/lib/site"
import { cn } from "@/lib/utils"

export const Route = createFileRoute("/")({
  component: Home,
  head: () => seo(null, undefined, "/"),
})

function metric(card: ModelCard | null, key: string) {
  return card?.items.find((i) => i.label.toLowerCase().includes(key))
}

function Home() {
  const navigate = useNavigate()
  const [hero, setHero] = useState<{ analysis: Analysis; map: MapData } | null>(null)
  const [card, setCard] = useState<ModelCard | null>(null)
  const [samples, setSamples] = useState<SampleInfo[]>([])
  const [read, setRead] = useState<Readout | null>(null)
  const [step, setStep] = useState<StoryStep>("replay")
  const stepRef = useRef<StoryStep>("replay")

  useEffect(() => {
    void loadHero().then(setHero)
    void loadCard().then(setCard)
    void loadIndex().then(setSamples).catch(() => setSamples([]))
  }, [])

  // The step whose text crosses the middle of the screen drives the replay.
  useEffect(() => {
    const els = [...document.querySelectorAll<HTMLElement>("[data-step]")]
    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          if (!e.isIntersecting) continue
          const s = e.target.getAttribute("data-step") as StoryStep
          stepRef.current = s
          setStep(s)
        }
      },
      { rootMargin: "-48% 0px -48% 0px" },
    )
    els.forEach((el) => io.observe(el))
    return () => io.disconnect()
  }, [])

  const round = hero?.analysis.rounds[0]
  const name = (id: number) => hero?.analysis.players.find((p) => p.id === id)?.name ?? `Player ${id + 1}`
  const heroMatch = (hero && samples.find((s) => s.map === hero.analysis.map)?.id) ?? samples[0]?.id ?? "mirage"
  const site = metric(card, "site")
  const death = metric(card, "death")
  const ghost = metric(card, "ghost")
  const nade = metric(card, "grenade")
  const win = metric(card, "winner")
  const mapName = hero ? mapLabel(hero.analysis.map) : "Mirage"

  return (
    <div className="relative">
      <Header overlay />
      <HeroScene hero={hero} stepRef={stepRef} onReadout={setRead} />

      <main className="relative z-10">
        <section className="wrap flex min-h-svh flex-col items-center justify-center pb-10 pt-20 text-center sm:justify-start sm:pb-8 sm:pt-24" aria-labelledby="hero-title">
          <h1 id="hero-title" className="display glow-ivory pl-[0.08em] text-[clamp(4.4rem,13vw,10.5rem)] tracking-[0.08em] animate-in fade-in duration-1000">
            GHOST
          </h1>
          <p className="serif mt-1 text-[clamp(1.3rem,2.4vw,1.9rem)] italic text-ink/90 animate-in fade-in duration-1000 sm:mt-2">It sees the next three seconds.</p>
          <div data-scene-hero className="relative mt-4 aspect-square max-h-[58svh] w-full sm:mt-4 sm:aspect-auto sm:max-h-none sm:min-h-[42svh] sm:flex-1">
            <p className="sr-only">
              A round from a pro match on {mapName} the models never saw, replaying on the map. Each light is a player, and the fainter doubles ahead of
              them are where GHOST expects them one, two and three seconds from now.
            </p>
          </div>
          <div className="mt-6 flex flex-wrap justify-center gap-3 sm:mt-4">
            <a href="#upload" className={cn(buttonVariants({ size: "lg" }), "h-12 px-7 text-base")}>
              Drop a demo
            </a>
            <Link to="/matches" className={cn(buttonVariants({ size: "lg", variant: "outline" }), "h-12 px-7 text-base")}>
              Watch a pro match
            </Link>
          </div>
        </section>

        <section aria-label="What GHOST reads" className="wrap relative grid grid-cols-1 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)] lg:gap-14">
          <div className="sticky top-14 z-0 order-first h-[46svh] self-start lg:order-last lg:top-[6vh] lg:h-[88vh]">
            <div data-scene-story className="absolute inset-0" />
            {round ? (
              <p className="serif absolute bottom-1 right-0 hidden text-lg italic text-dim lg:block">
                {mapName}, round {round.number}, a match it never saw
              </p>
            ) : null}
          </div>

          <div className="relative z-10">
            <Step id="replay" active={step} title="Ten players, four times a second.">
              <p>GHOST reads the demo file and rebuilds each round on the map. Every light is a player. The tail is where they were a second and a half ago.</p>
              <Live>
                {read && round ? (
                  <div className="flex items-baseline gap-6">
                    <span className="display num text-6xl">{clock(round, read.t).text}</span>
                    <span className="text-dim">
                      <span className="text-ct">{read.alive.CT} CT</span> and <span className="text-t">{read.alive.T} T</span> alive
                    </span>
                  </div>
                ) : null}
              </Live>
            </Step>

            <Step id="ghost" active={step} title="Each one has a ghost.">
              <p>The fainter doubles ahead of every player are where the model expects them one, two and three seconds from now.</p>
              {ghost ? (
                <Live>
                  <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
                    <span className="display num glow-soft text-6xl">{ghost.model}</span>
                    <span className="text-dim">average miss three seconds out. A straight-line guess misses by {ghost.baseline}.</span>
                  </div>
                </Live>
              ) : null}
            </Step>

            <Step id="win" active={step} title="Who takes the round.">
              <p>Twice a second the odds update from who is alive, their health, guns and grenades, the bomb and the clock.</p>
              <Live>
                {read?.win != null ? <WinSplit win={read.win} /> : null}
              </Live>
              {win ? <Fact>Thirty seconds in, it names the winner {win.model} of the time. Counting players alive gets {win.baseline}.</Fact> : null}
            </Step>

            <Step id="site" active={step} title="Where the bomb goes.">
              <p>Before anyone plants, GHOST names the site from how the attackers move, where their grenades land and where the defenders stand.</p>
              <Live>
                {read?.site ? (
                  <p className="display num text-6xl">
                    <span className={read.site.p >= 0.55 ? "glow-t" : "text-dim"}>
                      {read.site.site} {Math.round(read.site.p * 100)}%
                    </span>
                  </p>
                ) : (
                  <p className="text-dim">Waiting for the round to start.</p>
                )}
              </Live>
              {site ? <Fact>Fifteen to thirty seconds before the plant it is right {site.model} of the time. The map's usual site gets {site.baseline}.</Fact> : null}
            </Step>

            <Step id="death" active={step} title="Who falls next.">
              <p>Every living player carries a chance of dying in the next five seconds. The red halos mark who is in danger.</p>
              <Live>
                {read?.risks.length ? (
                  <ol className="space-y-3">
                    {read.risks.slice(0, 3).map((r) => (
                      <li key={r.id} className="grid grid-cols-[6.5rem_1fr_3rem] items-center gap-3">
                        <span className={r.side === "CT" ? "text-ct" : "text-t"}>{name(r.id)}</span>
                        <Thread value={r.p} color="var(--kill)" />
                        <span className="num text-right">{Math.round(r.p * 100)}%</span>
                      </li>
                    ))}
                  </ol>
                ) : null}
              </Live>
              {death ? <Fact>Its top pick dies next {death.model} of the time. Picking whoever stands closest to an enemy gets {death.baseline}.</Fact> : null}
            </Step>

            <Step id="nade" active={step} title="Where the next grenade lands.">
              <p>When someone is about to throw, GHOST calls the grenade and the spot it lands.</p>
              <Live>
                {read?.nades.length ? (
                  <ul className="space-y-2.5">
                    {read.nades.map((n) => (
                      <li key={n.id} className="flex items-baseline justify-between gap-4">
                        <span>
                          <span className={n.side === "CT" ? "text-ct" : "text-t"}>{name(n.id)}</span>{" "}
                          <span className="text-dim">
                            {n.type === "he" ? "HE" : n.type}
                            {n.place ? ` at ${n.place}` : ""}
                          </span>
                        </span>
                        <span className="num">{Math.round(n.p * 100)}%</span>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-dim">No throw expected right now.</p>
                )}
              </Live>
              {nade ? <Fact>Median miss {nade.model}. The usual spot from that area misses by {nade.baseline}.</Fact> : null}
              <div className="mt-10">
                <Link
                  to="/match/$id"
                  params={{ id: heroMatch }}
                  search={round && samples.some((s) => s.id === heroMatch && s.map === hero?.analysis.map) ? { round: round.number } : {}}
                  className={cn(buttonVariants({ size: "lg" }), "h-12 px-7 text-base")}
                >
                  Watch this round in full
                </Link>
              </div>
            </Step>
          </div>
        </section>

        <section data-scene-end id="accuracy" className="wrap pt-40" aria-labelledby="acc-title">
          <h2 id="acc-title" className="headline max-w-[20ch] text-[clamp(2.7rem,6.4vw,5.2rem)]">
            Scored on {card?.tested_on ?? 42} matches it never saw.
          </h2>
          <p className="mt-6 max-w-[52ch] text-lg text-dim">Each number sits beside a simple rule anyone could write. The bright thread is GHOST, the dim one is the rule.</p>
          <div className="glass mt-14 px-5 sm:px-10">
            <dl className="divide-y divide-line">
              {(card?.items ?? []).map((it) => (
                <div key={it.label} className="grid gap-4 py-7 md:grid-cols-[minmax(0,1fr)_20rem_minmax(0,0.9fr)] md:items-center md:gap-10">
                  <dt className="text-lg">{it.label}</dt>
                  <dd className="flex items-baseline gap-4">
                    <span className="display num glow-soft text-6xl">{it.model}</span>
                    <span className="text-sm text-dim">
                      vs {it.baseline}
                      <span className="block text-faint">{it.baseline_label}</span>
                    </span>
                  </dd>
                  <dd>
                    <GlowMeter model={it.model} baseline={it.baseline} />
                  </dd>
                </div>
              ))}
            </dl>
          </div>
          <p className="mt-7">
            <Link to="/how-it-works" className="text-link">
              How the models work and where they fall short
            </Link>
          </p>
        </section>

        <section id="upload" className="wrap scroll-mt-24 pt-40" aria-labelledby="upload-title">
          <h2 id="upload-title" className="headline text-[clamp(2.7rem,6.4vw,5.2rem)]">
            Your match next.
          </h2>
          <p className="mb-10 mt-6 max-w-[52ch] text-lg text-dim">Upload a demo and watch GHOST read it. You get the same replay, calls and ratings as the pro matches.</p>
          <Dropzone onUploaded={(job) => navigate({ to: "/process/$job", params: { job } })} />
        </section>

        <section className="wrap pt-40" aria-labelledby="maps-title">
          <div className="flex flex-wrap items-end justify-between gap-6">
            <h2 id="maps-title" className="headline max-w-[14ch] text-[clamp(2.7rem,6.4vw,5.2rem)]">
              Pro matches on every map.
            </h2>
            <Link to="/matches" className="text-link text-lg">
              See all matches
            </Link>
          </div>
          <ul className="mt-14 grid grid-cols-2 gap-3 sm:gap-5 lg:grid-cols-4">
            {(samples.length > 1 ? samples.map((s) => ({ id: s.id, map: s.map })) : MAPS.map((m) => ({ id: samples.find((s) => s.map === m)?.id ?? null, map: m }))).map((m) => (
              <li key={m.map}>
                {m.id ? (
                  <Link to="/match/$id" params={{ id: m.id }} className="group glass block rounded-2xl p-3 transition-[border-color,box-shadow] duration-500 hover:border-[rgba(239,233,220,0.3)] sm:p-4">
                    <MapLines map={m.map} sites gain={0.8} className="aspect-square transition-opacity duration-500 group-hover:opacity-100 sm:opacity-85" />
                    <span className="headline mt-2 block text-center text-2xl sm:text-[1.7rem]">{mapLabel(m.map)}</span>
                  </Link>
                ) : (
                  <div className="glass rounded-2xl p-3 sm:p-4">
                    <MapLines map={m.map} gain={0.5} className="aspect-square" />
                    <span className="headline mt-2 block text-center text-2xl text-dim sm:text-[1.7rem]">{mapLabel(m.map)}</span>
                  </div>
                )}
              </li>
            ))}
          </ul>
        </section>
      </main>
      <Footer />
    </div>
  )
}

function Step({ id, active, title, children }: { id: StoryStep; active: StoryStep; title: string; children: React.ReactNode }) {
  return (
    <div data-step={id} className="flex min-h-[92svh] flex-col justify-end pb-[5svh] pt-[48svh] lg:min-h-[100vh] lg:justify-center lg:py-16">
      <div
        className={cn(
          "glass p-6 transition-[opacity,filter] duration-700 lg:border-transparent lg:bg-none lg:p-0 lg:shadow-none lg:backdrop-blur-none",
          active === id ? "opacity-100" : "opacity-30 lg:blur-[1px]",
        )}
      >
        <h2 className="headline text-[clamp(2.2rem,4.2vw,3.5rem)]">{title}</h2>
        <div className="mt-5 max-w-[44ch] text-[1.06rem] text-dim">{children}</div>
      </div>
    </div>
  )
}

function Live({ children }: { children: React.ReactNode }) {
  if (!children) return null
  return (
    <div className="mt-7 max-w-[27rem] text-ink lg:glass lg:px-6 lg:py-5" aria-live="off">
      {children}
    </div>
  )
}

function Fact({ children }: { children: React.ReactNode }) {
  return <p className="mt-6 border-l border-line-strong pl-4 text-sm text-dim">{children}</p>
}

function Thread({ value, color }: { value: number; color: string }) {
  return (
    <span className="relative h-px bg-white/10">
      <span
        className="absolute -top-px left-0 h-[2px] rounded-full transition-[width] duration-300"
        style={{ width: `${Math.max(2, value * 100)}%`, background: color, boxShadow: `0 0 8px ${color}` }}
      />
    </span>
  )
}

function WinSplit({ win }: { win: number }) {
  return (
    <div>
      <div className="flex items-baseline justify-between">
        <span className="display num glow-ct text-6xl sm:text-7xl">{Math.round(win * 100)}%</span>
        <span className="serif italic text-dim">vs</span>
        <span className="display num glow-t text-6xl sm:text-7xl">{Math.round((1 - win) * 100)}%</span>
      </div>
      <div className="relative mt-4 h-[2px] rounded-full bg-t/60 shadow-[0_0_10px_rgba(255,179,92,0.4)]">
        <span className="absolute inset-y-0 left-0 rounded-full bg-ct shadow-[0_0_10px_rgba(127,227,255,0.6)] transition-[width] duration-300" style={{ width: `${win * 100}%` }} />
      </div>
      <p className="mt-2 flex justify-between text-sm text-dim">
        <span>CT win chance</span>
        <span>T win chance</span>
      </p>
    </div>
  )
}
