// Draws a shareable 1200x630 PNG for a player's match line, in the same haze and light as the site.
import type { Analysis, PlayerStat } from "@/lib/analysis"
import { mapLabel } from "@/lib/analysis"
import { linePaths, loadLines, loadMeta, toImage } from "@/lib/lines"
import { fontsReady, glowSprite, paintLineArt, SANS, SERIF } from "@/components/radar/lineArt"

const C = { ivory: "#efe9dc", dim: "#b4bfba", faint: "#8fa3a1", t: "#ffb35c", ct: "#7fe3ff", rule: "rgba(239,233,220,0.16)" }

function haze(g: CanvasRenderingContext2D, W: number, H: number) {
  const base = g.createLinearGradient(0, 0, 0, H)
  base.addColorStop(0, "#0b2c35")
  base.addColorStop(0.55, "#071e25")
  base.addColorStop(1, "#04141a")
  g.fillStyle = base
  g.fillRect(0, 0, W, H)
  // Soft drifting clouds of haze.
  const blobs: [number, number, number, number][] = [
    [880, 210, 420, 0.22], [1080, 520, 300, 0.14], [260, 120, 380, 0.12], [520, 560, 340, 0.1], [150, 470, 260, 0.08],
  ]
  for (const [x, y, r, a] of blobs) {
    const grad = g.createRadialGradient(x, y, 0, x, y, r)
    grad.addColorStop(0, `rgba(90,160,172,${a})`)
    grad.addColorStop(1, "rgba(90,160,172,0)")
    g.fillStyle = grad
    g.fillRect(0, 0, W, H)
  }
  const vig = g.createRadialGradient(W / 2, H / 2, H * 0.3, W / 2, H / 2, W * 0.75)
  vig.addColorStop(0, "rgba(2,10,14,0)")
  vig.addColorStop(1, "rgba(2,10,14,0.55)")
  g.fillStyle = vig
  g.fillRect(0, 0, W, H)
  // A few motes.
  for (let i = 0; i < 26; i++) {
    const h = (n: number) => {
      const v = Math.sin(i * 12.9898 + n * 78.233) * 43758.5453
      return v - Math.floor(v)
    }
    g.fillStyle = `rgba(210,235,232,${(0.15 + 0.35 * h(3)).toFixed(2)})`
    g.beginPath()
    g.arc(h(1) * W, h(2) * H, 0.8 + 1.2 * h(4), 0, Math.PI * 2)
    g.fill()
  }
}

export async function mvpCardPng(a: Analysis, s: PlayerStat, isMvp: boolean): Promise<Blob> {
  await fontsReady()
  await document.fonts.load(`500 120px ${SERIF}`).catch(() => null)
  const W = 1200
  const H = 630
  const c = document.createElement("canvas")
  c.width = W
  c.height = H
  const g = c.getContext("2d")!
  haze(g, W, H)

  // The map as line art on the right, with the bomb sites lit.
  try {
    const [lines, meta] = await Promise.all([loadLines(a.map), loadMeta(a.map)])
    const P = linePaths(lines)
    const box = { x: 800, y: 46, w: 360, h: 420 }
    const k = Math.min(box.w / P.width, box.h / P.height)
    const ox = box.x + (box.w - P.width * k) / 2
    const oy = box.y + (box.h - P.height * k) / 2
    paintLineArt(g, P, { k, ox, oy, dpr: 1, gain: 0.85 })
    g.globalCompositeOperation = "lighter"
    for (const site of ["A", "B"]) {
      const p = meta.places.find((q) => q.name === `Bombsite${site}`)
      if (!p) continue
      const [ix, iy] = toImage(meta, p.x, p.y)
      const x = ox + ix * k
      const y = oy + iy * k
      g.globalAlpha = 0.5
      g.drawImage(glowSprite("255,179,92"), x - 60, y - 60, 120, 120)
      g.globalAlpha = 1
    }
    g.globalCompositeOperation = "source-over"
    g.font = `600 30px ${SERIF}`
    g.textAlign = "center"
    g.textBaseline = "middle"
    for (const site of ["A", "B"]) {
      const p = meta.places.find((q) => q.name === `Bombsite${site}`)
      if (!p) continue
      const [ix, iy] = toImage(meta, p.x, p.y)
      g.fillStyle = "#ffd29a"
      g.fillText(site, ox + ix * k, oy + iy * k)
    }
  } catch {
    // no line art: the haze alone
  }

  const name = a.players.find((p) => p.id === s.id)?.name ?? `Player ${s.id + 1}`
  g.textAlign = "left"
  g.textBaseline = "alphabetic"
  g.fillStyle = C.dim
  g.font = `500 22px ${SANS}`
  g.fillText(`${mapLabel(a.map)}, ${a.rounds.length} rounds`, 72, 98)
  g.fillStyle = isMvp ? C.t : C.ivory
  g.font = `italic 500 38px ${SERIF}`
  g.fillText(isMvp ? "Match MVP" : "Match line", 72, 152)
  g.save()
  g.shadowColor = "rgba(239,233,220,0.55)"
  g.shadowBlur = 28
  g.fillStyle = "#f8f2e4"
  g.font = `500 124px ${SERIF}`
  g.fillText(name, 64, 272)
  g.restore()

  const cells: [string, string][] = [
    ["Rating", s.rating?.toFixed(2) ?? "n/a"],
    ["Impact", `${(s.impact ?? 0) >= 0 ? "+" : ""}${(s.impact ?? 0).toFixed(1)}%`],
    ["Kills, deaths", `${s.kills}, ${s.deaths}`],
    ["ADR", s.adr.toFixed(0)],
    ["KAST", `${s.kast.toFixed(0)}%`],
  ]
  cells.forEach(([label, value], i) => {
    const x = 72 + i * 150
    const grad = g.createLinearGradient(0, 340, 0, 480)
    grad.addColorStop(0, "rgba(239,233,220,0)")
    grad.addColorStop(0.5, "rgba(239,233,220,0.22)")
    grad.addColorStop(1, "rgba(239,233,220,0)")
    g.fillStyle = grad
    g.fillRect(x, 340, 1, 130)
    g.fillStyle = C.dim
    g.font = `500 17px ${SANS}`
    g.fillText(label, x + 16, 376)
    g.save()
    if (i === 0) {
      g.shadowColor = isMvp ? "rgba(255,179,92,0.6)" : "rgba(239,233,220,0.4)"
      g.shadowBlur = 18
    }
    g.fillStyle = i === 0 && isMvp ? C.t : C.ivory
    g.font = `500 ${value.length > 5 ? 48 : 56}px ${SERIF}`
    g.fillText(value, x + 14, 446)
    g.restore()
  })
  g.fillStyle = C.faint
  g.font = `400 18px ${SANS}`
  g.fillText("Impact is win chance added per round, from the GHOST win model.", 72, 560)

  // Wordmark with the O as a ring of light.
  g.save()
  g.font = `500 36px ${SERIF}`
  g.fillStyle = C.ivory
  g.textAlign = "left"
  const spacing = 6
  const parts = ["G", "H", "O", "S", "T"]
  const widths = parts.map((p) => (p === "O" ? 26 : g.measureText(p).width))
  const total = widths.reduce((x, y) => x + y, 0) + spacing * (parts.length - 1)
  let x = W - 72 - total
  parts.forEach((p, i) => {
    if (p === "O") {
      g.shadowColor = "rgba(127,227,255,0.85)"
      g.shadowBlur = 14
      g.strokeStyle = C.ivory
      g.lineWidth = 2.4
      g.beginPath()
      g.arc(x + 13, 549, 11, 0, Math.PI * 2)
      g.stroke()
      g.shadowBlur = 0
    } else {
      g.fillText(p, x, 562)
    }
    x += widths[i] + spacing
  })
  g.restore()
  return new Promise((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error("Could not draw the card"))), "image/png"))
}

export async function downloadMvpCard(a: Analysis, s: PlayerStat, isMvp: boolean) {
  const blob = await mvpCardPng(a, s, isMvp)
  const url = URL.createObjectURL(blob)
  const link = document.createElement("a")
  link.href = url
  link.download = `ghost-${a.map.replace(/^de_/, "")}-${(a.players.find((p) => p.id === s.id)?.name ?? "player").replace(/\s+/g, "-").toLowerCase()}.png`
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 2000)
}
