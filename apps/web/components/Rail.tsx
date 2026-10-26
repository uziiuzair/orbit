"use client"

import Link from "next/link"
import { usePathname } from "next/navigation"

const LENSES = [
  { href: "/", label: "Your Orbit", match: (p: string) => p === "/" || p.startsWith("/v/") },
  { href: "/ventures", label: "Ventures", match: (p: string) => p.startsWith("/ventures") },
]

export default function Rail() {
  const path = usePathname()
  return (
    <nav className="rail">
      <Link className="wordmark" href="/">
        orbit
      </Link>
      <div className="lenses">
        {LENSES.map((l) => (
          <Link key={l.href} className="lens" href={l.href} aria-current={l.match(path) ? "page" : undefined}>
            {l.label}
          </Link>
        ))}
      </div>
    </nav>
  )
}
