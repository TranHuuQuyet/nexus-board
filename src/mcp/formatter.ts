import type {
  ApprovalModel,
  CompactApprovalSummary,
  CompactRoadmapView,
  ReviewAnnotation,
  SaveArchitectureResult,
  TaskDetailView,
  TaskModel,
  UpsertRoadmapResult,
  UserEventModel,
} from '../db/index.js';

function formatAnnotationsInline(annotations: readonly ReviewAnnotation[]): string {
  if (annotations.length === 0) {
    return '';
  }
  return annotations
    .map((ann) => `[${ann.targetType}:${ann.targetId}] ${ann.comment}`)
    .join('; ');
}

function formatCompactApprovalLine(approval: CompactApprovalSummary): string {
  const parts = [`- [${approval.id}] ${approval.status.toUpperCase()} (${approval.taskId}): ${approval.summary}`];
  if (approval.feedback) {
    parts.push(`feedback: ${approval.feedback}`);
  }
  const annText = formatAnnotationsInline(approval.annotations);
  if (annText) {
    parts.push(`annotations: ${annText}`);
  }
  return parts.join(' | ');
}

export function appendUserUpdates(
  baseText: string,
  events: readonly UserEventModel[],
): string {
  if (events.length === 0) {
    return baseText;
  }

  const lines = ['', '## User Updates (Since Last Call)'];
  for (const event of events) {
    const taskPart = event.taskId ? ` (${event.taskId})` : '';
    lines.push(`- [${event.eventType}]${taskPart} ${event.summary}`);
  }
  return `${baseText}\n${lines.join('\n')}`;
}

export function formatCompactRoadmap(
  view: CompactRoadmapView,
  dashboardUrl: string | null,
): string {
  const lines: string[] = [
    `# ${view.projectName}`,
    `Dashboard: ${dashboardUrl ?? 'not running'}`,
  ];

  lines.push('', '## Phases');
  if (view.phases.length === 0) {
    lines.push('- (none)');
  } else {
    for (const phase of view.phases) {
      lines.push(`- [${phase.id}] ${phase.title}: ${phase.doneCount}/${phase.totalCount} done`);
    }
  }

  if (view.activeTasks.length > 0) {
    lines.push('', '## Active Tasks');
    for (const task of view.activeTasks) {
      const arch = task.archNodeId ? ` #${task.archNodeId}` : '';
      const agent = task.assigneeAgentId ? ` @${task.assigneeAgentId}` : '';
      const retries = task.retryCount > 0 ? `, retries:${task.retryCount}` : '';
      lines.push(`- [${task.id}] (${task.status}${retries}) ${task.title}${arch}${agent}`);
    }
  }

  if (view.nextTodoTasks.length > 0) {
    lines.push('', '## Next Up');
    for (const task of view.nextTodoTasks) {
      const arch = task.archNodeId ? ` #${task.archNodeId}` : '';
      lines.push(`- [${task.id}] ${task.title}${arch}`);
    }
  }

  if (view.pendingApprovals.length > 0 || view.latestResolvedApprovals.length > 0) {
    lines.push('', '## Approvals');
    for (const app of view.pendingApprovals) {
      lines.push(formatCompactApprovalLine(app));
    }
    for (const app of view.latestResolvedApprovals) {
      lines.push(formatCompactApprovalLine(app));
    }
  }

  return lines.join('\n');
}

export function formatTaskDetail(detail: TaskDetailView): string {
  const { task, logs, approvals } = detail;
  const lines: string[] = [
    `# Task ${task.id}: ${task.title}`,
    `Status: ${task.status} | Phase: ${task.phaseId} | CreatedBy: ${task.createdBy} | Retries: ${task.retryCount}`,
  ];

  if (task.archNodeId) {
    lines.push(`Architecture Node: #${task.archNodeId}`);
  }
  if (task.assigneeAgentId) {
    lines.push(`Assignee: @${task.assigneeAgentId}`);
  }
  if (task.description) {
    lines.push(`Description: ${task.description}`);
  }
  if (task.gitSummary) {
    lines.push(`Git Changes: ${task.gitSummary}`);
  }

  if (logs.length > 0) {
    lines.push('', '## Recent Logs');
    for (const log of logs.slice(-10)) {
      const note = log.note ? ` — ${log.note}` : '';
      lines.push(`- [${log.createdAt}] ${log.actor} -> ${log.status}${note}`);
    }
  }

  if (approvals.length > 0) {
    lines.push('', '## Approvals');
    for (const app of approvals) {
      lines.push(formatCompactApprovalLine(app));
    }
  }

  return lines.join('\n');
}

export function formatUpsertResult(result: UpsertRoadmapResult): string {
  const lines = [
    `Roadmap synced: ${result.phasesUpserted} phase(s), ${result.tasksUpserted} task(s) upserted.`,
  ];
  if (result.preservedUserTaskIds.length > 0) {
    lines.push(`Preserved user-created tasks: ${result.preservedUserTaskIds.join(', ')}`);
  }
  return lines.join('\n');
}

export function formatTaskUpdateResult(
  task: TaskModel,
  maxRetryWarning: number,
): string {
  const lines = [
    `Updated task [${task.id}] -> ${task.status} (retries: ${task.retryCount}).`,
  ];
  if (task.archNodeId) {
    lines.push(`Architecture Node: #${task.archNodeId}`);
  }
  if (task.gitSummary) {
    lines.push(`Git Diff Summary: ${task.gitSummary}`);
  }
  if (task.retryCount >= maxRetryWarning) {
    lines.push(
      `WARNING: Task retry count (${task.retryCount}) reached warning threshold (${maxRetryWarning}). Consider pausing to inspect root cause or ask the user.`,
    );
  }
  return lines.join('\n');
}

export function formatArchitectureResult(result: SaveArchitectureResult): string {
  const lines = [
    `Saved architecture v${result.version.id}: ${result.version.title}`,
    `Extracted nodes (${result.extractedNodeIds.length}): ${result.extractedNodeIds.join(', ') || '(none)'}`,
  ];
  if (result.warnings.length > 0) {
    lines.push('', '## Warnings');
    for (const warning of result.warnings) {
      lines.push(`- ${warning}`);
    }
  }
  return lines.join('\n');
}

export function formatApprovalDecision(
  approval: ApprovalModel,
  dashboardUrl: string | null,
  archWarnings: readonly string[] = [],
): string {
  const lines: string[] = [
    `Approval [${approval.id}] for task [${approval.taskId}]: ${approval.status.toUpperCase()}`,
  ];

  if (approval.status === 'pending') {
    if (dashboardUrl) {
      lines.push(`Dashboard URL: ${dashboardUrl}`);
    }
    lines.push(
      'Instruction: Pause this turn and ask the user to review/annotate this milestone on the Dashboard, then call `roadmap_get` on the next turn to read their decision.',
    );
  } else {
    if (approval.feedback) {
      lines.push(`Feedback: ${approval.feedback}`);
    }
    if (approval.annotations.length > 0) {
      lines.push('', '## Inline Annotations (Point-and-Comment)');
      for (const ann of approval.annotations) {
        lines.push(`- [${ann.targetType}:${ann.targetId}] ${ann.comment}`);
      }
    }
  }

  if (archWarnings.length > 0) {
    lines.push('', '## Architecture Warnings');
    for (const warning of archWarnings) {
      lines.push(`- ${warning}`);
    }
  }

  return lines.join('\n');
}
