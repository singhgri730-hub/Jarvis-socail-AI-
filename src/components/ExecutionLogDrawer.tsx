import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Loader2,
  RotateCcw,
  ShieldAlert,
  Square,
  Terminal,
} from 'lucide-react';
import React, { useState } from 'react';
import { ExecutionRecord } from '../shared/types';

interface ExecutionLogDrawerProps {
  execution: ExecutionRecord | null;
  expanded: boolean;
  onToggleExpand: () => void;
  onStop: (id: string) => void;
  onRetry: (id: string) => void;
  onApprove: (id: string, approved: boolean) => void;
  onSelectNode: (nodeId: string) => void;
  fullHeight?: boolean;
}

export function ExecutionLogDrawer({
  execution,
  expanded,
  onToggleExpand,
  onStop,
  onRetry,
  onApprove,
  onSelectNode,
  fullHeight = false,
}: ExecutionLogDrawerProps) {
  const [expandedLogId, setExpandedLogId] = useState<string | null>(null);

  const nodeValues = execution ? Object.values(execution.nodeResults) : [];
  const succeededCount = nodeValues.filter((n) => n.status === 'success').length;
  const failedCount = nodeValues.filter((n) => n.status === 'failed').length;
  const isRunning =
    execution?.status === 'running' || execution?.status === 'waiting_approval';

  const statusColor =
    execution?.status === 'completed'
      ? 'text-[#22C55E]'
      : execution?.status === 'failed'
        ? 'text-[#EF4444]'
        : execution?.status === 'waiting_approval'
          ? 'text-[#F59E0B]'
          : execution?.status === 'running'
            ? 'text-[#F97316]'
            : 'text-[#94A3B8]';

  return (
    <section
      aria-label="Execution Logs Dashboard"
      className={`flex flex-col bg-[#0F1524] border-t border-[#1E293B] ${
        fullHeight ? 'h-full' : expanded ? 'h-64' : 'h-11'
      } transition-all shrink-0 overflow-hidden`}
    >
      {/* Header Bar */}
      <div className="h-11 px-4 flex items-center justify-between gap-3 border-b border-[#1E293B] shrink-0">
        <div className="flex items-center gap-3 min-w-0">
          <button
            type="button"
            onClick={onToggleExpand}
            className="inline-flex items-center gap-2 text-xs font-semibold text-[#F1F5F9] hover:text-white whitespace-nowrap shrink-0"
          >
            <Terminal className="w-3.5 h-3.5 text-[#F97316]" />
            <span>Execution Logs</span>
            {!fullHeight &&
              (expanded ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronUp className="w-3.5 h-3.5" />)}
          </button>

          {execution ? (
            <div className="flex items-center gap-2 text-xs text-[#94A3B8] truncate">
              <span className={`font-semibold capitalize ${statusColor}`}>
                {execution.status.replace('_', ' ')}
              </span>
              <span aria-hidden="true">·</span>
              <span className="tabular-nums">{succeededCount} passed</span>
              {failedCount > 0 && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="text-[#FCA5A5] tabular-nums">{failedCount} failed</span>
                </>
              )}
              {execution.durationMs !== undefined && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono tabular-nums">{execution.durationMs}ms</span>
                </>
              )}
            </div>
          ) : (
            <span className="text-xs text-[#64748B] truncate">Run a workflow to stream live execution events</span>
          )}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {execution && isRunning && (
            <button
              type="button"
              onClick={() => onStop(execution.id)}
              className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium rounded-md bg-[#7F1D1D] hover:bg-[#991B1B] text-white transition-colors whitespace-nowrap shrink-0"
            >
              <Square className="w-3 h-3" />
              Stop
            </button>
          )}
          {execution && !isRunning && (
            <button
              type="button"
              onClick={() => onRetry(execution.id)}
              className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium rounded-md border border-[#243047] bg-[#141C2E] hover:bg-[#1E293B] text-[#E2E8F0] transition-colors whitespace-nowrap shrink-0"
            >
              <RotateCcw className="w-3 h-3" />
              Retry
            </button>
          )}
        </div>
      </div>

      {/* Expanded Body */}
      {(expanded || fullHeight) && (
        <div className="flex-1 overflow-y-auto p-3 space-y-2">
          {/* Human Approval Gate Banner */}
          {execution?.status === 'waiting_approval' && execution.pendingApproval && (
            <div className="p-3 rounded-lg bg-[#78350F]/30 border border-[#D97706] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex items-start gap-2.5">
                <ShieldAlert className="w-4 h-4 text-[#F59E0B] mt-0.5 shrink-0" />
                <div>
                  <div className="text-xs font-semibold text-[#FDE68A]">
                    Human Approval Required: {execution.pendingApproval.nodeName}
                  </div>
                  <p className="text-xs text-[#FEF3C7]/85 mt-0.5">
                    {execution.pendingApproval.actionSummary}
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => onApprove(execution.id, true)}
                  className="px-3 py-1.5 text-xs font-semibold rounded-md bg-[#16A34A] hover:bg-[#15803D] text-white whitespace-nowrap"
                >
                  Approve & Continue
                </button>
                <button
                  type="button"
                  onClick={() => onApprove(execution.id, false)}
                  className="px-3 py-1.5 text-xs font-semibold rounded-md bg-[#DC2626] hover:bg-[#B91C1C] text-white whitespace-nowrap"
                >
                  Reject
                </button>
              </div>
            </div>
          )}

          {!execution || execution.logs.length === 0 ? (
            <div className="py-8 text-center text-xs text-[#64748B]">
              No execution logs yet. Click "Run" in the top bar to execute the active workflow.
            </div>
          ) : (
            <div className="space-y-1">
              {execution.logs.map((entry) => {
                const isExpanded = expandedLogId === entry.id;
                return (
                  <div
                    key={entry.id}
                    className="rounded-md bg-[#121826] border border-[#1E293B] px-3 py-2 text-xs"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-start gap-2 min-w-0 flex-1">
                        {entry.level === 'error' ? (
                          <AlertCircle className="w-3.5 h-3.5 text-[#EF4444] mt-0.5 shrink-0" />
                        ) : entry.level === 'success' ? (
                          <CheckCircle2 className="w-3.5 h-3.5 text-[#22C55E] mt-0.5 shrink-0" />
                        ) : entry.level === 'warn' ? (
                          <ShieldAlert className="w-3.5 h-3.5 text-[#F59E0B] mt-0.5 shrink-0" />
                        ) : (
                          <Loader2 className="w-3.5 h-3.5 text-[#38BDF8] mt-0.5 shrink-0" />
                        )}
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center flex-wrap gap-x-2 gap-y-0.5">
                            <span className="font-mono text-[11px] text-[#64748B] tabular-nums">
                              {new Date(entry.timestamp).toLocaleTimeString()}
                            </span>
                            {entry.nodeName && entry.nodeId && (
                              <button
                                type="button"
                                onClick={() => onSelectNode(entry.nodeId!)}
                                className="font-medium text-[#38BDF8] hover:underline"
                              >
                                {entry.nodeName}
                              </button>
                            )}
                            <span
                              className={
                                entry.level === 'error'
                                  ? 'text-[#FCA5A5]'
                                  : entry.level === 'success'
                                    ? 'text-[#E2E8F0]'
                                    : 'text-[#CBD5E1]'
                              }
                            >
                              {entry.message}
                            </span>
                          </div>
                        </div>
                      </div>
                      {entry.data !== undefined && (
                        <button
                          type="button"
                          onClick={() => setExpandedLogId(isExpanded ? null : entry.id)}
                          className="text-[11px] text-[#94A3B8] hover:text-white shrink-0 font-mono"
                        >
                          {isExpanded ? 'Hide JSON' : 'JSON'}
                        </button>
                      )}
                    </div>
                    {isExpanded && entry.data !== undefined && (
                      <pre className="mt-2 p-2.5 rounded bg-[#0B101B] border border-[#1E293B] text-[11px] font-mono text-[#CBD5E1] overflow-x-auto whitespace-pre-wrap break-words">
                        {JSON.stringify(entry.data, null, 2)}
                      </pre>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
