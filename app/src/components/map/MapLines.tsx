import { useEffect, useId, useRef, useState } from "react"
import type { MapMeta, Side } from "@/lib/analysis"
import { placeLabel } from "@/lib/analysis"
import { toImage, useMapArt } from "@/lib/lines"
import { cn } from "@/lib/utils"

export interface MapPin {
  /** World units. */
  x: number
  y: number
  side: Side
  label?: string
}

const RGB: Record<Side, string> = { CT: "127,227,255", T: "255,179,92" }

function useSize<T extends Element>() {
  const ref = useRef<T>(null)
  const [size, setSize] = useState({ w: 0, h: 0 })
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const ro = new ResizeObserver(() => {
      const b = el.getBoundingClientRect()
      setSize((s) => (Math.abs(s.w - b.width) < 1 && Math.abs(s.h - b.height) < 1 ? s : { w: b.width, h: b.height }))
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  return [ref, size] as const
}

/**
 * A map as static luminous line art (SVG): glowing ivory walls and faint teal traffic contours.
 * `reveal` traces the walls in light from 0 to 1. `trail` adds one wisp with its ghosts, for decoration.
 */
export function MapLines({ map, className, label, sites = false, callouts = 0, reveal, trail, pins, gain = 1, focusSite }: {
  map: string
  className?: string
  label?: string
  sites?: boolean
  callouts?: number
  reveal?: number
  trail?: Side
  pins?: MapPin[]
  gain?: number
  /** Light one bomb site brighter. */
  focusSite?: "A" | "B"
}) {
  const art = useMapArt(map)
  const [ref, size] = useSize<HTMLDivElement>()
  const id = useId().replace(/[:«»]/g, "")
  if (!art) return <div ref={ref} className={className} aria-hidden={!label} role={label ? "img" : undefined} aria-label={label} />
  const { lines, meta } = art
  const W = lines.width
  const H = lines.height
  // One CSS pixel in map units, so strokes stay hairline-thin at any size.
  const shown = size.w ? Math.min(size.w / W, size.h ? size.h / H : Infinity) : 600 / W
  const u = 1 / Math.max(0.08, shown)
  const traced = reveal == null ? 1 : Math.max(0, Math.min(1, reveal))
  const flowOn = reveal == null ? 1 : Math.max(0, Math.min(1, (traced - 0.45) / 0.55))
  const levels = [...new Set(lines.flow.map((f) => f.level))].sort((a, b) => a - b)
  const siteList = sites ? (["A", "B"] as const).map((s) => ({ s, p: meta.places.find((q) => q.name === `Bombsite${s}`) })).filter((x) => x.p) : []

  return (
    <div ref={ref} className={cn("relative", className)}>
      <svg
        viewBox={`0 0 ${W} ${H}`}
        preserveAspectRatio="xMidYMid meet"
        className="absolute inset-0 h-full w-full overflow-visible"
        role={label ? "img" : undefined}
        aria-label={label}
        aria-hidden={label ? undefined : true}
      >
        <defs>
          <filter id={`glow-${id}`} x="-10%" y="-10%" width="120%" height="120%">
            <feGaussianBlur stdDeviation={3.2 * u} />
          </filter>
          <filter id={`bloom-${id}`} x="-50%" y="-50%" width="200%" height="200%">
            <feGaussianBlur stdDeviation={10 * u} />
          </filter>
          <radialGradient id={`floor-${id}`} cx="50%" cy="45%" r="65%">
            <stop offset="0" stopColor="rgb(120,200,210)" stopOpacity={0.085 * gain} />
            <stop offset="1" stopColor="rgb(90,170,185)" stopOpacity={0.03 * gain} />
          </radialGradient>
        </defs>

        <path d={lines.walls.join(" ")} fill={`url(#floor-${id})`} fillRule="evenodd" style={{ opacity: flowOn, transition: "opacity 1.2s ease" }} />

        <g fill="none" style={{ opacity: flowOn, transition: "opacity 1.4s ease" }}>
          {levels.map((lv, i) => {
            const k = levels.length > 1 ? i / (levels.length - 1) : 1
            return (
              <path
                key={lv}
                d={lines.flow.filter((f) => f.level === lv).map((f) => f.d).join(" ")}
                stroke={`rgb(${Math.round(96 + 50 * k)},${Math.round(196 + 30 * k)},${Math.round(206 + 20 * k)})`}
                strokeOpacity={(0.16 + 0.2 * k) * gain}
                strokeWidth={(0.7 + 0.3 * k) * u}
              />
            )
          })}
        </g>

        <g fill="none" strokeLinejoin="round" strokeLinecap="round">
          <g filter={`url(#glow-${id})`} stroke="rgb(239,233,220)" strokeOpacity={0.75 * gain} strokeWidth={2.4 * u}>
            {lines.walls.map((d, i) => (
              <path key={i} d={d} pathLength={1} strokeDasharray="1 1" style={{ strokeDashoffset: 1 - traced, transition: "stroke-dashoffset 1.6s cubic-bezier(0.22,0.8,0.24,1)" }} />
            ))}
          </g>
          <g stroke="rgb(255,250,238)" strokeOpacity={Math.min(1, 0.95 * gain)} strokeWidth={1.05 * u}>
            {lines.walls.map((d, i) => (
              <path key={i} d={d} pathLength={1} strokeDasharray="1 1" style={{ strokeDashoffset: 1 - traced, transition: "stroke-dashoffset 1.6s cubic-bezier(0.22,0.8,0.24,1)" }} />
            ))}
          </g>
        </g>

        {siteList.map(({ s, p }) => {
          const [x, y] = toImage(meta, p!.x, p!.y)
          const lit = !focusSite || focusSite === s
          return (
            <g key={s} style={{ opacity: flowOn }}>
              <circle cx={x} cy={y} r={70} fill="rgb(255,179,92)" opacity={lit ? 0.16 : 0.06} filter={`url(#bloom-${id})`} />
              <text
                x={x}
                y={y}
                textAnchor="middle"
                dominantBaseline="central"
                fontFamily="var(--font-serif)"
                fontWeight={600}
                fontSize={Math.max(26, 15 * u)}
                fill={lit ? "#ffd29a" : "rgb(239,233,220)"}
                fillOpacity={lit ? 0.95 : 0.55}
                style={{ paintOrder: "stroke" }}
                stroke="rgba(4,20,26,0.7)"
                strokeWidth={3 * u}
              >
                {s}
              </text>
            </g>
          )
        })}

        {callouts > 0 ? <Callouts meta={meta} n={callouts} u={u} /> : null}
        {trail ? <Trail meta={meta} side={trail} u={u} id={id} /> : null}
        {pins?.map((p, i) => {
          const [x, y] = toImage(meta, p.x, p.y)
          return (
            <g key={i}>
              <circle cx={x} cy={y} r={16 * u} fill={`rgb(${RGB[p.side]})`} opacity={0.55} filter={`url(#bloom-${id})`} />
              <circle cx={x} cy={y} r={4.6 * u} fill={`rgb(${RGB[p.side]})`} />
              <circle cx={x} cy={y} r={2 * u} fill="#fffdf6" />
              {p.label ? (
                <text x={x + 8 * u} y={y - 7 * u} fontFamily="var(--font-sans)" fontWeight={600} fontSize={12 * u} fill="rgb(239,233,220)" fillOpacity={0.9} stroke="rgba(4,20,26,0.8)" strokeWidth={3 * u} style={{ paintOrder: "stroke" }}>
                  {p.label}
                </text>
              ) : null}
            </g>
          )
        })}
      </svg>
    </div>
  )
}

function Callouts({ meta, n, u }: { meta: MapMeta; n: number; u: number }) {
  const out: { x: number; y: number; t: string }[] = []
  for (const p of [...meta.places].sort((a, b) => b.n - a.n)) {
    if (out.length >= n) break
    if (/^Bombsite/.test(p.name)) continue
    const [x, y] = toImage(meta, p.x, p.y)
    const t = placeLabel(p.name)
    const w = t.length * 6.2 * u
    if (out.some((o) => Math.abs(o.x - x) < (w + o.t.length * 6.2 * u) / 2 + 6 * u && Math.abs(o.y - y) < 16 * u)) continue
    out.push({ x, y, t })
  }
  return (
    <g fontFamily="var(--font-serif)" fontStyle="italic" fontWeight={500} fontSize={13 * u} textAnchor="middle" dominantBaseline="central">
      {out.map((o) => (
        <text key={o.t} x={o.x} y={o.y} fill="rgb(239,233,220)" fillOpacity={0.62} stroke="rgba(4,20,26,0.75)" strokeWidth={3 * u} style={{ paintOrder: "stroke" }}>
          {o.t}
        </text>
      ))}
    </g>
  )
}

/** A single decorative wisp on its way from spawn toward a site, with its three ghosts ahead. */
function Trail({ meta, side, u, id }: { meta: MapMeta; side: Side; u: number; id: string }) {
  const from = meta.places.find((p) => p.name === (side === "T" ? "TSpawn" : "CTSpawn"))
  const site = meta.places.find((p) => p.name === "BombsiteB") ?? meta.places.find((p) => p.name === "BombsiteA")
  if (!from || !site) return null
  const [ax, ay] = toImage(meta, from.x, from.y)
  const [bx, by] = toImage(meta, site.x, site.y)
  const dx = bx - ax
  const dy = by - ay
  const len = Math.hypot(dx, dy)
  const nx = -dy / len
  const ny = dx / len
  const bend = len * 0.12
  const at = (s: number): [number, number] => {
    const b = Math.sin(Math.PI * s) * bend
    return [ax + dx * s + nx * b, ay + dy * s + ny * b]
  }
  const head = 0.42
  const tail = Array.from({ length: 14 }, (_, i) => at(head - (i / 13) * 0.2))
  const ghosts = [0.5, 0.58, 0.66].map(at)
  const rgb = RGB[side]
  const [hx, hy] = at(head)
  return (
    <g>
      {tail.slice(0, -1).map(([x, y], i) => (
        <line
          key={i}
          x1={x}
          y1={y}
          x2={tail[i + 1][0]}
          y2={tail[i + 1][1]}
          stroke={`rgb(${rgb})`}
          strokeOpacity={0.7 * (1 - i / 13) ** 1.5}
          strokeWidth={(3.4 - 2.6 * (i / 13)) * u}
          strokeLinecap="round"
        />
      ))}
      <path
        d={`M${[at(head), ...ghosts].map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join("L")}`}
        fill="none"
        stroke={`rgb(${rgb})`}
        strokeOpacity={0.25}
        strokeWidth={1 * u}
      />
      {ghosts.map(([x, y], i) => (
        <g key={i} opacity={[0.6, 0.4, 0.25][i]}>
          <circle cx={x} cy={y} r={10 * u} fill={`rgb(${rgb})`} opacity={0.45} filter={`url(#bloom-${id})`} />
          <circle cx={x} cy={y} r={3.8 * u} fill={`rgba(${rgb},0.3)`} stroke={`rgb(${rgb})`} strokeWidth={1 * u} />
        </g>
      ))}
      <circle cx={hx} cy={hy} r={16 * u} fill={`rgb(${rgb})`} opacity={0.55} filter={`url(#bloom-${id})`} />
      <circle cx={hx} cy={hy} r={3.6 * u} fill={`rgb(${rgb})`} />
      <circle cx={hx} cy={hy} r={1.5 * u} fill="#fffdf6" />
    </g>
  )
}
