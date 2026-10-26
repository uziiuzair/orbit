import type { Metadata } from "next"
import type { ReactNode } from "react"
import { groundFor } from "../lib/ground"
import "../components/dayline/dayline.css"
import "./globals.css"

export const metadata: Metadata = {
  title: "Orbit",
  description: "Local-first founder cockpit",
}

export default function RootLayout({ children }: { children: ReactNode }) {
  // The ground is set on the server for the first paint, so the page does not
  // flash the default sky before DaylineBackground's effect takes over.
  return (
    <html lang="en" data-ground={groundFor(new Date().getHours())} data-mood="violet" data-weather="clear" suppressHydrationWarning>
      <body>{children}</body>
    </html>
  )
}
