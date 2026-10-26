/**
 * The Dayline phase for an hour, for the server's first paint. Mirrors
 * `phase()` in components/dayline/DaylineBackground.tsx, which is a client
 * module and cannot be called from a server component. Orbit runs on the
 * founder's own machine, so the server's clock is the founder's clock.
 */
export type Ground = "dawn" | "morning" | "afternoon" | "sunset" | "dusk" | "night"

export function groundFor(h: number): Ground {
  if (h < 5) return "night"
  if (h < 8) return "dawn"
  if (h < 12) return "morning"
  if (h < 16) return "afternoon"
  if (h < 19) return "sunset"
  if (h < 21) return "dusk"
  return "night"
}
