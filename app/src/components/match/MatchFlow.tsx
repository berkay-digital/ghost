import { useEffect, useMemo, useRef, useState } from "react"
import type { Analysis, Round } from "@/lib/analysis"
import { roundWinnerTeam, UPSET, winnerPreOdds } from "@/lib/derive"
import { cn } from "@/lib/utils"
import { BUY_LABEL, ctTeam, money, sideOfTeam, SIDE_HEX } from "./helpers"

function useWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null)
  const [w, setW] = useState(0)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const ro = new ResizeObserver(() => setW(el.getBoundingClientRect().width))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  return [ref, w] as const
}

/** Team 1's chance to win through one round, from freeze end to the end, at ~30 points. */
function team1Series(a: Analysis, r: Round): number[] | null {
  const w = r.pred?.win_ct
  if (!w) return null
  const start = Math.max(0, r.frames.time.findIndex((t) => t >= 0))
  const flip = ctTeam(a, r) !== "team1"
  const n = 30
  const out: number[] = []
  for (let k = 0; k < n; k++) {
    const i = Math.round(start + ((w.length - 1 - start) * k) / (n - 1))
    out.push(flip ? 1 - w[i] : w[i])
  }
  return out
}

/**
 * The whole match on one axis. Top: team 1's chance to win, round by round, through every round
 * (colour is the side team 1 played). Under it: who won each round, then each team's equipment.
 */
export function MatchFlow({ analysis, revealed, onRound }: { analysis: Analysis; revealed: (i: number) => boolean; onRound: (i: number) => void }) {
  const [ref, width] = useWidth<HTMLDivElement>()
  const [hover, setHover] = useState<number | null>(null)
  const n = analysis.rounds.length
  const H = width < 640 ? 170 : 240
  const LANE = 44
  const ECO = width < 640 ? 70 : 96
  const total = H + LANE + ECO + 30
  const colW = width / Math.max(1, n)
  const series = useMemo(() => analysis.rounds.map((r) => team1Series(analysis, r)), [analysis])
  const y = (p: number) => 8 + (1 - p) * (H - 16)
  const maxEq = Math.max(20000, ...analysis.rounds.flatMap((r) => (r.economy ? [r.economy.CT.equipment, r.economy.T.equipment] : [0])))
  const t1 = analysis.teams.team1.name
  const t2 = analysis.teams.team2.name

  const hovered = hover != null ? analysis.rounds[hover] : null
  return (
    <div>
      <div ref={ref} className="relative w-full select-none" style={{ height: total }} onMouseLeave={() => setHover(null)}>
        {width > 0 ? (
          <svg width={width} height={total} className="block overflow-visible" role="img" aria-label="Win chance through every round, round winners and equipment">
            <defs>
              <filter id="flow-glow" x="-5%" y="-20%" width="110%" height="140%">
                <feGaussianBlur stdDeviation="2" result="b" />
                <feMerge>
                  <feMergeNode in="b" />
                  <feMergeNode in="SourceGraphic" />
                </feMerge>
              </filter>
              <linearGradient id="flow-fade" x1="0" x2="1" y1="0" y2="0">
                <stop offset="0" stopColor="#efe9dc" stopOpacity="0" />
                <stop offset="0.08" stopColor="#efe9dc" stopOpacity="0.2" />
                <stop offset="0.92" stopColor="#efe9dc" stopOpacity="0.2" />
                <stop offset="1" stopColor="#efe9dc" stopOpacity="0" />
              </linearGradient>
            </defs>
            <line x1={0} x2={width} y1={y(0.5)} y2={y(0.5)} stroke="url(#flow-fade)" strokeDasharray="2 4" />
            {analysis.rounds.map((r, i) => {
              const x0 = i * colW
              const show = revealed(i)
              const s = series[i]
              const side1 = sideOfTeam(analysis, r, "team1")
              const side2 = side1 === "CT" ? "T" : "CT"
              const swap = i > 0 && ctTeam(analysis, r) !== ctTeam(analysis, analysis.rounds[i - 1])
              const pad = Math.min(3, colW * 0.08)
              const px = (k: number) => x0 + pad + ((colW - 2 * pad) * k) / ((s?.length ?? 2) - 1)
              const winnerTeam = roundWinnerTeam(analysis, r)
              const pre = winnerPreOdds(r)
              const upset = pre != null && pre < UPSET
              const eco = r.economy
              const ecoBar = (team: "team1" | "team2", dir: 1 | -1) => {
                if (!eco) return null
                const side = sideOfTeam(analysis, r, team)
                const e = eco[side]
                const h = Math.max(2, (e.equipment / maxEq) * (ECO / 2 - 6))
                const base = H + LANE + 10 + ECO / 2
                const op = e.buy === "full" ? 1 : e.buy === "force" ? 0.6 : e.buy === "pistol" ? 0.85 : 0.28
                return (
                  <rect
                    x={x0 + colW / 2 - Math.min(1.75, colW * 0.08)}
                    y={dir === 1 ? base - h - 2 : base + 2}
                    width={Math.min(3.5, colW * 0.16)}
                    height={h}
                    rx={Math.min(1.75, colW * 0.08)}
                    fill={e.buy === "pistol" ? "#efe9dc" : SIDE_HEX[side]}
                    opacity={op}
                    filter="url(#flow-glow)"
                  />
                )
              }
              return (
                <g
                  key={r.idx}
                  role="button"
                  tabIndex={0}
                  aria-label={`Watch round ${r.number}`}
                  onMouseEnter={() => setHover(i)}
                  onFocus={() => setHover(i)}
                  onBlur={() => setHover(null)}
                  onClick={() => onRound(i)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault()
                      onRound(i)
                    }
                  }}
                  className="cursor-pointer outline-none"
                >
                  <rect x={x0} y={0} width={colW} height={total} rx={4} fill={hover === i ? "rgba(239,233,220,0.05)" : "transparent"} />
                  {swap ? <line x1={x0} x2={x0} y1={0} y2={total - 22} stroke="rgba(239,233,220,0.22)" strokeDasharray="1 5" /> : null}
                  {show && s ? (
                    <>
                      <path
                        d={`M${px(0)},${y(0.5)}${s.map((p, k) => `L${px(k).toFixed(1)},${y(Math.max(0.5, p)).toFixed(1)}`).join("")}L${px(s.length - 1)},${y(0.5)}Z`}
                        fill={SIDE_HEX[side1]}
                        opacity={0.1}
                      />
                      <path
                        d={`M${px(0)},${y(0.5)}${s.map((p, k) => `L${px(k).toFixed(1)},${y(Math.min(0.5, p)).toFixed(1)}`).join("")}L${px(s.length - 1)},${y(0.5)}Z`}
                        fill={SIDE_HEX[side2]}
                        opacity={0.1}
                      />
                      <path d={`M${s.map((p, k) => `${px(k).toFixed(1)},${y(p).toFixed(1)}`).join("L")}`} fill="none" stroke={SIDE_HEX[r.winner]} strokeOpacity={0.35} strokeWidth={3} filter="url(#flow-glow)" />
                      <path d={`M${s.map((p, k) => `${px(k).toFixed(1)},${y(p).toFixed(1)}`).join("L")}`} fill="none" stroke="#efe9dc" strokeWidth={1.1} strokeLinejoin="round" />
                      <circle cx={px(0)} cy={y(s[0])} r={2} fill="#efe9dc" />
                    </>
                  ) : !show ? (
                    <rect x={x0 + pad} y={y(0.5) - 0.5} width={colW - 2 * pad} height={1} fill="rgba(239,233,220,0.18)" />
                  ) : null}
                  {/* Winner lane: team 1 on top, team 2 below. */}
                  {show ? (
                    <>
                      <circle cx={x0 + colW / 2} cy={H + (winnerTeam === "team1" ? 12 : LANE - 12)} r={Math.min(9, colW * 0.5)} fill={SIDE_HEX[r.winner]} opacity={0.18} />
                      <circle
                        cx={x0 + colW / 2}
                        cy={H + (winnerTeam === "team1" ? 12 : LANE - 12)}
                        r={Math.min(3.6, colW * 0.22)}
                        fill={SIDE_HEX[r.winner]}
                        filter="url(#flow-glow)"
                      />
                      {upset ? (
                        <circle cx={x0 + colW / 2} cy={H + (winnerTeam === "team1" ? 12 : LANE - 12)} r={Math.min(9, colW * 0.44)} fill="none" stroke="#efe9dc" strokeWidth={1} />
                      ) : null}
                    </>
                  ) : (
                    <circle cx={x0 + colW / 2} cy={H + LANE / 2} r={1.6} fill="rgba(239,233,220,0.25)" />
                  )}
                  {show || i === 0 || revealed(i - 1) ? ecoBar("team1", 1) : null}
                  {show || i === 0 || revealed(i - 1) ? ecoBar("team2", -1) : null}
                  {colW >= 22 || r.number % 5 === 0 || i === 0 ? (
                    <text x={x0 + colW / 2} y={total - 5} textAnchor="middle" fontSize={13} fontFamily="var(--font-serif)" fontWeight={600} fill={hover === i ? "#efe9dc" : "#8fa3a1"} className="num">
                      {r.number}
                    </text>
                  ) : null}
                </g>
              )
            })}
            <line x1={0} x2={width} y1={H + LANE + 10 + ECO / 2} y2={H + LANE + 10 + ECO / 2} stroke="url(#flow-fade)" />
          </svg>
        ) : null}
        {hovered && hover != null ? (
          <FlowTip analysis={analysis} r={hovered} show={revealed(hover)} left={Math.min(Math.max(0, hover * colW + colW / 2 - 130), width - 260)} />
        ) : null}
      </div>
      <div className="mt-4 flex flex-wrap gap-x-7 gap-y-2 text-sm text-dim">
        <span>
          Above the line: <span className="text-ink">{t1}</span> favoured. Below: <span className="text-ink">{t2}</span>.
        </span>
        <span className="flex items-center gap-2">
          <span className="size-3 rounded-full ring-1 ring-ink/80" /> Upset, the winner started under {Math.round(UPSET * 100)}%
        </span>
        <span>Middle row: round winner, {t1} on top</span>
        <span>Strokes below: equipment, {t1} above the line, bright for a full buy, faint for an eco, ivory for a pistol round</span>
      </div>
    </div>
  )
}

function FlowTip({ analysis, r, show, left }: { analysis: Analysis; r: Round; show: boolean; left: number }) {
  const pre = r.pre_win_ct
  const winner = roundWinnerTeam(analysis, r)
  return (
    <div className="glass pointer-events-none absolute top-2 z-10 w-[260px] rounded-2xl p-4 text-sm" style={{ left }}>
      <p className="serif text-xl">Round {r.number}</p>
      {show ? (
        <>
          <p className="mt-1 text-dim">
            <span className={r.winner === "CT" ? "text-ct" : "text-t"}>{analysis.teams[winner].name}</span> won as {r.winner}, {r.reason.replaceAll("_", " ")}.
          </p>
          {pre != null ? <p className="num text-dim">CT started at {Math.round(pre * 100)}%.</p> : null}
        </>
      ) : (
        <p className="mt-1 text-dim">Hidden until you watch it.</p>
      )}
      {show && r.economy ? (
        <p className={cn("num mt-1 text-faint")}>
          CT {BUY_LABEL[r.economy.CT.buy].toLowerCase()} {money(r.economy.CT.equipment)}, T {BUY_LABEL[r.economy.T.buy].toLowerCase()} {money(r.economy.T.equipment)}
        </p>
      ) : null}
      <p className="mt-1 text-faint">Click to watch</p>
    </div>
  )
}
