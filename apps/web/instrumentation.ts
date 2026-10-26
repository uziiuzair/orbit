/** Next calls this once when the server boots. Live collection runs only in the Node runtime. */
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { startLive } = await import("./lib/live")
    startLive()
  }
}
