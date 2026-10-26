import { NextResponse } from "next/server"
import { readOrbit } from "../../../lib/data"

export const dynamic = "force-dynamic"

/** GET /api/ventures: every venture with its recency and activity windows (docs/06). */
export function GET() {
  const data = readOrbit()
  if (!data) return NextResponse.json({ error: "no database; run `orbit init`" }, { status: 503 })
  if ("error" in data) return NextResponse.json(data, { status: 503 })
  return NextResponse.json(data)
}
