import type { Metadata, Viewport } from "next"
import type { ReactNode } from "react"
import LiveRefresh from "../components/LiveRefresh"
import Rail from "../components/Rail"
import "./midnight.css"
import "./globals.css"

export const viewport: Viewport = { themeColor: "#0a0f1e", colorScheme: "dark" }

export const metadata: Metadata = {
  title: "Orbit",
  description: "Local-first founder cockpit",
}

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>
        <div className="app">
          <Rail />
          <main className="main">{children}</main>
          <LiveRefresh />
        </div>
      </body>
    </html>
  )
}
