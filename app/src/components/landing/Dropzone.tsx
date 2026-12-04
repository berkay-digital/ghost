import { useEffect, useRef, useState } from "react"
import { Upload } from "lucide-react"
import { Button } from "@/components/ui/button"
import { atmosphere } from "@/lib/atmosphere"
import { cn } from "@/lib/utils"
import { uploadDemo } from "@/lib/upload"

const MAX_MB = 600

/** Drop or pick a CS2 .dem file; shows upload progress and returns the server's job id. */
export function Dropzone({ onUploaded }: { onUploaded: (job: string) => void }) {
  const input = useRef<HTMLInputElement>(null)
  const zone = useRef<HTMLDivElement>(null)
  const [over, setOver] = useState(false)
  const [progress, setProgress] = useState<number | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [file, setFile] = useState<string | null>(null)
  const depth = useRef(0)

  const send = (f: File) => {
    setError(null)
    if (!/\.dem$/i.test(f.name)) {
      setError("That is not a demo. Pick a .dem file from your CS2 replays folder.")
      return
    }
    if (f.size > MAX_MB * 1024 * 1024) {
      setError(`That demo is over ${MAX_MB} MB. Try a single match demo.`)
      return
    }
    setFile(f.name)
    setProgress(0)
    uploadDemo(f, setProgress)
      .then((job) => {
        setProgress(1)
        onUploaded(job)
      })
      .catch((e: Error) => {
        setProgress(null)
        setError(e.message)
      })
  }

  // Dragging a file anywhere over the page parts the haze around the drop zone.
  useEffect(() => {
    const focus = (): [number, number] => {
      const b = zone.current?.getBoundingClientRect()
      if (!b) return [0.5, 0.6]
      return [(b.left + b.width / 2) / window.innerWidth, Math.min(0.95, Math.max(0.05, (b.top + b.height / 2) / window.innerHeight))]
    }
    const enter = (e: DragEvent) => {
      if (!e.dataTransfer?.types.includes("Files")) return
      depth.current++
      setOver(true)
      atmosphere.part(1, focus())
    }
    const leave = () => {
      depth.current = Math.max(0, depth.current - 1)
      if (!depth.current) {
        setOver(false)
        atmosphere.part(0)
      }
    }
    const drop = () => {
      depth.current = 0
      setOver(false)
      atmosphere.part(0)
    }
    window.addEventListener("dragenter", enter)
    window.addEventListener("dragleave", leave)
    window.addEventListener("drop", drop)
    return () => {
      window.removeEventListener("dragenter", enter)
      window.removeEventListener("dragleave", leave)
      window.removeEventListener("drop", drop)
      atmosphere.part(0)
    }
  }, [])

  const busy = progress != null
  const pct = Math.round((progress ?? 0) * 100)
  return (
    <div
      ref={zone}
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault()
        const f = e.dataTransfer.files[0]
        if (f && !busy) send(f)
      }}
      className={cn(
        "glass overflow-hidden p-6 transition-[border-color,box-shadow] duration-500 sm:p-10",
        over && "!border-[rgba(127,227,255,0.6)] !shadow-[inset_0_0_60px_rgba(127,227,255,0.14),0_0_60px_-10px_rgba(127,227,255,0.45)]",
      )}
    >
      <div
        aria-hidden
        className={cn(
          "pointer-events-none absolute inset-0 transition-opacity duration-700",
          over ? "opacity-100" : "opacity-0",
        )}
        style={{ background: "radial-gradient(60% 80% at 50% 50%, rgba(127,227,255,0.12), transparent 70%)" }}
      />
      {busy ? (
        <div aria-live="polite" className="relative">
          <p className="truncate text-sm text-dim">{file}</p>
          <p className="display num glow-ivory mt-2 text-[clamp(4.5rem,12vw,8rem)] leading-none">{pct}%</p>
          <div
            className="relative mt-8 h-px bg-white/10"
            role="progressbar"
            aria-valuenow={pct}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-label="Upload progress"
          >
            <span
              className="absolute -top-px left-0 h-[2px] rounded-full bg-ink shadow-[0_0_10px_2px_rgba(239,233,220,0.55)] transition-[width] duration-300"
              style={{ width: `${pct}%` }}
            />
            <span
              className="absolute top-1/2 size-2 -translate-x-1/2 -translate-y-1/2 rounded-full bg-[#fffaf0] shadow-[0_0_14px_4px_rgba(127,227,255,0.6)] transition-[left] duration-300"
              style={{ left: `${pct}%` }}
            />
          </div>
          <p className="mt-6 text-dim">{pct >= 100 ? "Uploaded. Opening the reader." : "Uploading your demo."}</p>
        </div>
      ) : (
        <div className="relative flex flex-col gap-8 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-start gap-5">
            <span
              aria-hidden
              className={cn(
                "mt-1 hidden size-14 shrink-0 place-items-center rounded-full border border-[rgba(239,233,220,0.3)] text-ink shadow-[0_0_24px_-4px_rgba(127,227,255,0.5),inset_0_0_14px_rgba(127,227,255,0.15)] transition-transform duration-500 sm:grid",
                over && "scale-110",
              )}
            >
              <Upload className="size-5" />
            </span>
            <div>
              <p className="headline text-[clamp(2.1rem,4.6vw,3.3rem)]">{over ? "Let go to upload" : "Drop a .dem file here"}</p>
              <p className="mt-3 max-w-[46ch] text-dim">Any Counter-Strike 2 match demo up to {MAX_MB} MB. You can find yours in the game's replays folder.</p>
            </div>
          </div>
          <Button size="lg" className="h-12 px-7 text-base" onClick={() => input.current?.click()}>
            Choose a demo
          </Button>
        </div>
      )}
      <input
        ref={input}
        type="file"
        accept=".dem"
        className="sr-only"
        tabIndex={-1}
        aria-label="Choose a demo file"
        onChange={(e) => {
          const f = e.target.files?.[0]
          if (f) send(f)
          e.target.value = ""
        }}
      />
      {error ? (
        <p className="relative mt-5 text-kill" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  )
}
