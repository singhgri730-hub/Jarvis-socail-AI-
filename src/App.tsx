import {
  AlertCircle,
  CheckCircle2,
  Layers,
  LogIn,
  LogOut,
  Play,
  Plus,
  Save,
  Sliders,
  Square,
  Terminal,
  User as UserIcon,
} from 'lucide-react';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, subscribeToExecutions } from './api/client';
import { CredentialsView } from './components/CredentialsView';
import { ExecutionLogDrawer } from './components/ExecutionLogDrawer';
import { ExecutionsView } from './components/ExecutionsView';
import { NodeConfigPanel } from './components/NodeConfigPanel';
import { NodeLibrarySidebar } from './components/NodeLibrarySidebar';
import { NodePickerModal } from './components/NodePickerModal';
import { SavedDataView } from './components/SavedDataView';
import { SignInScreen } from './components/SignInScreen';
import { WorkflowCanvas } from './components/WorkflowCanvas';
import { useAuth } from './context/AuthContext';
import {
  CredentialSummary,
  ExecutionRecord,
  NodeTypeId,
  SavedDataItem,
  WorkflowDefinition,
  WorkflowEdge,
  WorkflowNode,
} from './shared/types';
import {
  addNodeConnected,
  autoLayoutGraph,
  createWorkflowNode,
  deleteNodeAndReconnect,
  insertNodeBetweenEdge,
  makeId,
} from './utils/graphLayout';

type TopView = 'editor' | 'executions' | 'credentials' | 'saved_data';
type MobileTab = 'canvas' | 'nodes' | 'config' | 'logs';

interface GraphSnapshot {
  nodes: WorkflowNode[];
  edges: WorkflowEdge[];
}

export default function App() {
  const { user, profile, authReady, signOutUser } = useAuth();
  const [localMode, setLocalMode] = useState<boolean>(
    () => new URLSearchParams(window.location.search).get('autostart') === '1'
  );
  const [showSignInModal, setShowSignInModal] = useState(false);
  const [showAccountMenu, setShowAccountMenu] = useState(false);
  const accountMenuRef = useRef<HTMLDivElement | null>(null);

  const [view, setView] = useState<TopView>('editor');
  const [mobileTab, setMobileTab] = useState<MobileTab>('canvas');

  const [workflows, setWorkflows] = useState<WorkflowDefinition[]>([]);
  const [activeWorkflow, setActiveWorkflow] = useState<WorkflowDefinition | null>(null);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);

  const [undoStack, setUndoStack] = useState<GraphSnapshot[]>([]);
  const [redoStack, setRedoStack] = useState<GraphSnapshot[]>([]);

  const [executions, setExecutions] = useState<ExecutionRecord[]>([]);
  const [activeExecution, setActiveExecution] = useState<ExecutionRecord | null>(null);
  const [logsExpanded, setLogsExpanded] = useState(true);

  const [credentials, setCredentials] = useState<CredentialSummary[]>([]);
  const [savedData, setSavedData] = useState<SavedDataItem[]>([]);

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [toast, setToast] = useState<{ ok: boolean; text: string } | null>(null);

  const [pickerState, setPickerState] = useState<
    | { mode: 'port'; sourceNodeId: string; sourceHandle: string; label: string }
    | { mode: 'edge'; edgeId: string }
    | { mode: 'trigger' }
    | null
  >(null);

  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (!showAccountMenu) return;
    const handlePointerDown = (e: MouseEvent) => {
      if (accountMenuRef.current && !accountMenuRef.current.contains(e.target as Node)) {
        setShowAccountMenu(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setShowAccountMenu(false);
    };
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [showAccountMenu]);

  const showToast = useCallback((ok: boolean, text: string) => {
    setToast({ ok, text });
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => setToast(null), 4000);
  }, []);

  const loadAll = useCallback(async () => {
    try {
      const [wfRes, execRes, credRes, dataRes] = await Promise.all([
        api.listWorkflows(),
        api.listExecutions(),
        api.listCredentials(),
        api.listSavedData(),
      ]);
      setWorkflows(wfRes.workflows);
      setExecutions(execRes.executions);
      setCredentials(credRes.credentials);
      setSavedData(dataRes.items);
      setActiveWorkflow((prev) => {
        if (prev) {
          const updated = wfRes.workflows.find((w) => w.id === prev.id);
          if (updated) return updated;
        }
        const initial = wfRes.workflows[0] ?? null;
        if (initial) {
          const aiNode = initial.nodes.find((n) => n.type === 'ai_agent') ?? initial.nodes[0];
          setSelectedNodeId((cur) => cur ?? aiNode?.id ?? null);
        }
        return initial;
      });
    } catch (err) {
      showToast(false, err instanceof Error ? err.message : 'Failed to load workspace data');
    } finally {
      setLoading(false);
    }
  }, [showToast]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  // Live SSE execution event subscription
  useEffect(() => {
    const unsubscribe = subscribeToExecutions((ev) => {
      const rec = ev.execution;
      setExecutions((prev) => {
        const idx = prev.findIndex((e) => e.id === rec.id);
        if (idx >= 0) {
          const copy = [...prev];
          copy[idx] = rec;
          return copy;
        }
        return [rec, ...prev].slice(0, 150);
      });
      setActiveExecution((prev) => {
        if (!prev || prev.id === rec.id || ev.type === 'started') {
          return rec;
        }
        return prev;
      });
      if (ev.type === 'completed' || ev.type === 'failed') {
        void api.listSavedData().then((r) => setSavedData(r.items)).catch(() => {});
      }
    });
    return unsubscribe;
  }, []);

  const commitGraphChange = useCallback(
    (updater: (wf: WorkflowDefinition) => { nodes: WorkflowNode[]; edges: WorkflowEdge[] }, newSelection?: string | null) => {
      setActiveWorkflow((prev) => {
        if (!prev) return prev;
        setUndoStack((u) => [...u.slice(-29), { nodes: prev.nodes, edges: prev.edges }]);
        setRedoStack([]);
        const next = updater(prev);
        return {
          ...prev,
          nodes: next.nodes,
          edges: next.edges,
        };
      });
      if (newSelection !== undefined) {
        setSelectedNodeId(newSelection);
      }
      setDirty(true);
    },
    []
  );

  const handleUndo = () => {
    if (!activeWorkflow || undoStack.length === 0) return;
    const prevSnap = undoStack[undoStack.length - 1];
    setRedoStack((r) => [...r, { nodes: activeWorkflow.nodes, edges: activeWorkflow.edges }]);
    setUndoStack((u) => u.slice(0, -1));
    setActiveWorkflow({ ...activeWorkflow, nodes: prevSnap.nodes, edges: prevSnap.edges });
    setDirty(true);
  };

  const handleRedo = () => {
    if (!activeWorkflow || redoStack.length === 0) return;
    const nextSnap = redoStack[redoStack.length - 1];
    setUndoStack((u) => [...u, { nodes: activeWorkflow.nodes, edges: activeWorkflow.edges }]);
    setRedoStack((r) => r.slice(0, -1));
    setActiveWorkflow({ ...activeWorkflow, nodes: nextSnap.nodes, edges: nextSnap.edges });
    setDirty(true);
  };

  const handleSelectWorkflow = (id: string) => {
    const found = workflows.find((w) => w.id === id);
    if (!found) return;
    setActiveWorkflow(found);
    setSelectedNodeId(found.nodes[0]?.id ?? null);
    setUndoStack([]);
    setRedoStack([]);
    setDirty(false);
    const latestForWf = executions.find((e) => e.workflowId === found.id) ?? null;
    setActiveExecution(latestForWf);
  };

  const handleCreateWorkflow = async () => {
    const triggerNode = createWorkflowNode('manual_trigger', [], { x: 64, y: 170 });
    const draft: WorkflowDefinition = {
      id: makeId('wf'),
      name: `Untitled Workflow ${workflows.length + 1}`,
      description: 'Created in Jarvis Social AI V5.0',
      enabled: false,
      nodes: [triggerNode],
      edges: [],
      settings: {
        timeoutMs: 120000,
        maxSteps: 100,
        saveExecutionData: true,
      },
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    try {
      const res = await api.createWorkflow(draft);
      setWorkflows((prev) => [res.workflow, ...prev]);
      setActiveWorkflow(res.workflow);
      setSelectedNodeId(triggerNode.id);
      setActiveExecution(null);
      setUndoStack([]);
      setRedoStack([]);
      setDirty(false);
      showToast(true, `Created "${res.workflow.name}". Tap (+) on the Trigger to add nodes.`);
    } catch (err) {
      showToast(false, err instanceof Error ? err.message : 'Failed to create workflow');
    }
  };

  const handleSaveWorkflow = async (override?: WorkflowDefinition) => {
    const target = override ?? activeWorkflow;
    if (!target) return;
    setSaving(true);
    try {
      const res = await api.saveWorkflow(target);
      setActiveWorkflow(res.workflow);
      setWorkflows((prev) => {
        const idx = prev.findIndex((w) => w.id === res.workflow.id);
        if (idx >= 0) {
          const copy = [...prev];
          copy[idx] = res.workflow;
          return copy;
        }
        return [res.workflow, ...prev];
      });
      setDirty(false);
      showToast(true, `Saved "${res.workflow.name}" to persistent storage.`);
    } catch (err) {
      showToast(false, err instanceof Error ? err.message : 'Failed to save workflow');
    } finally {
      setSaving(false);
    }
  };

  const handleToggleEnabled = async () => {
    if (!activeWorkflow) return;
    const updated = { ...activeWorkflow, enabled: !activeWorkflow.enabled };
    setActiveWorkflow(updated);
    await handleSaveWorkflow(updated);
  };

  const handleDeleteWorkflow = async (id: string) => {
    try {
      await api.deleteWorkflow(id);
      const remaining = workflows.filter((w) => w.id !== id);
      setWorkflows(remaining);
      if (activeWorkflow?.id === id) {
        setActiveWorkflow(remaining[0] ?? null);
        setSelectedNodeId(remaining[0]?.nodes[0]?.id ?? null);
      }
      showToast(true, 'Workflow deleted (backup archived in data/backups).');
    } catch (err) {
      showToast(false, err instanceof Error ? err.message : 'Failed to delete workflow');
    }
  };

  const handleImportWorkflow = async (wf: WorkflowDefinition) => {
    try {
      const res = await api.createWorkflow({
        ...wf,
        id: makeId('wf'),
        name: `${wf.name} (Imported)`,
      });
      setWorkflows((prev) => [res.workflow, ...prev]);
      setActiveWorkflow(res.workflow);
      setSelectedNodeId(res.workflow.nodes[0]?.id ?? null);
      showToast(true, `Imported "${res.workflow.name}".`);
    } catch (err) {
      showToast(false, err instanceof Error ? err.message : 'Import failed');
    }
  };

  const handleExportWorkflow = () => {
    if (!activeWorkflow) return;
    const blob = new Blob([JSON.stringify(activeWorkflow, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${activeWorkflow.name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handlePickerSelect = (type: NodeTypeId) => {
    if (!activeWorkflow || !pickerState) return;
    if (pickerState.mode === 'trigger') {
      const node = createWorkflowNode(type, activeWorkflow.nodes, { x: 64, y: 170 });
      commitGraphChange((wf) => ({ nodes: [...wf.nodes, node], edges: wf.edges }), node.id);
      setMobileTab('config');
      return;
    }
    if (pickerState.mode === 'port') {
      const res = addNodeConnected(
        activeWorkflow.nodes,
        activeWorkflow.edges,
        type,
        pickerState.sourceNodeId,
        pickerState.sourceHandle
      );
      commitGraphChange(() => ({ nodes: res.nodes, edges: res.edges }), res.newNode.id);
      setMobileTab('config');
      return;
    }
    if (pickerState.mode === 'edge') {
      const res = insertNodeBetweenEdge(
        activeWorkflow.nodes,
        activeWorkflow.edges,
        pickerState.edgeId,
        type
      );
      commitGraphChange(() => ({ nodes: res.nodes, edges: res.edges }), res.newNode?.id ?? null);
      setMobileTab('config');
    }
  };

  const handleAddNodeFromLibrary = (type: NodeTypeId) => {
    if (!activeWorkflow) return;
    const attachSource =
      selectedNodeId ?? activeWorkflow.nodes[activeWorkflow.nodes.length - 1]?.id;
    const res = addNodeConnected(activeWorkflow.nodes, activeWorkflow.edges, type, attachSource, 'main');
    commitGraphChange(() => ({ nodes: res.nodes, edges: res.edges }), res.newNode.id);
    setMobileTab('canvas');
  };

  const handleRunWorkflow = async () => {
    if (!activeWorkflow) return;
    try {
      // Save latest draft first so persistence and retries stay completely synced
      let wfToRun = activeWorkflow;
      if (dirty) {
        const saved = await api.saveWorkflow(activeWorkflow);
        wfToRun = saved.workflow;
        setActiveWorkflow(saved.workflow);
        setWorkflows((prev) => prev.map((w) => (w.id === saved.workflow.id ? saved.workflow : w)));
        setDirty(false);
      }
      setLogsExpanded(true);
      const res = await api.executeWorkflow(wfToRun);
      setActiveExecution(res.execution);
      setExecutions((prev) => [res.execution, ...prev.filter((e) => e.id !== res.execution.id)]);
    } catch (err) {
      showToast(false, err instanceof Error ? err.message : 'Failed to execute workflow');
    }
  };

  const handleStopExecution = async (id: string) => {
    try {
      const res = await api.stopExecution(id);
      setActiveExecution(res.execution);
      showToast(true, 'Execution stopped.');
    } catch (err) {
      showToast(false, err instanceof Error ? err.message : 'Could not stop execution');
    }
  };

  const handleRetryExecution = async (id: string) => {
    try {
      setLogsExpanded(true);
      const res = await api.retryExecution(id);
      setActiveExecution(res.execution);
      showToast(true, 'Started retry execution.');
    } catch (err) {
      showToast(false, err instanceof Error ? err.message : 'Retry failed');
    }
  };

  const handleApproveExecution = async (id: string, approved: boolean) => {
    try {
      await api.approveExecution(id, approved);
      showToast(true, approved ? 'Approved action — continuing workflow.' : 'Rejected action — execution halted.');
    } catch (err) {
      showToast(false, err instanceof Error ? err.message : 'Approval submission failed');
    }
  };

  const selectedNode = useMemo(
    () => activeWorkflow?.nodes.find((n) => n.id === selectedNodeId) ?? null,
    [activeWorkflow, selectedNodeId]
  );

  const isRunning =
    activeExecution?.workflowId === activeWorkflow?.id &&
    (activeExecution?.status === 'running' || activeExecution?.status === 'waiting_approval');

  const displayName = profile?.displayName || user?.displayName || user?.email?.split('@')[0] || 'Account';
  const displayEmail = profile?.email || user?.email || '';
  const photoURL = profile?.photoURL || user?.photoURL || '';

  if (!authReady) {
    return (
      <div className="h-screen w-screen flex items-center justify-center bg-[#0B101B] text-sm text-[#94A3B8]">
        Initializing Jarvis Social AI...
      </div>
    );
  }

  if (!user && !localMode) {
    return <SignInScreen onContinueLocal={() => setLocalMode(true)} />;
  }

  return (
    <div className="h-screen w-screen flex flex-col bg-[#0B101B] text-[#F1F5F9] overflow-hidden">
      {/* Top Bar */}
      <header className="h-14 px-3 sm:px-5 flex items-center justify-between gap-2 sm:gap-6 border-b border-[#1E293B] bg-[#0F1524] shrink-0">
        {/* Zone 1: Brand + Active Workflow Title */}
        <div className="flex items-center gap-3 min-w-0 shrink-0">
          <span className="text-sm sm:text-base font-bold tracking-tight text-white whitespace-nowrap shrink-0">
            <span className="sm:hidden">Jarvis AI</span>
            <span className="hidden sm:inline">Jarvis Social AI</span>
          </span>
          {activeWorkflow && view === 'editor' && (
            <input
              type="text"
              aria-label="Workflow name"
              value={activeWorkflow.name}
              onChange={(e) => {
                setActiveWorkflow({ ...activeWorkflow, name: e.target.value });
                setDirty(true);
              }}
              className="hidden md:block w-52 lg:w-64 px-2.5 py-1 text-xs font-medium rounded-md bg-[#141C2E] border border-[#243047] text-[#E2E8F0] focus:outline-none focus:border-[#F97316] truncate"
            />
          )}
        </div>

        {/* Zone 2: Responsive View Switcher (Select on mobile < sm, Clean single-line links on sm+) */}
        <div className="sm:hidden flex-1 min-w-0 max-w-[138px]">
          <select
            aria-label="Workspace view"
            value={view}
            onChange={(e) => setView(e.target.value as TopView)}
            className="w-full px-2 py-1.5 text-xs font-medium rounded-md bg-[#141C2E] border border-[#243047] text-[#F1F5F9] focus:outline-none focus:border-[#F97316]"
          >
            <option value="editor">Editor</option>
            <option value="executions">Executions</option>
            <option value="credentials">Credentials</option>
            <option value="saved_data">Saved Data</option>
          </select>
        </div>

        <nav className="hidden sm:flex items-center gap-5 text-sm font-medium shrink-0">
          {(
            [
              { id: 'editor', label: 'Editor' },
              { id: 'executions', label: 'Executions' },
              { id: 'credentials', label: 'Credentials' },
              { id: 'saved_data', label: 'Saved Data' },
            ] as const
          ).map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setView(item.id)}
              className={`px-1 py-1.5 whitespace-nowrap shrink-0 border-b-2 transition-colors ${
                view === item.id
                  ? 'border-[#F97316] text-white'
                  : 'border-transparent text-[#94A3B8] hover:text-white'
              }`}
            >
              {item.label}
            </button>
          ))}
        </nav>

        {/* Zone 3: Save, Run/Stop, Enable Controls */}
        <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
          {activeWorkflow && (
            <>
              <button
                type="button"
                onClick={handleToggleEnabled}
                aria-pressed={activeWorkflow.enabled}
                className={`hidden sm:inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-md border transition-colors whitespace-nowrap shrink-0 ${
                  activeWorkflow.enabled
                    ? 'border-[#16A34A] bg-[#14532D]/35 text-[#86EFAC]'
                    : 'border-[#243047] bg-[#141C2E] text-[#94A3B8] hover:text-white'
                }`}
              >
                {activeWorkflow.enabled ? 'Enabled' : 'Enable'}
              </button>

              <button
                type="button"
                onClick={() => handleSaveWorkflow()}
                disabled={saving}
                className="inline-flex items-center gap-1.5 px-2.5 sm:px-3 py-1.5 text-xs font-medium rounded-md border border-[#243047] bg-[#141C2E] hover:bg-[#1E293B] text-[#E2E8F0] transition-colors whitespace-nowrap shrink-0"
              >
                <Save className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">{dirty ? 'Save*' : 'Save'}</span>
              </button>

              {isRunning && activeExecution ? (
                <button
                  type="button"
                  onClick={() => handleStopExecution(activeExecution.id)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-md bg-[#DC2626] hover:bg-[#B91C1C] text-white transition-colors whitespace-nowrap shrink-0"
                >
                  <Square className="w-3.5 h-3.5" />
                  Stop
                </button>
              ) : (
                <button
                  type="button"
                  onClick={handleRunWorkflow}
                  className="inline-flex items-center gap-1.5 px-3 sm:px-3.5 py-1.5 text-xs font-semibold rounded-md bg-[#F97316] hover:bg-[#EA580C] text-white transition-colors whitespace-nowrap shrink-0"
                >
                  <Play className="w-3.5 h-3.5" />
                  Run
                </button>
              )}
            </>
          )}

          <div className="hidden sm:block w-px h-5 bg-[#243047] mx-0.5 shrink-0" aria-hidden="true" />

          {user ? (
            <div ref={accountMenuRef} className="relative shrink-0">
              <button
                type="button"
                onClick={() => setShowAccountMenu((v) => !v)}
                aria-expanded={showAccountMenu}
                aria-label="Account menu"
                className="inline-flex items-center gap-2 px-1.5 sm:px-2 py-1 rounded-md border border-[#243047] bg-[#141C2E] hover:bg-[#1E293B] text-xs font-medium text-[#E2E8F0] transition-colors whitespace-nowrap shrink-0"
              >
                {photoURL ? (
                  <img
                    src={photoURL}
                    alt={displayName}
                    referrerPolicy="no-referrer"
                    className="w-6 h-6 rounded-full object-cover shrink-0"
                  />
                ) : (
                  <span className="w-6 h-6 rounded-full bg-[#F97316]/20 text-[#F97316] flex items-center justify-center shrink-0">
                    <UserIcon className="w-3.5 h-3.5" />
                  </span>
                )}
                <span className="hidden xl:inline max-w-[110px] truncate">{displayName}</span>
              </button>

              {showAccountMenu && (
                <div
                  role="menu"
                  className="absolute right-0 mt-2 w-60 rounded-xl border border-[#243047] bg-[#121826] shadow-2xl p-2 z-50"
                >
                  <div className="px-2.5 py-2 border-b border-[#1E293B]">
                    <p className="text-xs font-semibold text-[#F1F5F9] truncate">{displayName}</p>
                    {displayEmail && (
                      <p className="text-[11px] text-[#94A3B8] truncate mt-0.5">{displayEmail}</p>
                    )}
                  </div>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={async () => {
                      setShowAccountMenu(false);
                      await signOutUser();
                      setLocalMode(false);
                      showToast(true, 'Signed out successfully.');
                    }}
                    className="mt-1.5 w-full flex items-center gap-2 px-2.5 py-2 rounded-lg text-xs font-medium text-[#FCA5A5] hover:bg-[#7F1D1D]/30 transition-colors"
                  >
                    <LogOut className="w-3.5 h-3.5 shrink-0" />
                    <span>Sign Out</span>
                  </button>
                </div>
              )}
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setShowSignInModal(true)}
              aria-label="Sign In"
              title="Sign In with Google"
              className="inline-flex items-center gap-1.5 px-2 sm:px-2.5 py-1.5 text-xs font-medium rounded-md border border-[#243047] bg-[#141C2E] hover:bg-[#1E293B] text-[#E2E8F0] transition-colors whitespace-nowrap shrink-0"
            >
              <LogIn className="w-3.5 h-3.5 shrink-0" />
              <span className="hidden sm:inline">Sign In</span>
            </button>
          )}
        </div>
      </header>

      {/* Non-blocking Toast Banner */}
      {toast && (
        <div
          role="status"
          className={`px-4 py-2 text-xs flex items-center justify-between gap-2 border-b shrink-0 ${
            toast.ok
              ? 'bg-[#14532D]/30 border-[#166534] text-[#86EFAC]'
              : 'bg-[#7F1D1D]/30 border-[#991B1B] text-[#FCA5A5]'
          }`}
        >
          <div className="flex items-center gap-2">
            {toast.ok ? <CheckCircle2 className="w-3.5 h-3.5" /> : <AlertCircle className="w-3.5 h-3.5" />}
            <span>{toast.text}</span>
          </div>
          <button
            type="button"
            onClick={() => setToast(null)}
            className="text-[11px] opacity-80 hover:opacity-100"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Main Content Body */}
      {loading ? (
        <div className="flex-1 flex items-center justify-center text-sm text-[#94A3B8]">
          Loading Jarvis Social AI workspace...
        </div>
      ) : view === 'executions' ? (
        <ExecutionsView
          executions={executions}
          onRefresh={() => void api.listExecutions().then((r) => setExecutions(r.executions))}
          onRetry={handleRetryExecution}
          onStop={handleStopExecution}
          onApprove={handleApproveExecution}
          onOpenWorkflow={(wfId, exec) => {
            handleSelectWorkflow(wfId);
            setActiveExecution(exec);
            setView('editor');
          }}
        />
      ) : view === 'credentials' ? (
        <CredentialsView
          credentials={credentials}
          onRefresh={() => void api.listCredentials().then((r) => setCredentials(r.credentials))}
        />
      ) : view === 'saved_data' ? (
        <SavedDataView
          items={savedData}
          onRefresh={() => void api.listSavedData().then((r) => setSavedData(r.items))}
        />
      ) : (
        <main className="flex-1 flex flex-col lg:flex-row min-h-0 overflow-hidden">
          {/* Left Panel: Node Library & Workflows (Desktop always visible; Mobile via tab) */}
          <div
            className={`${
              mobileTab === 'nodes' ? 'flex' : 'hidden'
            } lg:flex w-full lg:w-[272px] shrink-0 h-full min-h-0`}
          >
            <NodeLibrarySidebar
              workflows={workflows}
              activeWorkflowId={activeWorkflow?.id || ''}
              selectedNodeName={selectedNode?.name}
              onSelectWorkflow={handleSelectWorkflow}
              onCreateWorkflow={handleCreateWorkflow}
              onDeleteWorkflow={handleDeleteWorkflow}
              onImportWorkflow={handleImportWorkflow}
              onExportWorkflow={handleExportWorkflow}
              onAddNodeFromLibrary={handleAddNodeFromLibrary}
            />
          </div>

          {/* Center Column: Workflow Canvas + Bottom Execution Logs Drawer */}
          <div
            className={`${
              mobileTab === 'canvas' || mobileTab === 'logs' ? 'flex' : 'hidden'
            } lg:flex flex-1 flex-col min-w-0 min-h-0 overflow-hidden`}
          >
            <div className={`${mobileTab === 'logs' ? 'hidden lg:flex' : 'flex'} flex-1 min-h-0`}>
              <WorkflowCanvas
                nodes={activeWorkflow?.nodes ?? []}
                edges={activeWorkflow?.edges ?? []}
                selectedNodeId={selectedNodeId}
                activeExecution={
                  activeExecution?.workflowId === activeWorkflow?.id ? activeExecution : null
                }
                canUndo={undoStack.length > 0}
                canRedo={redoStack.length > 0}
                onSelectNode={(id) => setSelectedNodeId(id)}
                onDropNodeFromLibrary={(type, pos) => {
                  if (!activeWorkflow) return;
                  const attachSource = selectedNodeId ?? activeWorkflow.nodes[activeWorkflow.nodes.length - 1]?.id;
                  if (!attachSource) {
                    const node = createWorkflowNode(type, activeWorkflow.nodes, pos);
                    commitGraphChange((wf) => ({ nodes: [...wf.nodes, node], edges: wf.edges }), node.id);
                  } else {
                    const res = addNodeConnected(activeWorkflow.nodes, activeWorkflow.edges, type, attachSource, 'main');
                    const nodes = res.nodes.map((node) =>
                      node.id === res.newNode.id ? { ...node, position: pos } : node
                    );
                    commitGraphChange(() => ({ nodes, edges: res.edges }), res.newNode.id);
                  }
                  setMobileTab('canvas');
                }}
                onMoveNode={(id, pos) => {
                  setActiveWorkflow((prev) =>
                    prev
                      ? {
                          ...prev,
                          nodes: prev.nodes.map((n) => (n.id === id ? { ...n, position: pos } : n)),
                        }
                      : prev
                  );
                  setDirty(true);
                }}
                onOpenAddFromPort={(sourceNodeId, sourceHandle, label) =>
                  setPickerState({ mode: 'port', sourceNodeId, sourceHandle, label })
                }
                onOpenInsertOnEdge={(edgeId) => setPickerState({ mode: 'edge', edgeId })}
                onOpenAddTrigger={() => setPickerState({ mode: 'trigger' })}
                onDeleteEdge={(edgeId) =>
                  commitGraphChange((wf) => ({
                    nodes: wf.nodes,
                    edges: wf.edges.filter((e) => e.id !== edgeId),
                  }))
                }
                onDeleteNode={(nodeId) =>
                  commitGraphChange((wf) => deleteNodeAndReconnect(wf.nodes, wf.edges, nodeId), null)
                }
                onUndo={handleUndo}
                onRedo={handleRedo}
                onAutoLayout={() =>
                  commitGraphChange((wf) => ({
                    nodes: autoLayoutGraph(wf.nodes, wf.edges),
                    edges: wf.edges,
                  }))
                }
              />
            </div>

            <div className={`${mobileTab === 'logs' ? 'flex-1 flex flex-col' : 'hidden lg:block'}`}>
              <ExecutionLogDrawer
                execution={
                  activeExecution?.workflowId === activeWorkflow?.id ? activeExecution : null
                }
                expanded={logsExpanded}
                onToggleExpand={() => setLogsExpanded((v) => !v)}
                onStop={handleStopExecution}
                onRetry={handleRetryExecution}
                onApprove={handleApproveExecution}
                onSelectNode={(nodeId) => {
                  setSelectedNodeId(nodeId);
                  setMobileTab('config');
                }}
                fullHeight={mobileTab === 'logs'}
              />
            </div>
          </div>

          {/* Right Panel: Node Configuration Inspector */}
          <div
            className={`${
              mobileTab === 'config' ? 'flex' : 'hidden'
            } lg:flex w-full lg:w-[348px] shrink-0 h-full min-h-0`}
          >
            <NodeConfigPanel
              workflowId={activeWorkflow?.id || ''}
              node={selectedNode}
              allNodes={activeWorkflow?.nodes ?? []}
              edges={activeWorkflow?.edges ?? []}
              credentials={credentials}
              activeExecution={
                activeExecution?.workflowId === activeWorkflow?.id ? activeExecution : null
              }
              onChangeNode={(updated) => {
                setActiveWorkflow((prev) =>
                  prev
                    ? {
                        ...prev,
                        nodes: prev.nodes.map((n) => (n.id === updated.id ? updated : n)),
                      }
                    : prev
                );
                setDirty(true);
              }}
              onDeleteNode={(nodeId) => {
                commitGraphChange((wf) => deleteNodeAndReconnect(wf.nodes, wf.edges, nodeId), null);
                setMobileTab('canvas');
              }}
              onNavigateCredentials={() => setView('credentials')}
            />
          </div>
        </main>
      )}

      {/* Mobile Bottom Tab Bar (Android Termux friendly, compact <= 52px) */}
      {view === 'editor' && (
        <nav
          aria-label="Mobile workspace switcher"
          className="lg:hidden h-13 px-2 grid grid-cols-4 gap-1 border-t border-[#1E293B] bg-[#0F1524] shrink-0"
        >
          {(
            [
              { id: 'canvas', label: 'Canvas', icon: Layers },
              { id: 'nodes', label: 'Nodes (+)', icon: Plus },
              { id: 'config', label: 'Config', icon: Sliders },
              { id: 'logs', label: 'Logs', icon: Terminal },
            ] as const
          ).map((t) => {
            const Icon = t.icon;
            const active = mobileTab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => setMobileTab(t.id)}
                className={`flex flex-col items-center justify-center gap-0.5 text-[11px] font-medium rounded-md min-h-[44px] transition-colors ${
                  active ? 'text-[#F97316]' : 'text-[#94A3B8] hover:text-white'
                }`}
              >
                <Icon className="w-4 h-4" />
                <span>{t.label}</span>
              </button>
            );
          })}
        </nav>
      )}

      {/* Contextual (+) Node Picker Modal */}
      <NodePickerModal
        isOpen={Boolean(pickerState)}
        triggersOnly={pickerState?.mode === 'trigger'}
        title={
          pickerState?.mode === 'trigger'
            ? 'Select a Trigger Node'
            : pickerState?.mode === 'edge'
              ? 'Insert Node Between Connection'
              : `Add Next Node (${pickerState?.label || 'Out'})`
        }
        subtitle={
          pickerState?.mode === 'edge'
            ? 'The selected node will be inserted and connected automatically.'
            : 'Choose a node to automatically add and wire it into the workflow.'
        }
        onSelect={handlePickerSelect}
        onClose={() => setPickerState(null)}
      />

      {showSignInModal && !user && (
        <SignInScreen
          isModal
          onClose={() => setShowSignInModal(false)}
          onContinueLocal={() => setShowSignInModal(false)}
        />
      )}
    </div>
  );
}
