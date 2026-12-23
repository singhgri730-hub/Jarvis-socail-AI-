import { Database, RefreshCw, Trash2 } from 'lucide-react';
import React, { useMemo, useState } from 'react';
import { api } from '../api/client';
import { SavedDataItem } from '../shared/types';

interface SavedDataViewProps {
  items: SavedDataItem[];
  onRefresh: () => void;
}

export function SavedDataView({ items, onRefresh }: SavedDataViewProps) {
  const [collectionFilter, setCollectionFilter] = useState<string>('all');

  const collections = useMemo(() => {
    const set = new Set(items.map((i) => i.collection));
    return Array.from(set).sort();
  }, [items]);

  const filtered = useMemo(() => {
    if (collectionFilter === 'all') return items;
    return items.filter((i) => i.collection === collectionFilter);
  }, [items, collectionFilter]);

  const handleDelete = async (id: string) => {
    await api.deleteSavedData(id);
    onRefresh();
  };

  return (
    <div className="flex-1 overflow-y-auto bg-[#0B101B] p-5">
      <div className="max-w-5xl mx-auto space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-[#1E293B]">
          <div>
            <h2 className="text-lg font-semibold text-[#F1F5F9]">Persistent Saved Data ({items.length})</h2>
            <p className="text-xs text-[#94A3B8] mt-1">
              Structured records written atomically by Save Data nodes and Autonomous AI Agent tool executions.
            </p>
          </div>
          <button
            type="button"
            onClick={onRefresh}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border border-[#243047] bg-[#141C2E] text-[#CBD5E1] hover:text-white self-start sm:self-auto"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Refresh
          </button>
        </div>

        <div className="flex items-center gap-1.5 overflow-x-auto">
          <button
            type="button"
            onClick={() => setCollectionFilter('all')}
            className={`px-3 py-1.5 text-xs font-medium rounded-md whitespace-nowrap shrink-0 ${
              collectionFilter === 'all'
                ? 'bg-[#F97316] text-white'
                : 'bg-[#1A2234] text-[#94A3B8] hover:text-white'
            }`}
          >
            All ({items.length})
          </button>
          {collections.map((col) => (
            <button
              key={col}
              type="button"
              onClick={() => setCollectionFilter(col)}
              className={`px-3 py-1.5 text-xs font-medium rounded-md whitespace-nowrap shrink-0 ${
                collectionFilter === col
                  ? 'bg-[#F97316] text-white'
                  : 'bg-[#1A2234] text-[#94A3B8] hover:text-white'
              }`}
            >
              {col}
            </button>
          ))}
        </div>

        {filtered.length === 0 ? (
          <div className="rounded-xl border border-[#1E293B] bg-[#121826] p-10 text-center space-y-2">
            <Database className="w-6 h-6 text-[#64748B] mx-auto" />
            <p className="text-sm text-[#CBD5E1]">No saved records yet</p>
            <p className="text-xs text-[#64748B]">
              Execute a workflow containing a Save Data node or an AI Agent using save_data to populate persistent records here.
            </p>
          </div>
        ) : (
          <div className="space-y-3">
            {filtered.map((item) => (
              <div
                key={item.id}
                className="rounded-xl border border-[#1E293B] bg-[#121826] p-4 space-y-2.5"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="text-sm font-semibold text-[#F1F5F9] truncate">{item.key}</div>
                    <div className="text-xs text-[#94A3B8] font-mono tabular-nums">
                      {item.collection} · {new Date(item.createdAt).toLocaleString()}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleDelete(item.id)}
                    aria-label={`Delete saved record ${item.key}`}
                    className="p-1.5 rounded-md text-[#64748B] hover:text-[#EF4444] hover:bg-[#1E293B]"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
                <pre className="p-3 rounded-lg bg-[#0B101B] border border-[#1E293B] text-[11px] font-mono text-[#E2E8F0] max-h-60 overflow-auto whitespace-pre-wrap break-words">
                  {JSON.stringify(item.data, null, 2)}
                </pre>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
