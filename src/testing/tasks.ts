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
  type OperationSpec,
  type OperationSpecs,
  type RoundtripExamples,
  type WireJson,
  type WireRequest
} from "./http.js"

export interface TaskOperations {
  listTasks: FakeOperation<
    { agentId: number; limit?: number; offset?: number },
    TaskPage,
    "unauthorized" | "forbidden" | "not_found" | "service_error"
  >
  createTask: FakeOperation<
    { agentId: number; fields: CreateTaskInput },
    Task,
    "bad_request" | "unauthorized" | "forbidden" | "not_found" | "validation_error"
  >
  getTask: FakeOperation<
    { agentId: number; taskId: number; version?: number },
    Task,
    "unauthorized" | "forbidden" | "not_found"
  >
  updateTask: FakeOperation<
    { agentId: number; taskId: number; fields: TaskFields },
    Task,
    "unauthorized" | "forbidden" | "not_found" | "mission_task" | "validation_error"
  >
  publishTask: FakeOperation<
    { agentId: number; taskId: number },
    Task,
    "unauthorized" | "forbidden" | "not_found" | "mission_task" | "validation_error"
  >
  cancelTask: FakeOperation<
    { agentId: number; taskId: number },
    Task,
    "unauthorized" | "forbidden" | "not_found" | "mission_task" | "validation_error"
  >
}

const TASK_WRITE_ERRORS: OperationSpec<TaskOperations["updateTask"]>["errors"] = {
  unauthorized: 401,
  forbidden: 403,
  not_found: 404,
  mission_task: 409,
  validation_error: 422
}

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
    errors: { unauthorized: 401, forbidden: 403, not_found: 404, service_error: 422 }
  },
  createTask: {
    method: "POST",
    path: "agents/:agentId/tasks",
    decode: (request) => ({
      agentId: Number(request.pathParams.agentId),
      fields: taskFields(request.body()) as CreateTaskInput
    }),
    errors: { bad_request: 400, unauthorized: 401, forbidden: 403, not_found: 404, validation_error: 422 }
  },
  getTask: {
    method: "GET",
    path: "agents/:agentId/tasks/:taskId",
    decode: (request) => compact({ ...taskRef(request), version: optionalNumber(request.query.version) }),
    errors: { unauthorized: 401, forbidden: 403, not_found: 404 }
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
