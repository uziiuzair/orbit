import { mkdirSync } from "node:fs"
import { join } from "node:path"
import pino from "pino"
import { outDir, utcDate } from "@orbit/db"

/** pino to out/<date>/orbit.log, and to stdout as well when running in the foreground. */
export function makeLogger(foreground: boolean) {
  const dir = outDir(utcDate())
  mkdirSync(dir, { recursive: true })
  const file = pino.destination({ dest: join(dir, "orbit.log"), mkdir: true, sync: false })
  return foreground
    ? pino({ level: "info" }, pino.multistream([{ stream: file }, { stream: process.stdout }]))
    : pino({ level: "info" }, file)
}

export type Logger = ReturnType<typeof makeLogger>
