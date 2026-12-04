import { Link } from "@tanstack/react-router"
import { NAV, SITE } from "@/lib/site"
import { WordmarkText } from "./Header"

export function Footer() {
  return (
    <footer className="relative z-10 mt-32">
      <div className="wrap">
        <div className="rule" />
      </div>
      <div className="wrap grid gap-10 py-14 md:grid-cols-[1fr_auto] md:items-end">
        <div className="max-w-md">
          <Link to="/" className="group inline-flex text-ink" aria-label="GHOST home">
            <WordmarkText size="lg" />
          </Link>
          <p className="mt-5 text-sm text-dim">
            Trained on pro matches from{" "}
            <a className="text-link" href={SITE.datasetPage} target="_blank" rel="noopener noreferrer">
              {SITE.datasetName}
            </a>{" "}
            ({SITE.datasetLicense}). Non-commercial. Counter-Strike 2 belongs to Valve; GHOST is not affiliated with it.
          </p>
        </div>
        <nav aria-label="Footer" className="flex flex-wrap gap-x-8 gap-y-2 text-sm text-dim">
          {NAV.map((n) => (
            <Link key={n.to} to={n.to} className="transition-colors hover:text-ink">
              {n.label}
            </Link>
          ))}
          {SITE.github ? (
            <a href={SITE.github} target="_blank" rel="noopener noreferrer" className="transition-colors hover:text-ink">
              GitHub<span className="sr-only"> (opens in a new tab)</span>
            </a>
          ) : null}
        </nav>
      </div>
    </footer>
  )
}
