import {
  AlertCircle,
  CheckCircle2,
  Clock,
  LayoutGrid,
  Loader2,
  Plus,
  Redo2,
  ShieldAlert,
  Trash2,
  Undo2,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import React, { useMemo, useRef, useState } from 'react';
import { NODE_CATALOG_MAP } from '../shared/nodeCatalog';
import { ExecutionRecord, NodeTypeId, WorkflowEdge, WorkflowNode } from '../shared/types';
import { NODE_HEIGHT, NODE_WIDTH } from '../utils/graphLayout';
import { NodeIcon } from './NodeIcon';

interface WorkflowCanvasProps {
  nodes: WorkflowNode[];
  edges: WorkflowEdge[];
  selectedNodeId: string | null;
  activeExecution: ExecutionRecord | null;
  canUndo: boolean;
  canRedo: boolean;
  onSelectNode: (id: string | null) => void;
  onMoveNode: (id: string, pos: { x: number; y: number }) => void;
  onDropNodeFromLibrary: (type: NodeTypeId, pos: { x: number; y: number }) => void;
  onOpenAddFromPort: (sourceNodeId: string, sourceHandle: string, label: string) => void;
  onOpenInsertOnEdge: (edgeId: string) => void;
  onOpenAddTrigger: () => void;
  onDeleteEdge: (edgeId: string) => void;
  onDeleteNode: (nodeId: string) => void;
  onUndo: () => void;
  onRedo: () => void;
  onAutoLayout: () => void;
}

function getOutputPortY(node: WorkflowNode, handleId: string): number {
  const outputs = NODE_CATALOG_MAP[node.type]?.outputs ?? [{ id: 'main', label: 'Out' }];
  if (outputs.length <= 1) return node.position.y + NODE_HEIGHT / 2;
  const idx = Math.max(
    0,
    outputs.findIndex((o) => o.id === handleId)
  );
  const step = NODE_HEIGHT / (outputs.length + 1);
  return node.position.y + step * (idx + 1);
}

export function WorkflowCanvas({
  nodes,
  edges,
  selectedNodeId,
  activeExecution,
  canUndo,
  canRedo,
  onSelectNode,
  onMoveNode,
  onDropNodeFromLibrary,
  onOpenAddFromPort,
  onOpenInsertOnEdge,
  onOpenAddTrigger,
  onDeleteEdge,
  onDeleteNode,
  onUndo,
  onRedo,
  onAutoLayout,
}: WorkflowCanvasProps) {
  const [zoom, setZoom] = useState(0.75);
  const [dragging, setDragging] = useState<{
    nodeId: string;
    startX: number;
    startY: number;
    origX: number;
    origY: number;
  } | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);

  const canvasSize = useMemo(() => {
    if (nodes.length === 0) return { width: 1200, height: 680 };
    const maxX = Math.max(...nodes.map((n) => n.position.x + NODE_WIDTH + 220), 1100);
    const maxY = Math.max(...nodes.map((n) => n.position.y + NODE_HEIGHT + 200), 640);
    return { width: maxX, height: maxY };
  }, [nodes]);

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragging) return;
    const dx = (e.clientX - dragging.startX) / zoom;
    const dy = (e.clientY - dragging.startY) / zoom;
    onMoveNode(dragging.nodeId, {
      x: Math.max(24, Math.round(dragging.origX + dx)),
      y: Math.max(24, Math.round(dragging.origY + dy)),
    });
  };

  const handlePointerUp = () => {
    if (dragging) setDragging(null);
  };

  const nodeMap = useMemo(() => new Map(nodes.map((n) => [n.id, n])), [nodes]);

  return (
    <div className="relative flex-1 flex flex-col h-full overflow-hidden canvas-grid select-none">
      {/* Compact Canvas Toolbar */}
      <div className="flex items-center justify-between gap-2 px-3 py-2 border-b border-[#1E293B] bg-[#0F1524]/90 z-10 shrink-0">
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={onUndo}
            disabled={!canUndo}
            aria-label="Undo workflow edit"
            className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded-md border border-[#243047] bg-[#141C2E] text-[#CBD5E1] hover:text-white hover:border-[#3B4B6B] disabled:opacity-40 disabled:cursor-not-allowed transition-colors whitespace-nowrap shrink-0"
          >
            <Undo2 className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Undo</span>
          </button>
          <button
            type="button"
            onClick={onRedo}
            disabled={!canRedo}
            aria-label="Redo workflow edit"
            className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded-md border border-[#243047] bg-[#141C2E] text-[#CBD5E1] hover:text-white hover:border-[#3B4B6B] disabled:opacity-40 disabled:cursor-not-allowed transition-colors whitespace-nowrap shrink-0"
          >
            <Redo2 className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Redo</span>
          </button>
          <button
            type="button"
            onClick={onAutoLayout}
            aria-label="Auto-layout workflow nodes"
            className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded-md border border-[#243047] bg-[#141C2E] text-[#CBD5E1] hover:text-white hover:border-[#3B4B6B] transition-colors whitespace-nowrap shrink-0"
          >
            <LayoutGrid className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Auto Layout</span>
          </button>
        </div>

        <div className="flex items-center gap-1.5 text-xs text-[#94A3B8]">
          <span className="hidden md:inline tabular-nums">
            {nodes.length} nodes · {edges.length} connections
          </span>
          <div className="flex items-center rounded-md border border-[#243047] bg-[#141C2E] overflow-hidden">
            <button
              type="button"
              onClick={() => setZoom((z) => Math.max(0.5, Number((z - 0.1).toFixed(2))))}
              aria-label="Zoom out"
              className="p-1.5 text-[#CBD5E1] hover:text-white hover:bg-[#1E293B]"
            >
              <ZoomOut className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setZoom(1)}
              aria-label="Reset zoom to 100%"
              className="px-2 py-1 text-[11px] font-mono tabular-nums text-[#E2E8F0] hover:bg-[#1E293B]"
            >
              {Math.round(zoom * 100)}%
            </button>
            <button
              type="button"
              onClick={() => setZoom((z) => Math.min(1.5, Number((z + 0.1).toFixed(2))))}
              aria-label="Zoom in"
              className="p-1.5 text-[#CBD5E1] hover:text-white hover:bg-[#1E293B]"
            >
              <ZoomIn className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setZoom(0.75)}
              aria-label="Fit workflow to view"
              className="px-2 py-1 text-[11px] font-medium text-[#CBD5E1] hover:text-white hover:bg-[#1E293B] border-l border-[#243047]"
            >
              Fit
            </button>
          </div>
        </div>
      </div>

      {/* Scrollable Graph Viewport */}
      <div
        ref={containerRef}
        className="flex-1 overflow-auto relative"
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onDragOver={(event) => {
          if (event.dataTransfer.types.includes('application/x-jarvis-node-type')) {
            event.preventDefault();
            event.dataTransfer.dropEffect = 'copy';
          }
        }}
        onDrop={(event) => {
          const type = event.dataTransfer.getData('application/x-jarvis-node-type') ||
            event.dataTransfer.getData('text/plain');
          if (!type || !NODE_CATALOG_MAP[type as NodeTypeId]) return;
          event.preventDefault();
          const rect = event.currentTarget.getBoundingClientRect();
          const x = Math.max(24, Math.round((event.clientX - rect.left + event.currentTarget.scrollLeft) / zoom - NODE_WIDTH / 2));
          const y = Math.max(24, Math.round((event.clientY - rect.top + event.currentTarget.scrollTop) / zoom - NODE_HEIGHT / 2));
          onDropNodeFromLibrary(type as NodeTypeId, { x, y });
        }}
        onClick={(e) => {
          if (e.target === e.currentTarget) onSelectNode(null);
        }}
      >
        {nodes.length === 0 ? (
          <div className="h-full min-h-[360px] flex flex-col items-center justify-center p-6 text-center">
            <div className="max-w-sm space-y-3">
              <h3 className="text-base font-semibold text-[#F1F5F9]">Start with a Trigger Node</h3>
              <p className="text-xs text-[#94A3B8] leading-relaxed">
                Add a Manual, Schedule, Webhook, or Interval trigger, then tap (+) on any node to connect AI Agents, logic branches, and real integrations.
              </p>
              <button
                type="button"
                onClick={onOpenAddTrigger}
                className="inline-flex items-center gap-2 px-4 py-2.5 text-sm font-semibold rounded-lg bg-[#F97316] hover:bg-[#EA580C] text-white transition-colors"
              >
                <Plus className="w-4 h-4" />
                Add Trigger Node
              </button>
            </div>
          </div>
        ) : (
          <div
            style={{
              width: canvasSize.width * zoom,
              height: canvasSize.height * zoom,
              position: 'relative',
            }}
          >
            <div
              style={{
                width: canvasSize.width,
                height: canvasSize.height,
                transform: `scale(${zoom})`,
                transformOrigin: 'top left',
                position: 'relative',
              }}
            >
              {/* SVG Connections Layer */}
              <svg
                width={canvasSize.width}
                height={canvasSize.height}
                className="absolute inset-0 pointer-events-none"
              >
                {edges.map((edge) => {
                  const source = nodeMap.get(edge.source);
                  const target = nodeMap.get(edge.target);
                  if (!source || !target) return null;

                  const x1 = source.position.x + NODE_WIDTH;
                  const y1 = getOutputPortY(source, edge.sourceHandle);
                  const x2 = target.position.x;
                  const y2 = target.position.y + NODE_HEIGHT / 2;
                  const curve = Math.max(Math.abs(x2 - x1) * 0.48, 56);
                  const d = `M ${x1} ${y1} C ${x1 + curve} ${y1}, ${x2 - curve} ${y2}, ${x2} ${y2}`;

                  const sourceRun = activeExecution?.nodeResults[edge.source];
                  const targetRun = activeExecution?.nodeResults[edge.target];
                  const isActivePath =
                    sourceRun?.status === 'success' &&
                    (!sourceRun.branchTaken || sourceRun.branchTaken.includes(edge.sourceHandle || 'main')) &&
                    Boolean(targetRun);

                  const strokeColor =
                    targetRun?.status === 'failed'
                      ? '#DC2626'
                      : isActivePath
                        ? '#16A34A'
                        : edge.sourceHandle === 'false' || edge.sourceHandle === 'reject'
                          ? '#94A3B8'
                          : '#475569';

                  return (
                    <g key={edge.id}>
                      <path
                        d={d}
                        fill="none"
                        stroke={strokeColor}
                        strokeWidth={isActivePath ? 2.5 : 2}
                      />
                    </g>
                  );
                })}
              </svg>

              {/* Interactive Edge Controls: Insert (+) & Delete */}
              {edges.map((edge) => {
                const source = nodeMap.get(edge.source);
                const target = nodeMap.get(edge.target);
                if (!source || !target) return null;

                const x1 = source.position.x + NODE_WIDTH;
                const y1 = getOutputPortY(source, edge.sourceHandle);
                const x2 = target.position.x;
                const y2 = target.position.y + NODE_HEIGHT / 2;
                const midX = (x1 + x2) / 2;
                const midY = (y1 + y2) / 2;

                return (
                  <div
                    key={`ctrl_${edge.id}`}
                    style={{
                      position: 'absolute',
                      left: midX,
                      top: midY,
                      transform: 'translate(-50%, -50%)',
                    }}
                    className="flex items-center gap-1 z-10 group"
                  >
                    {edge.label && (
                      <span className="px-1.5 py-0.5 text-[10px] font-medium text-[#CBD5E1] bg-[#0F1524] border border-[#243047] rounded">
                        {edge.label}
                      </span>
                    )}
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onOpenInsertOnEdge(edge.id);
                      }}
                      aria-label={`Insert node between ${source.name} and ${target.name}`}
                      title="Insert node here"
                      className="w-6 h-6 rounded-full bg-[#141C2E] border border-[#334155] text-[#CBD5E1] hover:bg-[#F97316] hover:border-[#F97316] hover:text-white flex items-center justify-center transition-colors shadow-sm"
                    >
                      <Plus className="w-3 h-3" />
                    </button>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onDeleteEdge(edge.id);
                      }}
                      aria-label={`Remove connection from ${source.name} to ${target.name}`}
                      title="Remove connection"
                      className="w-5 h-5 rounded-full bg-[#141C2E] border border-[#334155] text-[#64748B] hover:bg-[#DC2626] hover:border-[#DC2626] hover:text-white flex items-center justify-center opacity-0 group-hover:opacity-100 focus:opacity-100 transition-opacity"
                    >
                      <Trash2 className="w-2.5 h-2.5" />
                    </button>
                  </div>
                );
              })}

              {/* Node Cards */}
              {nodes.map((node) => {
                const def = NODE_CATALOG_MAP[node.type];
                const isSelected = node.id === selectedNodeId;
                const run = activeExecution?.nodeResults[node.id];
                const outputs = def?.outputs ?? [{ id: 'main', label: 'Out' }];
                const outgoingFromNode = edges.filter((e) => e.source === node.id);

                const borderClass =
                  run?.status === 'failed'
                    ? 'border-[#DC2626]'
                    : run?.status === 'running'
                      ? 'border-[#F97316]'
                      : run?.status === 'waiting_approval'
                        ? 'border-[#D97706]'
                        : run?.status === 'success'
                          ? 'border-[#16A34A]'
                          : isSelected
                            ? 'border-[#F97316]'
                            : 'border-[#243047] hover:border-[#3B4B6B]';

                return (
                  <div
                    key={node.id}
                    data-testid={`workflow-node-${node.id}`}
                    style={{
                      position: 'absolute',
                      left: node.position.x,
                      top: node.position.y,
                      width: NODE_WIDTH,
                      minHeight: NODE_HEIGHT,
                    }}
                    className={`rounded-xl bg-[#141C2E] border ${borderClass} ${
                      isSelected ? 'ring-2 ring-[#F97316]/30' : ''
                    } ${node.disabled ? 'opacity-55' : ''} transition-colors flex flex-col justify-between p-3`}
                    onClick={(e) => {
                      e.stopPropagation();
                      onSelectNode(node.id);
                    }}
                    onPointerDown={(e) => {
                      if ((e.target as HTMLElement).closest('button')) return;
                      onSelectNode(node.id);
                      setDragging({
                        nodeId: node.id,
                        startX: e.clientX,
                        startY: e.clientY,
                        origX: node.position.x,
                        origY: node.position.y,
                      });
                    }}
                  >
                    {/* Input Port Indicator (non-triggers) */}
                    {!def?.isTrigger && (
                      <div
                        className="w-2.5 h-2.5 rounded-full bg-[#334155] border border-[#64748B] absolute -left-[6px] top-1/2 -translate-y-1/2"
                        aria-hidden="true"
                      />
                    )}

                    {/* Node Header */}
                    <div className="flex items-start gap-2.5">
                      <div
                        className="w-8 h-8 rounded-lg flex items-center justify-center shrink-0 border border-white/10"
                        style={{
                          backgroundColor: `${def?.accentColor || '#38BDF8'}1A`,
                          color: def?.accentColor || '#38BDF8',
                        }}
                      >
                        <NodeIcon name={def?.icon || 'Box'} className="w-4 h-4" />
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center justify-between gap-1">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              onSelectNode(node.id);
                            }}
                            className="text-xs font-semibold text-[#F1F5F9] truncate text-left hover:text-white"
                          >
                            {node.name}
                          </button>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              onDeleteNode(node.id);
                            }}
                            aria-label={`Delete node ${node.name}`}
                            title="Delete & reconnect"
                            className="p-1 rounded text-[#64748B] hover:text-[#EF4444] transition-colors shrink-0"
                          >
                            <Trash2 className="w-3 h-3" />
                          </button>
                        </div>
                        <div className="text-[11px] text-[#94A3B8] truncate">
                          {def?.label || node.type}
                          {node.config?.operation ? ` · ${String(node.config.operation)}` : ''}
                        </div>
                      </div>
                    </div>

                    {/* Execution Status Footer (Explicit icon + text, never hue-only) */}
                    <div className="flex items-center justify-between gap-2 mt-2.5 pt-2 border-t border-[#1E293B] text-[11px]">
                      {run ? (
                        <div className="flex items-center gap-1.5 min-w-0">
                          {run.status === 'running' && (
                            <>
                              <Loader2 className="w-3.5 h-3.5 text-[#F97316] animate-spin shrink-0" />
                              <span className="text-[#FDBA74] font-medium">Running</span>
                            </>
                          )}
                          {run.status === 'success' && (
                            <>
                              <CheckCircle2 className="w-3.5 h-3.5 text-[#22C55E] shrink-0" />
                              <span className="text-[#86EFAC] font-medium">Success</span>
                            </>
                          )}
                          {run.status === 'failed' && (
                            <>
                              <AlertCircle className="w-3.5 h-3.5 text-[#EF4444] shrink-0" />
                              <span className="text-[#FCA5A5] font-medium truncate">Failed</span>
                            </>
                          )}
                          {run.status === 'waiting_approval' && (
                            <>
                              <ShieldAlert className="w-3.5 h-3.5 text-[#F59E0B] shrink-0" />
                              <span className="text-[#FDE68A] font-medium">Approval</span>
                            </>
                          )}
                          {(run.status === 'skipped' || run.status === 'cancelled') && (
                            <>
                              <Clock className="w-3.5 h-3.5 text-[#94A3B8] shrink-0" />
                              <span className="text-[#94A3B8] font-medium capitalize">{run.status}</span>
                            </>
                          )}
                        </div>
                      ) : (
                        <span className="text-[#64748B] truncate">
                          {node.requireApproval ? 'Approval gated' : 'Ready'}
                        </span>
                      )}

                      <div className="flex items-center gap-1.5 shrink-0">
                        {outputs.length === 1 && outgoingFromNode.length > 0 && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              onOpenAddFromPort(node.id, outputs[0].id, outputs[0].label);
                            }}
                            aria-label={`Add parallel branch from ${node.name}`}
                            title="Add parallel branch"
                            className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-[#1E293B] hover:bg-[#F97316] text-[10px] font-medium text-[#CBD5E1] hover:text-white transition-colors"
                          >
                            <Plus className="w-2.5 h-2.5" />
                            <span>Branch</span>
                          </button>
                        )}
                        {run?.durationMs !== undefined && (
                          <span className="font-mono text-[10px] text-[#94A3B8] tabular-nums shrink-0">
                            {run.durationMs}ms
                          </span>
                        )}
                      </div>
                    </div>

                    {/* Output Ports & (+) Add Node Buttons (zero overlap with mid-edge + controls) */}
                    {outputs.length > 0 && (
                      <div className="absolute -right-[6px] inset-y-0 flex flex-col justify-evenly items-start pointer-events-auto">
                        {outputs.map((port) => {
                          const portEdges = outgoingFromNode.filter(
                            (e) => (e.sourceHandle || 'main') === port.id
                          );
                          const isMulti = outputs.length > 1;
                          const showRightPlus = !isMulti && portEdges.length === 0;
                          const labelText = isMulti
                            ? `Add node to ${node.name} (${port.label} branch)`
                            : `Add next node after ${node.name}`;
                          return (
                            <div key={port.id} className="relative flex items-center">
                              <div
                                className="w-2.5 h-2.5 rounded-full bg-[#F97316] border border-[#0B101B]"
                                aria-hidden="true"
                              />
                              {showRightPlus && (
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    onOpenAddFromPort(node.id, port.id, port.label);
                                  }}
                                  aria-label={labelText}
                                  title={labelText}
                                  className="ml-1.5 h-6 w-6 rounded-md bg-[#1A2234] border border-[#334155] hover:bg-[#F97316] hover:border-[#F97316] text-[#E2E8F0] hover:text-white flex items-center justify-center transition-colors shadow"
                                >
                                  <Plus className="w-3 h-3 shrink-0" />
                                </button>
                              )}
                              {isMulti && (
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    onOpenAddFromPort(node.id, port.id, port.label);
                                  }}
                                  aria-label={labelText}
                                  title={labelText}
                                  className="ml-1.5 h-5 px-1.5 rounded bg-[#141C2E] border border-[#334155] hover:bg-[#F97316] hover:border-[#F97316] text-[#CBD5E1] hover:text-white flex items-center gap-0.5 text-[10px] font-medium transition-colors shadow whitespace-nowrap"
                                >
                                  <Plus className="w-2.5 h-2.5 shrink-0" />
                                  <span>{port.label}</span>
                                </button>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
