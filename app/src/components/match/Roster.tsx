import { Bomb, Shield, ShieldPlus, Wrench } from "lucide-react"
import type { Analysis, Round, Side } from "@/lib/analysis"
import { at, sample } from "@/lib/analysis"
import { item, shortName } from "@/lib/items"
import { cn } from "@/lib/utils"
import { frameAt, money, playersOnSide } from "./helpers"
import { playerNumber } from "./live"

const UTIL_COLOR: Record<string, string> = { smoke: "var(--smoke)", flash: "var(--flash)", molotov: "var(--fire)", he: "var(--he)" }

/** One side's players: gun, grenades, health, money and the chance of dying in the next 5 s. */
export function Roster({ analysis, round, t, side, selected, onSelect }: {
  analysis: Analysis
  round: Round
  t: number
  side: Side
  selected: number | null
  onSelect: (id: number | null) => void
}) {
  const f = frameAt(round, t)
  const players = playersOnSide(analysis, round, side)
  const risk = round.pred?.death
  const alive = players.filter((p) => at(round.players[String(p.id)]?.alive ?? [0], f)).length
  const rgb = side === "CT" ? "127,227,255" : "255,179,92"
  return (
    <section aria-label={`${side} players`} className="px-2 py-4 sm:px-3">
      <div className="mb-2 flex items-baseline justify-between px-3">
        <h3 className="flex items-baseline gap-2">
          <span className={cn("serif text-2xl leading-none", side === "CT" ? "glow-ct" : "glow-t")}>{side}</span>
          <span className="text-sm text-dim">{alive} alive</span>
        </h3>
        <span className="text-xs text-faint">Death risk, next 5 s</span>
      </div>
      <ul>
        {players.map((p) => {
          const s = round.players[String(p.id)]
          if (!s) return null
          const isAlive = !!at(s.alive, f)
          const hp = Math.round(sample(s.hp, f))
          const wep = at(s.primary, f) || at(s.weapon, f)
          const r = isAlive && risk?.[String(p.id)] ? sample(risk[String(p.id)], f) : 0
          return (
            <li key={p.id}>
              <button
                type="button"
                onClick={() => onSelect(selected === p.id ? null : p.id)}
                aria-pressed={selected === p.id}
                className={cn(
                  "grid w-full grid-cols-[minmax(0,1fr)_4.2rem_5.5rem] items-center gap-3 rounded-xl px-3 py-2 text-left transition-colors",
                  selected === p.id ? "bg-white/[0.08] ring-1 ring-white/15" : "hover:bg-white/[0.05]",
                  !isAlive && "opacity-40",
                )}
              >
                <span className="min-w-0">
                  <span className="flex items-center gap-2">
                    <span
                      className="num grid size-5 shrink-0 place-items-center rounded-full text-[10px] font-semibold text-[#04141a]"
                      style={{ background: `rgb(${rgb})`, boxShadow: isAlive ? `0 0 10px rgba(${rgb},0.6)` : undefined }}
                    >
                      {playerNumber(analysis, p.id)}
                    </span>
                    <span className="truncate font-medium">{p.name}</span>
                    {at(s.bomb, f) ? <Bomb className="size-3.5 shrink-0 text-kill" aria-label="Has the bomb" /> : null}
                    {at(s.kit, f) ? <Wrench className="size-3.5 shrink-0 text-ct" aria-label="Has a defuse kit" /> : null}
                  </span>
                  <span className="mt-1 flex items-center gap-2 pl-7 text-xs text-dim">
                    <span className="truncate" title={item(wep).name}>{isAlive ? shortName(wep) : "Dead"}</span>
                    {isAlive ? (
                      <span className="flex shrink-0 gap-1">
                        {(["smoke", "flash", "molotov", "he"] as const).flatMap((u) =>
                          Array.from({ length: at(s.util[u], f) || 0 }, (_, i) => (
                            <span key={`${u}${i}`} className="size-1.5 rounded-full" style={{ background: UTIL_COLOR[u], boxShadow: `0 0 5px ${UTIL_COLOR[u]}` }} title={u} />
                          )),
                        )}
                      </span>
                    ) : null}
                    <span className="num ml-auto shrink-0 text-faint">{money(at(s.money, f))}</span>
                  </span>
                </span>
                <span className="flex items-center gap-1.5">
                  {at(s.armor, f) > 0 ? at(s.helmet, f) ? <ShieldPlus className="size-3.5 shrink-0 text-dim" aria-label="Armour and helmet" /> : <Shield className="size-3.5 shrink-0 text-dim" aria-label="Armour" /> : <span className="size-3.5" />}
                  <span className={cn("num text-sm font-semibold", hp > 50 ? "text-ink" : hp > 20 ? "text-t" : "text-kill")}>{isAlive ? hp : 0}</span>
                  <span className="text-[10px] text-faint">HP</span>
                </span>
                <span className="flex items-center gap-2">
                  <span className="relative h-px flex-1 bg-white/10">
                    <span
                      className="absolute -top-px left-0 h-[2px] rounded-full bg-kill transition-[width] duration-300"
                      style={{ width: `${r * 100}%`, boxShadow: r > 0.05 ? `0 0 ${4 + 8 * r}px rgba(255,125,134,${0.4 + 0.5 * r})` : undefined }}
                    />
                  </span>
                  <span className={cn("num w-8 text-right text-xs", r >= 0.5 ? "text-kill" : "text-dim")}>{isAlive ? `${Math.round(r * 100)}%` : ""}</span>
                </span>
              </button>
            </li>
          )
        })}
      </ul>
    </section>
  )
}
