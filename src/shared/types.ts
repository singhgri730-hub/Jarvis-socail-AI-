export type NodeCategory = 'triggers' | 'ai' | 'logic' | 'integrations' | 'output';

export type NodeTypeId =
  // Triggers
  | 'manual_trigger'
  | 'schedule_trigger'
  | 'webhook_trigger'
  | 'interval_trigger'
  // AI
  | 'ai_agent'
  | 'ai_chat_model'
  | 'ai_research_agent'
  | 'ai_content_generator'
  | 'ai_decision_agent'
  | 'ai_summarizer'
  // Logic
  | 'if_else'
  | 'switch_node'
  | 'merge_node'
  | 'filter_node'
  | 'loop_node'
  | 'wait_node'
  | 'set_variable'
  | 'code_execution'
  // Integrations
  | 'http_request'
  | 'telegram'
  | 'gmail'
  | 'google_sheets'
  | 'instagram'
  | 'youtube'
  | 'web_search'
  // Output
  | 'save_data'
  | 'send_notification'
  | 'end_workflow';

export type CredentialProvider =
  | 'telegram'
  | 'gmail'
  | 'google_sheets'
  | 'instagram'
  | 'youtube'
  | 'http_bearer'
  | 'openai_compatible'
  | 'webhook_auth';

export interface NodePortDefinition {
  id: string;
  label: string;
}

export type ParameterFieldType =
  | 'text'
  | 'textarea'
  | 'number'
  | 'select'
  | 'boolean'
  | 'json'
  | 'code'
  | 'multiselect';

export interface ParameterOption {
  label: string;
  value: string;
}

export interface NodeParameterSchema {
  key: string;
  label: string;
  type: ParameterFieldType;
  placeholder?: string;
  description?: string;
  required?: boolean;
  defaultValue?: unknown;
  options?: ParameterOption[];
  supportsExpression?: boolean;
}

export interface NodeTypeDefinition {
  type: NodeTypeId;
  label: string;
  category: NodeCategory;
  description: string;
  icon: string;
  accentColor: string;
  isTrigger?: boolean;
  credentialProvider?: CredentialProvider;
  credentialOptional?: boolean;
  sensitiveAction?: boolean;
  outputs: NodePortDefinition[];
  parameters: NodeParameterSchema[];
}

export interface WorkflowNode {
  id: string;
  type: NodeTypeId;
  name: string;
  position: { x: number; y: number };
  config: Record<string, unknown>;
  credentialId?: string;
  disabled?: boolean;
  retryCount?: number;
  retryDelayMs?: number;
  timeoutMs?: number;
  requireApproval?: boolean;
  notes?: string;
}

export interface WorkflowEdge {
  id: string;
  source: string;
  sourceHandle: string;
  target: string;
  targetHandle: string;
  label?: string;
}

export interface WorkflowSettings {
  timeoutMs: number;
  maxSteps: number;
  saveExecutionData: boolean;
  webhookSecret?: string;
  timezone?: string;
}

export interface WorkflowDefinition {
  id: string;
  name: string;
  description: string;
  enabled: boolean;
  nodes: WorkflowNode[];
  edges: WorkflowEdge[];
  settings: WorkflowSettings;
  createdAt: string;
  updatedAt: string;
}

export type ExecutionStatus =
  | 'queued'
  | 'running'
  | 'waiting_approval'
  | 'completed'
  | 'failed'
  | 'cancelled';

export type NodeRunStatus =
  | 'pending'
  | 'running'
  | 'waiting_approval'
  | 'success'
  | 'failed'
  | 'skipped'
  | 'cancelled';

export interface AgentStepTrace {
  step: number;
  thought?: string;
  toolName?: string;
  toolArgs?: Record<string, unknown>;
  toolResult?: unknown;
  error?: string;
  timestamp: string;
}

export interface NodeExecutionRecord {
  nodeId: string;
  nodeName: string;
  nodeType: NodeTypeId;
  status: NodeRunStatus;
  startedAt: string;
  finishedAt?: string;
  durationMs?: number;
  attempts: number;
  input?: unknown;
  output?: unknown;
  branchTaken?: string[];
  error?: string;
  agentTrace?: AgentStepTrace[];
}

export interface ExecutionLogEntry {
  id: string;
  timestamp: string;
  level: 'info' | 'warn' | 'error' | 'success';
  nodeId?: string;
  nodeName?: string;
  message: string;
  data?: unknown;
}

export interface PendingApproval {
  nodeId: string;
  nodeName: string;
  nodeType: NodeTypeId;
  actionSummary: string;
  payload: unknown;
  requestedAt: string;
}

export interface ExecutionRecord {
  id: string;
  workflowId: string;
  workflowName: string;
  triggerType: string;
  status: ExecutionStatus;
  startedAt: string;
  finishedAt?: string;
  durationMs?: number;
  currentNodeId?: string;
  variables: Record<string, unknown>;
  nodeResults: Record<string, NodeExecutionRecord>;
  logs: ExecutionLogEntry[];
  pendingApproval?: PendingApproval;
  error?: string;
  retriedFromExecutionId?: string;
}

export interface CredentialSummary {
  id: string;
  name: string;
  provider: CredentialProvider;
  createdAt: string;
  updatedAt: string;
  lastTestedAt?: string;
  lastTestSuccess?: boolean;
  lastTestMessage?: string;
  maskedFields: Record<string, string>;
}

export interface SavedDataItem {
  id: string;
  key: string;
  collection: string;
  workflowId?: string;
  executionId?: string;
  data: unknown;
  createdAt: string;
}
