import {
  AlertCircle,
  CheckCircle2,
  Copy,
  KeyRound,
  Loader2,
  Play,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import React, { useMemo, useState } from 'react';
import { api } from '../api/client';
import { NODE_CATALOG_MAP } from '../shared/nodeCatalog';
import {
  CredentialSummary,
  ExecutionRecord,
  NodeParameterSchema,
  WorkflowEdge,
  WorkflowNode,
} from '../shared/types';
import { NodeIcon } from './NodeIcon';

interface NodeConfigPanelProps {
  workflowId: string;
  node: WorkflowNode | null;
  allNodes: WorkflowNode[];
  edges: WorkflowEdge[];
  credentials: CredentialSummary[];
  activeExecution: ExecutionRecord | null;
  onChangeNode: (updated: WorkflowNode) => void;
  onDeleteNode: (nodeId: string) => void;
  onNavigateCredentials: () => void;
}

export function NodeConfigPanel({
  workflowId,
  node,
  allNodes,
  edges,
  credentials,
  activeExecution,
  onChangeNode,
  onDeleteNode,
  onNavigateCredentials,
}: NodeConfigPanelProps) {
  const [tab, setTab] = useState<'params' | 'input' | 'output'>('params');
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{
    ok: boolean;
    output?: unknown;
    durationMs?: number;
    error?: string;
    agentTrace?: unknown[];
  } | null>(null);
  const [copiedWebhook, setCopiedWebhook] = useState(false);

  const def = node ? NODE_CATALOG_MAP[node.type] : null;
  const runRecord = node ? activeExecution?.nodeResults[node.id] : undefined;

  // Derive real upstream input data & expression field suggestions
  const upstreamData = useMemo(() => {
    if (!node) return {};
    const incomingEdge = edges.find((e) => e.target === node.id);
    if (incomingEdge) {
      const upstreamRun = activeExecution?.nodeResults[incomingEdge.source];
      if (upstreamRun?.output !== undefined) {
        return upstreamRun.output;
      }
      const upstreamNode = allNodes.find((n) => n.id === incomingEdge.source);
      if (upstreamNode && typeof upstreamNode.config?.payload === 'string') {
        try {
          return JSON.parse(upstreamNode.config.payload);
        } catch {
          return {};
        }
      }
    }
    return { topic: 'Sample movie topic', platform: 'instagram' };
  }, [node, edges, activeExecution, allNodes]);

  const expressionSuggestions = useMemo(() => {
    const keys = new Set<string>(['{{ $json.topic }}', '{{ $json.caption }}', '{{ $json.title }}']);
    if (upstreamData && typeof upstreamData === 'object' && !Array.isArray(upstreamData)) {
      for (const k of Object.keys(upstreamData as Record<string, unknown>).slice(0, 8)) {
        if (!k.startsWith('_')) keys.add(`{{ $json.${k} }}`);
      }
    }
    return Array.from(keys);
  }, [upstreamData]);

  const matchingCredentials = useMemo(() => {
    if (!def?.credentialProvider) return [];
    return credentials.filter((c) => c.provider === def.credentialProvider);
  }, [credentials, def]);

  if (!node || !def) {
    return (
      <aside className="flex flex-col h-full bg-[#121826] border-l border-[#1E293B] p-5 items-center justify-center text-center">
        <p className="text-sm font-medium text-[#CBD5E1]">No node selected</p>
        <p className="text-xs text-[#64748B] mt-1 max-w-[220px] leading-relaxed">
          Select any node on the workflow canvas to configure parameters, expressions, credentials, and run a live test.
        </p>
      </aside>
    );
  }

  const updateConfig = (key: string, value: unknown) => {
    onChangeNode({
      ...node,
      config: {
        ...node.config,
        [key]: value,
      },
    });
  };

  const handleTestNode = async () => {
    setTesting(true);
    setTestResult(null);
    try {
      const res = await api.testNode(node, upstreamData);
      setTestResult(res);
      setTab('output');
    } catch (err) {
      setTestResult({
        ok: false,
        error: err instanceof Error ? err.message : 'Node test failed',
      });
      setTab('output');
    } finally {
      setTesting(false);
    }
  };

  const webhookUrl =
    node.type === 'webhook_trigger'
      ? `${window.location.origin}/api/webhooks/${workflowId}/${node.id}`
      : null;

  const renderField = (param: NodeParameterSchema) => {
    const val = node.config[param.key] ?? param.defaultValue ?? '';
    const fieldId = `param_${node.id}_${param.key}`;

    if (param.type === 'boolean') {
      return (
        <label key={param.key} htmlFor={fieldId} className="flex items-center justify-between gap-3 py-1 cursor-pointer">
          <div>
            <div className="text-xs font-medium text-[#E2E8F0]">{param.label}</div>
            {param.description && <div className="text-[11px] text-[#64748B]">{param.description}</div>}
          </div>
          <input
            id={fieldId}
            type="checkbox"
            checked={Boolean(val)}
            onChange={(e) => updateConfig(param.key, e.target.checked)}
            className="w-4 h-4 accent-[#F97316] rounded"
          />
        </label>
      );
    }

    if (param.type === 'multiselect') {
      const selectedArr = Array.isArray(val) ? val.map(String) : [];
      return (
        <div key={param.key} className="space-y-1.5">
          <div className="text-xs font-medium text-[#E2E8F0]">{param.label}</div>
          <div className="space-y-1.5 bg-[#0B101B] border border-[#243047] rounded-lg p-2.5">
            {(param.options ?? []).map((opt) => {
              const checked = selectedArr.includes(opt.value);
              return (
                <label key={opt.value} className="flex items-center gap-2 text-xs text-[#CBD5E1] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={(e) => {
                      const next = e.target.checked
                        ? [...selectedArr, opt.value]
                        : selectedArr.filter((v) => v !== opt.value);
                      updateConfig(param.key, next);
                    }}
                    className="w-3.5 h-3.5 accent-[#F97316]"
                  />
                  <span>{opt.label}</span>
                </label>
              );
            })}
          </div>
        </div>
      );
    }

    return (
      <div key={param.key} className="space-y-1.5">
        <div className="flex items-center justify-between gap-2">
          <label htmlFor={fieldId} className="text-xs font-medium text-[#E2E8F0]">
            {param.label}
            {param.required && <span className="text-[#F97316] ml-0.5">*</span>}
          </label>
          {param.supportsExpression && (
            <span className="text-[10px] font-mono text-[#64748B]">Expr</span>
          )}
        </div>

        {param.type === 'select' ? (
          <select
            id={fieldId}
            value={String(val)}
            onChange={(e) => updateConfig(param.key, e.target.value)}
            className="w-full px-2.5 py-2 text-xs rounded-lg bg-[#0B101B] border border-[#243047] text-[#F1F5F9] focus:outline-none focus:border-[#F97316]"
          >
            {(param.options ?? []).map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        ) : param.type === 'textarea' || param.type === 'json' || param.type === 'code' ? (
          <textarea
            id={fieldId}
            rows={param.type === 'code' ? 7 : param.type === 'json' ? 5 : 3}
            value={typeof val === 'string' ? val : JSON.stringify(val, null, 2)}
            onChange={(e) => updateConfig(param.key, e.target.value)}
            placeholder={param.placeholder}
            className={`w-full px-2.5 py-2 text-xs rounded-lg bg-[#0B101B] border border-[#243047] text-[#F1F5F9] placeholder-[#64748B] focus:outline-none focus:border-[#F97316] ${
              param.type === 'json' || param.type === 'code' ? 'font-mono text-[11px]' : ''
            }`}
          />
        ) : (
          <input
            id={fieldId}
            type={param.type === 'number' ? 'number' : 'text'}
            value={String(val)}
            onChange={(e) =>
              updateConfig(param.key, param.type === 'number' ? Number(e.target.value) : e.target.value)
            }
            placeholder={param.placeholder}
            className="w-full px-2.5 py-2 text-xs rounded-lg bg-[#0B101B] border border-[#243047] text-[#F1F5F9] placeholder-[#64748B] focus:outline-none focus:border-[#F97316]"
          />
        )}

        {param.supportsExpression && (
          <div className="flex flex-wrap gap-1">
            {expressionSuggestions.slice(0, 4).map((expr) => (
              <button
                key={expr}
                type="button"
                onClick={() => {
                  const cur = String(val ?? '');
                  updateConfig(param.key, cur ? `${cur} ${expr}` : expr);
                }}
                className="px-1.5 py-0.5 text-[10px] font-mono rounded bg-[#1A2234] text-[#94A3B8] hover:text-white hover:bg-[#243047] transition-colors"
              >
                + {expr}
              </button>
            ))}
          </div>
        )}

        {param.description && <p className="text-[11px] text-[#64748B]">{param.description}</p>}
      </div>
    );
  };

  const displayOutput = testResult
    ? testResult.ok
      ? testResult.output
      : { error: testResult.error }
    : runRecord?.output ?? (runRecord?.error ? { error: runRecord.error } : null);

  const displayTrace = (testResult?.agentTrace ?? runRecord?.agentTrace) as
    | Array<{ step: number; toolName?: string; toolArgs?: unknown; toolResult?: unknown; error?: string; thought?: string }>
    | undefined;

  return (
    <aside className="flex flex-col h-full bg-[#121826] border-l border-[#1E293B] overflow-hidden">
      {/* Node Inspector Header */}
      <div className="p-3.5 border-b border-[#1E293B] space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <div
              className="w-7 h-7 rounded-md flex items-center justify-center shrink-0"
              style={{ backgroundColor: `${def.accentColor}1A`, color: def.accentColor }}
            >
              <NodeIcon name={def.icon} className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <div className="text-xs font-semibold text-[#F1F5F9] truncate">{def.label}</div>
              <div className="text-[11px] text-[#64748B] font-mono truncate">{node.id}</div>
            </div>
          </div>
          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={handleTestNode}
              disabled={testing}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-semibold rounded-md bg-[#F97316] hover:bg-[#EA580C] text-white disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
            >
              {testing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5" />}
              Test Node
            </button>
            <button
              type="button"
              onClick={() => onDeleteNode(node.id)}
              aria-label={`Delete ${node.name}`}
              title="Delete & reconnect"
              className="p-1.5 rounded-md text-[#94A3B8] hover:text-[#EF4444] hover:bg-[#1E293B] transition-colors"
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {/* Inspector Mode Tabs */}
        <div className="flex items-center gap-1 p-1 bg-[#0B101B] rounded-lg border border-[#1E293B]">
          {(['params', 'input', 'output'] as const).map((t) => (
            <button
              key={t}
              type="button"
              onClick={() => setTab(t)}
              className={`flex-1 py-1.5 text-xs font-medium rounded-md capitalize transition-colors ${
                tab === t ? 'bg-[#1E293B] text-white' : 'text-[#94A3B8] hover:text-white'
              }`}
            >
              {t === 'params' ? 'Parameters' : t === 'input' ? 'Input' : 'Output'}
            </button>
          ))}
        </div>
      </div>

      {/* Scrollable Inspector Content */}
      <div className="flex-1 overflow-y-auto p-3.5 space-y-4">
        {tab === 'params' && (
          <>
            <div className="space-y-1.5">
              <label htmlFor={`node_name_${node.id}`} className="text-xs font-medium text-[#E2E8F0]">
                Node Name
              </label>
              <input
                id={`node_name_${node.id}`}
                type="text"
                value={node.name}
                onChange={(e) => onChangeNode({ ...node, name: e.target.value })}
                className="w-full px-2.5 py-2 text-xs rounded-lg bg-[#0B101B] border border-[#243047] text-[#F1F5F9] focus:outline-none focus:border-[#F97316]"
              />
            </div>

            {webhookUrl && (
              <div className="p-2.5 rounded-lg bg-[#0B101B] border border-[#243047] space-y-1.5">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-medium text-[#CBD5E1]">Live Webhook Endpoint</span>
                  <button
                    type="button"
                    onClick={() => {
                      void navigator.clipboard?.writeText(webhookUrl);
                      setCopiedWebhook(true);
                      setTimeout(() => setCopiedWebhook(false), 1800);
                    }}
                    className="inline-flex items-center gap-1 text-[11px] text-[#F97316] hover:text-[#FDBA74]"
                  >
                    <Copy className="w-3 h-3" />
                    {copiedWebhook ? 'Copied' : 'Copy'}
                  </button>
                </div>
                <div className="font-mono text-[11px] text-[#94A3B8] break-all">{webhookUrl}</div>
              </div>
            )}

            {def.credentialProvider && (
              <div className="space-y-1.5 p-3 rounded-lg bg-[#0F1524] border border-[#1E293B]">
                <div className="flex items-center justify-between gap-2">
                  <label htmlFor={`cred_${node.id}`} className="text-xs font-medium text-[#E2E8F0] flex items-center gap-1.5">
                    <KeyRound className="w-3.5 h-3.5 text-[#F97316]" />
                    Credential ({def.credentialProvider})
                  </label>
                  <button
                    type="button"
                    onClick={onNavigateCredentials}
                    className="text-[11px] text-[#38BDF8] hover:underline"
                  >
                    Manage
                  </button>
                </div>
                <select
                  id={`cred_${node.id}`}
                  value={node.credentialId || ''}
                  onChange={(e) => onChangeNode({ ...node, credentialId: e.target.value || undefined })}
                  className="w-full px-2.5 py-2 text-xs rounded-lg bg-[#0B101B] border border-[#243047] text-[#F1F5F9] focus:outline-none focus:border-[#F97316]"
                >
                  <option value="">
                    {def.credentialOptional ? 'None (Optional / Default)' : 'Select configured credential...'}
                  </option>
                  {matchingCredentials.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name} {c.lastTestSuccess ? '(Verified)' : '(Unverified)'}
                    </option>
                  ))}
                </select>
              </div>
            )}

            <div className="space-y-3">{def.parameters.map(renderField)}</div>

            {/* Execution Safety & Reliability Controls */}
            <div className="pt-3 border-t border-[#1E293B] space-y-3">
              <div className="text-xs font-semibold text-[#94A3B8] flex items-center gap-1.5">
                <ShieldCheck className="w-3.5 h-3.5 text-[#CBD5E1]" />
                Execution Guardrails
              </div>

              <label className="flex items-center justify-between gap-2 text-xs text-[#CBD5E1] cursor-pointer">
                <span>Require Human Approval before executing</span>
                <input
                  type="checkbox"
                  checked={Boolean(node.requireApproval)}
                  onChange={(e) => onChangeNode({ ...node, requireApproval: e.target.checked })}
                  className="w-4 h-4 accent-[#F97316]"
                />
              </label>

              <label className="flex items-center justify-between gap-2 text-xs text-[#CBD5E1] cursor-pointer">
                <span>Disable Node (Skip during run)</span>
                <input
                  type="checkbox"
                  checked={Boolean(node.disabled)}
                  onChange={(e) => onChangeNode({ ...node, disabled: e.target.checked })}
                  className="w-4 h-4 accent-[#F97316]"
                />
              </label>

              <div className="grid grid-cols-2 gap-2">
                <div className="space-y-1">
                  <label htmlFor={`retries_${node.id}`} className="text-[11px] text-[#94A3B8]">
                    Retries (0-3)
                  </label>
                  <input
                    id={`retries_${node.id}`}
                    type="number"
                    min={0}
                    max={3}
                    value={node.retryCount ?? 0}
                    onChange={(e) => onChangeNode({ ...node, retryCount: Number(e.target.value) })}
                    className="w-full px-2 py-1.5 text-xs font-mono rounded-md bg-[#0B101B] border border-[#243047] text-[#F1F5F9]"
                  />
                </div>
                <div className="space-y-1">
                  <label htmlFor={`timeout_${node.id}`} className="text-[11px] text-[#94A3B8]">
                    Timeout (ms)
                  </label>
                  <input
                    id={`timeout_${node.id}`}
                    type="number"
                    min={1000}
                    max={180000}
                    step={1000}
                    value={node.timeoutMs ?? 45000}
                    onChange={(e) => onChangeNode({ ...node, timeoutMs: Number(e.target.value) })}
                    className="w-full px-2 py-1.5 text-xs font-mono rounded-md bg-[#0B101B] border border-[#243047] text-[#F1F5F9]"
                  />
                </div>
              </div>
            </div>
          </>
        )}

        {tab === 'input' && (
          <div className="space-y-2">
            <div className="text-xs font-medium text-[#CBD5E1]">Upstream Input Data ($json)</div>
            <p className="text-[11px] text-[#64748B]">
              Real output passed from the previous executed node, or the trigger payload before execution.
            </p>
            <pre className="p-3 rounded-lg bg-[#0B101B] border border-[#1E293B] text-[11px] font-mono text-[#CBD5E1] overflow-x-auto whitespace-pre-wrap break-words">
              {JSON.stringify(runRecord?.input ?? upstreamData, null, 2)}
            </pre>
          </div>
        )}

        {tab === 'output' && (
          <div className="space-y-3">
            {testResult && (
              <div
                className={`flex items-center gap-2 p-2.5 rounded-lg border text-xs ${
                  testResult.ok
                    ? 'bg-[#14532D]/25 border-[#166534] text-[#86EFAC]'
                    : 'bg-[#7F1D1D]/25 border-[#991B1B] text-[#FCA5A5]'
                }`}
              >
                {testResult.ok ? (
                  <CheckCircle2 className="w-4 h-4 shrink-0" />
                ) : (
                  <AlertCircle className="w-4 h-4 shrink-0" />
                )}
                <span className="flex-1">
                  {testResult.ok
                    ? `Node test succeeded in ${testResult.durationMs}ms`
                    : testResult.error}
                </span>
              </div>
            )}

            {displayTrace && displayTrace.length > 0 && (
              <div className="space-y-1.5">
                <div className="text-xs font-semibold text-[#CBD5E1]">
                  AI Agent Tool Execution Trace ({displayTrace.length} steps)
                </div>
                <div className="space-y-1.5">
                  {displayTrace.map((st, idx) => (
                    <div
                      key={idx}
                      className="p-2.5 rounded-lg bg-[#0B101B] border border-[#1E293B] text-[11px] space-y-1"
                    >
                      <div className="font-mono text-[#38BDF8]">
                        Step {st.step}
                        {st.toolName ? ` · Tool: ${st.toolName}` : ' · Final Answer'}
                      </div>
                      {st.toolArgs !== undefined && (
                        <pre className="text-[#94A3B8] font-mono overflow-x-auto whitespace-pre-wrap">
                          Args: {JSON.stringify(st.toolArgs)}
                        </pre>
                      )}
                      {st.error && <div className="text-[#FCA5A5]">Error: {st.error}</div>}
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div className="space-y-1.5">
              <div className="text-xs font-medium text-[#CBD5E1]">Node Output JSON</div>
              {displayOutput ? (
                <pre className="p-3 rounded-lg bg-[#0B101B] border border-[#1E293B] text-[11px] font-mono text-[#E2E8F0] overflow-x-auto whitespace-pre-wrap break-words">
                  {JSON.stringify(displayOutput, null, 2)}
                </pre>
              ) : (
                <p className="text-xs text-[#64748B] py-4">
                  Click "Test Node" or run the workflow to inspect real backend output here.
                </p>
              )}
            </div>
          </div>
        )}
      </div>
    </aside>
  );
}
