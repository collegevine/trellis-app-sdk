import { withoutUndefined } from "../http.js"

/**
 * What the fake knows about one SDK function, as types: `call` is how it
 * records a call to the function for subsequent inspection by the test code.
 * `result` is the mocked response that the test code provides when it mocks a
 * call. `code` is the error codes that the function documents, besides the
 * ones that any function can get.
 */
export interface FakeOperation<Call, Result, Code extends string> {
  call: Call
  result: Result
  code: Code
}

// A JSON request body as the SDK sent it.
export type WireJson = any

/** A request the fake received, as a decoder reads it. */
export interface WireRequest {
  /** The values of the path's `:` segments. */
  pathParams: Record<string, string>
  query: Record<string, string>
  body(): WireJson
  bytes: Uint8Array
  contentType: string
}

/** The JSON a successful response carries. */
export interface WireEnvelope {
  data: unknown
  meta?: unknown
}

/** A spec of how the fake mocks the SDK function. `method`, `path`, and `when` determine which requests it applies to. `decode` and `encode` handle the request and response payloads. */
export interface OperationSpec<Op extends FakeOperation<unknown, unknown, string>> {
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE"

  /**
   * Relative to the API root, such as `agents/:agentId/tasks`. A segment that
   * starts with `:` matches any one segment of the request path, and the
   * `decode` method gets its value in `pathParams`, such as
   * `pathParams["agentId"]`.
   */
  path: string

  /** A predicate to distinguish between functions with the same method and path. */
  when?(request: WireRequest): boolean

  /** Takes the request that the SDK function passed to `fetch` and converts it
   * to a shape describing the call, which the test code will subsequently
   * inspect or assert. */
  decode(request: WireRequest): Op["call"]

  /** Takes the mocked result of the function provided by the test code when it
   * mocked the call, and converts it to the wire response shape, which the SDK
   * function expected `fetch` to return. This function is optional, because in
   * most simple cases it is just `(result) => ({ data: result })`. */
  encode?(result: Op["result"]): WireEnvelope

  /** The status of each documented error code, or the statuses it may have. */
  errors: Record<Op["code"], number | readonly number[]>

  /**
   * Whether the function sends a file as the request body. The proxy in front
   * of the Trellis API refuses a body over 25MB with 413, before the API sees
   * it.
   */
  sendsFile?: true
}

/** How the fake serves each SDK function in `Ops`. */
export type OperationSpecs<
  Ops extends { [Name in keyof Ops]: FakeOperation<unknown, unknown, string> }
> = { [Name in keyof Ops]: OperationSpec<Ops[Name]> }

/**
 * An example call to an SDK function, which the tests run through the fake.
 * When the fake answers with `apiResponse`, `run` has to resolve to it, and
 * the fake has to record `expectedApiCall`.
 */
export interface RoundtripExample<Op extends FakeOperation<unknown, unknown, string>> {
  /** What sets this example apart from the function's others. */
  label?: string
  run(): Promise<Op["result"]>
  expectedApiCall: Op["call"]
  apiResponse: Op["result"]
}

/** The examples of each SDK function in `Ops`, at least one each. */
export type RoundtripExamples<
  Ops extends { [Name in keyof Ops]: FakeOperation<unknown, unknown, string> }
> = { [Name in keyof Ops]: [RoundtripExample<Ops[Name]>, ...RoundtripExample<Ops[Name]>[]] }

export function compact<T extends object>(fields: T): T {
  return withoutUndefined(fields as Record<string, unknown>) as T
}

// Converts a string ISO 8601 date to a Date object, preserving null and undefined.
export function decodeDate<V extends string | null | undefined>(value: V): Date | Exclude<V, string> {
  return typeof value === "string" ? new Date(value) : (value as Exclude<V, string>)
}

export function optionalNumber(value: string | undefined): number | undefined {
  return value === undefined ? undefined : Number(value)
}
