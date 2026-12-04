import { Link } from "@tanstack/react-router"
import { MapLines } from "@/components/map/MapLines"
import { buttonVariants } from "@/components/ui/button"
import { cn } from "@/lib/utils"
import { Footer } from "./Footer"
import { Header } from "./Header"

export function NotFound() {
  return (
    <div className="flex min-h-dvh flex-col">
      <Header />
      <main className="wrap relative flex flex-1 flex-col justify-center py-16">
        <MapLines
          map="de_dust2"
          gain={0.5}
          trail="CT"
          className="pointer-events-none absolute inset-y-6 right-[var(--gutter)] w-[min(78vw,640px)] opacity-60 [mask-image:radial-gradient(closest-side,black_55%,transparent)]"
        />
        <div className="relative">
          <p className="display glow-ivory num text-[clamp(7rem,24vw,15rem)] leading-none">404</p>
          <h1 className="headline mt-4 text-[clamp(2.2rem,5vw,3.6rem)]">Nobody has walked here.</h1>
          <p className="mt-4 max-w-[44ch] text-lg text-dim">This page does not exist, or the match it pointed to has expired. Uploaded matches are kept for 12 hours.</p>
          <div className="mt-9 flex flex-wrap gap-3">
            <Link to="/" className={cn(buttonVariants({ size: "lg" }), "h-12 px-7 text-base")}>
              Go home
            </Link>
            <Link to="/matches" className={cn(buttonVariants({ size: "lg", variant: "outline" }), "h-12 px-7 text-base")}>
              Watch a pro match
            </Link>
          </div>
        </div>
      </main>
      <Footer />
    </div>
  )
}
