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

/** The error codes of the Missions functions. */
export type MissionErrorCode =
  | "unauthorized"
  | "forbidden"
  | "no_school_user"
  | "launch_denied"
  | "mission_managed"
  | "not_found"
  | "not_editable"
  | "locked_after_launch"
  | "audience_locked"
  | "not_launchable"
  | "not_pausable"
  | "not_cancellable"
  | "not_deletable"
  | "not_draft"
  | "validation_error"
  | "unreadable_goal"
  | "launch_blocked"
  | "missing_sender"
  | "past_shutoff"
  | "unsupported_mission"
  | "ends_before_steps_finish"
  | "blueprint_unavailable"
  | "approval_check_failed"
  | "service_unavailable"

export interface MissionOperations {
  listMissions: FakeOperation<ListMissionsOptions, MissionPage, MissionErrorCode>
  getMissionOptions: FakeOperation<Record<string, never>, MissionOptions, MissionErrorCode>
  createWorkflowMission: FakeOperation<
    CreateWorkflowMissionInput,
    WorkflowMissionDetail,
    MissionErrorCode
  >
  createTaskMission: FakeOperation<CreateTaskMissionInput, TaskMissionDetail, MissionErrorCode>
  getWorkflowMission: FakeOperation<{ id: number }, WorkflowMissionDetail, MissionErrorCode>
  updateWorkflowMission: FakeOperation<
    { id: number; fields: WorkflowMissionFields },
    WorkflowMissionDetail,
    MissionErrorCode
  >
  updateDraftWorkflowMission: FakeOperation<
    { id: number; fields: WorkflowMissionFields },
    WorkflowMissionDetail,
    MissionErrorCode
  >
  deleteWorkflowMission: FakeOperation<
    { id: number },
    { mission: Omit<MissionSummary, "status"> },
    MissionErrorCode
  >
  checkWorkflowMissionLaunch: FakeOperation<{ id: number }, MissionLaunchCheck, MissionErrorCode>
  launchWorkflowMission: FakeOperation<{ id: number }, MissionLaunch, MissionErrorCode>
  pauseWorkflowMission: FakeOperation<{ id: number }, MissionChange, MissionErrorCode>
  getTaskMission: FakeOperation<{ id: number }, TaskMissionDetail, MissionErrorCode>
  updateTaskMission: FakeOperation<
    { id: number; fields: TaskMissionFields },
    TaskMissionDetail,
    MissionErrorCode
  >
  checkTaskMissionLaunch: FakeOperation<{ id: number }, MissionLaunchCheck, MissionErrorCode>
  launchTaskMission: FakeOperation<{ id: number }, MissionLaunch, MissionErrorCode>
  cancelTaskMission: FakeOperation<{ id: number }, MissionChange, MissionErrorCode>
}

const MISSION_ERRORS: Record<MissionErrorCode, number> = {
  unauthorized: 401,
  forbidden: 403,
  no_school_user: 403,
  launch_denied: 403,
  mission_managed: 403,
  not_found: 404,
  not_editable: 409,
  locked_after_launch: 409,
  audience_locked: 409,
  not_launchable: 409,
  not_pausable: 409,
  not_cancellable: 409,
  not_deletable: 409,
  not_draft: 409,
  validation_error: 422,
  unreadable_goal: 422,
  launch_blocked: 422,
  missing_sender: 422,
  past_shutoff: 422,
  unsupported_mission: 422,
  ends_before_steps_finish: 422,
  blueprint_unavailable: 503,
  approval_check_failed: 503,
  service_unavailable: 503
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
    errors: MISSION_ERRORS
  },
  // Ahead of getWorkflowMission, because findOperation takes the first
  // function whose path matches, and `missions/:id` also matches
  // `missions/options`.
  getMissionOptions: {
    method: "GET",
    path: "missions/options",
    decode: () => ({}),
    errors: MISSION_ERRORS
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
    errors: MISSION_ERRORS
  },
  createTaskMission: {
    method: "POST",
    path: "missions",
    when: (request) => request.body().kind === "task",
    decode: (request) => taskMissionFields(request.body()) as CreateTaskMissionInput,
    errors: MISSION_ERRORS
  },
  getWorkflowMission: {
    method: "GET",
    path: "missions/:id",
    decode: missionRef,
    errors: MISSION_ERRORS
  },
  updateWorkflowMission: {
    method: "PATCH",
    path: "missions/:id",
    decode: (request) => ({ ...missionRef(request), fields: workflowMissionFields(request.body()) }),
    errors: MISSION_ERRORS
  },
  updateDraftWorkflowMission: {
    method: "PATCH",
    path: "missions/:id/draft",
    decode: (request) => ({ ...missionRef(request), fields: workflowMissionFields(request.body()) }),
    errors: MISSION_ERRORS
  },
  deleteWorkflowMission: {
    method: "DELETE",
    path: "missions/:id",
    decode: missionRef,
    errors: MISSION_ERRORS
  },
  checkWorkflowMissionLaunch: {
    method: "GET",
    path: "missions/:id/launch_check",
    decode: missionRef,
    errors: MISSION_ERRORS
  },
  launchWorkflowMission: {
    method: "POST",
    path: "missions/:id/launch",
    decode: missionRef,
    errors: MISSION_ERRORS
  },
  pauseWorkflowMission: {
    method: "POST",
    path: "missions/:id/pause",
    decode: missionRef,
    errors: MISSION_ERRORS
  },
  getTaskMission: {
    method: "GET",
    path: "missions/tasks/:id",
    decode: missionRef,
    errors: MISSION_ERRORS
  },
  updateTaskMission: {
    method: "PATCH",
    path: "missions/tasks/:id",
    decode: (request) => ({ ...missionRef(request), fields: taskMissionFields(request.body()) }),
    errors: MISSION_ERRORS
  },
  checkTaskMissionLaunch: {
    method: "GET",
    path: "missions/tasks/:id/launch_check",
    decode: missionRef,
    errors: MISSION_ERRORS
  },
  launchTaskMission: {
    method: "POST",
    path: "missions/tasks/:id/launch",
    decode: missionRef,
    errors: MISSION_ERRORS
  },
  cancelTaskMission: {
    method: "POST",
    path: "missions/tasks/:id/cancel",
    decode: missionRef,
    errors: MISSION_ERRORS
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
