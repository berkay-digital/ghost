import { Link } from "@tanstack/react-router"
import { Menu, X } from "lucide-react"
import { useEffect, useState } from "react"
import { NAV, SITE } from "@/lib/site"
import { cn } from "@/lib/utils"

/** GHOST in serif capitals; the O is a ring of light. */
export function Wordmark({ className, size = "md" }: { className?: string; size?: "md" | "lg" }) {
  return (
    <Link to="/" className={cn("group inline-flex items-center text-ink", className)} aria-label="GHOST home">
      <WordmarkText size={size} />
    </Link>
  )
}

export function WordmarkText({ size = "md" }: { size?: "md" | "lg" }) {
  const big = size === "lg"
  return (
    <span aria-hidden className={cn("serif inline-flex items-center font-medium tracking-[0.16em]", big ? "text-[2.6rem]" : "text-[1.42rem]")}>
      GH
      <span
        className={cn(
          "relative mx-[0.08em] inline-block rounded-full border-ink shadow-[0_0_10px_rgba(127,227,255,0.55),inset_0_0_6px_rgba(127,227,255,0.45)] transition-shadow duration-500 group-hover:shadow-[0_0_16px_rgba(127,227,255,0.8),inset_0_0_8px_rgba(127,227,255,0.6)]",
          big ? "size-[0.66em] border-[2.5px]" : "size-[0.64em] border-[1.6px]",
        )}
      />
      ST
    </span>
  )
}

/** Site header. `overlay` floats it over a full-bleed hero. */
export function Header({ overlay = false }: { overlay?: boolean }) {
  const [open, setOpen] = useState(false)

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false)
    window.addEventListener("keydown", onKey)
    document.body.style.overflow = "hidden"
    return () => {
      window.removeEventListener("keydown", onKey)
      document.body.style.overflow = ""
    }
  }, [open])

  return (
    <header className={cn("z-30 w-full", overlay ? "absolute inset-x-0 top-0" : "relative")}>
      <div className="wrap flex h-16 items-center justify-between sm:h-20">
        <Wordmark />
        <nav aria-label="Main" className="hidden items-center gap-8 text-[0.95rem] text-dim md:flex">
          {NAV.map((n) => (
            <Link key={n.to} to={n.to} className="transition-colors duration-300 hover:text-ink" activeProps={{ className: "text-ink glow-soft" }}>
              {n.label}
            </Link>
          ))}
          {SITE.github ? (
            <a href={SITE.github} target="_blank" rel="noopener noreferrer" className="transition-colors duration-300 hover:text-ink">
              GitHub<span className="sr-only"> (opens in a new tab)</span>
            </a>
          ) : null}
        </nav>
        <button
          type="button"
          className="-mr-2 grid size-11 place-items-center rounded-full text-ink md:hidden"
          aria-label={open ? "Close menu" : "Open menu"}
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
        >
          {open ? <X className="size-6" /> : <Menu className="size-6" />}
        </button>
      </div>
      {open ? (
        <div className="fixed inset-0 top-16 z-30 bg-[rgba(4,20,26,0.86)] px-[var(--gutter)] pt-8 backdrop-blur-xl md:hidden animate-in fade-in duration-300">
          <nav aria-label="Main" className="flex flex-col gap-3">
            <Link to="/" onClick={() => setOpen(false)} className="headline py-1 text-5xl text-dim hover:text-ink" activeOptions={{ exact: true }} activeProps={{ className: "!text-ink" }}>
              Home
            </Link>
            {NAV.map((n) => (
              <Link key={n.to} to={n.to} onClick={() => setOpen(false)} className="headline py-1 text-5xl text-dim hover:text-ink" activeProps={{ className: "!text-ink" }}>
                {n.label}
              </Link>
            ))}
            {SITE.github ? (
              <a href={SITE.github} target="_blank" rel="noopener noreferrer" className="headline py-1 text-5xl text-dim hover:text-ink">
                GitHub<span className="sr-only"> (opens in a new tab)</span>
              </a>
            ) : null}
          </nav>
        </div>
      ) : null}
    </header>
  )
}
