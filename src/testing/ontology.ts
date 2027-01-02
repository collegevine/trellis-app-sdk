import {
  evaluateFunction,
  executeAction,
  queryOntology,
  type ActionReceipt,
  type EvaluateFunctionRequest,
  type ExecuteActionRequest,
  type FunctionEvaluation,
  type OntologyQuery,
  type OntologyQueryResult
} from "../ontology.js"
import {
  compact,
  decodeDate,
  type FakeOperation,
  type OperationSpecs,
  type RoundtripExamples
} from "./http.js"

export interface OntologyOperations {
  queryOntology: FakeOperation<
    OntologyQuery,
    OntologyQueryResult,
    | "bad_request"
    | "ontology_sql_error"
    | "forbidden"
    | "ontology_forbidden"
    | "ontology_not_configured"
    | "ontology_provisioning"
    | "ontology_timeout"
    | "ontology_unavailable"
    | "service_unavailable"
  >
  executeAction: FakeOperation<
    ExecuteActionRequest,
    ActionReceipt,
    | "bad_request"
    | "forbidden"
    | "not_found"
    | "actions_error"
    | "actions_unavailable"
    | "service_unavailable"
    | "actions_timeout"
  >
  evaluateFunction: FakeOperation<
    EvaluateFunctionRequest,
    FunctionEvaluation,
    | "bad_request"
    | "forbidden"
    | "not_found"
    | "functions_error"
    | "functions_unavailable"
    | "service_unavailable"
    | "functions_timeout"
  >
}

// Error codes that came from Action or Function, and Rails forwards them to the App.
const ENTERPRISE_ERROR_STATUSES = [400, 403, 404, 409, 422] as const

export const ONTOLOGY_OPERATIONS: OperationSpecs<OntologyOperations> = {
  queryOntology: {
    method: "POST",
    path: "ontology/query",
    decode: (request) => {
      const { data_schema, sql, max_rows } = request.body()
      return compact({ dataSchema: data_schema, sql, maxRows: max_rows })
    },
    errors: {
      bad_request: 400,
      ontology_sql_error: 400,
      forbidden: 403,
      ontology_forbidden: 403,
      ontology_provisioning: 409,
      ontology_not_configured: 422,
      ontology_unavailable: 500,
      service_unavailable: 503,
      ontology_timeout: 504
    }
  },
  executeAction: {
    method: "POST",
    path: "ontology/actions/execute",
    decode: (request) => {
      const { action, arguments: args, constituent_id } = request.body()
      return compact({
        action: { dataSchema: action.data_schema, key: action.key },
        arguments: compact({
          subject: args.subject,
          params: args.params,
          resources: args.resources,
          asOf: decodeDate(args.as_of),
          idempotencyKey: args.idempotency_key,
          rationale: args.rationale
        }),
        constituentId: constituent_id
      })
    },
    errors: {
      bad_request: 400,
      forbidden: 403,
      not_found: 404,
      actions_error: ENTERPRISE_ERROR_STATUSES,
      actions_unavailable: 500,
      service_unavailable: 503,
      actions_timeout: 504
    }
  },
  evaluateFunction: {
    method: "POST",
    path: "ontology/functions/evaluate",
    decode: (request) => {
      const { function: fn, arguments: args, constituent_id } = request.body()
      return compact({
        function: { dataSchema: fn.data_schema, key: fn.key },
        arguments: compact({
          subject: args.subject,
          hypotheticals: args.hypotheticals,
          asOf: decodeDate(args.as_of)
        }),
        constituentId: constituent_id
      })
    },
    errors: {
      bad_request: 400,
      forbidden: 403,
      not_found: 404,
      functions_error: ENTERPRISE_ERROR_STATUSES,
      functions_unavailable: 500,
      service_unavailable: 503,
      functions_timeout: 504
    }
  }
}

const RECEIPT: ActionReceipt = {
  invocation: "inv_1",
  action: "app_contract_post_note",
  rev: 3,
  state: "succeeded",
  complete_at: "accepted",
  complete: true,
  succeeded: true,
  deduped: false,
  guarantee: "at_most_once"
}

export const ONTOLOGY_ROUNDTRIP_EXAMPLES: RoundtripExamples<OntologyOperations> = {
  queryOntology: [
    {
      run: () =>
        queryOntology({ dataSchema: "ontology_v2", sql: "SELECT name FROM core_person", maxRows: 500 }),
      expectedApiCall: { dataSchema: "ontology_v2", sql: "SELECT name FROM core_person", maxRows: 500 },
      apiResponse: { columns: [{ name: "name", type: "STRING" }], rows: [["Paul Atreides"]], truncated: false }
    },
    {
      label: "without maxRows",
      run: () => queryOntology({ dataSchema: "ontology_v2", sql: "SELECT name FROM core_person" }),
      expectedApiCall: { dataSchema: "ontology_v2", sql: "SELECT name FROM core_person" },
      apiResponse: { columns: [], rows: [], truncated: true }
    }
  ],
  executeAction: [
    {
      run: () =>
        executeAction({
          action: { dataSchema: "ontology_v1", key: "app_contract_post_note" },
          arguments: {
            subject: "person-1",
            params: { note: "Mischief managed" },
            resources: { advisor: { type: "person", id: 7 } },
            asOf: new Date("2026-11-01T12:00:00.000Z"),
            idempotencyKey: "submission-1",
            rationale: "The student asked"
          },
          constituentId: 12
        }),
      expectedApiCall: {
        action: { dataSchema: "ontology_v1", key: "app_contract_post_note" },
        arguments: {
          subject: "person-1",
          params: { note: "Mischief managed" },
          resources: { advisor: { type: "person", id: 7 } },
          asOf: new Date("2026-11-01T12:00:00.000Z"),
          idempotencyKey: "submission-1",
          rationale: "The student asked"
        },
        constituentId: 12
      },
      apiResponse: RECEIPT
    },
    {
      label: "with nulls",
      run: () =>
        executeAction({
          action: { dataSchema: "ontology_v1", key: "app_contract_post_note" },
          arguments: { subject: 5, asOf: null, idempotencyKey: null, rationale: null }
        }),
      expectedApiCall: {
        action: { dataSchema: "ontology_v1", key: "app_contract_post_note" },
        arguments: { subject: 5, asOf: null, idempotencyKey: null, rationale: null }
      },
      apiResponse: RECEIPT
    }
  ],
  evaluateFunction: [
    {
      run: () =>
        evaluateFunction({
          function: { dataSchema: "ontology_v2", key: "person_label" },
          arguments: {
            subject: "p1",
            hypotheticals: { first: "Hypothetical" },
            asOf: new Date("2026-11-01T12:00:00.000Z")
          },
          constituentId: 123
        }),
      expectedApiCall: {
        function: { dataSchema: "ontology_v2", key: "person_label" },
        arguments: {
          subject: "p1",
          hypotheticals: { first: "Hypothetical" },
          asOf: new Date("2026-11-01T12:00:00.000Z")
        },
        constituentId: 123
      },
      apiResponse: { function: "person_label", rev: 2, subject: "p1", result: "Paul Atreides" }
    }
  ]
}
