import {
  AlertCircle,
  CheckCircle2,
  Clock,
  Loader2,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  Square,
} from 'lucide-react';
import React, { useMemo, useState } from 'react';
import { ExecutionRecord } from '../shared/types';

interface ExecutionsViewProps {
  executions: ExecutionRecord[];
  onRefresh: () => void;
  onRetry: (id: string) => void;
  onStop: (id: string) => void;
  onApprove: (id: string, approved: boolean) => void;
  onOpenWorkflow: (workflowId: string, execution: ExecutionRecord) => void;
}

export function ExecutionsView({
  executions,
  onRefresh,
  onRetry,
  onStop,
  onApprove,
  onOpenWorkflow,
}: ExecutionsViewProps) {
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [selectedId, setSelectedId] = useState<string | null>(executions[0]?.id ?? null);

  const filtered = useMemo(() => {
    if (statusFilter === 'all') return executions;
    return executions.filter((e) => e.status === statusFilter);
  }, [executions, statusFilter]);

  const selected = useMemo(
    () => executions.find((e) => e.id === selectedId) ?? filtered[0] ?? null,
    [executions, selectedId, filtered]
  );

  return (
    <div className="flex-1 flex flex-col lg:flex-row h-full overflow-hidden bg-[#0B101B]">
      {/* Left List */}
      <div className="w-full lg:w-96 border-b lg:border-b-0 lg:border-r border-[#1E293B] bg-[#121826] flex flex-col max-h-[40vh] lg:max-h-full">
        <div className="p-4 border-b border-[#1E293B] space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-[#F1F5F9]">Execution History ({executions.length})</h2>
            <button
              type="button"
              onClick={onRefresh}
              aria-label="Refresh execution history"
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-md border border-[#243047] bg-[#141C2E] text-[#CBD5E1] hover:text-white transition-colors"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              Refresh
            </button>
          </div>

          <div className="flex items-center gap-1 overflow-x-auto">
            {['all', 'completed', 'running', 'waiting_approval', 'failed', 'cancelled'].map((st) => (
              <button
                key={st}
                type="button"
                onClick={() => setStatusFilter(st)}
                className={`px-2.5 py-1 text-xs font-medium rounded-md capitalize whitespace-nowrap shrink-0 transition-colors ${
                  statusFilter === st
                    ? 'bg-[#F97316] text-white'
                    : 'bg-[#1A2234] text-[#94A3B8] hover:text-white'
                }`}
              >
                {st.replace('_', ' ')}
              </button>
            ))}
          </div>
        </div>

        <div className="flex-1 overflow-y-auto divide-y divide-[#1E293B]">
          {filtered.length === 0 ? (
            <div className="p-8 text-center text-xs text-[#64748B]">
              No executions recorded yet for this filter.
            </div>
          ) : (
            filtered.map((ex) => {
              const active = selected?.id === ex.id;
              return (
                <button
                  key={ex.id}
                  type="button"
                  onClick={() => setSelectedId(ex.id)}
                  className={`w-full p-3.5 text-left transition-colors ${
                    active ? 'bg-[#1A2234]' : 'hover:bg-[#161F33]'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-[#F1F5F9] truncate">{ex.workflowName}</span>
                    <span className="font-mono text-[11px] text-[#94A3B8] tabular-nums shrink-0">
                      {ex.durationMs !== undefined ? `${ex.durationMs}ms` : 'Live'}
                    </span>
                  </div>
                  <div className="flex items-center gap-2 mt-1.5 text-[11px] text-[#94A3B8]">
                    {ex.status === 'completed' && <CheckCircle2 className="w-3.5 h-3.5 text-[#22C55E]" />}
                    {ex.status === 'failed' && <AlertCircle className="w-3.5 h-3.5 text-[#EF4444]" />}
                    {ex.status === 'running' && <Loader2 className="w-3.5 h-3.5 text-[#F97316] animate-spin" />}
                    {ex.status === 'waiting_approval' && <ShieldAlert className="w-3.5 h-3.5 text-[#F59E0B]" />}
                    {(ex.status === 'cancelled' || ex.status === 'queued') && (
                      <Clock className="w-3.5 h-3.5 text-[#94A3B8]" />
                    )}
                    <span className="capitalize">{ex.status.replace('_', ' ')}</span>
                    <span aria-hidden="true">·</span>
                    <span>{ex.triggerType}</span>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono tabular-nums">{new Date(ex.startedAt).toLocaleTimeString()}</span>
                  </div>
                </button>
              );
            })
          )}
        </div>
      </div>

      {/* Right Detail Pane */}
      <div className="flex-1 overflow-y-auto p-5">
        {!selected ? (
          <div className="h-full flex items-center justify-center text-sm text-[#64748B]">
            Select an execution run to inspect node-by-node inputs, outputs, and logs.
          </div>
        ) : (
          <div className="max-w-4xl mx-auto space-y-5">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-[#1E293B]">
              <div>
                <h3 className="text-base font-semibold text-[#F1F5F9]">{selected.workflowName}</h3>
                <div className="flex items-center flex-wrap gap-2 text-xs text-[#94A3B8] mt-1 font-mono tabular-nums">
                  <span>{selected.id}</span>
                  <span aria-hidden="true">·</span>
                  <span className="capitalize">{selected.status.replace('_', ' ')}</span>
                  <span aria-hidden="true">·</span>
                  <span>{new Date(selected.startedAt).toLocaleString()}</span>
                  {selected.durationMs !== undefined && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span>{selected.durationMs}ms</span>
                    </>
                  )}
                </div>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => onOpenWorkflow(selected.workflowId, selected)}
                  className="px-3 py-1.5 text-xs font-medium rounded-md border border-[#243047] bg-[#141C2E] text-[#E2E8F0] hover:bg-[#1E293B] whitespace-nowrap"
                >
                  Open in Editor
                </button>
                {selected.status === 'running' || selected.status === 'waiting_approval' ? (
                  <button
                    type="button"
                    onClick={() => onStop(selected.id)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-md bg-[#DC2626] hover:bg-[#B91C1C] text-white whitespace-nowrap"
                  >
                    <Square className="w-3 h-3" />
                    Stop
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => onRetry(selected.id)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-md bg-[#F97316] hover:bg-[#EA580C] text-white whitespace-nowrap"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    Retry Run
                  </button>
                )}
              </div>
            </div>

            {selected.status === 'waiting_approval' && selected.pendingApproval && (
              <div className="p-4 rounded-xl bg-[#78350F]/30 border border-[#D97706] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <div className="text-sm font-semibold text-[#FDE68A]">
                    Pending Approval: {selected.pendingApproval.nodeName}
                  </div>
                  <p className="text-xs text-[#FEF3C7]/85 mt-1">{selected.pendingApproval.actionSummary}</p>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => onApprove(selected.id, true)}
                    className="px-3 py-1.5 text-xs font-semibold rounded-md bg-[#16A34A] hover:bg-[#15803D] text-white"
                  >
                    Approve
                  </button>
                  <button
                    type="button"
                    onClick={() => onApprove(selected.id, false)}
                    className="px-3 py-1.5 text-xs font-semibold rounded-md bg-[#DC2626] hover:bg-[#B91C1C] text-white"
                  >
                    Reject
                  </button>
                </div>
              </div>
            )}

            {selected.error && (
              <div className="p-3.5 rounded-xl bg-[#7F1D1D]/25 border border-[#991B1B] text-xs text-[#FCA5A5]">
                <div className="font-semibold mb-1">Execution Error</div>
                <div className="font-mono break-words">{selected.error}</div>
              </div>
            )}

            {/* Node Execution Results */}
            <div className="space-y-3">
              <h4 className="text-xs font-semibold text-[#94A3B8]">
                Node Results ({Object.keys(selected.nodeResults).length})
              </h4>
              {Object.values(selected.nodeResults).map((nr) => (
                <div
                  key={nr.nodeId}
                  className="rounded-xl border border-[#1E293B] bg-[#121826] p-4 space-y-3"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      {nr.status === 'success' && <CheckCircle2 className="w-4 h-4 text-[#22C55E]" />}
                      {nr.status === 'failed' && <AlertCircle className="w-4 h-4 text-[#EF4444]" />}
                      {nr.status === 'running' && <Loader2 className="w-4 h-4 text-[#F97316] animate-spin" />}
                      <span className="text-sm font-semibold text-[#F1F5F9]">{nr.nodeName}</span>
                      <span className="text-xs text-[#64748B] font-mono">{nr.nodeType}</span>
                    </div>
                    <div className="text-xs font-mono text-[#94A3B8] tabular-nums">
                      {nr.durationMs !== undefined ? `${nr.durationMs}ms` : nr.status} · attempt {nr.attempts}
                    </div>
                  </div>

                  {nr.error && (
                    <div className="p-2.5 rounded-lg bg-[#7F1D1D]/25 border border-[#991B1B] text-xs font-mono text-[#FCA5A5]">
                      {nr.error}
                    </div>
                  )}

                  {nr.agentTrace && nr.agentTrace.length > 0 && (
                    <div className="space-y-1.5">
                      <div className="text-xs font-medium text-[#38BDF8]">
                        Autonomous Agent Tool Trace ({nr.agentTrace.length} steps)
                      </div>
                      <div className="space-y-1.5">
                        {nr.agentTrace.map((st, idx) => (
                          <div
                            key={idx}
                            className="p-2.5 rounded-lg bg-[#0B101B] border border-[#1E293B] text-[11px] font-mono text-[#CBD5E1]"
                          >
                            Step {st.step}: {st.toolName ? `Tool ${st.toolName}` : 'Final Response'}
                            {st.toolArgs ? ` · args=${JSON.stringify(st.toolArgs)}` : ''}
                            {st.error ? ` · ERROR=${st.error}` : ''}
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                    <div>
                      <div className="text-[11px] font-medium text-[#94A3B8] mb-1">Input JSON</div>
                      <pre className="p-2.5 rounded-lg bg-[#0B101B] border border-[#1E293B] text-[11px] font-mono text-[#CBD5E1] max-h-48 overflow-auto whitespace-pre-wrap break-words">
                        {JSON.stringify(nr.input ?? {}, null, 2)}
                      </pre>
                    </div>
                    <div>
                      <div className="text-[11px] font-medium text-[#94A3B8] mb-1">Output JSON</div>
                      <pre className="p-2.5 rounded-lg bg-[#0B101B] border border-[#1E293B] text-[11px] font-mono text-[#E2E8F0] max-h-48 overflow-auto whitespace-pre-wrap break-words">
                        {JSON.stringify(nr.output ?? {}, null, 2)}
                      </pre>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
