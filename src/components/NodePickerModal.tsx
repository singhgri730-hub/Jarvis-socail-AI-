import { Search, X } from 'lucide-react';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { CATEGORY_LABELS, NODE_CATALOG } from '../shared/nodeCatalog';
import { NodeCategory, NodeTypeId } from '../shared/types';
import { NodeIcon } from './NodeIcon';

interface NodePickerModalProps {
  isOpen: boolean;
  title: string;
  subtitle?: string;
  triggersOnly?: boolean;
  onSelect: (type: NodeTypeId) => void;
  onClose: () => void;
}

const CATEGORIES: NodeCategory[] = ['triggers', 'ai', 'logic', 'integrations', 'output'];

export function NodePickerModal({
  isOpen,
  title,
  subtitle,
  triggersOnly = false,
  onSelect,
  onClose,
}: NodePickerModalProps) {
  const [query, setQuery] = useState('');
  const [activeCategory, setActiveCategory] = useState<'all' | NodeCategory>(
    triggersOnly ? 'triggers' : 'all'
  );
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (isOpen) {
      setQuery('');
      setActiveCategory(triggersOnly ? 'triggers' : 'all');
      setTimeout(() => inputRef.current?.focus(), 30);
    }
  }, [isOpen, triggersOnly]);

  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen, onClose]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return NODE_CATALOG.filter((n) => {
      if (triggersOnly && !n.isTrigger) return false;
      if (activeCategory !== 'all' && n.category !== activeCategory) return false;
      if (!q) return true;
      return (
        n.label.toLowerCase().includes(q) ||
        n.description.toLowerCase().includes(q) ||
        n.type.toLowerCase().includes(q) ||
        CATEGORY_LABELS[n.category].toLowerCase().includes(q)
      );
    });
  }, [query, activeCategory, triggersOnly]);

  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4"
      role="dialog"
      aria-modal="true"
      aria-label={title}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-2xl max-h-[84vh] flex flex-col rounded-xl border border-[#243047] bg-[#121826] shadow-2xl overflow-hidden">
        <div className="flex items-center justify-between gap-4 px-5 py-4 border-b border-[#1E293B]">
          <div className="min-w-0">
            <h2 className="text-base font-semibold text-[#F1F5F9] truncate">{title}</h2>
            {subtitle && <p className="text-xs text-[#94A3B8] mt-0.5 truncate">{subtitle}</p>}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close node picker"
            className="p-2 rounded-lg text-[#94A3B8] hover:text-white hover:bg-[#1E293B] transition-colors shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="px-5 py-3 border-b border-[#1E293B] space-y-3">
          <div className="relative">
            <Search className="w-4 h-4 text-[#64748B] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              ref={inputRef}
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search 28 nodes (AI Agent, IF / ELSE, Instagram, YouTube, HTTP...)"
              aria-label="Search nodes to add"
              className="w-full pl-9 pr-3 py-2.5 text-sm rounded-lg bg-[#0B101B] border border-[#243047] text-[#F1F5F9] placeholder-[#64748B] focus:outline-none focus:border-[#F97316]"
            />
          </div>

          {!triggersOnly && (
            <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5">
              <button
                type="button"
                onClick={() => setActiveCategory('all')}
                className={`px-3 py-1.5 text-xs font-medium rounded-md whitespace-nowrap shrink-0 transition-colors ${
                  activeCategory === 'all'
                    ? 'bg-[#F97316] text-white'
                    : 'bg-[#1A2234] text-[#94A3B8] hover:text-white'
                }`}
              >
                All ({NODE_CATALOG.length})
              </button>
              {CATEGORIES.map((cat) => (
                <button
                  key={cat}
                  type="button"
                  onClick={() => setActiveCategory(cat)}
                  className={`px-3 py-1.5 text-xs font-medium rounded-md whitespace-nowrap shrink-0 transition-colors ${
                    activeCategory === cat
                      ? 'bg-[#F97316] text-white'
                      : 'bg-[#1A2234] text-[#94A3B8] hover:text-white'
                  }`}
                >
                  {CATEGORY_LABELS[cat]}
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="flex-1 overflow-y-auto p-4 grid grid-cols-1 sm:grid-cols-2 gap-2.5">
          {filtered.length === 0 ? (
            <div className="col-span-full py-12 text-center text-sm text-[#94A3B8]">
              No matching nodes found for "{query}".
            </div>
          ) : (
            filtered.map((node) => (
              <button
                key={node.type}
                type="button"
                onClick={() => {
                  onSelect(node.type);
                  onClose();
                }}
                className="flex items-start gap-3 p-3 rounded-lg border border-[#1E293B] bg-[#0F1524] hover:border-[#F97316]/70 hover:bg-[#161F33] text-left transition-colors min-h-[72px]"
              >
                <div
                  className="w-9 h-9 rounded-lg flex items-center justify-center shrink-0 border border-white/10"
                  style={{ backgroundColor: `${node.accentColor}1A`, color: node.accentColor }}
                >
                  <NodeIcon name={node.icon} className="w-4 h-4" />
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-sm font-semibold text-[#F1F5F9] truncate">{node.label}</span>
                  </div>
                  <p className="text-xs text-[#94A3B8] mt-0.5 line-clamp-2 leading-relaxed">
                    {node.description}
                  </p>
                  <div className="text-[11px] text-[#64748B] mt-1">
                    {CATEGORY_LABELS[node.category]}
                    {node.outputs.length > 1 ? ` · ${node.outputs.length} branches` : ''}
                  </div>
                </div>
              </button>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
