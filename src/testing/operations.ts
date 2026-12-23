// Every SDK function the fake Trellis App API answers. The fakes of an SDK
// module's functions live at the module's path in this directory, such as
// `missions.ts` for `../missions.ts`.

import { CONFIG_OPERATIONS, CONFIG_ROUNDTRIP_EXAMPLES, type ConfigOperations } from "./config.js"
import {
  CONSTITUENT_PROPERTY_OPERATIONS,
  CONSTITUENT_PROPERTY_ROUNDTRIP_EXAMPLES,
  type ConstituentPropertyOperations
} from "./constituent-properties.js"
import { EXPORT_OPERATIONS, EXPORT_ROUNDTRIP_EXAMPLES, type ExportOperations } from "./exports.js"
import type { OperationSpecs, RoundtripExamples, WireRequest } from "./http.js"
import { LLM_OPERATIONS, LLM_ROUNDTRIP_EXAMPLES, type LlmOperations } from "./llm.js"
import { MISSION_OPERATIONS, MISSION_ROUNDTRIP_EXAMPLES, type MissionOperations } from "./missions.js"
import { ONTOLOGY_OPERATIONS, ONTOLOGY_ROUNDTRIP_EXAMPLES, type OntologyOperations } from "./ontology.js"
import { SEGMENT_OPERATIONS, SEGMENT_ROUNDTRIP_EXAMPLES, type SegmentOperations } from "./segments.js"
import { SLATE_OPERATIONS, SLATE_ROUNDTRIP_EXAMPLES, type SlateOperations } from "./slate.js"
import { TASK_OPERATIONS, TASK_ROUNDTRIP_EXAMPLES, type TaskOperations } from "./tasks.js"
import { TINYBIRD_OPERATIONS, TINYBIRD_ROUNDTRIP_EXAMPLES, type TinybirdOperations } from "./tinybird.js"
import { UPLOAD_OPERATIONS, UPLOAD_ROUNDTRIP_EXAMPLES, type UploadOperations } from "./uploads.js"
import {
  USER_UPLOAD_OPERATIONS,
  USER_UPLOAD_ROUNDTRIP_EXAMPLES,
  type UserUploadOperations
} from "./user-uploads/server.js"

/**
 * Every SDK function that calls the Trellis App API, by name, with what the
 * fake knows about it.
 *
 * Every call the code makes is recorded as an object, which the test can then
 * inspect or assert. Every operation's mock may record its calls differently,
 * depending on what makes sense for that operation, but we generally maintain
 * the following conventions:
 *
 *      - A function that takes one object records that object.
 *      - A function with several arguments records an object keyed by their names.
 *      - When there is an `options` argument, it is spread into the recorded object.
 *      - An optional argument may or may not be present in the recorded object.
 *
 */
export interface FakeOperations
  extends ConfigOperations,
    TinybirdOperations,
    SlateOperations,
    OntologyOperations,
    LlmOperations,
    UploadOperations,
    UserUploadOperations,
    ExportOperations,
    ConstituentPropertyOperations,
    TaskOperations,
    MissionOperations,
    SegmentOperations {}

/** The name of an SDK function the fake answers. */
export type FakeOperationName = keyof FakeOperations

export const OPERATIONS: OperationSpecs<FakeOperations> = {
  ...CONFIG_OPERATIONS,
  ...TINYBIRD_OPERATIONS,
  ...SLATE_OPERATIONS,
  ...ONTOLOGY_OPERATIONS,
  ...LLM_OPERATIONS,
  ...UPLOAD_OPERATIONS,
  ...USER_UPLOAD_OPERATIONS,
  ...EXPORT_OPERATIONS,
  ...CONSTITUENT_PROPERTY_OPERATIONS,
  ...TASK_OPERATIONS,
  ...MISSION_OPERATIONS,
  ...SEGMENT_OPERATIONS
}

export const ROUNDTRIP_EXAMPLES: RoundtripExamples<FakeOperations> = {
  ...CONFIG_ROUNDTRIP_EXAMPLES,
  ...TINYBIRD_ROUNDTRIP_EXAMPLES,
  ...SLATE_ROUNDTRIP_EXAMPLES,
  ...ONTOLOGY_ROUNDTRIP_EXAMPLES,
  ...LLM_ROUNDTRIP_EXAMPLES,
  ...UPLOAD_ROUNDTRIP_EXAMPLES,
  ...USER_UPLOAD_ROUNDTRIP_EXAMPLES,
  ...EXPORT_ROUNDTRIP_EXAMPLES,
  ...CONSTITUENT_PROPERTY_ROUNDTRIP_EXAMPLES,
  ...TASK_ROUNDTRIP_EXAMPLES,
  ...MISSION_ROUNDTRIP_EXAMPLES,
  ...SEGMENT_ROUNDTRIP_EXAMPLES
}

/**
 * The SDK function a request comes from, and the request as its decoder reads
 * it: `request` plus the parameters in the function's path.
 */
export function findOperation(
  method: string,
  path: string,
  request: Omit<WireRequest, "pathParams">
): { name: FakeOperationName; request: WireRequest } | undefined {
  for (const name of Object.keys(OPERATIONS) as FakeOperationName[]) {
    const spec = OPERATIONS[name]
    if (spec.method !== method) continue
    const pathParams = matchPath(spec.path, path)
    if (!pathParams) continue
    const matched = { ...request, pathParams }
    if (!spec.when || spec.when(matched)) return { name, request: matched }
  }
  return undefined
}

function matchPath(template: string, path: string): Record<string, string> | undefined {
  const expected = template.split("/")
  const actual = path.split("/")
  if (expected.length !== actual.length) return undefined

  const params: Record<string, string> = {}
  for (const [index, segment] of expected.entries()) {
    const value = actual[index]!
    if (segment.startsWith(":")) params[segment.slice(1)] = decodeURIComponent(value)
    else if (segment !== value) return undefined
  }
  return params
}
