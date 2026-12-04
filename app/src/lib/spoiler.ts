import { useCallback, useEffect, useState } from "react"

const KEY = "ghost.spoilerFree"
const EVENT = "ghost:spoiler"

export function readSpoilerFree(): boolean {
  try {
    return localStorage.getItem(KEY) === "1"
  } catch {
    return false
  }
}

/** Spoiler-free mode: hide scores and results until they have been watched. Shared across tabs of the app. */
export function useSpoilerFree(): [boolean, (v: boolean) => void] {
  const [on, setOn] = useState(false)
  useEffect(() => {
    setOn(readSpoilerFree())
    const sync = () => setOn(readSpoilerFree())
    window.addEventListener(EVENT, sync)
    window.addEventListener("storage", sync)
    return () => {
      window.removeEventListener(EVENT, sync)
      window.removeEventListener("storage", sync)
    }
  }, [])
  const set = useCallback((v: boolean) => {
    setOn(v)
    try {
      localStorage.setItem(KEY, v ? "1" : "0")
    } catch {
      // storage blocked: the setting lasts for this page only
    }
    window.dispatchEvent(new Event(EVENT))
  }, [])
  return [on, set]
}

/** Rounds of a match already watched to the end, remembered per match. */
export function useWatched(matchId: string): [Set<number>, (round: number) => void, () => void] {
  const key = `ghost.watched.${matchId}`
  const [set, setSet] = useState<Set<number>>(() => new Set())
  useEffect(() => {
    try {
      const raw = localStorage.getItem(key)
      setSet(new Set(raw ? (JSON.parse(raw) as number[]) : []))
    } catch {
      setSet(new Set())
    }
  }, [key])
  const add = useCallback(
    (r: number) => {
      setSet((prev) => {
        if (prev.has(r)) return prev
        const next = new Set(prev).add(r)
        try {
          localStorage.setItem(key, JSON.stringify([...next]))
        } catch {
          // storage blocked
        }
        return next
      })
    },
    [key],
  )
  const reset = useCallback(() => {
    setSet(new Set())
    try {
      localStorage.removeItem(key)
    } catch {
      // storage blocked
    }
  }, [key])
  return [set, add, reset]
}
