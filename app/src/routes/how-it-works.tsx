import { createFileRoute, Link } from "@tanstack/react-router"
import { useEffect, useState } from "react"
import type { Analysis } from "@/lib/analysis"
import { at, mapLabel, placeLabel } from "@/lib/analysis"
import { MapLines, type MapPin } from "@/components/map/MapLines"
import { ByTimeChart, CalibrationChart, Importance } from "@/components/site/Charts"
import { GlowMeter, parseMetric } from "@/components/site/GlowMeter"
import { Footer } from "@/components/site/Footer"
import { Header } from "@/components/site/Header"
import { BUY_LABEL, fmtTime, money, SIDE_TEXT } from "@/components/match/helpers"
import { shortName } from "@/lib/items"
import type { MapData, ModelCard, Report, ReportModel } from "@/lib/data"
import { loadCard, loadHero, loadReport, MAPS } from "@/lib/data"
import { SITE, seo } from "@/lib/site"
import { cn } from "@/lib/utils"

export const Route = createFileRoute("/how-it-works")({
  component: HowItWorks,
  head: () => seo("How it works", "How GHOST reads a Counter-Strike 2 demo: the pro match data, what one moment of a round looks like to the models, each model's accuracy against a simple rule, and where it falls short.", "/how-it-works"),
})

const fmtInt = (n: number) => n.toLocaleString("en-US")

function HowItWorks() {
  const [report, setReport] = useState<Report | null | undefined>(undefined)
  const [card, setCard] = useState<ModelCard | null>(null)
  const [hero, setHero] = useState<{ analysis: Analysis; map: MapData } | null>(null)
  useEffect(() => {
    void loadReport().then(setReport)
    void loadCard().then(setCard)
    void loadHero().then(setHero)
  }, [])
  const d = report?.data
  const test = d?.test ?? card?.tested_on ?? 42
  const train = d?.train ?? card?.trained_on ?? 233

  return (
    <div className="flex min-h-dvh flex-col">
      <Header />
      <main className="flex-1">
        <section className="wrap relative pb-10 pt-10 sm:pt-16">
          <MapLines
            map="de_inferno"
            gain={0.55}
            trail="T"
            className="pointer-events-none absolute -top-6 right-[var(--gutter)] hidden aspect-square w-[min(44vw,560px)] opacity-70 [mask-image:radial-gradient(closest-side,black_50%,transparent)] lg:block"
          />
          <h1 className="display glow-ivory relative text-[clamp(3.8rem,10.5vw,8.5rem)]">How it works</h1>
          <p className="relative mt-8 max-w-[52ch] text-xl leading-relaxed text-dim">
            GHOST never watches the video. It reads the demo file: where every player stands, what they carry and what just happened, four times
            a second. Small models trained on pro matches turn that into calls, and every call is checked against what happened next.
          </p>
        </section>

        <Block title="The data" id="data">
          <div className="grid gap-12 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
            <div>
              <p className="max-w-[54ch] text-lg text-dim">
                The models learn from{" "}
                <a className="text-link" href={SITE.datasetPage} target="_blank" rel="noopener noreferrer">
                  {SITE.datasetName}
                </a>
                , a public set of pro Counter-Strike 2 matches. Matches are split before training: {train} to learn from, {d?.val ?? 43} to tune
                and calibrate on, and {test} kept aside that the models never see. Every accuracy number on this site comes from those {test}.
              </p>
              <p className="mt-5 max-w-[54ch] text-lg text-dim">Players in the dataset are anonymous, and GHOST keeps them that way: everyone is Player 1 to 10.</p>
            </div>
            <dl className="grid grid-cols-2 gap-x-8 gap-y-8 self-start">
              <Big label="Pro matches" value={fmtInt(d?.matches ?? 318)} />
              <Big label="Maps" value={String(d?.maps.length ?? 8)} />
              {d ? <Big label="Rounds" value={fmtInt(d.rounds)} /> : null}
              {d ? <Big label="Moments the models learned from" value={`${(d.snapshots / 1e6).toFixed(1)}M`} /> : null}
            </dl>
          </div>
          <ul className="mt-16 grid grid-cols-4 gap-3 sm:grid-cols-8 sm:gap-4">
            {(d?.maps ?? MAPS).map((m) => (
              <li key={m}>
                <MapLines map={m} gain={0.9} className="aspect-square" />
                <p className="serif mt-2 text-center text-lg text-dim">{mapLabel(m)}</p>
              </li>
            ))}
          </ul>
          <p className="mt-10 max-w-[60ch] text-dim">
            The maps themselves are traced from footsteps: every spot a player stood on across the training matches becomes the floor, and its
            edge becomes the walls. The faint inner lines follow where pros walk most. No game files are used.
          </p>
        </Block>

        <Block title="One moment of a round" id="snapshot">
          {hero ? <Snapshot hero={hero} /> : <p className="text-dim">Loading a moment from a pro round.</p>}
        </Block>

        <Block title="The models" id="models">
          <p className="max-w-[60ch] text-lg text-dim">
            Each model answers one question and is scored against a simple rule anyone could write. If a model cannot beat its rule, it has not
            learned anything worth showing. All of them are gradient-boosted trees (LightGBM): fast enough to run on a laptop, and easy to check.
          </p>
          {report === undefined ? null : report?.models.length ? (
            <div className="mt-16 space-y-28">
              {report.models.map((m) => (
                <ModelBlock key={m.key} m={m} />
              ))}
            </div>
          ) : (
            <CardFallback card={card} />
          )}
        </Block>

        <Block title="Ratings, impact and the MVP" id="ratings">
          <div className="grid max-w-5xl gap-10 text-lg text-dim md:grid-cols-2">
            <p>
              <span className="text-ink">Impact</span> is win chance added. Every kill, plant and defuse moves the round's win odds; the player who
              did it gets that swing for their team. The player who died loses half of it. Averaged over the match it reads as win chance added per
              round.
            </p>
            <p>
              <span className="text-ink">Rating</span> mixes kills per round, damage per round, the share of rounds with a kill, assist, survival or
              traded death, and impact, each scaled so an average pro lands near 1.00. The highest rating is the match MVP; the round MVP is the
              player with the most impact that round.
            </p>
            <p>
              <span className="text-ink">Turning points</span> are the twelve kills or plants that moved a round's odds the most.
            </p>
            <p>
              <span className="text-ink">Upsets</span> are rounds won by the side that had under 35% at the start, before anyone moved.
            </p>
          </div>
        </Block>

        <Block title="How calls are checked" id="calls">
          <p className="max-w-[60ch] text-lg text-dim">
            The scorecard on each match only counts confident calls, at the moment the model first made them. Each one gets a tick or a cross when
            the outcome is known.
          </p>
          <dl className="glass mt-10 divide-y divide-line px-6 sm:px-8">
            {[
              ["Round winner", "Called 30 seconds into the round. Right if that side wins."],
              ["Bomb site", "The first moment one site reaches 70%. Right if the bomb is planted there."],
              ["Next death", "A player's chance of dying in the next five seconds first passes 50%. Right if they die within five seconds."],
              ["Grenade", "A throw called at 50% or more. Right if that grenade lands within three seconds and eight metres of the called spot."],
              ["Duel", "Two enemies close together with a 65% favourite. Right if the favourite gets the kill."],
            ].map(([k, v]) => (
              <div key={k} className="grid gap-2 py-5 md:grid-cols-[14rem_minmax(0,1fr)]">
                <dt className="serif text-2xl">{k}</dt>
                <dd className="text-dim">{v}</dd>
              </div>
            ))}
          </dl>
        </Block>

        <Block title="Where it falls short" id="limits">
          <ul className="grid max-w-5xl gap-x-12 gap-y-8 text-lg text-dim md:grid-cols-2">
            <li>
              <span className="text-ink">It only sees positions and inventory.</span> No sound, no crosshair, no voice comms. A fake that sounds
              real to the defenders looks like a walk to GHOST.
            </li>
            <li>
              <span className="text-ink">The first seconds are mostly economy.</span> At freeze end the winner call is right about two times in
              three. It sharpens as the round plays out.
            </li>
            <li>
              <span className="text-ink">It learned from pros.</span> Your matches play differently, so calls on uploaded demos can be less sure
              and less right than on the samples.
            </li>
            <li>
              <span className="text-ink">Next death is hard.</span> The top pick is right a bit over half the time. Often two players are in equal
              danger and only one goes down.
            </li>
            <li>
              <span className="text-ink">Ghost paths are averages.</span> They show where a player usually goes from that spot, not where this one
              decided to go.
            </li>
            <li>
              <span className="text-ink">Form is per match.</span> Players are anonymous, so the models only know how someone played earlier in the
              same match.
            </li>
          </ul>
        </Block>

        <Block title="The vision experiment" id="vision">
          <Vision report={report ?? null} />
        </Block>

        <section className="wrap pt-28">
          <div className="flex flex-wrap gap-x-10 gap-y-4 text-lg">
            <Link to="/model" className="text-link">
              Get the models and run them yourself
            </Link>
            <Link to="/matches" className="text-link">
              See them on pro matches
            </Link>
          </div>
        </section>
      </main>
      <Footer />
    </div>
  )
}

function Block({ title, id, children }: { title: string; id: string; children: React.ReactNode }) {
  return (
    <section id={id} className="wrap scroll-mt-20 pt-28" aria-labelledby={`${id}-title`}>
      <h2 id={`${id}-title`} className="headline mb-10 text-[clamp(2.6rem,5.5vw,4.4rem)]">
        {title}
      </h2>
      {children}
    </section>
  )
}

function Big({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-sm text-dim">{label}</dt>
      <dd className="display num glow-soft mt-1 text-[clamp(3rem,5.6vw,4.6rem)]">{value}</dd>
    </div>
  )
}

function Snapshot({ hero }: { hero: { analysis: Analysis; map: MapData } }) {
  const a = hero.analysis
  const r = a.rounds[0]
  const target = 32
  const f = Math.max(0, Math.min(r.frames.time.length - 1, r.frames.time.findIndex((t) => t >= target)))
  const tt = r.frames.time[f]
  const rows = Object.entries(r.players)
    .map(([id, p]) => ({
      id: Number(id),
      side: r.sides[id],
      alive: !!at(p.alive, f),
      x: p.x[f],
      y: p.y[f],
      hp: p.hp[f],
      armor: p.armor[f],
      wep: p.primary[f] || p.weapon[f],
      money: p.money[f],
      place: a.places[p.place[f]] ?? "",
      util: (["smoke", "flash", "molotov", "he"] as const).flatMap((u) => Array.from({ length: p.util[u][f] || 0 }, () => u)),
      bomb: !!p.bomb[f],
    }))
    .sort((x, y) => (x.side === y.side ? x.id - y.id : x.side === "CT" ? -1 : 1))
  const pins: MapPin[] = rows
    .filter((p) => p.alive)
    .map((p) => ({ x: p.x, y: p.y, side: p.side, label: String(a.players.findIndex((q) => q.id === p.id) + 1) }))
  const alive = { CT: rows.filter((p) => p.alive && p.side === "CT").length, T: rows.filter((p) => p.alive && p.side === "T").length }
  const name = (id: number) => a.players.find((p) => p.id === id)?.name ?? `Player ${id + 1}`
  const eco = r.economy
  const UTIL: Record<string, string> = { smoke: "var(--smoke)", flash: "var(--flash)", molotov: "var(--fire)", he: "var(--he)" }
  return (
    <div>
      <p className="max-w-[60ch] text-lg text-dim">
        This is everything the models know about a round at one moment: {fmtTime(tt)} into round {r.number} of a pro match on {mapLabel(a.map)}.
        Twice a second, a moment like this goes in and every call on the page comes out.
      </p>
      <div className="mt-12 grid gap-12 lg:grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)]">
        <div>
          <div className="glass p-3 sm:p-5">
            <MapLines map={a.map} pins={pins} gain={0.85} className="aspect-square w-full" label={`${mapLabel(a.map)} with the ten players at this moment`} />
          </div>
          <dl className="mt-6 grid grid-cols-3 gap-6">
            <div>
              <dt className="text-sm text-dim">Clock</dt>
              <dd className="display num mt-1 text-4xl">{fmtTime(115 - tt)}</dd>
            </div>
            <div>
              <dt className="text-sm text-dim">Alive</dt>
              <dd className="display num mt-1 text-4xl">
                <span className="text-ct">{alive.CT}</span> <span className="text-faint">v</span> <span className="text-t">{alive.T}</span>
              </dd>
            </div>
            <div>
              <dt className="text-sm text-dim">Bomb</dt>
              <dd className="mt-2 text-lg">{rows.some((p) => p.bomb && p.alive) ? "Carried" : "Not planted"}</dd>
            </div>
          </dl>
          {eco ? (
            <p className="mt-6 text-dim">
              Bought this round: CT {BUY_LABEL[eco.CT.buy].toLowerCase()} ({money(eco.CT.equipment)}), T {BUY_LABEL[eco.T.buy].toLowerCase()} ({money(eco.T.equipment)}).
            </p>
          ) : null}
        </div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[34rem] text-left text-sm">
            <thead className="text-faint">
              <tr className="border-b border-line">
                <th className="py-2 pr-3 font-normal">Player</th>
                <th className="py-2 pr-3 font-normal">Where</th>
                <th className="py-2 pr-3 text-right font-normal">Health</th>
                <th className="py-2 pr-3 text-right font-normal">Armour</th>
                <th className="py-2 pr-3 font-normal">Gun</th>
                <th className="py-2 pr-3 font-normal">Grenades</th>
                <th className="py-2 text-right font-normal">Money</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((p) => (
                <tr key={p.id} className={cn("border-b border-line", !p.alive && "text-faint")}>
                  <td className={cn("py-2.5 pr-3 font-medium", p.alive && SIDE_TEXT[p.side])}>{name(p.id)}</td>
                  <td className="py-2.5 pr-3">{p.alive ? placeLabel(p.place) : "Dead"}</td>
                  <td className="num py-2.5 pr-3 text-right">{p.alive ? p.hp : 0}</td>
                  <td className="num py-2.5 pr-3 text-right">{p.alive ? p.armor : 0}</td>
                  <td className="py-2.5 pr-3">{p.alive ? shortName(p.wep) : ""}</td>
                  <td className="py-2.5 pr-3">
                    <span className="flex gap-1">
                      {p.alive ? p.util.map((u, i) => <span key={i} className="size-2 rounded-full" style={{ background: UTIL[u], boxShadow: `0 0 6px ${UTIL[u]}` }} title={u} />) : null}
                    </span>
                  </td>
                  <td className="num py-2.5 text-right">{money(p.money)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="mt-6 text-dim">
            Plus, for each player: speed and direction, which way they face, distance to the nearest enemy and to each site, teammates and
            enemies nearby, whether they are flashed, and how well they have played so far in the match. For the team: score, smokes and fires
            on each site, and time since the plant.
          </p>
        </div>
      </div>
    </div>
  )
}

function ModelBlock({ m }: { m: ReportModel }) {
  const cal = m.calibration && m.calibration.length > 2 ? m.calibration : null
  const imp = m.importance && m.importance.length ? m.importance : null
  const by = m.by_time && m.by_time.length > 1 ? m.by_time : null
  const byUnit: "%" | "m" = by && by.some((r) => r.model > 1 || r.baseline > 1) ? "m" : "%"
  return (
    <article aria-labelledby={`m-${m.key}`} className="glass grid gap-12 p-6 sm:p-10 lg:grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)]">
      <div>
        <h3 id={`m-${m.key}`} className="display text-[clamp(2.8rem,5vw,4rem)]">
          {m.name}
        </h3>
        <p className="serif mt-3 text-[1.7rem] italic leading-snug text-dim">{m.question}</p>
        <p className="mt-6 text-sm text-faint">It looks at</p>
        <ul className="mt-2 space-y-1">
          {m.inputs.map((i) => (
            <li key={i}>{i.charAt(0).toUpperCase() + i.slice(1)}</li>
          ))}
        </ul>
        <p className="mt-6 text-sm text-faint">How</p>
        <p className="mt-1 max-w-[46ch] text-dim">{m.algorithm}.</p>
      </div>
      <div className="space-y-10">
        <dl className="divide-y divide-line">
          {m.metrics.map((x) => {
            const pm = parseMetric(x.model)
            const simple = pm && !x.model.includes("/")
            return (
              <div key={x.label} className="grid gap-3 py-5 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center">
                <dt>
                  {x.label}
                  <span className="block text-sm text-faint">
                    vs {x.baseline} for {x.baseline_label}
                  </span>
                </dt>
                <dd className="flex items-center gap-6">
                  {simple && !x.label.toLowerCase().includes("brier") ? <GlowMeter model={x.model} baseline={x.baseline} className="hidden w-40 sm:flex" /> : null}
                  <span className="display num glow-soft text-5xl">{x.model}</span>
                </dd>
              </div>
            )
          })}
        </dl>
        <div className="grid gap-10 sm:grid-cols-2">
          {cal ? (
            <figure>
              <CalibrationChart points={cal} label={`${m.name} calibration`} />
              <figcaption className="mt-3 text-sm text-dim">When it says 30%, it happens about 30% of the time. Points on the dashed line are honest odds; bigger halos, more moments.</figcaption>
            </figure>
          ) : null}
          {by ? (
            <figure className={cn(!cal && "sm:col-span-2")}>
              <ByTimeChart rows={by} unit={byUnit} label={`${m.name} over time against the baseline`} />
              <figcaption className="mt-3 text-sm text-dim">
                {byUnit === "m" ? "Average miss by how far ahead it looks." : m.key === "site" ? "Right call by seconds before the plant." : "Right call by seconds into the round."} The bright line is GHOST, the dashed one the simple rule.
              </figcaption>
            </figure>
          ) : null}
          {imp ? (
            <figure className={cn(!(cal && by) && "sm:col-span-1", cal && by && "sm:col-span-2")}>
              <figcaption className="mb-4 text-sm text-dim">What it leans on most</figcaption>
              <Importance rows={imp} />
            </figure>
          ) : null}
        </div>
      </div>
    </article>
  )
}

function CardFallback({ card }: { card: ModelCard | null }) {
  if (!card) return null
  return (
    <dl className="glass mt-12 divide-y divide-line px-6">
      {card.items.map((it) => (
        <div key={it.label} className="grid gap-4 py-6 md:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] md:items-center md:gap-10">
          <dt className="text-lg">{it.label}</dt>
          <dd className="display num text-6xl">{it.model}</dd>
          <dd className="text-dim">
            vs {it.baseline} for {it.baseline_label}
          </dd>
        </div>
      ))}
    </dl>
  )
}

function Vision({ report }: { report: Report | null }) {
  const v = report?.vision
  return (
    <div className="grid gap-12 lg:grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)]">
      <div className="space-y-5 text-lg text-dim">
        {v ? (
          <p>{v.summary}</p>
        ) : (
          <p>
            A separate experiment: a vision model that watches a player's screen, the actual video, and predicts their next shot and aim. It
            learned to call shots before they happen. It never predicted aim better than assuming the crosshair stays still.
          </p>
        )}
        <p>None of it is used on the rest of this site, which works from the demo file alone.</p>
      </div>
      {v?.rows.length ? (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[30rem] text-left">
            <thead className="text-sm text-faint">
              <tr className="border-b border-line">
                <th className="py-2 pr-4 font-normal" />
                <th className="py-2 pr-4 text-right font-normal">First version</th>
                <th className="py-2 pr-4 text-right font-normal">Without its last input</th>
                <th className="py-2 pr-4 text-right font-normal">Second version</th>
                <th className="py-2 text-right font-normal">Screen blacked out</th>
              </tr>
            </thead>
            <tbody>
              {v.rows.map((r) => (
                <tr key={r.label} className="border-b border-line">
                  <td className="py-3 pr-4">{r.label}</td>
                  <td className="num py-3 pr-4 text-right">{r.v1}</td>
                  <td className="num py-3 pr-4 text-right text-dim">{r.v1_hidden}</td>
                  <td className="num py-3 pr-4 text-right">{r.v2}</td>
                  <td className="num py-3 text-right text-dim">{r.v2_black}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="mt-4 text-sm text-dim">The blacked-out column is the test: if a model still scores without the picture, it was not reading the screen.</p>
        </div>
      ) : null}
    </div>
  )
}
