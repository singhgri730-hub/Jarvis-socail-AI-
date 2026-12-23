import {
  CredentialProvider,
  CredentialSummary,
  ExecutionRecord,
  SavedDataItem,
  WorkflowDefinition,
  WorkflowNode,
} from '../shared/types';

async function apiRequest<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers ?? {}),
    },
  });
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) {
    throw new Error(data.error || `Request failed with status ${res.status}`);
  }
  return data;
}

export const api = {
  getHealth: () =>
    apiRequest<{
      ok: boolean;
      service: string;
      geminiConfigured: boolean;
      workflowCount: number;
      executionCount: number;
      nodeTypesCount: number;
    }>('/api/health'),

  listWorkflows: () => apiRequest<{ workflows: WorkflowDefinition[] }>('/api/workflows'),

  saveWorkflow: (workflow: WorkflowDefinition) =>
    workflow.id
      ? apiRequest<{ workflow: WorkflowDefinition }>(`/api/workflows/${encodeURIComponent(workflow.id)}`, {
          method: 'PUT',
          body: JSON.stringify(workflow),
        })
      : apiRequest<{ workflow: WorkflowDefinition }>('/api/workflows', {
          method: 'POST',
          body: JSON.stringify(workflow),
        }),

  createWorkflow: (workflow: Omit<WorkflowDefinition, 'id' | 'createdAt' | 'updatedAt'> & { id?: string }) =>
    apiRequest<{ workflow: WorkflowDefinition }>('/api/workflows', {
      method: 'POST',
      body: JSON.stringify(workflow),
    }),

  deleteWorkflow: (id: string) =>
    apiRequest<{ deleted: boolean }>(`/api/workflows/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  executeWorkflow: (workflow: WorkflowDefinition, payload?: unknown) =>
    apiRequest<{ execution: ExecutionRecord }>(`/api/workflows/${encodeURIComponent(workflow.id)}/execute`, {
      method: 'POST',
      body: JSON.stringify({ workflow, payload }),
    }),

  listExecutions: (workflowId?: string) =>
    apiRequest<{ executions: ExecutionRecord[] }>(
      workflowId ? `/api/executions?workflowId=${encodeURIComponent(workflowId)}` : '/api/executions'
    ),

  getExecution: (id: string) =>
    apiRequest<{ execution: ExecutionRecord }>(`/api/executions/${encodeURIComponent(id)}`),

  stopExecution: (id: string) =>
    apiRequest<{ execution: ExecutionRecord }>(`/api/executions/${encodeURIComponent(id)}/stop`, {
      method: 'POST',
    }),

  retryExecution: (id: string) =>
    apiRequest<{ execution: ExecutionRecord }>(`/api/executions/${encodeURIComponent(id)}/retry`, {
      method: 'POST',
    }),

  approveExecution: (id: string, approved: boolean, note?: string) =>
    apiRequest<{ execution: ExecutionRecord }>(`/api/executions/${encodeURIComponent(id)}/approve`, {
      method: 'POST',
      body: JSON.stringify({ approved, note }),
    }),

  testNode: (node: WorkflowNode, sampleInput: unknown) =>
    apiRequest<{
      ok: boolean;
      output?: unknown;
      durationMs?: number;
      branchTaken?: string[];
      agentTrace?: unknown[];
      error?: string;
    }>('/api/nodes/test', {
      method: 'POST',
      body: JSON.stringify({ node, sampleInput }),
    }),

  listCredentials: () => apiRequest<{ credentials: CredentialSummary[] }>('/api/credentials'),

  saveCredential: (input: {
    id?: string;
    name: string;
    provider: CredentialProvider;
    fields: Record<string, string>;
  }) =>
    apiRequest<{ credential: CredentialSummary }>('/api/credentials', {
      method: 'POST',
      body: JSON.stringify(input),
    }),

  testCredential: (id: string) =>
    apiRequest<{
      ok: boolean;
      message: string;
      details?: unknown;
      credential: CredentialSummary | null;
    }>(`/api/credentials/${encodeURIComponent(id)}/test`, {
      method: 'POST',
    }),

  deleteCredential: (id: string) =>
    apiRequest<{ deleted: boolean }>(`/api/credentials/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  listSavedData: (collection?: string) =>
    apiRequest<{ items: SavedDataItem[] }>(
      collection ? `/api/saved-data?collection=${encodeURIComponent(collection)}` : '/api/saved-data'
    ),

  deleteSavedData: (id: string) =>
    apiRequest<{ deleted: boolean }>(`/api/saved-data/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),
};

export function subscribeToExecutions(
  onEvent: (event: {
    type: string;
    executionId: string;
    workflowId: string;
    execution: ExecutionRecord;
  }) => void
): () => void {
  const source = new EventSource('/api/executions/stream');
  source.onmessage = (ev) => {
    try {
      const parsed = JSON.parse(ev.data);
      if (parsed && parsed.execution) {
        onEvent(parsed);
      }
    } catch {
      // ignore malformed keepalive
    }
  };
  return () => {
    source.close();
  };
}
