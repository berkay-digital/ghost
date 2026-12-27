// Line art for each map: wall outlines and traffic contours traced from the footstep floor plans
// (ghost/tactical/contours.py). Coordinates are image pixels, the same space as <map>.png and MapMeta.
import { useEffect, useState } from "react"
import { dataUrl, type MapMeta } from "./analysis"

export interface MapLines {
  width: number
  height: number
  walls: string[]
  flow: { level: number; d: string }[]
}

const cache = new Map<string, Promise<unknown>>()

function once<T>(key: string, fn: () => Promise<T>): Promise<T> {
  let p = cache.get(key) as Promise<T> | undefined
  if (!p) {
    p = fn()
    p.catch(() => cache.delete(key))
    cache.set(key, p)
  }
  return p
}

async function getJson<T>(url: string): Promise<T> {
  const res = await fetch(url)
  if (!res.ok) throw new Error(`Could not load ${url} (${res.status})`)
  return (await res.json()) as T
}

export const loadLines = (map: string) => once(`lines:${map}`, () => getJson<MapLines>(dataUrl(`/maps/${map}.lines.json`)))
export const loadMeta = (map: string) => once(`meta:${map}`, () => getJson<MapMeta>(dataUrl(`/maps/${map}.json`)))

/** Line art and map metadata for one map, or null while loading (or when it failed). */
export function useMapArt(map: string | null | undefined) {
  const [art, setArt] = useState<{ map: string; lines: MapLines; meta: MapMeta } | null>(null)
  useEffect(() => {
    if (!map) return
    let live = true
    Promise.all([loadLines(map), loadMeta(map)])
      .then(([lines, meta]) => live && setArt({ map, lines, meta }))
      .catch(() => live && setArt(null))
    return () => {
      live = false
    }
  }, [map])
  return art && art.map === map ? art : null
}

/** Ready-to-stroke Path2D objects for canvas drawing, built once per map. */
export interface LinePaths {
  width: number
  height: number
  walls: Path2D
  /** All wall outlines as one path: fill it with even-odd to get the walkable floor. */
  floor: Path2D
  /** Contours from the outermost (least walked) to the innermost (most walked). */
  flow: { level: number; path: Path2D }[]
}

const built = new WeakMap<MapLines, LinePaths>()

export function linePaths(l: MapLines): LinePaths {
  let p = built.get(l)
  if (!p) {
    const all = l.walls.join(" ")
    const levels = [...new Set(l.flow.map((f) => f.level))].sort((a, b) => a - b)
    p = {
      width: l.width,
      height: l.height,
      walls: new Path2D(all),
      floor: new Path2D(all),
      flow: levels.map((level) => ({ level, path: new Path2D(l.flow.filter((f) => f.level === level).map((f) => f.d).join(" ")) })),
    }
    built.set(l, p)
  }
  return p
}

/** World (game units) to image pixels. */
export function toImage(meta: MapMeta, x: number, y: number): [number, number] {
  return [(x - meta.bounds[0]) * meta.scale, (meta.bounds[3] - y) * meta.scale]
}
