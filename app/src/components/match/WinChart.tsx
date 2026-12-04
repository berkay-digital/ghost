import { useId, useMemo } from "react"
import type { Analysis, GameEvent, Round } from "@/lib/analysis"
import { sample } from "@/lib/analysis"
import { frameAt, nameOf } from "./helpers"

const W = 400
const H = 132
const PAD = { l: 4, r: 8, t: 10, b: 16 }

/** Round win chance over time as a thread of light: ice above the middle (CT), ember below (T). Click to jump. */
export function WinChart({ analysis, round, t, onSeek, hideFuture = false }: {
  analysis: Analysis
  round: Round
  t: number
  onSeek: (t: number) => void
  hideFuture?: boolean
}) {
  const id = useId().replace(/[:«»]/g, "")
  const times = round.frames.time
  const t0 = times[0]
  const t1 = times[times.length - 1]
  const x = (v: number) => PAD.l + ((v - t0) / (t1 - t0)) * (W - PAD.l - PAD.r)
  const y = (p: number) => PAD.t + (1 - p) * (H - PAD.t - PAD.b)
  const win = round.pred?.win_ct

  const path = useMemo(() => {
    if (!win) return null
    const line = `M${win.map((p, i) => `${x(times[i]).toFixed(1)},${y(p).toFixed(1)}`).join("L")}`
    const area = `${line}L${x(t1)},${y(0.5)}L${x(t0)},${y(0.5)}Z`
    return { line, area }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [round])

  const kills = round.events.filter((e): e is Extract<GameEvent, { type: "kill" }> => e.type === "kill")
  const plant = round.events.find((e) => e.type === "planted")
  if (!win) return <p className="py-6 text-sm text-dim">No win odds for this round.</p>
  const now = sample(win, frameAt(round, t))
  const mid = y(0.5)

  return (
    <svg
      viewBox={`0 0 ${W} ${H}`}
      className="h-[132px] w-full cursor-crosshair overflow-visible"
      role="img"
      aria-label="Win chance over the round. Click to jump to a moment."
      onClick={(e) => {
        const b = e.currentTarget.getBoundingClientRect()
        const vx = ((e.clientX - b.left) / b.width) * W
        onSeek(t0 + ((vx - PAD.l) / (W - PAD.l - PAD.r)) * (t1 - t0))
      }}
    >
      <defs>
        <clipPath id={`past-${id}`}>
          <rect x="0" y="-10" width={hideFuture ? x(t) : W} height={H + 20} />
        </clipPath>
        <linearGradient id={`stroke-${id}`} gradientUnits="userSpaceOnUse" x1="0" y1={PAD.t} x2="0" y2={H - PAD.b}>
          <stop offset={(mid - PAD.t) / (H - PAD.t - PAD.b)} stopColor="#7fe3ff" />
          <stop offset={(mid - PAD.t) / (H - PAD.t - PAD.b)} stopColor="#ffb35c" />
        </linearGradient>
        <linearGradient id={`fill-${id}`} gradientUnits="userSpaceOnUse" x1="0" y1={PAD.t} x2="0" y2={H - PAD.b}>
          <stop offset="0" stopColor="#7fe3ff" stopOpacity="0.2" />
          <stop offset={(mid - PAD.t) / (H - PAD.t - PAD.b)} stopColor="#7fe3ff" stopOpacity="0" />
          <stop offset={(mid - PAD.t) / (H - PAD.t - PAD.b)} stopColor="#ffb35c" stopOpacity="0" />
          <stop offset="1" stopColor="#ffb35c" stopOpacity="0.2" />
        </linearGradient>
        <filter id={`glow-${id}`} x="-5%" y="-30%" width="110%" height="160%">
          <feGaussianBlur stdDeviation="2.2" result="b" />
          <feMerge>
            <feMergeNode in="b" />
            <feMergeNode in="SourceGraphic" />
          </feMerge>
        </filter>
      </defs>
      <line x1={PAD.l} x2={W - PAD.r} y1={mid} y2={mid} stroke="rgba(239,233,220,0.14)" strokeDasharray="2 4" />
      <g clipPath={`url(#past-${id})`}>
        <path d={path!.area} fill={`url(#fill-${id})`} />
        <path d={path!.line} fill="none" stroke={`url(#stroke-${id})`} strokeWidth="1.5" filter={`url(#glow-${id})`} strokeLinejoin="round" />
        {kills.map((k, i) => (
          <line key={i} x1={x(k.t)} x2={x(k.t)} y1={H - 9} y2={H - 2} stroke={round.sides[String(k.victim)] === "CT" ? "#7fe3ff" : "#ffb35c"} strokeWidth="1.5" strokeLinecap="round">
            <title>{`${nameOf(analysis, k.attacker)} killed ${nameOf(analysis, k.victim)}`}</title>
          </line>
        ))}
        {plant ? (
          <rect x={x(plant.t) - 2.6} y={H - 8.2} width="5.2" height="5.2" fill="#ff7d86" transform={`rotate(45 ${x(plant.t)} ${H - 5.6})`}>
            <title>Bomb planted</title>
          </rect>
        ) : null}
      </g>
      <line x1={x(t)} x2={x(t)} y1={PAD.t - 6} y2={H - PAD.b + 4} stroke="rgba(239,233,220,0.35)" strokeWidth="1" />
      <circle cx={x(t)} cy={y(now)} r="7" fill={now >= 0.5 ? "#7fe3ff" : "#ffb35c"} opacity="0.25" />
      <circle cx={x(t)} cy={y(now)} r="3.2" fill="#fffaf0" filter={`url(#glow-${id})`} />
    </svg>
  )
}
