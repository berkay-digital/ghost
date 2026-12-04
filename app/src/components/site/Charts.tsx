// Small SVG charts: the model as a glowing ivory line, the simple rule as a dim
// dashed one, hairline grids that fade at the edges.
import { useId } from "react"

const INK = "#efe9dc"
const GREY = "#8fa3a1"
const LINE = "rgba(239,233,220,0.1)"

function Glow({ id }: { id: string }) {
  return (
    <filter id={id} x="-20%" y="-20%" width="140%" height="140%">
      <feGaussianBlur stdDeviation="2.4" result="b" />
      <feMerge>
        <feMergeNode in="b" />
        <feMergeNode in="SourceGraphic" />
      </feMerge>
    </filter>
  )
}

/** Predicted chance against how often it happened. On the diagonal means the odds can be taken at face value. */
export function CalibrationChart({ points, label }: { points: { pred: number; actual: number; n: number }[]; label: string }) {
  const id = useId().replace(/[:«»]/g, "")
  const S = 260
  const P = 30
  const x = (v: number) => P + v * (S - P - 8)
  const y = (v: number) => S - P - v * (S - P - 8)
  const maxN = Math.max(...points.map((p) => p.n))
  return (
    <svg viewBox={`0 0 ${S} ${S}`} className="w-full max-w-[320px] overflow-visible" role="img" aria-label={label}>
      <defs>
        <Glow id={`g-${id}`} />
      </defs>
      {[0, 0.25, 0.5, 0.75, 1].map((v) => (
        <g key={v}>
          <line x1={x(0)} x2={x(1)} y1={y(v)} y2={y(v)} stroke={LINE} />
          <text x={P - 6} y={y(v) + 3.5} fontSize="10" textAnchor="end" fill={GREY}>{Math.round(v * 100)}</text>
          <text x={x(v)} y={S - P + 14} fontSize="10" textAnchor="middle" fill={GREY}>{Math.round(v * 100)}</text>
        </g>
      ))}
      <line x1={x(0)} y1={y(0)} x2={x(1)} y2={y(1)} stroke={GREY} strokeDasharray="2 5" />
      <path d={`M${points.map((p) => `${x(p.pred).toFixed(1)},${y(p.actual).toFixed(1)}`).join("L")}`} fill="none" stroke={INK} strokeWidth="1.3" filter={`url(#g-${id})`} />
      {points.map((p, i) => (
        <g key={i}>
          <circle cx={x(p.pred)} cy={y(p.actual)} r={4 + 7 * Math.sqrt(p.n / maxN)} fill="#8fd3dc" opacity={0.12} />
          <circle cx={x(p.pred)} cy={y(p.actual)} r={1.6 + 2.2 * Math.sqrt(p.n / maxN)} fill={INK} filter={`url(#g-${id})`}>
            <title>{`Said ${Math.round(p.pred * 100)}%, happened ${Math.round(p.actual * 100)}% (${p.n.toLocaleString("en-US")} moments)`}</title>
          </circle>
        </g>
      ))}
      <text x={x(0.5)} y={S - 2} fontSize="10.5" textAnchor="middle" fill={GREY}>Model said (%)</text>
      <text x={9} y={y(0.5)} fontSize="10.5" textAnchor="middle" fill={GREY} transform={`rotate(-90 9 ${y(0.5)})`}>Happened (%)</text>
    </svg>
  )
}

/** Model and baseline across a few moments (accuracy as a share, or error in metres). */
export function ByTimeChart({ rows, label, unit }: { rows: { label: string; model: number; baseline: number }[]; label: string; unit: "%" | "m" }) {
  const id = useId().replace(/[:«»]/g, "")
  const W = 360
  const H = 240
  const P = { l: 38, r: 24, t: 12, b: 34 }
  const vals = rows.flatMap((r) => [r.model, r.baseline])
  const lo = unit === "%" ? Math.max(0, Math.floor((Math.min(...vals) - 0.05) * 10) / 10) : 0
  const hi = unit === "%" ? 1 : Math.ceil(Math.max(...vals) + 0.5)
  const x = (i: number) => P.l + (i / Math.max(1, rows.length - 1)) * (W - P.l - P.r)
  const y = (v: number) => P.t + (1 - (v - lo) / (hi - lo)) * (H - P.t - P.b)
  const ticks = unit === "%" ? [lo, (lo + hi) / 2, hi] : [0, hi / 2, hi]
  const fmt = (v: number) => (unit === "%" ? `${Math.round(v * 100)}%` : `${v.toFixed(1)} m`)
  const line = (k: "model" | "baseline") => `M${rows.map((r, i) => `${x(i).toFixed(1)},${y(r[k]).toFixed(1)}`).join("L")}`
  const area = `${line("model")}L${x(rows.length - 1).toFixed(1)},${y(lo)}L${x(0)},${y(lo)}Z`
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="w-full overflow-visible" role="img" aria-label={label}>
      <defs>
        <Glow id={`g-${id}`} />
        <linearGradient id={`a-${id}`} x1="0" x2="0" y1="0" y2="1">
          <stop offset="0" stopColor="#8fd3dc" stopOpacity="0.16" />
          <stop offset="1" stopColor="#8fd3dc" stopOpacity="0" />
        </linearGradient>
      </defs>
      {ticks.map((v) => (
        <g key={v}>
          <line x1={P.l} x2={W - P.r} y1={y(v)} y2={y(v)} stroke={LINE} />
          <text x={P.l - 7} y={y(v) + 4} fontSize="12" textAnchor="end" fill={GREY}>{unit === "%" ? Math.round(v * 100) : v.toFixed(0)}</text>
        </g>
      ))}
      <path d={area} fill={`url(#a-${id})`} />
      <path d={line("baseline")} fill="none" stroke={GREY} strokeWidth="1.3" strokeDasharray="2 5" strokeLinecap="round" />
      <path d={line("model")} fill="none" stroke={INK} strokeWidth="1.6" filter={`url(#g-${id})`} />
      {rows.map((r, i) => (
        <g key={r.label}>
          <circle cx={x(i)} cy={y(r.baseline)} r="3" fill="#06191f" stroke={GREY} strokeWidth="1.2">
            <title>{`${r.label}: baseline ${fmt(r.baseline)}`}</title>
          </circle>
          <circle cx={x(i)} cy={y(r.model)} r="3.6" fill="#fffaf0" filter={`url(#g-${id})`}>
            <title>{`${r.label}: GHOST ${fmt(r.model)}`}</title>
          </circle>
          <text x={x(i)} y={H - P.b + 20} fontSize="12" textAnchor="middle" fill={GREY}>{r.label.replace(/ in$/, "").replace(/ before$/, "")}</text>
        </g>
      ))}
    </svg>
  )
}

/** What the model leans on most, as share of total split gain: thin lit threads. */
export function Importance({ rows, max = 6 }: { rows: { feature: string; gain: number }[]; max?: number }) {
  const top = rows.slice(0, max)
  const hi = Math.max(...top.map((r) => r.gain))
  return (
    <ol className="space-y-3.5">
      {top.map((r) => (
        <li key={r.feature} className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)_3rem] items-center gap-3 text-sm">
          <span className="truncate text-dim" title={r.feature}>{r.feature}</span>
          <span className="relative h-px bg-white/[0.08]" aria-hidden>
            <span
              className="absolute -top-px left-0 h-[2px] rounded-full bg-ink shadow-[0_0_8px_rgba(239,233,220,0.6)]"
              style={{ width: `${Math.max(3, (r.gain / hi) * 100)}%` }}
            />
          </span>
          <span className="num text-right">{Math.round(r.gain * 100)}%</span>
        </li>
      ))}
    </ol>
  )
}
