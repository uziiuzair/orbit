/**
 * UI copy carries no em-dashes, and quotes are shown as copy: a spaced dash reads as a comma.
 * Its own file because client components use it: venture-view imports @orbit/collectors,
 * which brings better-sqlite3 into any browser bundle that imports it.
 */
export function noDash(text: string): string {
  return text.replace(/ [—–] /g, ", ").replace(/\s*—\s*/g, ": ")
}
