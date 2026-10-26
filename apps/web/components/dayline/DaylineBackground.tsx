"use client"

// Ported from ~/ooozzy/arlo-desktop/app/src/dayline/DaylineBackground.tsx. Keep in
// step with it. The only change: the reduced-motion probe is guarded for SSR.

import { useEffect, useMemo, useRef, useState } from "react"
import "./dayline.css"

/**
 * The Dayline sky. Ported from experiments/dayline-background/dayline.html;
 * canonical spec is ~/ooozzy/arlo/docs/design/DAYLINE.md (arlo wins on conflict).
 *
 * Doctrine, one sentence: time moves the light, the day's shape picks the
 * accent, weather sets the texture. One light source, never in front of the UI.
 *
 * Every layer is pointer-events:none and lives behind the content. In the web
 * demo the layers are position:fixed and clipped with clip-path:inset(0) on the
 * stage; here the window IS the stage, so they are simply absolute within it.
 */

export type Ground = "dawn" | "morning" | "afternoon" | "sunset" | "dusk" | "night"
export type Weather = "clear" | "clouds" | "rain" | "storm" | "snow" | "wind"
export type Mood = "violet" | "coral" | "green" | "turq" | "red"

/** Hour to phase. The ground follows the clock; dark mode is the evening. */
export function phase(h: number): [Ground, string] {
  if (h < 5) return ["night", "night"]
  if (h < 8) return ["dawn", "first light"]
  if (h < 12) return ["morning", "morning"]
  if (h < 16) return ["afternoon", "afternoon"]
  if (h < 19) return ["sunset", "golden hour"]
  if (h < 21) return ["dusk", "dusk"]
  return ["night", "night"]
}

/**
 * Position on the quadratic Bézier P0(13%, 290px) P1(50%, -140px) P2(87%, 290px).
 * Endpoints are pulled inboard so the 6am and 6pm light stays on screen.
 */
function celestial(h: number) {
  const t = h >= 6 && h <= 18 ? (h - 6) / 12 : h > 18 ? (h - 18) / 12 : (h + 6) / 12
  const u = 1 - t
  return {
    x: u * u * 13 + 2 * u * t * 50 + t * t * 87,
    y: u * u * 290 + 2 * u * t * -140 + t * t * 290,
  }
}

/** Deterministic PRNG so the sky is identical between renders and restarts. */
function seeded(seed: number) {
  let s = seed
  return () => (s = (s * 16807) % 2147483647) / 2147483647
}

export interface DaylineProps {
  /** Defaults to the real clock, advancing on its own. */
  hour?: number
  weather?: Weather
  mood?: Mood
  /**
   * The app. It lives INSIDE this wrapper rather than beside it because the
   * ground sets the text, line and accent variables the whole UI reads: the
   * sky and the type are one system, not a backdrop with a page on top.
   */
  children?: React.ReactNode
}

export default function DaylineBackground({
  hour,
  weather = "clear",
  mood = "violet",
  children,
}: DaylineProps) {
  const [clockHour, setClockHour] = useState(() => new Date().getHours())
  const flashRef = useRef<HTMLDivElement>(null)
  const meteorRef = useRef<HTMLDivElement>(null)

  const h = hour ?? clockHour
  const [ground] = phase(h)
  const c = celestial(h)

  const reduced = useMemo(
    () => typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches,
    []
  )

  useEffect(() => {
    if (hour !== undefined) return
    const t = setInterval(() => setClockHour(new Date().getHours()), 60_000)
    return () => clearInterval(t)
  }, [hour])

  /**
   * The same three facts, mirrored onto <html>.
   *
   * dayline.css declares the ground's colour tokens on :root, so they reach
   * anything in the document rather than only this element's subtree. That
   * matters for overlays: Headless UI portals dialogs to document.body, which
   * is outside .dayline, and a dialog rendered there resolved --bg to nothing
   * and painted itself transparent.
   *
   * The attributes stay on .dayline too. The layer rules below are genuinely
   * scoped to this element's children (`.dayline[data-weather="rain"] .sky`),
   * and hoisting those would let the sky leak into anything else that ever
   * borrows a class name.
   */
  useEffect(() => {
    const html = document.documentElement
    html.dataset.ground = ground
    html.dataset.weather = weather
    html.dataset.mood = mood
    return () => {
      delete html.dataset.ground
      delete html.dataset.weather
      delete html.dataset.mood
    }
  }, [ground, weather, mood])

  // Stars, clouds, rain and snow are generated once from a fixed seed: a sky
  // that reshuffles on every render reads as noise rather than weather.
  const layers = useMemo(() => {
    const r = seeded(7)
    const stars = Array.from({ length: 70 }, () => ({
      left: `${(r() * 100).toFixed(1)}%`,
      top: `${(r() * 92).toFixed(1)}%`,
      size: `${(0.6 + r() * 1.2).toFixed(1)}px`,
      delay: `-${(r() * 3.8).toFixed(2)}s`,
    }))
    const clouds = Array.from({ length: 5 }, () => ({
      width: `${(320 + r() * 380) | 0}px`,
      height: `${(90 + r() * 70) | 0}px`,
      left: `${(r() * 80 - 10).toFixed(0)}%`,
      top: `${(4 + r() * 30).toFixed(0)}%`,
      duration: `${(90 + r() * 80).toFixed(0)}s`,
      delay: `-${(r() * 90).toFixed(0)}s`,
    }))
    const drops = Array.from({ length: 56 }, () => ({
      left: `${(r() * 100).toFixed(1)}%`,
      duration: `${(0.9 + r() * 0.7).toFixed(2)}s`,
      delay: `-${(r() * 1.6).toFixed(2)}s`,
    }))
    const flakes = Array.from({ length: 44 }, () => {
      const sz = `${(1.4 + r() * 1.8).toFixed(1)}px`
      return {
        left: `${(r() * 100).toFixed(1)}%`,
        size: sz,
        duration: `${(7 + r() * 7).toFixed(1)}s`,
        delay: `-${(r() * 9).toFixed(1)}s`,
        sway: `${(2.5 + r() * 2.5).toFixed(1)}s`,
      }
    })
    const wisps = Array.from({ length: 9 }, () => ({
      left: `${(r() * 60 - 30).toFixed(0)}%`,
      top: `${(r() * 90).toFixed(0)}%`,
      width: `${(120 + r() * 220) | 0}px`,
      duration: `${(4.5 + r() * 3.5).toFixed(1)}s`,
      delay: `-${(r() * 6).toFixed(1)}s`,
    }))
    return { stars, clouds, drops, flakes, wisps }
  }, [])

  // Meteors: night and dusk only, roughly every 13s. Never under reduce-motion.
  useEffect(() => {
    if (reduced || (ground !== "night" && ground !== "dusk")) return
    let timer: number
    const fire = () => {
      const host = meteorRef.current
      if (host) {
        const el = document.createElement("span")
        el.className = "meteor"
        el.style.left = `${Math.random() * 70}%`
        el.style.top = `${Math.random() * 45}%`
        host.appendChild(el)
        setTimeout(() => el.remove(), 1500)
      }
      timer = window.setTimeout(fire, 6000 + Math.random() * 14000)
    }
    timer = window.setTimeout(fire, 3000 + Math.random() * 8000)
    return () => clearTimeout(timer)
  }, [ground, reduced])

  // Lightning, storm only.
  useEffect(() => {
    if (reduced || weather !== "storm") return
    let timer: number
    const fire = () => {
      const el = flashRef.current
      if (el) {
        el.classList.remove("on")
        void el.offsetWidth // restart the animation
        el.classList.add("on")
      }
      timer = window.setTimeout(fire, 8000 + Math.random() * 14000)
    }
    timer = window.setTimeout(fire, 2000 + Math.random() * 6000)
    return () => clearTimeout(timer)
  }, [weather, reduced])

  return (
    <div className="dayline" data-ground={ground} data-weather={weather} data-mood={mood}>
      <div className="sky-layers" aria-hidden="true">
      {/* 2. Ambient: ONE radial whose centre tracks the orb. No multi-blob washes. */}
      <div
        className="sky"
        style={
          { "--ax": `${c.x}%`, "--ay": `${c.y + 120}px` } as React.CSSProperties
        }
      />

      {/* 4. Stars, then 5. meteors. Texture, never content. */}
      <div className="stars">
        {layers.stars.map((s, i) => (
          <i key={i} style={{ left: s.left, top: s.top, width: s.size, height: s.size, animationDelay: s.delay }} />
        ))}
      </div>
      <div className="meteors" ref={meteorRef} />

      {/* 6. Weather. Overcast steals the colour before any particle appears. */}
      <div className="clouds">
        {layers.clouds.map((c2, i) => (
          <span
            key={i}
            className="cloud"
            style={{
              width: c2.width, height: c2.height, left: c2.left, top: c2.top,
              animationDuration: c2.duration, animationDelay: c2.delay,
            }}
          />
        ))}
      </div>
      <div className="gloom" />
      <div className="rain">
        {layers.drops.map((d, i) => (
          <span key={i} className="drop" style={{ left: d.left, animationDuration: d.duration, animationDelay: d.delay }} />
        ))}
      </div>
      <div className="snowl">
        {layers.flakes.map((f, i) => (
          <span
            key={i}
            className="flake"
            style={{
              left: f.left, width: f.size, height: f.size,
              animationDuration: `${f.duration}, ${f.sway}`,
              animationDelay: `${f.delay}, ${f.delay}`,
            }}
          />
        ))}
      </div>
      <div className="wisps">
        {layers.wisps.map((w, i) => (
          <span
            key={i}
            className="wisp"
            style={{ left: w.left, top: w.top, width: w.width, animationDuration: w.duration, animationDelay: w.delay }}
          />
        ))}
      </div>
      <div className="flash" ref={flashRef} />

      {/* 7. The orb and 8. its reflection. A blurred light, never drawn iconography. */}
      <div className="orb" style={{ left: `${c.x}%`, top: `${c.y}px` }} />
      <div className="mirror" style={{ left: `${c.x}%` }} />

        {/* 3. Grain last in source but composited under content: kills banding. */}
        <div className="grain" />
      </div>

      {children}
    </div>
  )
}
