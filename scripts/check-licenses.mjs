// D10: fail if any production dependency carries a source-available licence.
// Reads `pnpm -r licenses list --prod --json` on stdin.
const BANNED = /^(Elastic|BUSL|BSL|FSL|PolyForm|SSPL|Commons-Clause)/i
let input = ""
process.stdin.on("data", (d) => (input += d))
process.stdin.on("end", () => {
  const byLicense = JSON.parse(input)
  const bad = Object.entries(byLicense)
    .filter(([license]) => BANNED.test(license))
    .flatMap(([license, pkgs]) => pkgs.map((p) => `${p.name}@${p.versions?.join(",")} (${license})`))
  if (bad.length) {
    console.error("source-available dependencies (docs/08 D10):\n  " + bad.join("\n  "))
    process.exit(1)
  }
  console.log(`licences ok: ${Object.keys(byLicense).join(", ")}`)
})
