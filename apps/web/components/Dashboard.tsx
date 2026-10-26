"use client"

import { useRouter } from "next/navigation"
import type { OrbitEdge } from "@orbit/db"
import type { PlacedVenture } from "../lib/orbit-layout"
import Orbit from "./Orbit"

/** The orbit, full width. A venture opens its own page. */
export default function Dashboard({ ventures, edges }: { ventures: PlacedVenture[]; edges: OrbitEdge[] }) {
  const router = useRouter()
  return (
    <div className="orbit-body">
      <div className="view-col">
        <header className="view-head">
          <span>The orbit</span>
          <span className="view-head-note">Distance = recency · Drift = silence</span>
        </header>
        <Orbit ventures={ventures} edges={edges} selectedId={null} onSelect={(id) => router.push(`/v/${id}`)} />
      </div>
    </div>
  )
}
