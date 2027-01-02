import {
  createSegmentFromEmails,
  type CreatedSegment,
  type CreateSegmentFromEmailsInput
} from "../segments.js"
import type { FakeOperation, OperationSpecs, RoundtripExamples } from "./http.js"

export interface SegmentOperations {
  createSegmentFromEmails: FakeOperation<
    CreateSegmentFromEmailsInput,
    CreatedSegment,
    | "bad_request"
    | "forbidden"
    | "conflict"
    | "unprocessable_entity"
    | "validation_error"
    | "service_unavailable"
  >
}

export const SEGMENT_OPERATIONS: OperationSpecs<SegmentOperations> = {
  createSegmentFromEmails: {
    method: "POST",
    path: "segments/from-emails",
    decode: (request) => {
      const { name, emails } = request.body()
      return { name, emails }
    },
    errors: {
      bad_request: 400,
      forbidden: 403,
      conflict: 409,
      unprocessable_entity: 422,
      validation_error: 422,
      service_unavailable: 503
    }
  }
}

export const SEGMENT_ROUNDTRIP_EXAMPLES: RoundtripExamples<SegmentOperations> = {
  createSegmentFromEmails: [
    {
      run: () =>
        createSegmentFromEmails({
          name: "Dumbledore's Army",
          emails: ["harry@hogwarts.example", "ron@hogwarts.example"]
        }),
      expectedApiCall: { name: "Dumbledore's Army", emails: ["harry@hogwarts.example", "ron@hogwarts.example"] },
      apiResponse: {
        uid: "seg_dumbledores_army",
        name: "Dumbledore's Army",
        created_at: "2026-11-01T12:00:00Z",
        constituent_count: 2
      }
    }
  ]
}
