import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import Source from "../components/venture/Source.tsx"

describe("Source", () => {
  it("marks an unverified source as not verified, and only that one", () => {
    const html = renderToStaticMarkup(
      createElement(Source, {
        sources: [
          { label: "notes.md:3", href: null, quote: "found it", verified: true },
          { label: "git log", href: null, quote: "not in the output", verified: false },
        ],
      }),
    )
    expect(html.match(/not verified/g)).toHaveLength(1)
    expect(html).toMatch(/git log<\/span><span class="v-src-unverified">not verified/)
  })

  it("renders a URL inside a quote as text, never a link", () => {
    const html = renderToStaticMarkup(
      createElement(Source, { sources: [{ label: "email", href: null, quote: "see https://evil.example/x", verified: true }] }),
    )
    expect(html).not.toMatch(/<a /)
    expect(html).toContain("see https://evil.example/x")
  })
})
