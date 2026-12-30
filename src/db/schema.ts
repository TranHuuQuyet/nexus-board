import { z } from 'zod';

export const TASK_STATUSES = [
  'todo',
  'in_progress',
  'needs_review',
  'blocked',
  'done',
] as const;

export const ACTOR_SOURCES = ['agent', 'user'] as const;
export const AGENT_STATUSES = ['working', 'idle'] as const;
export const APPROVAL_STATUSES = ['pending', 'approved', 'rejected'] as const;
export const ANNOTATION_TARGET_TYPES = ['line', 'node'] as const;
export const USER_EVENT_TYPES = [
  'task_created',
  'task_edited',
  'task_reordered',
  'task_deleted',
  'approval_resolved',
] as const;

export type TaskStatus = (typeof TASK_STATUSES)[number];
export type ActorSource = (typeof ACTOR_SOURCES)[number];
export type AgentStatus = (typeof AGENT_STATUSES)[number];
export type ApprovalStatus = (typeof APPROVAL_STATUSES)[number];
export type AnnotationTargetType = (typeof ANNOTATION_TARGET_TYPES)[number];
export type UserEventType = (typeof USER_EVENT_TYPES)[number];

export class StorageValidationError extends Error {
  public readonly issues: readonly z.ZodIssue[];

  public constructor(message: string, issues: readonly z.ZodIssue[] = []) {
    super(message);
    this.name = 'StorageValidationError';
    this.issues = issues;
  }
}

export class EntityNotFoundError extends Error {
  public readonly entityType: string;
  public readonly entityId: string;

  public constructor(entityType: string, entityId: string) {
    super(`${entityType} not found: ${entityId}`);
    this.name = 'EntityNotFoundError';
    this.entityType = entityType;
    this.entityId = entityId;
  }
}

export class StorageIntegrityError extends Error {
  public readonly causeError: unknown;

  public constructor(message: string, causeError?: unknown) {
    super(message);
    this.name = 'StorageIntegrityError';
    this.causeError = causeError;
  }
}

export const nonEmptyStringSchema = z.string().trim().min(1, 'Must be a non-empty string');

export const taskStatusSchema = z.enum(TASK_STATUSES);
export const actorSourceSchema = z.enum(ACTOR_SOURCES);
export const agentStatusSchema = z.enum(AGENT_STATUSES);
export const approvalStatusSchema = z.enum(APPROVAL_STATUSES);
export const annotationTargetTypeSchema = z.enum(ANNOTATION_TARGET_TYPES);
export const userEventTypeSchema = z.enum(USER_EVENT_TYPES);

export const projectSettingsSchema = z.object({
  projectName: nonEmptyStringSchema,
  maxRetryWarning: z.number().int().min(1).max(100),
  stuckTaskMinutes: z.number().int().min(1).max(1440),
  agentIdleMinutes: z.number().int().min(1).max(1440),
  approvalWaitSec: z.number().int().min(1).max(300),
});

export type ProjectSettings = z.infer<typeof projectSettingsSchema>;

export const DEFAULT_PROJECT_SETTINGS: ProjectSettings = {
  projectName: 'Untitled Project',
  maxRetryWarning: 3,
  stuckTaskMinutes: 15,
  agentIdleMinutes: 5,
  approvalWaitSec: 45,
};

export const updateSettingsInputSchema = projectSettingsSchema.partial();
export type UpdateSettingsInput = z.infer<typeof updateSettingsInputSchema>;

export const phaseModelSchema = z.object({
  id: nonEmptyStringSchema,
  title: nonEmptyStringSchema,
  sortOrder: z.number().int().min(0),
  createdAt: nonEmptyStringSchema,
});

export type PhaseModel = z.infer<typeof phaseModelSchema>;

export const taskModelSchema = z.object({
  id: nonEmptyStringSchema,
  phaseId: nonEmptyStringSchema,
  title: nonEmptyStringSchema,
  description: z.string().nullable(),
  status: taskStatusSchema,
  sortOrder: z.number().int().min(0),
  archNodeId: z.string().trim().min(1).nullable(),
  createdBy: actorSourceSchema,
  assigneeAgentId: z.string().trim().min(1).nullable(),
  retryCount: z.number().int().min(0),
  gitBaseline: z.string().nullable(),
  gitSummary: z.string().nullable(),
  startedAt: z.string().nullable(),
  completedAt: z.string().nullable(),
  updatedAt: nonEmptyStringSchema,
});

export type TaskModel = z.infer<typeof taskModelSchema>;

export const taskLogModelSchema = z.object({
  id: z.number().int().positive(),
  taskId: nonEmptyStringSchema,
  actor: nonEmptyStringSchema,
  status: taskStatusSchema,
  note: z.string().nullable(),
  createdAt: nonEmptyStringSchema,
});

export type TaskLogModel = z.infer<typeof taskLogModelSchema>;

export const agentModelSchema = z.object({
  id: nonEmptyStringSchema,
  name: nonEmptyStringSchema,
  role: z.string().nullable(),
  status: agentStatusSchema,
  currentTaskId: z.string().nullable(),
  lastSeenAt: nonEmptyStringSchema,
});

export type AgentModel = z.infer<typeof agentModelSchema>;

export const reviewAnnotationSchema = z.object({
  targetType: annotationTargetTypeSchema,
  targetId: nonEmptyStringSchema,
  comment: nonEmptyStringSchema,
});

export type ReviewAnnotation = z.infer<typeof reviewAnnotationSchema>;

export const approvalModelSchema = z.object({
  id: nonEmptyStringSchema,
  taskId: nonEmptyStringSchema,
  summary: nonEmptyStringSchema,
  detailOrDiff: z.string().nullable(),
  architectureVersionId: z.number().int().positive().nullable(),
  status: approvalStatusSchema,
  feedback: z.string().nullable(),
  annotations: z.array(reviewAnnotationSchema),
  createdAt: nonEmptyStringSchema,
  resolvedAt: z.string().nullable(),
});

export type ApprovalModel = z.infer<typeof approvalModelSchema>;

export const architectureVersionModelSchema = z.object({
  id: z.number().int().positive(),
  title: nonEmptyStringSchema,
  mermaidCode: nonEmptyStringSchema,
  changeSummary: z.string().nullable(),
  createdAt: nonEmptyStringSchema,
});

export type ArchitectureVersionModel = z.infer<typeof architectureVersionModelSchema>;

export const userEventModelSchema = z.object({
  id: z.number().int().positive(),
  eventType: userEventTypeSchema,
  taskId: z.string().nullable(),
  summary: nonEmptyStringSchema,
  acknowledged: z.boolean(),
  createdAt: nonEmptyStringSchema,
});

export type UserEventModel = z.infer<typeof userEventModelSchema>;

export const snapshotDocumentSchema = z.object({
  schemaVersion: z.literal(1),
  exportedAt: nonEmptyStringSchema,
  gitBranch: z.string().nullable(),
  settings: projectSettingsSchema,
  phases: z.array(phaseModelSchema),
  tasks: z.array(taskModelSchema),
  architecture: architectureVersionModelSchema.nullable(),
  approvals: z.array(approvalModelSchema),
});

export type SnapshotDocument = z.infer<typeof snapshotDocumentSchema>;

export const upsertTaskInputSchema = z.object({
  id: nonEmptyStringSchema,
  title: nonEmptyStringSchema,
  description: z.string().nullable().optional(),
  status: taskStatusSchema.optional(),
  sortOrder: z.number().int().min(0).optional(),
  archNodeId: z.string().trim().min(1).nullable().optional(),
  createdBy: actorSourceSchema.optional(),
});

export type UpsertTaskInput = z.infer<typeof upsertTaskInputSchema>;

export const upsertPhaseInputSchema = z.object({
  id: nonEmptyStringSchema,
  title: nonEmptyStringSchema,
  sortOrder: z.number().int().min(0).optional(),
  tasks: z.array(upsertTaskInputSchema).default([]),
});

export type UpsertPhaseInput = z.input<typeof upsertPhaseInputSchema>;

export const upsertRoadmapInputSchema = z
  .object({
    projectName: nonEmptyStringSchema.optional(),
    phases: z.array(upsertPhaseInputSchema).min(1, 'At least one phase is required'),
    agentId: nonEmptyStringSchema.optional(),
    agentName: nonEmptyStringSchema.optional(),
    agentRole: z.string().trim().min(1).nullable().optional(),
  })
  .superRefine((data, ctx) => {
    const seenPhaseIds = new Set<string>();
    const seenTaskIds = new Set<string>();

    data.phases.forEach((phase, phaseIdx) => {
      if (seenPhaseIds.has(phase.id)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['phases', phaseIdx, 'id'],
          message: `Duplicate phase id: ${phase.id}`,
        });
      }
      seenPhaseIds.add(phase.id);

      phase.tasks.forEach((task, taskIdx) => {
        if (seenTaskIds.has(task.id)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['phases', phaseIdx, 'tasks', taskIdx, 'id'],
            message: `Duplicate task id: ${task.id}`,
          });
        }
        seenTaskIds.add(task.id);
      });
    });
  });

export type UpsertRoadmapInput = z.input<typeof upsertRoadmapInputSchema>;

export const updateTaskInputSchema = z.object({
  taskId: nonEmptyStringSchema,
  status: taskStatusSchema.optional(),
  title: nonEmptyStringSchema.optional(),
  description: z.string().nullable().optional(),
  sortOrder: z.number().int().min(0).optional(),
  archNodeId: z.string().trim().min(1).nullable().optional(),
  note: z.string().trim().min(1).nullable().optional(),
  actor: nonEmptyStringSchema.optional(),
  agentId: nonEmptyStringSchema.optional(),
  agentName: nonEmptyStringSchema.optional(),
  agentRole: z.string().trim().min(1).nullable().optional(),
  gitBaseline: z.string().nullable().optional(),
  gitSummary: z.string().nullable().optional(),
});

export type UpdateTaskInput = z.infer<typeof updateTaskInputSchema>;

export const createTaskInputSchema = z.object({
  id: nonEmptyStringSchema.optional(),
  phaseId: nonEmptyStringSchema,
  title: nonEmptyStringSchema,
  description: z.string().nullable().optional(),
  status: taskStatusSchema.optional(),
  sortOrder: z.number().int().min(0).optional(),
  archNodeId: z.string().trim().min(1).nullable().optional(),
  createdBy: actorSourceSchema.optional(),
});

export type CreateTaskInput = z.input<typeof createTaskInputSchema>;

export const saveArchitectureInputSchema = z.object({
  title: nonEmptyStringSchema,
  mermaidCode: nonEmptyStringSchema,
  changeSummary: z.string().trim().min(1).nullable().optional(),
  agentId: nonEmptyStringSchema.optional(),
  agentName: nonEmptyStringSchema.optional(),
  agentRole: z.string().trim().min(1).nullable().optional(),
});

export type SaveArchitectureInput = z.infer<typeof saveArchitectureInputSchema>;

export const createApprovalInputSchema = z.object({
  id: nonEmptyStringSchema.optional(),
  taskId: nonEmptyStringSchema,
  summary: nonEmptyStringSchema,
  detailOrDiff: z.string().nullable().optional(),
  architectureVersionId: z.number().int().positive().nullable().optional(),
  agentId: nonEmptyStringSchema.optional(),
  agentName: nonEmptyStringSchema.optional(),
  agentRole: z.string().trim().min(1).nullable().optional(),
});

export type CreateApprovalInput = z.infer<typeof createApprovalInputSchema>;

export const resolveApprovalInputSchema = z.object({
  approvalId: nonEmptyStringSchema,
  status: z.enum(['approved', 'rejected']),
  feedback: z.string().trim().min(1).nullable().optional(),
  annotations: z.array(reviewAnnotationSchema).default([]),
});

export type ResolveApprovalInput = z.input<typeof resolveApprovalInputSchema>;

export const recordUserEventInputSchema = z.object({
  eventType: userEventTypeSchema,
  taskId: z.string().trim().min(1).nullable().optional(),
  summary: nonEmptyStringSchema,
});

export type RecordUserEventInput = z.infer<typeof recordUserEventInputSchema>;

export interface CompactPhaseSummary {
  id: string;
  title: string;
  doneCount: number;
  totalCount: number;
}

export interface CompactTaskSummary {
  id: string;
  phaseId: string;
  title: string;
  status: TaskStatus;
  archNodeId: string | null;
  assigneeAgentId: string | null;
  retryCount: number;
}

export interface CompactApprovalSummary {
  id: string;
  taskId: string;
  status: ApprovalStatus;
  summary: string;
  feedback: string | null;
  annotations: ReviewAnnotation[];
}

export interface CompactRoadmapView {
  projectName: string;
  phases: CompactPhaseSummary[];
  activeTasks: CompactTaskSummary[];
  nextTodoTasks: CompactTaskSummary[];
  pendingApprovals: CompactApprovalSummary[];
  latestResolvedApprovals: CompactApprovalSummary[];
}

export interface TaskDetailView {
  task: TaskModel;
  logs: TaskLogModel[];
  approvals: ApprovalModel[];
}

export interface FullDashboardState {
  settings: ProjectSettings;
  phases: PhaseModel[];
  tasks: TaskModel[];
  agents: AgentModel[];
  approvals: ApprovalModel[];
  architectureVersions: ArchitectureVersionModel[];
  latestArchitecture: ArchitectureVersionModel | null;
}

export interface UpsertRoadmapResult {
  phasesUpserted: number;
  tasksUpserted: number;
  preservedUserTaskIds: string[];
}

export interface SaveArchitectureResult {
  version: ArchitectureVersionModel;
  extractedNodeIds: string[];
  warnings: string[];
}

export function parseOrThrow<TOutput, TInput = TOutput>(
  schema: z.ZodType<TOutput, z.ZodTypeDef, TInput>,
  input: unknown,
  context: string,
): TOutput {
  const result = schema.safeParse(input);
  if (!result.success) {
    const details = result.error.issues
      .map((issue) => `${issue.path.join('.') || '<root>'}: ${issue.message}`)
      .join('; ');
    throw new StorageValidationError(`Validation failed for ${context}: ${details}`, result.error.issues);
  }
  return result.data;
}
