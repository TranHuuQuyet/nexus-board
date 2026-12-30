import type {
  AgentModel,
  CodeDriftReport,
  DashboardTheme,
  ProjectSettings,
  RadarNodeInfo,
  RadarNodeStatus,
  TaskAlertState,
  TaskModel,
} from '../types.js';

const MERMAID_KEYWORDS = new Set([
  'graph',
  'flowchart',
  'subgraph',
  'end',
  'classDef',
  'class',
  'style',
  'linkStyle',
  'click',
  'direction',
  'TD',
  'TB',
  'BT',
  'RL',
  'LR',
  'accTitle',
  'accDescr',
]);

const SAFE_NODE_ID_REGEX = /^[A-Za-z_][A-Za-z0-9_-]*$/;

export function extractDiagramNodeIds(mermaidCode: string): string[] {
  const nodeIds = new Set<string>();
  for (const rawLine of mermaidCode.split(/\r?\n/)) {
    const trimmed = rawLine.trim().replace(/;+\s*$/, '');
    if (
      trimmed.length === 0 ||
      trimmed.startsWith('%%') ||
      /^(graph|flowchart|subgraph|end|classDef|class|style|linkStyle|click|direction)\b/i.test(trimmed)
    ) {
      continue;
    }

    const maskedQuotes = trimmed.replace(/"(?:\\.|[^"\\])*"/g, '""');
    const cleaned = maskedQuotes
      .replace(/\|[^|]*\|/g, ' ')
      .replace(/-\.\s+.*?\s+\.->/g, ' --> ')
      .replace(/--\s+.*?\s+--+>/g, ' --> ')
      .replace(/==\s+.*?\s+==+>/g, ' ==> ');

    const segments = cleaned.split(
      /\s*(?:<--+>|<==+>|<-\.->|<->|--+>|==+>|-\.+->|--+o|--+x|o--+o|x--+x|---+|===+|-\.-|~~~|&)\s*/,
    );
    for (const segment of segments) {
      const candidate = segment.trim().replace(/;+\s*$/, '');
      if (!candidate) {
        continue;
      }
      const match =
        /^([A-Za-z_][A-Za-z0-9_-]*)(?:\s*(?:\[\[|\[\(|\[\/|\[\\|\(\(|\(\[|\{\{|\{\[|\[|\(|\{|>|:::)|$)/.exec(
          candidate,
        );
      if (match?.[1] && !MERMAID_KEYWORDS.has(match[1])) {
        nodeIds.add(match[1]);
      }
    }
  }
  return Array.from(nodeIds);
}

export function matchSvgNodeId(
  svgElementId: string,
  knownNodeIds: readonly string[],
): string | null {
  const knownSet = new Set(knownNodeIds);
  if (knownSet.has(svgElementId)) {
    return svgElementId;
  }

  // Mermaid flowchart nodes use "flowchart-<nodeId>-<numericIndex>" (greedy .+ handles hyphenated IDs like Auth-API)
  const exactFlowMatch = /^flowchart-(.+)-\d+$/.exec(svgElementId);
  if (exactFlowMatch?.[1]) {
    return exactFlowMatch[1];
  }

  // Fallback: match longest known ID first to avoid prefix/substring collisions (e.g., API vs Auth-API)
  const sortedByLenDesc = [...knownNodeIds].sort((a, b) => b.length - a.length);
  for (const nodeId of sortedByLenDesc) {
    if (svgElementId.endsWith(`-${nodeId}`) || svgElementId.includes(`-${nodeId}-`)) {
      return nodeId;
    }
  }
  return null;
}

function resolveNodeStatus(tasks: readonly TaskModel[]): RadarNodeStatus {
  if (tasks.some((t) => t.status === 'blocked')) {
    return 'blocked';
  }
  if (tasks.some((t) => t.status === 'needs_review')) {
    return 'needs_review';
  }
  if (tasks.some((t) => t.status === 'in_progress')) {
    return 'in_progress';
  }
  if (tasks.length > 0 && tasks.every((t) => t.status === 'done')) {
    return 'done';
  }
  return 'todo';
}

export function computeNodeStatusMap(
  tasks: readonly TaskModel[],
  drift: CodeDriftReport,
  agents: readonly AgentModel[] = [],
): Map<string, RadarNodeInfo> {
  const agentNameById = new Map<string, string>();
  for (const agent of agents) {
    agentNameById.set(agent.id, agent.name);
  }

  const driftSet = new Set(drift.driftedArchNodeIds);
  const grouped = new Map<string, TaskModel[]>();

  for (const task of tasks) {
    if (!task.archNodeId) {
      continue;
    }
    const existing = grouped.get(task.archNodeId);
    if (existing) {
      existing.push(task);
    } else {
      grouped.set(task.archNodeId, [task]);
    }
  }

  const result = new Map<string, RadarNodeInfo>();
  for (const [nodeId, nodeTasks] of grouped.entries()) {
    const activeAgentSet = new Set<string>();
    for (const task of nodeTasks) {
      if (task.status === 'in_progress' && task.assigneeAgentId) {
        activeAgentSet.add(agentNameById.get(task.assigneeAgentId) ?? task.assigneeAgentId);
      }
    }
    result.set(nodeId, {
      nodeId,
      status: resolveNodeStatus(nodeTasks),
      taskCount: nodeTasks.length,
      doneCount: nodeTasks.filter((t) => t.status === 'done').length,
      activeAgents: Array.from(activeAgentSet),
      hasDrift: driftSet.has(nodeId),
      tasks: nodeTasks,
    });
  }

  return result;
}

const STATUS_TO_CLASS: Record<RadarNodeStatus, string> = {
  done: 'nbDone',
  in_progress: 'nbActive',
  needs_review: 'nbReview',
  blocked: 'nbBlocked',
  todo: 'nbTodo',
};

export function buildStyledMermaidSource(
  mermaidCode: string,
  nodeMap: ReadonlyMap<string, RadarNodeInfo>,
  selectedNodeId: string | null = null,
  theme: DashboardTheme = 'dark',
): string {
  const cleanedCode = mermaidCode
    .trim()
    .replace(/^```(?:mermaid)?\s*/i, '')
    .replace(/\s*```$/, '');

  // Only inject flowchart classDef styling on flowchart/graph diagrams
  if (!/^\s*(?:flowchart|graph)\b/im.test(cleanedCode)) {
    return cleanedCode;
  }

  const diagramNodes = new Set(extractDiagramNodeIds(cleanedCode));
  const classAssignments: string[] = [];

  for (const [nodeId, info] of nodeMap.entries()) {
    if (!SAFE_NODE_ID_REGEX.test(nodeId) || !diagramNodes.has(nodeId)) {
      continue;
    }
    const cls = info.hasDrift && info.status === 'done' ? 'nbDrift' : STATUS_TO_CLASS[info.status];
    classAssignments.push(`  class ${nodeId} ${cls}`);
  }

  if (
    selectedNodeId &&
    SAFE_NODE_ID_REGEX.test(selectedNodeId) &&
    diagramNodes.has(selectedNodeId)
  ) {
    classAssignments.push(`  class ${selectedNodeId} nbSelected`);
  }

  if (classAssignments.length === 0) {
    return cleanedCode;
  }

  const styleDefs =
    theme === 'light'
      ? [
          '  classDef nbDone fill:#E6F7F1,stroke:#119C72,stroke-width:2px,color:#0B4F3B',
          '  classDef nbActive fill:#EEECFF,stroke:#6A57F2,stroke-width:2.5px,color:#2D1F86',
          '  classDef nbReview fill:#FFF4E8,stroke:#D6731E,stroke-width:2.5px,color:#7A3B08',
          '  classDef nbBlocked fill:#FDECEF,stroke:#D93A55,stroke-width:2.5px,color:#7F172A',
          '  classDef nbTodo fill:#FFFFFF,stroke:#8E8A97,stroke-width:1.5px,color:#16151B',
          '  classDef nbDrift fill:#E6F7F1,stroke:#D6731E,stroke-width:2.5px,stroke-dasharray:5 3,color:#7A3B08',
          '  classDef nbSelected stroke:#6A57F2,stroke-width:3px',
        ]
      : [
          '  classDef nbDone fill:#0D2A22,stroke:#7EE8C0,stroke-width:2px,color:#E6FFF5',
          '  classDef nbActive fill:#1D1938,stroke:#B7A4FF,stroke-width:2.5px,color:#F4F0E8',
          '  classDef nbReview fill:#332211,stroke:#FFB26B,stroke-width:2.5px,color:#FFF3E6',
          '  classDef nbBlocked fill:#38141E,stroke:#FF7D8C,stroke-width:2.5px,color:#FFEBEF',
          '  classDef nbTodo fill:#1A1B25,stroke:#57535F,stroke-width:1.5px,color:#F4F0E8',
          '  classDef nbDrift fill:#0D2A22,stroke:#FFB26B,stroke-width:2.5px,stroke-dasharray:5 3,color:#FFF3E6',
          '  classDef nbSelected stroke:#B7A4FF,stroke-width:3px',
        ];

  return `${cleanedCode}\n\n${styleDefs.join('\n')}\n${classAssignments.join('\n')}\n`;
}

export function formatDuration(elapsedMs: number): string {
  if (elapsedMs < 0) {
    return '<1m';
  }
  const totalMinutes = Math.floor(elapsedMs / 60_000);
  if (totalMinutes < 1) {
    return '<1m';
  }
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours === 0) {
    return `${minutes}m`;
  }
  return minutes === 0 ? `${hours}h` : `${hours}h ${minutes}m`;
}

export function computeTaskAlerts(
  task: TaskModel,
  settings: ProjectSettings,
  nowMs: number = Date.now(),
): TaskAlertState {
  const isHighRetry = task.retryCount >= settings.maxRetryWarning;

  let durationLabel: string | null = null;
  let isStuck = false;

  if (task.startedAt) {
    const startedMs = Date.parse(task.startedAt);
    if (!Number.isNaN(startedMs)) {
      if (task.status === 'done' && task.completedAt) {
        const completedMs = Date.parse(task.completedAt);
        if (!Number.isNaN(completedMs)) {
          durationLabel = formatDuration(completedMs - startedMs);
        }
      } else if (task.status === 'in_progress') {
        const elapsedMs = Math.max(0, nowMs - startedMs);
        durationLabel = formatDuration(elapsedMs);
        isStuck = elapsedMs >= settings.stuckTaskMinutes * 60_000;
      }
    }
  }

  return {
    isHighRetry,
    isStuck,
    durationLabel,
  };
}
