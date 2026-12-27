import { Download, FolderPlus, Plus, Search, Trash2, Upload } from 'lucide-react';
import React, { useMemo, useRef, useState } from 'react';
import { CATEGORY_LABELS, NODE_CATALOG } from '../shared/nodeCatalog';
import { NodeCategory, NodeTypeId, WorkflowDefinition } from '../shared/types';
import { NodeIcon } from './NodeIcon';

interface NodeLibrarySidebarProps {
  workflows: WorkflowDefinition[];
  activeWorkflowId: string;
  selectedNodeName?: string;
  onSelectWorkflow: (id: string) => void;
  onCreateWorkflow: () => void;
  onDeleteWorkflow: (id: string) => void;
  onImportWorkflow: (wf: WorkflowDefinition) => void;
  onExportWorkflow: () => void;
  onAddNodeFromLibrary: (type: NodeTypeId) => void;
}

const CATEGORIES: NodeCategory[] = ['triggers', 'ai', 'logic', 'integrations', 'output'];

export function NodeLibrarySidebar({
  workflows,
  activeWorkflowId,
  selectedNodeName,
  onSelectWorkflow,
  onCreateWorkflow,
  onDeleteWorkflow,
  onImportWorkflow,
  onExportWorkflow,
  onAddNodeFromLibrary,
}: NodeLibrarySidebarProps) {
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState<'all' | NodeCategory>('all');
  const [importError, setImportError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const filteredNodes = useMemo(() => {
    const q = search.trim().toLowerCase();
    return NODE_CATALOG.filter((item) => {
      if (category !== 'all' && item.category !== category) return false;
      if (!q) return true;
      return (
        item.label.toLowerCase().includes(q) ||
        item.description.toLowerCase().includes(q) ||
        item.type.toLowerCase().includes(q)
      );
    });
  }, [search, category]);

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setImportError(null);
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as WorkflowDefinition;
      if (!parsed || typeof parsed.name !== 'string' || !Array.isArray(parsed.nodes) || !Array.isArray(parsed.edges)) {
        throw new Error('Invalid workflow JSON: missing name, nodes, or edges.');
      }
      onImportWorkflow(parsed);
    } catch (err) {
      setImportError(err instanceof Error ? err.message : 'Failed to parse workflow JSON');
    } finally {
      e.target.value = '';
    }
  };

  return (
    <aside className="flex flex-col h-full bg-[#121826] border-r border-[#1E293B] overflow-hidden">
      {/* Saved Workflows Switcher */}
      <div className="p-3.5 border-b border-[#1E293B] space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-semibold text-[#94A3B8]">Workflows ({workflows.length})</span>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={onCreateWorkflow}
              aria-label="New workflow"
              title="New workflow"
              className="p-1.5 rounded-md text-[#CBD5E1] hover:text-white hover:bg-[#1E293B] transition-colors"
            >
              <FolderPlus className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              aria-label="Import workflow JSON"
              title="Import JSON"
              className="p-1.5 rounded-md text-[#CBD5E1] hover:text-white hover:bg-[#1E293B] transition-colors"
            >
              <Upload className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={onExportWorkflow}
              aria-label="Export workflow JSON"
              title="Export JSON"
              className="p-1.5 rounded-md text-[#CBD5E1] hover:text-white hover:bg-[#1E293B] transition-colors"
            >
              <Download className="w-3.5 h-3.5" />
            </button>
          </div>
          <input
            ref={fileInputRef}
            type="file"
            accept="application/json,.json"
            onChange={handleFileChange}
            className="hidden"
          />
        </div>

        <div className="max-h-32 overflow-y-auto space-y-1">
          {workflows.map((wf) => {
            const active = wf.id === activeWorkflowId;
            return (
              <div
                key={wf.id}
                className={`flex items-center justify-between gap-1 rounded-lg px-2.5 py-1.5 transition-colors ${
                  active ? 'bg-[#1E293B] text-white' : 'text-[#94A3B8] hover:bg-[#172033] hover:text-[#E2E8F0]'
                }`}
              >
                <button
                  type="button"
                  onClick={() => onSelectWorkflow(wf.id)}
                  className="flex-1 min-w-0 text-left text-xs font-medium truncate py-0.5"
                >
                  {wf.name}
                </button>
                <span className="text-[10px] text-[#64748B] tabular-nums shrink-0">
                  {wf.nodes.length}n
                </span>
                {workflows.length > 1 && (
                  <button
                    type="button"
                    onClick={() => onDeleteWorkflow(wf.id)}
                    aria-label={`Delete workflow ${wf.name}`}
                    className="p-1 rounded text-[#64748B] hover:text-[#EF4444] transition-colors shrink-0"
                  >
                    <Trash2 className="w-3 h-3" />
                  </button>
                )}
              </div>
            );
          })}
        </div>

        {importError && (
          <p className="text-xs text-[#FCA5A5] bg-[#7F1D1D]/30 border border-[#991B1B] rounded-md px-2.5 py-1.5">
            {importError}
          </p>
        )}
      </div>

      {/* Node Library Search & Filters */}
      <div className="p-3.5 border-b border-[#1E293B] space-y-2.5">
        <div className="flex items-center justify-between">
          <h2 className="text-xs font-semibold text-[#F1F5F9]">Node Library</h2>
          <span className="text-[11px] text-[#64748B] truncate max-w-[140px]">
            {selectedNodeName ? `After: ${selectedNodeName}` : 'Tap to add'}
          </span>
        </div>

        <div className="relative">
          <Search className="w-3.5 h-3.5 text-[#64748B] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search nodes..."
            aria-label="Search node library"
            className="w-full pl-8 pr-2.5 py-1.5 text-xs rounded-lg bg-[#0B101B] border border-[#243047] text-[#F1F5F9] placeholder-[#64748B] focus:outline-none focus:border-[#F97316]"
          />
        </div>

        <div className="flex flex-wrap gap-1">
          <button
            type="button"
            onClick={() => setCategory('all')}
            className={`px-2 py-1 text-[11px] font-medium rounded-md transition-colors ${
              category === 'all'
                ? 'bg-[#F97316] text-white'
                : 'bg-[#1A2234] text-[#94A3B8] hover:text-white'
            }`}
          >
            All
          </button>
          {CATEGORIES.map((cat) => (
            <button
              key={cat}
              type="button"
              onClick={() => setCategory(cat)}
              className={`px-2 py-1 text-[11px] font-medium rounded-md transition-colors ${
                category === cat
                  ? 'bg-[#F97316] text-white'
                  : 'bg-[#1A2234] text-[#94A3B8] hover:text-white'
              }`}
            >
              {CATEGORY_LABELS[cat].split(' ')[0]}
            </button>
          ))}
        </div>
      </div>

      {/* Scrollable Node List */}
      <div className="flex-1 overflow-y-auto p-2.5 space-y-1.5">
        {filteredNodes.map((node) => (
          <button
            key={node.type}
            type="button"
            onClick={() => onAddNodeFromLibrary(node.type)}
            draggable
            onDragStart={(event) => {
              event.dataTransfer.effectAllowed = 'copy';
              event.dataTransfer.setData('application/x-jarvis-node-type', node.type);
              event.dataTransfer.setData('text/plain', node.type);
            }}
            aria-label={`Add ${node.label} node`}
            className="w-full flex items-center gap-2.5 p-2 rounded-lg border border-transparent hover:border-[#243047] hover:bg-[#1A2234] text-left transition-colors group min-h-[44px]"
          >
            <div
              className="w-7 h-7 rounded-md flex items-center justify-center shrink-0"
              style={{ backgroundColor: `${node.accentColor}1A`, color: node.accentColor }}
            >
              <NodeIcon name={node.icon} className="w-3.5 h-3.5" />
            </div>
            <div className="min-w-0 flex-1">
              <div className="text-xs font-medium text-[#E2E8F0] truncate">{node.label}</div>
              <div className="text-[11px] text-[#64748B] truncate">{node.description}</div>
            </div>
            <Plus className="w-3.5 h-3.5 text-[#64748B] group-hover:text-[#F97316] shrink-0" />
          </button>
        ))}
      </div>
    </aside>
  );
}
