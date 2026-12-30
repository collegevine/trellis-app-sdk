import { createRequestHandler, type ServerBuild } from "react-router"
import { withAuth } from "./auth/rrv7-middleware.js"
import type { FetchHandler } from "./lambda.js"
import { withUploadTickets } from "./user-uploads/endpoint.js"

// The app's RRv7 request handler behind the SDK's own endpoints. The Lambda
// adapter calls it in production, and `startAppServer` calls it in app tests.
export function appRequestHandler(
  build: ServerBuild | (() => Promise<ServerBuild>),
  mode?: string
): FetchHandler {
  return withAuth(
    withUploadTickets( // This endpoint is wrapped in auth on purpose.
      createRequestHandler(build, mode)
    )
  )
}
