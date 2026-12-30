// Lucian UX/UI Prompt #455 · MIT License (c) 2026 Seokwoooo · https://lucianlabs.dev/uxui-prompt/#455
import { useState, type FormEvent } from 'react';
import '../styles/lucian-elements.css';
import type { ApprovalModel, PendingPinDraft, ReviewAnnotation } from '../types.js';

interface ApprovalReviewProps {
  approval: ApprovalModel;
  externalPins: readonly PendingPinDraft[];
  onRemoveExternalPin: (index: number) => void;
  onOpenRadar?: () => void;
  onResolve: (payload: {
    status: 'approved' | 'rejected';
    feedback?: string | null;
    annotations: ReviewAnnotation[];
  }) => Promise<void>;
}

export function ApprovalReview({
  approval,
  externalPins,
  onRemoveExternalPin,
  onOpenRadar,
  onResolve,
}: ApprovalReviewProps) {
  const [linePins, setLinePins] = useState<PendingPinDraft[]>([]);
  const [activeLineId, setActiveLineId] = useState<string | null>(null);
  const [pinComment, setPinComment] = useState('');
  const [feedback, setFeedback] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const detailLines = approval.detailOrDiff ? approval.detailOrDiff.split(/\r?\n/) : [];
  const allPins: ReviewAnnotation[] = [...externalPins, ...linePins];

  const handleAddLinePin = (e: FormEvent): void => {
    e.preventDefault();
    if (!activeLineId || !pinComment.trim()) {
      return;
    }
    setLinePins((prev) => [
      ...prev,
      { targetType: 'line', targetId: activeLineId, comment: pinComment.trim() },
    ]);
    setPinComment('');
    setActiveLineId(null);
  };

  const handleDecision = async (decision: 'approved' | 'rejected'): Promise<void> => {
    if (submitting) {
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      await onResolve({
        status: decision,
        feedback: feedback.trim() || null,
        annotations: allPins,
      });
      setLinePins([]);
      setFeedback('');
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to submit review');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="ux u455-c" role="group" aria-label="Milestone Approval Review">
      <div className="u455-full">
        {/* Lucian #455 Tool Call Approval Header */}
        <div className="u455-hd">
          <span className="u455-tl" aria-hidden="true">
            <svg viewBox="0 0 24 24">
              <path d="m6.5 8 4 4-4 4M12.5 16.5h5" />
            </svg>
          </span>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span
                className="rounded-full px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider"
                style={{
                  background: 'color-mix(in srgb, var(--ux-warn) 16%, transparent)',
                  color: 'var(--ux-warn)',
                }}
              >
                Milestone Gate · Pending Review
              </span>
              {onOpenRadar && (
                <button
                  type="button"
                  onClick={onOpenRadar}
                  className="rounded-full bg-[var(--ux-accent-soft)] px-2.5 py-0.5 text-[11px] font-semibold text-[var(--ux-accent)] transition-opacity hover:opacity-85"
                >
                  Pin Nodes on Radar &rarr;
                </button>
              )}
            </div>
            <h3 className="mt-1.5 text-[14.5px] font-bold tracking-tight text-[var(--ux-ink)]">
              {approval.summary}
            </h3>
          </div>
        </div>

        {/* Line-numbered detail viewer for Point-and-Comment */}
        {detailLines.length > 0 && (
          <div className="mt-3.5">
            <div className="mb-1.5 text-[11px] font-medium text-[var(--ux-ink-3)]">
              Click any line below to attach a Point-and-Comment pin:
            </div>
            <div className="nb-mono max-h-56 overflow-y-auto rounded-xl bg-[var(--ux-surface-2)] text-xs shadow-[inset_0_0_0_1px_var(--ux-line)]">
              {detailLines.map((lineText, idx) => {
                const lineId = `L${idx + 1}`;
                const isSelected = activeLineId === lineId;
                const linePinCount = linePins.filter((p) => p.targetId === lineId).length;
                return (
                  <div key={lineId}>
                    <button
                      type="button"
                      onClick={() => {
                        setActiveLineId(isSelected ? null : lineId);
                        setPinComment('');
                      }}
                      className="flex w-full items-start gap-2 px-2.5 py-1 text-left transition-colors hover:bg-[var(--ux-surface-3)]"
                      style={{
                        background: isSelected
                          ? 'color-mix(in srgb, var(--ux-warn) 14%, transparent)'
                          : undefined,
                        color: 'var(--ux-ink)',
                      }}
                    >
                      <span className="nb-tabular w-8 shrink-0 select-none text-right text-[10px] text-[var(--ux-ink-3)]">
                        {lineId}
                      </span>
                      <span className="min-w-0 flex-1 whitespace-pre-wrap break-words">
                        {lineText || ' '}
                      </span>
                      {linePinCount > 0 && (
                        <span
                          className="shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-bold"
                          style={{
                            background: 'color-mix(in srgb, var(--ux-warn) 22%, transparent)',
                            color: 'var(--ux-warn)',
                          }}
                        >
                          {linePinCount} pin
                        </span>
                      )}
                    </button>

                    {isSelected && (
                      <form
                        onSubmit={handleAddLinePin}
                        className="flex items-center gap-1.5 border-y border-[var(--ux-line-2)] bg-[var(--ux-surface)] px-2.5 py-1.5"
                      >
                        <span
                          className="nb-mono text-[10px] font-bold"
                          style={{ color: 'var(--ux-warn)' }}
                        >
                          {lineId}
                        </span>
                        <input
                          id={`pin-input-${lineId}`}
                          name="pinComment"
                          type="text"
                          autoFocus
                          value={pinComment}
                          onChange={(e) => setPinComment(e.target.value)}
                          placeholder={`Comment on ${lineId}...`}
                          className="nb-input flex-1 px-2.5 py-1 font-sans text-xs"
                        />
                        <button
                          type="submit"
                          disabled={!pinComment.trim()}
                          className="rounded-lg px-2.5 py-1 font-sans text-[11px] font-bold disabled:opacity-40"
                          style={{
                            background: 'var(--ux-warn)',
                            color: 'var(--ux-accent-ink)',
                          }}
                        >
                          Pin
                        </button>
                      </form>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* Attached Point-and-Comment Pins (both Node pins & Line pins) */}
        {allPins.length > 0 && (
          <div className="mt-3">
            <div className="mb-1.5 text-[11px] font-semibold text-[var(--ux-ink-2)]">
              Attached Annotations ({allPins.length}):
            </div>
            <ul className="space-y-1.5">
              {externalPins.map((pin, idx) => (
                <li
                  key={`ext-${pin.targetId}-${idx}`}
                  className="flex items-center justify-between gap-2 rounded-xl bg-[var(--ux-surface-2)] px-2.5 py-1.5 text-xs shadow-[inset_0_0_0_1px_var(--ux-line)]"
                >
                  <span className="min-w-0 truncate text-[var(--ux-ink)]">
                    <span className="nb-mono mr-1.5 rounded-md bg-[var(--ux-accent-soft)] px-1.5 py-0.5 text-[10px] font-bold text-[var(--ux-accent)]">
                      node:{pin.targetId}
                    </span>
                    {pin.comment}
                  </span>
                  <button
                    type="button"
                    onClick={() => onRemoveExternalPin(idx)}
                    aria-label={`Remove pin on ${pin.targetId}`}
                    className="shrink-0 text-[var(--ux-ink-3)] hover:text-[var(--ux-danger)]"
                  >
                    &times;
                  </button>
                </li>
              ))}
              {linePins.map((pin, idx) => (
                <li
                  key={`line-${pin.targetId}-${idx}`}
                  className="flex items-center justify-between gap-2 rounded-xl bg-[var(--ux-surface-2)] px-2.5 py-1.5 text-xs shadow-[inset_0_0_0_1px_var(--ux-line)]"
                >
                  <span className="min-w-0 truncate text-[var(--ux-ink)]">
                    <span
                      className="nb-mono mr-1.5 rounded-md px-1.5 py-0.5 text-[10px] font-bold"
                      style={{
                        background: 'color-mix(in srgb, var(--ux-warn) 18%, transparent)',
                        color: 'var(--ux-warn)',
                      }}
                    >
                      line:{pin.targetId}
                    </span>
                    {pin.comment}
                  </span>
                  <button
                    type="button"
                    onClick={() => setLinePins((prev) => prev.filter((_, i) => i !== idx))}
                    aria-label={`Remove pin on ${pin.targetId}`}
                    className="shrink-0 text-[var(--ux-ink-3)] hover:text-[var(--ux-danger)]"
                  >
                    &times;
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}

        {/* Overall Feedback & Lucian #455 Decision Buttons */}
        <div className="mt-3.5 space-y-2.5">
          <textarea
            id={`approval-feedback-${approval.id}`}
            name="approvalFeedback"
            rows={2}
            value={feedback}
            onChange={(e) => setFeedback(e.target.value)}
            placeholder="Optional overall feedback for the agent..."
            className="nb-input w-full px-3 py-2 text-xs"
          />

          {error && (
            <p className="text-xs font-medium" style={{ color: 'var(--ux-danger)' }}>
              {error}
            </p>
          )}

          <div className="flex flex-wrap items-center justify-end gap-2">
            <button
              type="button"
              disabled={submitting}
              onClick={() => {
                void handleDecision('rejected');
              }}
              className="u455-b u455-no"
            >
              {submitting && <i className="u455-sp" aria-hidden="true" />}
              <span>
                {submitting
                  ? 'Sending…'
                  : allPins.length > 0
                    ? `Request Changes (${allPins.length} pins)`
                    : 'Request Changes'}
              </span>
            </button>
            <button
              type="button"
              disabled={submitting}
              onClick={() => {
                void handleDecision('approved');
              }}
              className="u455-b u455-ok"
            >
              {submitting && <i className="u455-sp" aria-hidden="true" />}
              <span>{submitting ? 'Sending…' : 'Approve Milestone'}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
