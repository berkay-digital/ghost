import { createFileRoute, Link } from "@tanstack/react-router"
import { Check, Copy } from "lucide-react"
import { useEffect, useState } from "react"
import { MapLines } from "@/components/map/MapLines"
import { Footer } from "@/components/site/Footer"
import { Header } from "@/components/site/Header"
import { buttonVariants } from "@/components/ui/button"
import type { Report } from "@/lib/data"
import { loadReport } from "@/lib/data"
import { SITE, seo } from "@/lib/site"
import { cn } from "@/lib/utils"

export const Route = createFileRoute("/model")({
  component: ModelPage,
  head: () => seo("Model", "What is in the GHOST model bundle, how to run it on your own Counter-Strike 2 demos, the licenses, and what happens to uploaded demos.", "/model"),
})

const STEPS = [
  { text: "Get the code.", code: `git clone ${SITE.github ?? ""}.git\ncd ghost` },
  { text: "Install Python 3.12 dependencies with uv. Everything runs on a CPU.", code: "uv sync" },
  { text: "Download the model bundle from GitHub Releases into runs/tactical.", code: `mkdir -p runs/tactical\ncurl -L ${SITE.github ?? ""}/releases/download/v1.0.0/ghost-tactical-models-v1.tar.gz | tar -xz -C runs/tactical` },
  { text: "Read a demo.", code: "uv run python -m ghost.tactical.analyze --demo match.dem --out analysis.json --models runs/tactical --maps app/public/maps" },
]

function ModelPage() {
  const [report, setReport] = useState<Report | null>(null)
  useEffect(() => {
    void loadReport().then(setReport)
  }, [])
  const files = report?.files ?? []
  const total = files.reduce((s, f) => s + f.size_mb, 0)

  return (
    <div className="flex min-h-dvh flex-col">
      <Header />
      <main className="flex-1">
        <section className="wrap relative pb-10 pt-10 sm:pt-16">
          <MapLines
            map="de_nuke"
            gain={0.5}
            trail="CT"
            className="pointer-events-none absolute -top-10 right-[var(--gutter)] hidden aspect-square w-[min(42vw,540px)] opacity-60 [mask-image:radial-gradient(closest-side,black_50%,transparent)] lg:block"
          />
          <h1 className="display glow-ivory relative text-[clamp(4rem,11vw,8.5rem)]">Model</h1>
          <p className="relative mt-8 max-w-[50ch] text-xl leading-relaxed text-dim">
            Everything on this site comes from a handful of small models that run on a laptop CPU. Point them at a demo and you get the same
            analysis file this site reads.
          </p>
          {SITE.github ? (
            <a href={SITE.github} target="_blank" rel="noopener noreferrer" className={cn(buttonVariants({ size: "lg" }), "relative mt-10 h-12 px-7 text-base")}>
              Code on GitHub<span className="sr-only"> (opens in a new tab)</span>
            </a>
          ) : null}
        </section>

        <Block id="bundle" title="What is in the bundle">
          {files.length ? (
            <>
              <p className="max-w-[56ch] text-lg text-dim">
                {files.length} kinds of files, about {Math.round(total)} MB in all. The trees are plain LightGBM text files you can open and read.
              </p>
              <dl className="glass mt-10 divide-y divide-line px-5 sm:px-8">
                {files.map((f) => (
                  <div key={f.name} className="grid gap-3 py-5 md:grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)_minmax(0,1fr)_7.5rem] md:items-center md:gap-8">
                    <dt className="break-all font-medium">{f.name}</dt>
                    <dd className="text-dim">{f.description}</dd>
                    <dd className="relative h-px bg-white/[0.08]" aria-hidden>
                      <span
                        className="absolute -top-px left-0 h-[2px] rounded-full bg-ink shadow-[0_0_8px_rgba(239,233,220,0.6)]"
                        style={{ width: `${Math.max(1.5, (f.size_mb / Math.max(...files.map((x) => x.size_mb))) * 100)}%` }}
                      />
                    </dd>
                    <dd className="num text-dim md:text-right">{f.size_mb < 0.1 ? "under 0.1 MB" : `${f.size_mb.toFixed(1)} MB`}</dd>
                  </div>
                ))}
              </dl>
            </>
          ) : (
            <p className="text-lg text-dim">
              Six models: win odds, site call, next death, next kill for duels, next grenade with its landing spot, and ghost paths for each map.
            </p>
          )}
          <p className="mt-8">
            <Link to="/how-it-works" hash="models" className="text-link">
              What each model does and how accurate it is
            </Link>
          </p>
        </Block>

        {SITE.github ? (
        <Block id="run" title="Run it on your own demos">
          <ol className="max-w-3xl space-y-10">
            {STEPS.map((s, i) => (
              <li key={i} className="grid grid-cols-[2.5rem_minmax(0,1fr)] gap-2">
                <span className="display num text-4xl leading-none text-faint">{i + 1}</span>
                <div>
                  <p className="text-lg">{s.text}</p>
                  {s.code ? <Code text={s.code} /> : null}
                </div>
              </li>
            ))}
          </ol>
          <p className="mt-12 max-w-[60ch] text-lg text-dim">
            The output is one JSON file: every round at four frames a second, kills, grenades and the bomb, the models' predictions for every
            frame, their calls with outcomes, and player ratings. It is the same format the uploads on this site produce.
          </p>
        </Block>
        ) : null}

        <Block id="license" title="License and credit">
          <div className="grid max-w-5xl gap-10 text-lg text-dim md:grid-cols-2">
            <p>
              The models are trained on{" "}
              <a className="text-link" href={SITE.datasetPage} target="_blank" rel="noopener noreferrer">
                {SITE.datasetName}
              </a>{" "}
              by Anirudhh Ramesh, released under{" "}
              <a className="text-link" href={SITE.datasetLicenseUrl} target="_blank" rel="noopener noreferrer">
                {SITE.datasetLicense}
              </a>
              . That makes the models and the sample matches non-commercial: use them for anything except making money. The raw data is on{" "}
              <a className="text-link" href={SITE.dataset} target="_blank" rel="noopener noreferrer">
                Hugging Face
              </a>
              .
            </p>
            <p>
              {SITE.github ? (
                <>
                  The code's license is in the{" "}
                  <a className="text-link" href={SITE.github} target="_blank" rel="noopener noreferrer">
                    GitHub repository
                  </a>
                  .{" "}
                </>
              ) : null}
              Counter-Strike 2 and its maps belong to Valve. GHOST uses no game files: the maps are drawn from player footsteps.
            </p>
          </div>
        </Block>

        <Block id="privacy" title="Privacy">
          <div className="grid max-w-5xl gap-10 text-lg text-dim md:grid-cols-2">
            <p>
              Players are anonymous. Everyone shows up as Player 1 to 10, in pro matches and in your uploads alike, and GHOST never tries to work
              out who anyone is.
            </p>
            <p>
              Your demo file is deleted as soon as it has been read. The analysis is kept for 12 hours so you can come back to it, then it is
              deleted too. Anyone with the link can open it during that time.
            </p>
          </div>
        </Block>
      </main>
      <Footer />
    </div>
  )
}

function Block({ id, title, children }: { id: string; title: string; children: React.ReactNode }) {
  return (
    <section id={id} className="wrap scroll-mt-20 pt-28" aria-labelledby={`${id}-title`}>
      <h2 id={`${id}-title`} className="headline mb-10 text-[clamp(2.6rem,5.5vw,4.4rem)]">
        {title}
      </h2>
      {children}
    </section>
  )
}

function Code({ text }: { text: string }) {
  const [copied, setCopied] = useState(false)
  return (
    <div className="glass-soft mt-4 flex items-start gap-2 rounded-2xl">
      <pre className="scroll-thin min-w-0 flex-1 overflow-x-auto p-4 text-[0.92rem] leading-relaxed">
        <code>{text}</code>
      </pre>
      <button
        type="button"
        onClick={() => {
          void navigator.clipboard?.writeText(text).then(() => {
            setCopied(true)
            window.setTimeout(() => setCopied(false), 1500)
          })
        }}
        className="m-2 grid size-9 shrink-0 place-items-center rounded-md text-dim transition-colors hover:bg-white/10 hover:text-ink"
        aria-label={copied ? "Copied" : "Copy command"}
      >
        {copied ? <Check className="size-4" /> : <Copy className="size-4" />}
      </button>
    </div>
  )
}
