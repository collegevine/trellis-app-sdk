import {
  cancelTask,
  createTask,
  getTask,
  listTasks,
  publishTask,
  updateTask,
  type CreateTaskInput,
  type Task,
  type TaskFields,
  type TaskPage
} from "../tasks.js"
import {
  compact,
  decodeDate,
  optionalNumber,
  type FakeOperation,
  type OperationSpecs,
  type RoundtripExamples,
  type WireJson,
  type WireRequest
} from "./http.js"

export interface TaskOperations {
  listTasks: FakeOperation<
    { agentId: number; limit?: number; offset?: number },
    TaskPage,
    "bad_request" | "forbidden" | "not_found" | "service_error" | "service_unavailable"
  >
  createTask: FakeOperation<
    { agentId: number; fields: CreateTaskInput },
    Task,
    "bad_request" | "forbidden" | "not_found" | "validation_error" | "service_unavailable"
  >
  getTask: FakeOperation<
    { agentId: number; taskId: number; version?: number },
    Task,
    "bad_request" | "forbidden" | "not_found" | "service_unavailable"
  >
  updateTask: FakeOperation<
    { agentId: number; taskId: number; fields: TaskFields },
    Task,
    TaskWriteCode
  >
  publishTask: FakeOperation<{ agentId: number; taskId: number }, Task, TaskWriteCode>
  cancelTask: FakeOperation<{ agentId: number; taskId: number }, Task, TaskWriteCode>
}

const TASK_WRITE_ERRORS = {
  bad_request: 400,
  forbidden: 403,
  not_found: 404,
  mission_task: 409,
  validation_error: 422,
  service_unavailable: 503
} as const

type TaskWriteCode = keyof typeof TASK_WRITE_ERRORS

export const TASK_OPERATIONS: OperationSpecs<TaskOperations> = {
  listTasks: {
    method: "GET",
    path: "agents/:agentId/tasks",
    decode: ({ pathParams, query }) =>
      compact({
        agentId: Number(pathParams.agentId),
        limit: optionalNumber(query.limit),
        offset: optionalNumber(query.offset)
      }),
    encode: ({ items, meta }) => ({ data: items, meta }),
    errors: {
      bad_request: 400,
      forbidden: 403,
      not_found: 404,
      service_error: 422,
      service_unavailable: 503
    }
  },
  createTask: {
    method: "POST",
    path: "agents/:agentId/tasks",
    decode: (request) => ({
      agentId: Number(request.pathParams.agentId),
      fields: taskFields(request.body()) as CreateTaskInput
    }),
    errors: {
      bad_request: 400,
      forbidden: 403,
      not_found: 404,
      validation_error: 422,
      service_unavailable: 503
    }
  },
  getTask: {
    method: "GET",
    path: "agents/:agentId/tasks/:taskId",
    decode: (request) => compact({ ...taskRef(request), version: optionalNumber(request.query.version) }),
    errors: { bad_request: 400, forbidden: 403, not_found: 404, service_unavailable: 503 }
  },
  updateTask: {
    method: "PATCH",
    path: "agents/:agentId/tasks/:taskId",
    decode: (request) => ({ ...taskRef(request), fields: taskFields(request.body()) }),
    errors: TASK_WRITE_ERRORS
  },
  publishTask: {
    method: "POST",
    path: "agents/:agentId/tasks/:taskId/publish",
    decode: taskRef,
    errors: TASK_WRITE_ERRORS
  },
  cancelTask: {
    method: "POST",
    path: "agents/:agentId/tasks/:taskId/cancel",
    decode: taskRef,
    errors: TASK_WRITE_ERRORS
  }
}

const TASK: Task = {
  task_id: 7,
  is_mission: false,
  version_id: 70,
  version: 2,
  title: "FAFSA check-in",
  instruction_text: "Ask each student whether their FAFSA is submitted.",
  status: "draft",
  created_at: "2026-11-01T12:00:00Z",
  updated_at: "2026-11-02T12:00:00Z"
}

export const TASK_ROUNDTRIP_EXAMPLES: RoundtripExamples<TaskOperations> = {
  listTasks: [
    {
      run: () => listTasks(42, { limit: 50, offset: 100 }),
      expectedApiCall: { agentId: 42, limit: 50, offset: 100 },
      apiResponse: {
        items: [{ task_id: 7, is_mission: false, version_count: 2, created_at: "2026-11-01T12:00:00Z" }],
        meta: { pagination: { limit: 50, offset: 100, total: 101 } }
      }
    }
  ],
  createTask: [
    {
      run: () =>
        createTask(42, {
          title: "FAFSA check-in",
          instructionText: "Ask each student whether their FAFSA is submitted.",
          startTime: new Date("2026-11-10T14:00:00.000Z"),
          endTime: new Date("2026-12-10T14:00:00.000Z"),
          additionalFilters: { op: "and", rules: [] },
          goalFilters: { op: "or", rules: [] },
          metadata: { source: "Room of Requirement" }
        }),
      expectedApiCall: {
        agentId: 42,
        fields: {
          title: "FAFSA check-in",
          instructionText: "Ask each student whether their FAFSA is submitted.",
          startTime: new Date("2026-11-10T14:00:00.000Z"),
          endTime: new Date("2026-12-10T14:00:00.000Z"),
          additionalFilters: { op: "and", rules: [] },
          goalFilters: { op: "or", rules: [] },
          metadata: { source: "Room of Requirement" }
        }
      },
      apiResponse: TASK
    }
  ],
  getTask: [
    {
      run: () => getTask(42, 7, { version: 2 }),
      expectedApiCall: { agentId: 42, taskId: 7, version: 2 },
      apiResponse: TASK
    }
  ],
  updateTask: [
    {
      run: () => updateTask(42, 7, { endTime: null, metadata: null }),
      expectedApiCall: { agentId: 42, taskId: 7, fields: { endTime: null, metadata: null } },
      apiResponse: TASK
    }
  ],
  publishTask: [{ run: () => publishTask(42, 7), expectedApiCall: { agentId: 42, taskId: 7 }, apiResponse: TASK }],
  cancelTask: [{ run: () => cancelTask(42, 7), expectedApiCall: { agentId: 42, taskId: 7 }, apiResponse: TASK }]
}

function taskRef({ pathParams }: WireRequest): { agentId: number; taskId: number } {
  return { agentId: Number(pathParams.agentId), taskId: Number(pathParams.taskId) }
}

function taskFields(body: WireJson): TaskFields {
  return compact({
    title: body.title,
    instructionText: body.instruction_text,
    startTime: decodeDate(body.start_time),
    endTime: decodeDate(body.end_time),
    additionalFilters: body.additional_filters,
    goalFilters: body.goal_filters,
    metadata: body.metadata
  })
}
