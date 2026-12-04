import type { Analysis, MapMeta, Round, Side } from "@/lib/analysis"
import { sample } from "@/lib/analysis"
import { cn } from "@/lib/utils"
import { BUY_LABEL, frameAt, money, nameOf, SIDE_TEXT, winCT } from "./helpers"
import { duelsAt, nadesAt } from "./live"
import { WinChart } from "./WinChart"

export function Section({ title, children, aside, className }: { title: string; children: React.ReactNode; aside?: React.ReactNode; className?: string }) {
  return (
    <section className={cn("px-5 py-5 sm:px-6", className)}>
      <div className="mb-3 flex items-baseline justify-between gap-3">
        <h3 className="serif text-[1.3rem] leading-tight text-ink/90">{title}</h3>
        {aside}
      </div>
      {children}
    </section>
  )
}

/** A thin thread of light for a share from 0 to 1. */
export function Thread({ value, color, className }: { value: number; color: string; className?: string }) {
  return (
    <span className={cn("relative block h-px bg-white/10", className)}>
      <span
        className="absolute -top-px left-0 h-[2px] rounded-full transition-[width] duration-300"
        style={{ width: `${Math.max(0, Math.min(1, value)) * 100}%`, background: color, boxShadow: `0 0 8px ${color}` }}
      />
    </span>
  )
}

const NADE: Record<string, { label: string; color: string }> = {
  smoke: { label: "Smoke", color: "var(--smoke)" },
  flash: { label: "Flash", color: "var(--flash)" },
  he: { label: "HE", color: "var(--he)" },
  molotov: { label: "Molotov", color: "var(--fire)" },
  decoy: { label: "Decoy", color: "var(--smoke)" },
}

export function LivePanel({ analysis, round, t, meta, onSeek, hideFuture, onSelect }: {
  analysis: Analysis
  round: Round
  t: number
  meta: MapMeta
  onSeek: (t: number) => void
  hideFuture: boolean
  onSelect: (id: number) => void
}) {
  const w = winCT(round, t)
  const f = frameAt(round, t)
  const plant = round.events.find((e) => e.type === "planted" && e.t <= t)
  const site = round.pred?.site
  const duels = duelsAt(round, t).slice(0, 3)
  const nades = nadesAt(round, t, meta).slice(0, 3)
  const eco = round.economy
  const c = round.clutch
  const clutchOn = c && t >= c.t
  const who = (id: number) => (
    <button type="button" onClick={() => onSelect(id)} className={cn("font-medium underline-offset-4 hover:underline", SIDE_TEXT[round.sides[String(id)]])}>
      {nameOf(analysis, id)}
    </button>
  )

  return (
    <div className="divide-y divide-line">
      <section className="px-5 pb-4 pt-5 sm:px-6">
        {w != null ? (
          <div className="flex items-baseline justify-between gap-3">
            <span className="display num glow-ct text-[3.6rem] leading-none">
              {Math.round(w * 100)}
              <span className="text-[0.55em]">%</span>
            </span>
            <span className="serif text-xl italic text-dim">vs</span>
            <span className="display num glow-t text-[3.6rem] leading-none">
              {Math.round((1 - w) * 100)}
              <span className="text-[0.55em]">%</span>
            </span>
          </div>
        ) : null}
        <div className="mt-3 flex items-baseline justify-between text-sm">
          <span className="text-dim">Win chance</span>
          <span className="text-faint">{round.pre_win_ct != null ? `CT started at ${Math.round(round.pre_win_ct * 100)}%` : ""}</span>
        </div>
        <div className="mt-2">
          <WinChart analysis={analysis} round={round} t={t} onSeek={onSeek} hideFuture={hideFuture} />
        </div>
      </section>

      {clutchOn && c ? (
        <Section title="Clutch">
          <p className="text-lg">
            {who(c.player)} alone against {c.vs}.
          </p>
          <p className="mt-1 text-sm text-dim">
            The models gave {c.vs === 1 ? "this duel" : `this 1v${c.vs}`} {Math.round(c.p_start * 100)}% when it started.
          </p>
        </Section>
      ) : null}

      <Section title="Bomb site">
        {plant && plant.type === "planted" ? (
          <p className="text-lg">
            Planted at <span className="serif text-2xl font-semibold text-kill">{plant.site ?? "a site"}</span>
            <span className="text-dim"> by {nameOf(analysis, plant.player)}</span>
          </p>
        ) : site && t >= 0 ? (
          <div className="space-y-3">
            {(["A", "B"] as const).map((s) => {
              const p = sample(site[s], f)
              const lit = p >= 0.55
              return (
                <div key={s} className="grid grid-cols-[1.6rem_1fr_3rem] items-center gap-3">
                  <span className={cn("serif text-2xl leading-none", lit ? "glow-t" : "text-dim")}>{s}</span>
                  <Thread value={p} color={lit ? "var(--t)" : "rgba(239,233,220,0.45)"} />
                  <span className="num text-right">{Math.round(p * 100)}%</span>
                </div>
              )
            })}
          </div>
        ) : (
          <p className="text-dim">{t < 0 ? "Freeze time. The call starts when the round does." : "No site call for this round."}</p>
        )}
      </Section>

      <Section title="Duels">
        {duels.length ? (
          <ul className="space-y-2.5">
            {duels.map((d) => {
              const dog = d.fav === d.a ? d.b : d.a
              return (
                <li key={`${d.a}-${d.b}`} className="flex items-baseline justify-between gap-3">
                  <span>
                    {who(d.fav)} <span className="text-faint">favoured over</span> {who(dog)}
                  </span>
                  <span className="num">{Math.round(d.p * 100)}%</span>
                </li>
              )
            })}
          </ul>
        ) : (
          <p className="text-dim">Nobody is close enough to fight.</p>
        )}
      </Section>

      <Section title="Next grenade">
        {nades.length ? (
          <ul className="space-y-2.5">
            {nades.map((n) => (
              <li key={n.player} className="flex items-baseline justify-between gap-3">
                <span className="flex items-baseline gap-2.5">
                  <span
                    className="size-2 shrink-0 translate-y-[-1px] rounded-full"
                    style={{ background: NADE[n.type]?.color ?? "var(--smoke)", boxShadow: `0 0 8px ${NADE[n.type]?.color ?? "var(--smoke)"}` }}
                  />
                  <span>
                    {who(n.player)} <span className="text-dim">{(NADE[n.type]?.label ?? n.type).toLowerCase()}{n.place ? ` at ${n.place}` : ""}</span>
                  </span>
                </span>
                <span className="num">{Math.round(n.p * 100)}%</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-dim">No throw expected right now.</p>
        )}
      </Section>

      {eco ? (
        <Section title="Economy at the start">
          <div className="space-y-4">
            {(["CT", "T"] as Side[]).map((s) => (
              <div key={s} className="grid grid-cols-[2rem_1fr_auto] items-center gap-3">
                <span className={cn("font-semibold", SIDE_TEXT[s])}>{s}</span>
                <span>
                  <span className="block">{BUY_LABEL[eco[s].buy]}</span>
                  <Thread className="mt-2" value={eco[s].equipment / 30000} color={s === "CT" ? "var(--ct)" : "var(--t)"} />
                </span>
                <span className="num text-right text-sm text-dim">
                  {money(eco[s].equipment)} gear
                  <span className="block">{money(eco[s].money)} left</span>
                </span>
              </div>
            ))}
          </div>
        </Section>
      ) : null}
    </div>
  )
}
