// Shared state for the haze behind every page. Components nudge it; the Atmosphere canvas eases toward it.

export interface AtmosphereState {
  /** 0 to 1: the haze parts around the focus point (a file dragged over the page). */
  part: number
  /** Where the haze parts, in viewport fractions (0,0 top left). */
  focus: [number, number]
  /** Number of views asking the haze to hold still (a replay is playing on its own canvas). */
  still: number
}

const state: AtmosphereState = { part: 0, focus: [0.5, 0.6], still: 0 }

export const atmosphere = {
  get: () => state,
  part(v: number, focus?: [number, number]) {
    state.part = v
    if (focus) state.focus = focus
  },
  /** Ask the haze to stop animating while a busy canvas is on screen. Returns the release. */
  hold() {
    state.still++
    let done = false
    return () => {
      if (done) return
      done = true
      state.still = Math.max(0, state.still - 1)
    }
  },
}

export function prefersReducedMotion() {
  return typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches
}
