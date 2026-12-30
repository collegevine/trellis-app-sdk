import {
  cancelTaskMission,
  checkTaskMissionLaunch,
  checkWorkflowMissionLaunch,
  createTaskMission,
  createWorkflowMission,
  deleteWorkflowMission,
  getMissionOptions,
  getTaskMission,
  getWorkflowMission,
  launchTaskMission,
  launchWorkflowMission,
  listMissions,
  pauseWorkflowMission,
  updateDraftWorkflowMission,
  updateTaskMission,
  updateWorkflowMission,
  type CreateTaskMissionInput,
  type CreateWorkflowMissionInput,
  type GoalFilterInput,
  type ListMissionsOptions,
  type MissionChange,
  type MissionLaunch,
  type MissionLaunchCheck,
  type MissionOptions,
  type MissionPage,
  type MissionSummary,
  type TaskMissionDetail,
  type TaskMissionFields,
  type WorkflowMissionDetail,
  type WorkflowMissionFields
} from "../missions.js"
import {
  compact,
  optionalNumber,
  type FakeOperation,
  type OperationSpecs,
  type RoundtripExamples,
  type WireJson,
  type WireRequest
} from "./http.js"

// What every function that takes a mission's id can get.
const MISSION_LOOKUP_ERRORS = {
  bad_request: 400,
  forbidden: 403,
  not_found: 404,
  service_unavailable: 503
} as const

// A workflow mission can also be multichannel, which an App can't manage.
const WORKFLOW_LOOKUP_ERRORS = { ...MISSION_LOOKUP_ERRORS, unsupported_mission: 422 } as const

// What changing a workflow mission can get, whether it's a draft or not.
const WORKFLOW_EDIT_ERRORS = {
  ...WORKFLOW_LOOKUP_ERRORS,
  audience_locked: 409,
  validation_error: 422,
  unreadable_goal: 422,
  missing_sender: 422,
  ends_before_steps_finish: 422
} as const

type MissionLookupCode = keyof typeof MISSION_LOOKUP_ERRORS
type WorkflowLookupCode = keyof typeof WORKFLOW_LOOKUP_ERRORS
type WorkflowEditCode = keyof typeof WORKFLOW_EDIT_ERRORS

export interface MissionOperations {
  listMissions: FakeOperation<
    ListMissionsOptions,
    MissionPage,
    "bad_request" | "forbidden" | "service_unavailable"
  >
  getMissionOptions: FakeOperation<
    Record<string, never>,
    MissionOptions,
    "forbidden" | "service_unavailable"
  >
  createWorkflowMission: FakeOperation<
    CreateWorkflowMissionInput,
    WorkflowMissionDetail,
    | "bad_request"
    | "forbidden"
    | "not_found"
    | "validation_error"
    | "missing_sender"
    | "blueprint_unavailable"
    | "service_unavailable"
  >
  createTaskMission: FakeOperation<
    CreateTaskMissionInput,
    TaskMissionDetail,
    "bad_request" | "forbidden" | "not_found" | "validation_error" | "service_unavailable"
  >
  getWorkflowMission: FakeOperation<{ id: number }, WorkflowMissionDetail, WorkflowLookupCode>
  updateWorkflowMission: FakeOperation<
    { id: number; fields: WorkflowMissionFields },
    WorkflowMissionDetail,
    WorkflowEditCode
  >
  updateDraftWorkflowMission: FakeOperation<
    { id: number; fields: WorkflowMissionFields },
    WorkflowMissionDetail,
    WorkflowEditCode | "not_draft"
  >
  deleteWorkflowMission: FakeOperation<
    { id: number },
    { mission: Omit<MissionSummary, "status"> },
    WorkflowLookupCode | "not_deletable"
  >
  checkWorkflowMissionLaunch: FakeOperation<{ id: number }, MissionLaunchCheck, WorkflowLookupCode>
  launchWorkflowMission: FakeOperation<
    { id: number },
    MissionLaunch,
    | WorkflowLookupCode
    | "no_school_user"
    | "launch_denied"
    | "not_launchable"
    | "validation_error"
    | "unreadable_goal"
    | "missing_sender"
    | "past_shutoff"
    | "ends_before_steps_finish"
    | "approval_check_failed"
  >
  pauseWorkflowMission: FakeOperation<{ id: number }, MissionChange, WorkflowLookupCode | "not_pausable">
  getTaskMission: FakeOperation<{ id: number }, TaskMissionDetail, MissionLookupCode>
  updateTaskMission: FakeOperation<
    { id: number; fields: TaskMissionFields },
    TaskMissionDetail,
    MissionLookupCode | "not_editable" | "locked_after_launch" | "validation_error"
  >
  checkTaskMissionLaunch: FakeOperation<{ id: number }, MissionLaunchCheck, MissionLookupCode>
  launchTaskMission: FakeOperation<
    { id: number },
    MissionLaunch,
    | MissionLookupCode
    | "no_school_user"
    | "launch_denied"
    | "not_editable"
    | "not_launchable"
    | "launch_blocked"
    | "approval_check_failed"
  >
  cancelTaskMission: FakeOperation<{ id: number }, MissionChange, MissionLookupCode | "not_cancellable">
}

export const MISSION_OPERATIONS: OperationSpecs<MissionOperations> = {
  listMissions: {
    method: "GET",
    path: "missions",
    decode: ({ query }) =>
      compact({
        tab: query.tab,
        kind: query.kind,
        channel: query.channel,
        query: query.query,
        page: optionalNumber(query.page),
        perPage: optionalNumber(query.per_page)
      }) as ListMissionsOptions,
    encode: ({ items, meta }) => ({ data: items, meta }),
    errors: { bad_request: 400, forbidden: 403, service_unavailable: 503 }
  },
  // Ahead of getWorkflowMission, because findOperation takes the first
  // function whose path matches, and `missions/:id` also matches
  // `missions/options`.
  getMissionOptions: {
    method: "GET",
    path: "missions/options",
    decode: () => ({}),
    errors: { forbidden: 403, service_unavailable: 503 }
  },
  createWorkflowMission: {
    method: "POST",
    path: "missions",
    when: (request) => request.body().kind === "workflow",
    decode: (request) => {
      const body = request.body()
      return {
        ...workflowMissionFields(body),
        permissionGroupId: body.permission_group_id
      } as CreateWorkflowMissionInput
    },
    errors: {
      bad_request: 400,
      forbidden: 403,
      not_found: 404,
      validation_error: 422,
      missing_sender: 422,
      blueprint_unavailable: 503,
      service_unavailable: 503
    }
  },
  createTaskMission: {
    method: "POST",
    path: "missions",
    when: (request) => request.body().kind === "task",
    decode: (request) => taskMissionFields(request.body()) as CreateTaskMissionInput,
    errors: {
      bad_request: 400,
      forbidden: 403,
      not_found: 404,
      validation_error: 422,
      service_unavailable: 503
    }
  },
  getWorkflowMission: {
    method: "GET",
    path: "missions/:id",
    decode: missionRef,
    errors: WORKFLOW_LOOKUP_ERRORS
  },
  updateWorkflowMission: {
    method: "PATCH",
    path: "missions/:id",
    decode: (request) => ({ ...missionRef(request), fields: workflowMissionFields(request.body()) }),
    errors: WORKFLOW_EDIT_ERRORS
  },
  updateDraftWorkflowMission: {
    method: "PATCH",
    path: "missions/:id/draft",
    decode: (request) => ({ ...missionRef(request), fields: workflowMissionFields(request.body()) }),
    errors: { ...WORKFLOW_EDIT_ERRORS, not_draft: 409 }
  },
  deleteWorkflowMission: {
    method: "DELETE",
    path: "missions/:id",
    decode: missionRef,
    errors: { ...WORKFLOW_LOOKUP_ERRORS, not_deletable: 409 }
  },
  checkWorkflowMissionLaunch: {
    method: "GET",
    path: "missions/:id/launch_check",
    decode: missionRef,
    errors: WORKFLOW_LOOKUP_ERRORS
  },
  launchWorkflowMission: {
    method: "POST",
    path: "missions/:id/launch",
    decode: missionRef,
    errors: {
      ...WORKFLOW_LOOKUP_ERRORS,
      no_school_user: 403,
      launch_denied: 403,
      not_launchable: 409,
      validation_error: 422,
      unreadable_goal: 422,
      missing_sender: 422,
      past_shutoff: 422,
      ends_before_steps_finish: 422,
      approval_check_failed: 503
    }
  },
  pauseWorkflowMission: {
    method: "POST",
    path: "missions/:id/pause",
    decode: missionRef,
    errors: { ...WORKFLOW_LOOKUP_ERRORS, not_pausable: 409 }
  },
  getTaskMission: {
    method: "GET",
    path: "missions/tasks/:id",
    decode: missionRef,
    errors: MISSION_LOOKUP_ERRORS
  },
  updateTaskMission: {
    method: "PATCH",
    path: "missions/tasks/:id",
    decode: (request) => ({ ...missionRef(request), fields: taskMissionFields(request.body()) }),
    errors: { ...MISSION_LOOKUP_ERRORS, not_editable: 409, locked_after_launch: 409, validation_error: 422 }
  },
  checkTaskMissionLaunch: {
    method: "GET",
    path: "missions/tasks/:id/launch_check",
    decode: missionRef,
    errors: MISSION_LOOKUP_ERRORS
  },
  launchTaskMission: {
    method: "POST",
    path: "missions/tasks/:id/launch",
    decode: missionRef,
    errors: {
      ...MISSION_LOOKUP_ERRORS,
      no_school_user: 403,
      launch_denied: 403,
      not_editable: 409,
      not_launchable: 409,
      launch_blocked: 422,
      approval_check_failed: 503
    }
  },
  cancelTaskMission: {
    method: "POST",
    path: "missions/tasks/:id/cancel",
    decode: missionRef,
    errors: { ...MISSION_LOOKUP_ERRORS, not_cancellable: 409 }
  }
}

const DELETED_MISSION: Omit<MissionSummary, "status"> = {
  kind: "workflow",
  id: 5,
  name: "Deposit nudge",
  channel: "email",
  launched_at: null,
  ends_at: "2026-12-15",
  paused_at: null,
  edited_at: null,
  created_by: "Minerva McGonagall"
}

const MISSION: MissionSummary = { ...DELETED_MISSION, status: "draft" }

const WORKFLOW_MISSION: WorkflowMissionDetail = {
  ...MISSION,
  kind: "workflow",
  instructions: "Remind admitted students the deposit is due.",
  segment: { uid: "seg_admitted", name: "Admitted" },
  goal_filters: [{ type: "string_match", property_key: "deposit_status", value: ["paid"] }],
  goal_filters_unreadable: false,
  sender_id: 3,
  max_sends: 3,
  min_days_apart: 2,
  email_design: "styled",
  header_images: [{ id: 14, url: "https://images.hogwarts.example/great-hall.jpg" }]
}

const TASK_MISSION: TaskMissionDetail = {
  ...MISSION,
  kind: "task",
  id: 6,
  channel: null,
  instructions: "Ask about housing.",
  segment: { uid: "seg_admitted", name: "Admitted" },
  host_agent: { id: 9, name: "Dobby" },
  goal_filters: null,
  goal_filters_unreadable: true
}

export const MISSION_ROUNDTRIP_EXAMPLES: RoundtripExamples<MissionOperations> = {
  listMissions: [
    {
      run: () =>
        listMissions({
          tab: "drafts",
          kind: "workflow",
          channel: "email",
          query: "Deposit",
          page: 2,
          perPage: 25
        }),
      expectedApiCall: { tab: "drafts", kind: "workflow", channel: "email", query: "Deposit", page: 2, perPage: 25 },
      apiResponse: { items: [MISSION], meta: { page: 2, per_page: 25, has_more: false } }
    }
  ],
  getMissionOptions: [
    {
      run: () => getMissionOptions(),
      expectedApiCall: {},
      apiResponse: {
        senders: { email: [{ id: 3, label: "Admissions" }] },
        email_design: {
          styled_available: true,
          header_images: [{ id: 14, url: "https://images.hogwarts.example/great-hall.jpg" }]
        },
        host_agents: [{ id: 9, name: "Dobby" }]
      }
    }
  ],
  createWorkflowMission: [
    {
      run: () =>
        createWorkflowMission({
          channel: "email",
          name: "Deposit nudge",
          instructions: "Remind admitted students the deposit is due.",
          segmentUid: "seg_admitted",
          permissionGroupId: 501,
          goalFilters: [
            { type: "string_match", propertyKey: "deposit_status", value: ["paid"], negate: false }
          ],
          senderId: 3,
          maxSends: 3,
          minDaysApart: 2,
          endsAt: "2026-12-15",
          ctaUrl: "https://hogwarts.example/deposit",
          ctaText: "Pay your deposit",
          emailDesign: "styled",
          headerImageIds: [14]
        }),
      expectedApiCall: {
        channel: "email",
        name: "Deposit nudge",
        instructions: "Remind admitted students the deposit is due.",
        segmentUid: "seg_admitted",
        permissionGroupId: 501,
        goalFilters: [
          { type: "string_match", propertyKey: "deposit_status", value: ["paid"], negate: false }
        ],
        senderId: 3,
        maxSends: 3,
        minDaysApart: 2,
        endsAt: "2026-12-15",
        ctaUrl: "https://hogwarts.example/deposit",
        ctaText: "Pay your deposit",
        emailDesign: "styled",
        headerImageIds: [14]
      },
      apiResponse: WORKFLOW_MISSION
    }
  ],
  createTaskMission: [
    {
      run: () =>
        createTaskMission({
          hostAgentId: 9,
          name: "Housing check",
          instructions: "Ask about housing.",
          segmentUid: "seg_admitted",
          goalFilters: [{ type: "null_match", propertyKey: "housing_status", negate: true }],
          endsAt: "2026-12-15"
        }),
      expectedApiCall: {
        hostAgentId: 9,
        name: "Housing check",
        instructions: "Ask about housing.",
        segmentUid: "seg_admitted",
        goalFilters: [{ type: "null_match", propertyKey: "housing_status", negate: true }],
        endsAt: "2026-12-15"
      },
      apiResponse: TASK_MISSION
    }
  ],
  getWorkflowMission: [{ run: () => getWorkflowMission(5), expectedApiCall: { id: 5 }, apiResponse: WORKFLOW_MISSION }],
  updateWorkflowMission: [
    {
      run: () => updateWorkflowMission(5, { endsAt: null, ctaUrl: "" }),
      expectedApiCall: { id: 5, fields: { endsAt: null, ctaUrl: "" } },
      apiResponse: WORKFLOW_MISSION
    }
  ],
  updateDraftWorkflowMission: [
    {
      run: () => updateDraftWorkflowMission(5, { emailDesign: "unstyled" }),
      expectedApiCall: { id: 5, fields: { emailDesign: "unstyled" } },
      apiResponse: { ...WORKFLOW_MISSION, email_design: "unstyled", header_images: null }
    }
  ],
  deleteWorkflowMission: [
    { run: () => deleteWorkflowMission(5), expectedApiCall: { id: 5 }, apiResponse: { mission: DELETED_MISSION } }
  ],
  checkWorkflowMissionLaunch: [
    {
      run: () => checkWorkflowMissionLaunch(5),
      expectedApiCall: { id: 5 },
      apiResponse: { problems: ["missing_sender"] }
    }
  ],
  launchWorkflowMission: [
    {
      run: () => launchWorkflowMission(5),
      expectedApiCall: { id: 5 },
      apiResponse: { mission: MISSION, launch: "pending_approval" }
    }
  ],
  pauseWorkflowMission: [{ run: () => pauseWorkflowMission(5), expectedApiCall: { id: 5 }, apiResponse: { mission: MISSION } }],
  getTaskMission: [{ run: () => getTaskMission(6), expectedApiCall: { id: 6 }, apiResponse: TASK_MISSION }],
  updateTaskMission: [
    {
      run: () => updateTaskMission(6, { name: "Housing follow-up" }),
      expectedApiCall: { id: 6, fields: { name: "Housing follow-up" } },
      apiResponse: TASK_MISSION
    }
  ],
  checkTaskMissionLaunch: [{ run: () => checkTaskMissionLaunch(6), expectedApiCall: { id: 6 }, apiResponse: { problems: [] } }],
  launchTaskMission: [
    {
      run: () => launchTaskMission(6),
      expectedApiCall: { id: 6 },
      apiResponse: { mission: { ...MISSION, kind: "task", id: 6 }, launch: "started" }
    }
  ],
  cancelTaskMission: [{ run: () => cancelTaskMission(6), expectedApiCall: { id: 6 }, apiResponse: { mission: MISSION } }]
}

function missionRef({ pathParams }: WireRequest): { id: number } {
  return { id: Number(pathParams.id) }
}

function workflowMissionFields(body: WireJson): WorkflowMissionFields {
  return compact({
    channel: body.channel,
    name: body.name,
    instructions: body.instructions,
    segmentUid: body.segment_uid,
    goalFilters: goalFilters(body.goal_filters),
    senderId: body.sender_id,
    maxSends: body.max_sends,
    minDaysApart: body.min_days_apart,
    endsAt: body.ends_at,
    ctaUrl: body.cta_url,
    ctaText: body.cta_text,
    emailDesign: body.email_design,
    headerImageIds: body.header_image_ids
  })
}

function taskMissionFields(body: WireJson): TaskMissionFields {
  return compact({
    hostAgentId: body.host_agent_id,
    name: body.name,
    instructions: body.instructions,
    segmentUid: body.segment_uid,
    goalFilters: goalFilters(body.goal_filters),
    endsAt: body.ends_at
  })
}

function goalFilters(filters: WireJson[] | undefined): GoalFilterInput[] | undefined {
  return filters?.map((filter) =>
    compact({
      type: filter.type,
      propertyKey: filter.property_key,
      value: filter.value,
      negate: filter.negate
    })
  )
}
