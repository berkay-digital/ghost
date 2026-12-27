// Loaders for the static files the app reads, with small in-memory caches.
import type { Analysis, MapMeta, SampleInfo } from "./analysis"
import { dataUrl, loadAnalysis, loadMap } from "./analysis"
import { enrich, UPSET, winnerPreOdds } from "./derive"

export interface ModelCard {
  trained_on: number
  tested_on: number
  items: { label: string; model: string; baseline: string; baseline_label: string }[]
}

export interface ReportModel {
  key: string
  name: string
  question: string
  inputs: string[]
  algorithm: string
  metrics: { label: string; model: string; baseline: string; baseline_label: string }[]
  calibration: { pred: number; actual: number; n: number }[] | null
  importance: { feature: string; gain: number }[] | null
  by_time: { label: string; model: number; baseline: number }[] | null
}

export interface Report {
  data: { matches: number; train: number; val: number; test: number; rounds: number; maps: string[]; snapshots: number; player_rows: number }
  models: ReportModel[]
  vision: { summary: string; rows: { label: string; v1: string; v1_hidden: string; v2: string; v2_black: string }[] }
  files: { name: string; size_mb: number; description: string }[]
}

export type MapData = { meta: MapMeta }

const cache = new Map<string, Promise<unknown>>()

function once<T>(key: string, fn: () => Promise<T>): Promise<T> {
  let p = cache.get(key) as Promise<T> | undefined
  if (!p) {
    p = fn()
    // Failed loads can be retried later.
    p.catch(() => cache.delete(key))
    cache.set(key, p)
  }
  return p
}

async function json<T>(url: string): Promise<T | null> {
  try {
    const res = await fetch(url)
    if (!res.ok) return null
    return (await res.json()) as T
  } catch {
    return null
  }
}

export const loadCard = () => once("card", () => json<ModelCard>(dataUrl("/models/card.json")))
export const loadReport = () => once("report", () => json<Report>(dataUrl("/models/report.json")))
export const loadMapData = (map: string) => once(`map:${map}`, () => loadMap(map))

export const MAPS = ["de_ancient", "de_anubis", "de_cache", "de_dust2", "de_inferno", "de_mirage", "de_nuke", "de_overpass"]

/** Summary card for a match, built from the match itself when the index is missing. */
export function sampleInfo(id: string, a: Analysis): SampleInfo {
  const top = [...(a.turning ?? [])].sort((x, y) => Math.abs(y.delta) - Math.abs(x.delta))[0]
  const mvp = a.players.find((p) => p.id === a.mvp)?.name ?? "Player"
  return {
    id,
    map: a.map,
    rounds: a.rounds.length,
    score: a.final ?? { team1: 0, team2: 0 },
    mvp,
    top_swing: top ? { round: a.rounds[top.round]?.number ?? top.round + 1, label: top.label, delta: top.delta } : null,
    scorecard: a.scorecard ?? { calls: 0, hits: 0, by_kind: {} },
    upsets: a.rounds.filter((r) => (winnerPreOdds(r) ?? 1) < UPSET).length,
  }
}

export const loadIndex = () =>
  once("index", async (): Promise<SampleInfo[]> => {
    const list = await json<SampleInfo[]>(dataUrl("/samples/index.json"))
    if (list && list.length) return list
    const fallback = await loadSample("mirage").catch(() => null)
    return fallback ? [sampleInfo("mirage", fallback)] : []
  })

const loadSample = (id: string) =>
  once(`match:${id}`, async () => enrich(await loadAnalysis(dataUrl(`/samples/${encodeURIComponent(id)}.json`))))

/** A match by id: a sample from /samples, or an uploaded demo from the jobs API. */
export async function loadMatch(id: string): Promise<{ analysis: Analysis; map: MapData; sample: boolean }> {
  const index = await loadIndex().catch(() => [] as SampleInfo[])
  const sample = index.some((s) => s.id === id)
  const raw = sample ? await loadAnalysis(dataUrl(`/samples/${encodeURIComponent(id)}.json`)) : await loadAnalysis(`/api/jobs/${encodeURIComponent(id)}/analysis`)
  const map = await loadMapData(raw.map)
  return { analysis: enrich(raw, map.meta), map, sample }
}

export async function loadHero(): Promise<{ analysis: Analysis; map: MapData } | null> {
  try {
    const raw = await once("hero", () => loadAnalysis(dataUrl("/samples/hero.json")))
    const map = await loadMapData(raw.map)
    return { analysis: enrich(raw, map.meta), map }
  } catch {
    return null
  }
}
