import { isbot } from "isbot"

// Imports a package that no other route imports, so the browser loads it only
// when the test navigates here.
export default function Rivendell() {
  return (
    <main>
      <h1>Elrond welcomes you</h1>
      <p>{isbot("Googlebot/2.1") && "Bots wait outside"}</p>
    </main>
  )
}
