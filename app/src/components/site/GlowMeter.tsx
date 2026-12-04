import { cn } from "@/lib/utils"

/** Parse "72%", "3.5 m" or "0.86" into a number and its unit. */
export function parseMetric(s: string): { v: number; unit: "%" | "m" | "" } | null {
  const m = s.trim().match(/^(-?[\d.]+)\s*(%|m)?/)
  if (!m) return null
  return { v: Number(m[1]), unit: (m[2] as "%" | "m" | undefined) ?? "" }
}

/** Share of a full bar: percentages out of 100, AUC from 0.5 to 1, distances against the larger of the two. */
export function metricFractions(model: string, baseline: string): [number, number] | null {
  const a = parseMetric(model)
  const b = parseMetric(baseline)
  if (!a || !b) return null
  if (a.unit === "%") return [a.v / 100, b.v / 100]
  if (a.unit === "m") {
    const max = Math.max(a.v, b.v) * 1.08
    return [a.v / max, b.v / max]
  }
  return [(a.v - 0.5) / 0.5, (b.v - 0.5) / 0.5]
}

/** Model against the simple rule as two threads of light: the bright one is GHOST, the dim one the rule. */
export function GlowMeter({ model, baseline, className, color = "var(--ink)" }: { model: string; baseline: string; className?: string; color?: string }) {
  const fr = metricFractions(model, baseline)
  if (!fr) return null
  const [fa, fb] = fr.map((v) => Math.max(0.02, Math.min(1, v)))
  return (
    <div className={cn("flex flex-col gap-2.5", className)} aria-hidden>
      <div className="relative h-px bg-white/[0.08]">
        <span
          className="absolute inset-y-0 left-0 rounded-full"
          style={{ width: `${fa * 100}%`, background: color, boxShadow: `0 0 8px 1px ${color}, 0 0 22px 2px rgba(143,211,220,0.35)`, height: 2, top: -0.5 }}
        />
        <span className="absolute top-1/2 size-[7px] -translate-x-1/2 -translate-y-1/2 rounded-full bg-[#fffaf0] shadow-[0_0_10px_3px_rgba(239,233,220,0.6)]" style={{ left: `${fa * 100}%` }} />
      </div>
      <div className="relative h-px bg-white/[0.06]">
        <span className="absolute inset-y-0 left-0 bg-white/35" style={{ width: `${fb * 100}%` }} />
        <span className="absolute top-1/2 size-[5px] -translate-x-1/2 -translate-y-1/2 rounded-full bg-white/45" style={{ left: `${fb * 100}%` }} />
      </div>
    </div>
  )
}
