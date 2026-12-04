import { useCallback, useEffect, useRef, useState } from "react"
import { Clapperboard, Square } from "lucide-react"
import type { Analysis } from "@/lib/analysis"
import type { MapData } from "@/lib/data"
import { usePlayback } from "@/lib/usePlayback"
import { Radar } from "@/components/radar/Radar"
import type { Layers } from "@/components/radar/renderer"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { cn } from "@/lib/utils"
import { CallsFeed } from "./CallsFeed"
import { LivePanel } from "./LivePanel"
import { CallBadge, CallToasts, ClutchBanner, KillFeed, RoundEnd } from "./Overlays"
import { Roster } from "./Roster"
import { TopBar } from "./TopBar"
import { Timeline } from "./Timeline"

const LAYER_KEYS: Record<string, keyof Layers> = { p: "ghost", s: "site", g: "nade", d: "risk" }
const LAYER_LABEL: Record<keyof Layers, string> = { ghost: "Ghost paths", site: "Site call", nade: "Grenades", risk: "Duels" }

export function ReplayView({ analysis, map, matchId, initialRound, initialTime, reelStart, watched, onWatched, spoilerFree, onRoundChange }: {
  analysis: Analysis
  map: MapData
  matchId: string
  initialRound: number
  initialTime?: number
  reelStart: boolean
  watched: Set<number>
  onWatched: (i: number) => void
  spoilerFree: boolean
  onRoundChange: (i: number) => void
}) {
  const [roundIdx, setRoundIdx] = useState(initialRound)
  const [selected, setSelected] = useState<number | null>(null)
  const [layers, setLayers] = useState<Layers>({ ghost: true, site: true, nade: true, risk: false })
  const [tab, setTab] = useState("live")
  const pendingSeek = useRef<number | null>(initialTime ?? null)
  const pendingPlay = useRef(true)
  const round = analysis.rounds[roundIdx]
  const last = analysis.rounds.length - 1

  const goRound = useCallback(
    (i: number, play = true) => {
      const n = Math.max(0, Math.min(last, i))
      pendingPlay.current = play
      setRoundIdx(n)
    },
    [last],
  )

  useEffect(() => onRoundChange(roundIdx), [roundIdx, onRoundChange])

  const advance = useRef<number | undefined>(undefined)
  const pb = usePlayback(round, () => {
    onWatched(roundIdx)
    // Keep watching: roll into the next round like a broadcast, after a beat on the result.
    window.clearTimeout(advance.current)
    if (roundIdx < last && reel == null) {
      const from = roundIdx
      advance.current = window.setTimeout(() => goRound(from + 1), 2200)
    }
  })
  // Any change of round (or leaving the page) cancels a pending roll-over.
  useEffect(() => () => window.clearTimeout(advance.current), [roundIdx])

  // After a round change, apply a requested seek or play (usePlayback resets time first).
  useEffect(() => {
    if (pendingSeek.current != null) {
      pb.seek(pendingSeek.current)
      pendingSeek.current = null
    }
    if (pendingPlay.current) {
      pb.setPlaying(true)
      pendingPlay.current = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [round])

  const jump = (r: number, t: number) => {
    if (r === roundIdx) {
      pb.seek(t)
      pb.setPlaying(true)
      return
    }
    pendingSeek.current = t
    pendingPlay.current = true
    setRoundIdx(r)
  }
  const hideRound = spoilerFree && !watched.has(roundIdx)

  // Swings reel: every turning point in match order, 4 s before to 3 s after each.
  const reelList = [...(analysis.turning ?? [])].sort((a, b) => a.round - b.round || a.t - b.t)
  const [reel, setReel] = useState<number | null>(reelStart && reelList.length ? 0 : null)
  useEffect(() => {
    if (reel == null) return
    const s = reelList[reel]
    if (!s) {
      setReel(null)
      return
    }
    pb.setSpeed(1)
    jump(s.round, Math.max(analysis.rounds[s.round].frames.time[0], s.t - 4))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reel])
  useEffect(() => {
    if (reel == null) return
    const s = reelList[reel]
    // Rounds end ~2 s after the last event, so a swing near the end waits for the round end instead.
    if (s && roundIdx === s.round && pb.t >= Math.min(s.t + 3, pb.end - 0.05)) setReel(reel + 1 < reelList.length ? reel + 1 : null)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pb.t])
  const reelItem = reel != null ? reelList[reel] : null

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null
      if (el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.isContentEditable) && (el as HTMLInputElement).type !== "range") return
      if (e.metaKey || e.ctrlKey || e.altKey) return
      const k = e.key.toLowerCase()
      if (k === " ") {
        e.preventDefault()
        pb.setPlaying((p) => !p)
      } else if (k in LAYER_KEYS) {
        setLayers((l) => ({ ...l, [LAYER_KEYS[k]]: !l[LAYER_KEYS[k]] }))
      } else if (k === "arrowright") {
        e.preventDefault()
        pb.seek(pb.timeRef.current + 5)
      } else if (k === "arrowleft") {
        e.preventDefault()
        pb.seek(pb.timeRef.current - 5)
      } else if (k === "arrowdown" || k === "n") {
        e.preventDefault()
        goRound(roundIdx + 1)
      } else if (k === "arrowup") {
        e.preventDefault()
        goRound(roundIdx - 1)
      }
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [pb, goRound, roundIdx])

  const tabCount = (round.calls ?? []).filter((c) => c.t <= pb.t).length

  return (
    <div className="flex min-h-dvh flex-col lg:grid lg:h-dvh lg:grid-rows-[auto_minmax(0,1fr)_auto] lg:overflow-hidden">
      <TopBar analysis={analysis} round={round} roundIdx={roundIdx} t={pb.t} matchId={matchId} />
      <div className="contents lg:grid lg:min-h-0 lg:grid-cols-[minmax(0,1fr)_420px] lg:gap-2 lg:pr-4">
        <div className="relative order-1 h-[min(104vw,62svh)] lg:order-none lg:h-auto lg:min-h-[360px]">
          <Radar
            className="absolute inset-0"
            analysis={analysis}
            round={round}
            timeRef={pb.timeRef}
            meta={map.meta}
            selected={selected}
            layers={layers}
            onSelect={setSelected}
          />
          <CallBadge round={round} t={pb.t} />
          <KillFeed analysis={analysis} round={round} t={pb.t} />
          <ClutchBanner analysis={analysis} round={round} t={pb.t} />
          {pb.t < pb.end - 0.5 ? <CallToasts round={round} t={pb.t} /> : null}
          <RoundEnd analysis={analysis} round={round} t={pb.t} />
          {reelItem && pb.t >= reelItem.t - 0.2 ? (
            <div key={`${reelItem.round}-${reelItem.t}`} className="pointer-events-none absolute left-1/2 top-16 -translate-x-1/2 text-center animate-in fade-in zoom-in-95 duration-500">
              <p className="display glow-ivory whitespace-nowrap text-3xl sm:text-5xl">{reelItem.label}</p>
              <p className={cn("num mt-1 text-lg font-medium", reelItem.delta > 0 ? "text-ct" : "text-t")}>
                {reelItem.delta > 0 ? "CT" : "T"} {Math.round((reelItem.delta > 0 ? reelItem.before : 1 - reelItem.before) * 100)}% to{" "}
                {Math.round((reelItem.delta > 0 ? reelItem.after : 1 - reelItem.after) * 100)}%
              </p>
            </div>
          ) : null}
          <div className="absolute bottom-3 right-3 flex flex-wrap justify-end gap-1.5 sm:bottom-4 sm:right-4" role="group" aria-label="Map layers">
            {(Object.keys(LAYER_LABEL) as (keyof Layers)[]).map((k) => (
              <button
                key={k}
                type="button"
                aria-pressed={layers[k]}
                onClick={() => setLayers((l) => ({ ...l, [k]: !l[k] }))}
                className={cn(
                  "rounded-full px-3 py-1.5 text-xs transition-[color,background-color,border-color,box-shadow] duration-300",
                  layers[k]
                    ? "glass-soft !border-[rgba(239,233,220,0.4)] text-ink shadow-[0_0_16px_-4px_rgba(127,227,255,0.5)]"
                    : "glass-soft text-dim hover:text-ink",
                )}
              >
                {LAYER_LABEL[k]}
                <kbd className="ml-1.5 hidden font-sans opacity-60 lg:inline">{Object.entries(LAYER_KEYS).find(([, v]) => v === k)?.[0].toUpperCase()}</kbd>
              </button>
            ))}
          </div>
        </div>

        <aside className="glass order-3 mx-3 mb-4 flex min-h-0 flex-col overflow-hidden lg:order-none lg:mx-0 lg:my-2">
          <Tabs value={tab} onValueChange={(v) => setTab(String(v))} className="flex min-h-0 flex-1 flex-col gap-0">
            <div className="flex items-center justify-between gap-2 border-b border-line px-4 sm:px-5">
              <TabsList variant="line" className="h-12 gap-5">
                <TabsTrigger value="live" className="px-0 text-[0.95rem]">Live</TabsTrigger>
                <TabsTrigger value="calls" className="px-0 text-[0.95rem]">
                  Calls{tabCount ? <span className="num ml-1 text-xs text-faint">{tabCount}</span> : null}
                </TabsTrigger>
                <TabsTrigger value="players" className="px-0 text-[0.95rem]">Players</TabsTrigger>
              </TabsList>
              {reelList.length ? (
                <button
                  type="button"
                  onClick={() => setReel(reel != null ? null : 0)}
                  className={cn(
                    "flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs transition-colors",
                    reel != null ? "btn-lumen" : "btn-quiet text-dim hover:text-ink",
                  )}
                >
                  {reel != null ? <Square className="size-3" /> : <Clapperboard className="size-3.5" />}
                  {reel != null ? `Swing ${reel + 1} of ${reelList.length}` : "Play the swings"}
                </button>
              ) : null}
            </div>
            <TabsContent value="live" className="scroll-thin min-h-0 flex-1 overflow-y-auto">
              <LivePanel analysis={analysis} round={round} t={pb.t} meta={map.meta} onSeek={pb.seek} hideFuture={hideRound} onSelect={setSelected} />
            </TabsContent>
            <TabsContent value="calls" className="scroll-thin min-h-0 flex-1 overflow-y-auto">
              <CallsFeed analysis={analysis} round={round} t={pb.t} onSeek={pb.seek} />
            </TabsContent>
            <TabsContent value="players" className="scroll-thin min-h-0 flex-1 divide-y divide-line overflow-y-auto">
              <Roster analysis={analysis} round={round} t={pb.t} side="CT" selected={selected} onSelect={setSelected} />
              <Roster analysis={analysis} round={round} t={pb.t} side="T" selected={selected} onSelect={setSelected} />
            </TabsContent>
          </Tabs>
        </aside>
      </div>
      <div className="order-2 lg:order-none">
        <Timeline
          analysis={analysis}
          roundIdx={roundIdx}
          onRound={(i) => goRound(i)}
          playing={pb.playing}
          onPlay={pb.setPlaying}
          speed={pb.speed}
          onSpeed={pb.setSpeed}
          t={pb.t}
          start={pb.start}
          end={pb.end}
          onSeek={pb.seek}
          hidden={spoilerFree ? (i) => !watched.has(i) : undefined}
        />
      </div>
    </div>
  )
}
