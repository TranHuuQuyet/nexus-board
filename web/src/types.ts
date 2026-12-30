export type TaskStatus = 'todo' | 'in_progress' | 'needs_review' | 'blocked' | 'done';
export type ActorSource = 'agent' | 'user';
export type AgentStatus = 'working' | 'idle';
export type ApprovalStatus = 'pending' | 'approved' | 'rejected';
export type AnnotationTargetType = 'line' | 'node';

export type ActiveView = 'board' | 'radar';
export type BoardMode = 'phases' | 'kanban';
export type DashboardTheme = 'dark' | 'light';
export type RadarNodeStatus = 'blocked' | 'needs_review' | 'in_progress' | 'done' | 'todo';

export interface ProjectSettings {
  projectName: string;
  maxRetryWarning: number;
  stuckTaskMinutes: number;
  agentIdleMinutes: number;
  approvalWaitSec: number;
}

export interface PhaseModel {
  id: string;
  title: string;
  sortOrder: number;
  createdAt: string;
}

export interface TaskModel {
  id: string;
  phaseId: string;
  title: string;
  description: string | null;
  status: TaskStatus;
  sortOrder: number;
  archNodeId: string | null;
  createdBy: ActorSource;
  assigneeAgentId: string | null;
  retryCount: number;
  gitBaseline: string | null;
  gitSummary: string | null;
  startedAt: string | null;
  completedAt: string | null;
  updatedAt: string;
}

export interface TaskLogModel {
  id: number;
  taskId: string;
  actor: string;
  status: TaskStatus;
  note: string | null;
  createdAt: string;
}

export interface AgentModel {
  id: string;
  name: string;
  role: string | null;
  status: AgentStatus;
  currentTaskId: string | null;
  lastSeenAt: string;
}

export interface ReviewAnnotation {
  targetType: AnnotationTargetType;
  targetId: string;
  comment: string;
}

export interface ApprovalModel {
  id: string;
  taskId: string;
  summary: string;
  detailOrDiff: string | null;
  architectureVersionId: number | null;
  status: ApprovalStatus;
  feedback: string | null;
  annotations: ReviewAnnotation[];
  createdAt: string;
  resolvedAt: string | null;
}

export interface ArchitectureVersionModel {
  id: number;
  title: string;
  mermaidCode: string;
  changeSummary: string | null;
  createdAt: string;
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

export interface CodeDriftReport {
  driftedTasks: Record<string, string[]>;
  driftedArchNodeIds: string[];
}

export interface DashboardApiState {
  projectMeta: {
    repoDir: string;
    gitBranch: string | null;
    serverUrl: string;
  };
  state: FullDashboardState;
  drift: CodeDriftReport;
  hasPendingUserEvents: boolean;
}

export interface TaskDetailView {
  task: TaskModel;
  logs: TaskLogModel[];
  approvals: ApprovalModel[];
}

export type ServerSseEventType = 'connected' | 'state_changed' | 'approval_requested';

export interface ServerSseEvent {
  type: ServerSseEventType;
  taskId?: string;
  approvalId?: string;
  timestamp: string;
}

export interface RadarNodeInfo {
  nodeId: string;
  status: RadarNodeStatus;
  taskCount: number;
  doneCount: number;
  activeAgents: string[];
  hasDrift: boolean;
  tasks: TaskModel[];
}

export interface TaskAlertState {
  isHighRetry: boolean;
  isStuck: boolean;
  durationLabel: string | null;
}

export interface PendingPinDraft {
  targetType: AnnotationTargetType;
  targetId: string;
  comment: string;
}
