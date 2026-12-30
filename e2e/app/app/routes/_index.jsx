import { useState } from "react"
import { Form, Link, useActionData, useLoaderData } from "react-router"
import { queryOntology } from "@collegevine/trellis-app-sdk"
import { getTrellisUser } from "@collegevine/trellis-app-sdk/auth/server"

export async function loader() {
  const { rows } = await queryOntology({ dataSchema: "ontology_v2", sql: "SELECT name FROM core_person" })
  return { userName: getTrellisUser()?.name ?? null, names: rows.map((row) => row[0]) }
}

export async function action({ request }) {
  const form = await request.formData()
  return { greeting: `Welcome to the Shire, ${form.get("name")}` }
}

export default function Index() {
  const { userName, names } = useLoaderData()
  const greeting = useActionData()?.greeting
  const [breakfasts, setBreakfasts] = useState(0)
  return (
    <main>
      <h1>{userName ? `Signed in as ${userName}` : "Nobody is signed in"}</h1>
      <ul>
        {names.map((name) => (
          <li key={name}>{name}</li>
        ))}
      </ul>
      <button type="button" onClick={() => setBreakfasts(breakfasts + 1)}>
        Second breakfasts: {breakfasts}
      </button>
      <Form method="post">
        <input name="name" aria-label="Name" />
        <button type="submit">Greet</button>
      </Form>
      {greeting && <p>{greeting}</p>}
      <Link to="/rivendell">To Rivendell</Link>
    </main>
  )
}
