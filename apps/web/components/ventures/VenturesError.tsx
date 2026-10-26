import "./roster.css"

/**
 * What every page shows while ventures.yml does not parse: the parser's own
 * words, and where to fix them. Orbit never repairs the file itself.
 */
export default function VenturesError({ error }: { error: string }) {
  const detail = error.replace(/^ventures\.yml has an error: /, "")
  return (
    <div className="page">
      <h1 className="lede">
        ventures.yml <em className="is-quiet">has an error</em>.
      </h1>
      <p className="r-error">
        <code>{detail}</code>
      </p>
      <p className="r-sub">
        Orbit will not write to it until it parses again. Fix it by hand in ~/.orbit/ventures.yml and this page follows.
      </p>
    </div>
  )
}
