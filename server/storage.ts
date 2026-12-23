import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  CredentialProvider,
  CredentialSummary,
  ExecutionRecord,
  SavedDataItem,
  WorkflowDefinition,
} from '../src/shared/types';
import {
  decryptSecretData,
  EncryptedPayload,
  encryptSecretData,
  maskCredentialFields,
} from './security';

interface StoredCredential {
  id: string;
  name: string;
  provider: CredentialProvider;
  createdAt: string;
  updatedAt: string;
  lastTestedAt?: string;
  lastTestSuccess?: boolean;
  lastTestMessage?: string;
  maskedFields: Record<string, string>;
  encrypted: EncryptedPayload;
}

export class PersistentStore {
  private readonly baseDir: string;
  private readonly backupsDir: string;
  private readonly writeLocks = new Map<string, Promise<void>>();

  constructor(baseDir?: string) {
    this.baseDir = path.resolve(baseDir ?? path.join(process.cwd(), 'data'));
    this.backupsDir = path.resolve(this.baseDir, 'backups');
  }

  private resolveSafe(filename: string): string {
    const resolved = path.resolve(this.baseDir, filename);
    if (!resolved.startsWith(this.baseDir + path.sep)) {
      throw new Error('Invalid storage path outside data directory');
    }
    return resolved;
  }

  async init(): Promise<void> {
    await fs.mkdir(this.baseDir, { recursive: true });
    await fs.mkdir(this.backupsDir, { recursive: true });

    const workflowsPath = this.resolveSafe('workflows.json');
    try {
      await fs.access(workflowsPath);
    } catch {
      await this.writeJsonAtomic('workflows.json', createStarterWorkflows());
    }

    for (const file of ['executions.json', 'credentials.json', 'saved_data.json']) {
      const target = this.resolveSafe(file);
      try {
        await fs.access(target);
      } catch {
        await this.writeJsonAtomic(file, []);
      }
    }
  }

  private async enqueueWrite(file: string, fn: () => Promise<void>): Promise<void> {
    const prev = this.writeLocks.get(file) ?? Promise.resolve();
    const next = prev.then(fn, fn);
    this.writeLocks.set(file, next.catch(() => {}));
    return next;
  }

  private async readJson<T>(filename: string, fallback: T): Promise<T> {
    const target = this.resolveSafe(filename);
    try {
      const content = await fs.readFile(target, 'utf8');
      return JSON.parse(content) as T;
    } catch {
      return fallback;
    }
  }

  private async writeJsonAtomic(filename: string, data: unknown): Promise<void> {
    const target = this.resolveSafe(filename);
    await this.enqueueWrite(filename, async () => {
      await fs.mkdir(this.baseDir, { recursive: true });
      const tmpPath = `${target}.${crypto.randomBytes(6).toString('hex')}.tmp`;
      const serialized = JSON.stringify(data, null, 2);
      await fs.writeFile(tmpPath, serialized, 'utf8');
      await fs.rename(tmpPath, target);
    });
  }

  async createWorkflowBackup(reason: string): Promise<string | null> {
    const workflowsPath = this.resolveSafe('workflows.json');
    try {
      const raw = await fs.readFile(workflowsPath, 'utf8');
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      const safeReason = reason.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 32);
      const backupFile = path.resolve(this.backupsDir, `workflows-${stamp}-${safeReason}.json`);
      if (!backupFile.startsWith(this.backupsDir + path.sep)) {
        return null;
      }
      await fs.writeFile(backupFile, raw, 'utf8');
      // Keep last 30 backups to stay lean on Termux
      const files = (await fs.readdir(this.backupsDir))
        .filter((f) => f.startsWith('workflows-') && f.endsWith('.json'))
        .sort();
      if (files.length > 30) {
        const toDelete = files.slice(0, files.length - 30);
        await Promise.all(toDelete.map((f) => fs.unlink(path.join(this.backupsDir, f)).catch(() => {})));
      }
      return backupFile;
    } catch {
      return null;
    }
  }

  // ===================== WORKFLOWS =====================

  async listWorkflows(): Promise<WorkflowDefinition[]> {
    return this.readJson<WorkflowDefinition[]>('workflows.json', []);
  }

  async getWorkflow(id: string): Promise<WorkflowDefinition | undefined> {
    const list = await this.listWorkflows();
    return list.find((w) => w.id === id);
  }

  async saveWorkflow(workflow: WorkflowDefinition): Promise<WorkflowDefinition> {
    await this.createWorkflowBackup('save');
    const list = await this.listWorkflows();
    const now = new Date().toISOString();
    const existingIdx = list.findIndex((w) => w.id === workflow.id);
    const normalized: WorkflowDefinition = {
      ...workflow,
      id: workflow.id || `wf_${crypto.randomBytes(6).toString('hex')}`,
      createdAt: existingIdx >= 0 ? list[existingIdx].createdAt : workflow.createdAt || now,
      updatedAt: now,
      settings: {
        timeoutMs: workflow.settings?.timeoutMs ?? 120000,
        maxSteps: workflow.settings?.maxSteps ?? 100,
        saveExecutionData: workflow.settings?.saveExecutionData ?? true,
        webhookSecret: workflow.settings?.webhookSecret ?? '',
        timezone: workflow.settings?.timezone ?? 'UTC',
      },
    };
    if (existingIdx >= 0) {
      list[existingIdx] = normalized;
    } else {
      list.unshift(normalized);
    }
    await this.writeJsonAtomic('workflows.json', list);
    return normalized;
  }

  async deleteWorkflow(id: string): Promise<boolean> {
    await this.createWorkflowBackup('delete');
    const list = await this.listWorkflows();
    const filtered = list.filter((w) => w.id !== id);
    if (filtered.length === list.length) return false;
    await this.writeJsonAtomic('workflows.json', filtered);
    return true;
  }

  // ===================== EXECUTIONS =====================

  async listExecutions(workflowId?: string): Promise<ExecutionRecord[]> {
    const all = await this.readJson<ExecutionRecord[]>('executions.json', []);
    const filtered = workflowId ? all.filter((e) => e.workflowId === workflowId) : all;
    return filtered.sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  }

  async getExecution(id: string): Promise<ExecutionRecord | undefined> {
    const all = await this.readJson<ExecutionRecord[]>('executions.json', []);
    return all.find((e) => e.id === id);
  }

  async saveExecution(record: ExecutionRecord): Promise<void> {
    const all = await this.readJson<ExecutionRecord[]>('executions.json', []);
    const idx = all.findIndex((e) => e.id === record.id);
    if (idx >= 0) {
      all[idx] = record;
    } else {
      all.unshift(record);
    }
    const trimmed = all.slice(0, 150);
    await this.writeJsonAtomic('executions.json', trimmed);
  }

  // ===================== CREDENTIALS =====================

  async listCredentials(): Promise<CredentialSummary[]> {
    const stored = await this.readJson<StoredCredential[]>('credentials.json', []);
    return stored.map(({ encrypted: _enc, ...summary }) => summary);
  }

  async getCredentialSecrets(id: string): Promise<{ summary: CredentialSummary; secrets: Record<string, string> } | null> {
    const stored = await this.readJson<StoredCredential[]>('credentials.json', []);
    const found = stored.find((c) => c.id === id);
    if (!found) return null;
    const { encrypted, ...summary } = found;
    const secrets = decryptSecretData(encrypted);
    return { summary, secrets };
  }

  async saveCredential(input: {
    id?: string;
    name: string;
    provider: CredentialProvider;
    fields: Record<string, string>;
  }): Promise<CredentialSummary> {
    const stored = await this.readJson<StoredCredential[]>('credentials.json', []);
    const now = new Date().toISOString();
    const existingIdx = input.id ? stored.findIndex((c) => c.id === input.id) : -1;

    let mergedFields = { ...input.fields };
    if (existingIdx >= 0) {
      const existingSecrets = decryptSecretData(stored[existingIdx].encrypted);
      for (const [k, v] of Object.entries(mergedFields)) {
        if (v === '' || v.includes('••••')) {
          mergedFields[k] = existingSecrets[k] ?? '';
        }
      }
      mergedFields = { ...existingSecrets, ...mergedFields };
    }

    const record: StoredCredential = {
      id: existingIdx >= 0 ? stored[existingIdx].id : `cred_${crypto.randomBytes(6).toString('hex')}`,
      name: input.name.trim(),
      provider: input.provider,
      createdAt: existingIdx >= 0 ? stored[existingIdx].createdAt : now,
      updatedAt: now,
      lastTestedAt: existingIdx >= 0 ? stored[existingIdx].lastTestedAt : undefined,
      lastTestSuccess: existingIdx >= 0 ? stored[existingIdx].lastTestSuccess : undefined,
      lastTestMessage: existingIdx >= 0 ? stored[existingIdx].lastTestMessage : undefined,
      maskedFields: maskCredentialFields(mergedFields),
      encrypted: encryptSecretData(mergedFields),
    };

    if (existingIdx >= 0) {
      stored[existingIdx] = record;
    } else {
      stored.unshift(record);
    }

    await this.writeJsonAtomic('credentials.json', stored);
    const { encrypted: _enc, ...summary } = record;
    return summary;
  }

  async updateCredentialTestStatus(
    id: string,
    success: boolean,
    message: string
  ): Promise<CredentialSummary | null> {
    const stored = await this.readJson<StoredCredential[]>('credentials.json', []);
    const idx = stored.findIndex((c) => c.id === id);
    if (idx < 0) return null;
    stored[idx] = {
      ...stored[idx],
      lastTestedAt: new Date().toISOString(),
      lastTestSuccess: success,
      lastTestMessage: message,
    };
    await this.writeJsonAtomic('credentials.json', stored);
    const { encrypted: _enc, ...summary } = stored[idx];
    return summary;
  }

  async deleteCredential(id: string): Promise<boolean> {
    const stored = await this.readJson<StoredCredential[]>('credentials.json', []);
    const filtered = stored.filter((c) => c.id !== id);
    if (filtered.length === stored.length) return false;
    await this.writeJsonAtomic('credentials.json', filtered);
    return true;
  }

  // ===================== SAVED DATA =====================

  async listSavedData(collection?: string): Promise<SavedDataItem[]> {
    const all = await this.readJson<SavedDataItem[]>('saved_data.json', []);
    return collection ? all.filter((item) => item.collection === collection) : all;
  }

  async saveDataItem(item: Omit<SavedDataItem, 'id' | 'createdAt'>): Promise<SavedDataItem> {
    const all = await this.readJson<SavedDataItem[]>('saved_data.json', []);
    const entry: SavedDataItem = {
      id: `rec_${crypto.randomBytes(6).toString('hex')}`,
      createdAt: new Date().toISOString(),
      ...item,
    };
    all.unshift(entry);
    await this.writeJsonAtomic('saved_data.json', all.slice(0, 500));
    return entry;
  }

  async deleteSavedDataItem(id: string): Promise<boolean> {
    const all = await this.readJson<SavedDataItem[]>('saved_data.json', []);
    const filtered = all.filter((item) => item.id !== id);
    if (filtered.length === all.length) return false;
    await this.writeJsonAtomic('saved_data.json', filtered);
    return true;
  }
}

export function createStarterWorkflows(): WorkflowDefinition[] {
  const now = new Date().toISOString();
  return [
    {
      id: 'wf_instagram_reel_agent',
      name: 'Instagram Reel Autonomous Agent Pipeline',
      description: 'End-to-end autonomous workflow: researches movie topics with real Gemini tools, validates readiness with IF/ELSE, and runs two parallel downstream branches.',
      enabled: false,
      createdAt: now,
      updatedAt: now,
      settings: {
        timeoutMs: 120000,
        maxSteps: 50,
        saveExecutionData: true,
      },
      nodes: [
        {
          id: 'node_trigger_1',
          type: 'manual_trigger',
          name: 'Manual Trigger',
          position: { x: 36, y: 170 },
          config: {
            payload: JSON.stringify(
              {
                topic: 'Interstellar 10th Anniversary IMAX Re-release',
                platform: 'instagram',
                audience: 'sci-fi cinema enthusiasts',
                approved: true,
              },
              null,
              2
            ),
          },
        },
        {
          id: 'node_agent_1',
          type: 'ai_agent',
          name: 'Autonomous Content Agent',
          position: { x: 344, y: 170 },
          config: {
            model: 'gemini-4-hydrogen',
            objective:
              'Research {{ $json.topic }} using web_search, store the core hook in workflow variables with set_variable, and output a JSON object containing topic, hook, caption, hashtags (array), seoKeywords (array), and readyForPublish (boolean true).',
            systemPrompt:
              'You are Jarvis Social AI. Always execute permitted tools to verify facts and store variables before producing the final structured JSON response.',
            enabledTools: ['web_search', 'set_variable', 'create_social_plan'],
            maxIterations: 4,
            outputFormat: 'json',
          },
        },
        {
          id: 'node_if_1',
          type: 'if_else',
          name: 'Ready Check (IF / ELSE)',
          position: { x: 652, y: 170 },
          config: {
            leftValue: '{{ $json.readyForPublish }}',
            operator: 'is_truthy',
            rightValue: '',
          },
        },
        {
          id: 'node_save_1',
          type: 'save_data',
          name: 'Save Reel Brief',
          position: { x: 980, y: 40 },
          config: {
            collection: 'instagram_reels',
            recordKey: '{{ $json.topic }}',
            dataExpression: '',
          },
        },
        {
          id: 'node_notify_1',
          type: 'send_notification',
          name: 'Notify Creator',
          position: { x: 980, y: 185 },
          config: {
            title: 'Instagram Reel Brief Ready',
            message: 'Hook: {{ $json.hook }} | Topic: {{ $json.topic }}',
            severity: 'success',
          },
        },
        {
          id: 'node_end_reject',
          type: 'end_workflow',
          name: 'Needs Revision',
          position: { x: 980, y: 330 },
          config: {
            summaryLabel: 'Held for manual revision',
          },
        },
      ],
      edges: [
        {
          id: 'edge_1',
          source: 'node_trigger_1',
          sourceHandle: 'main',
          target: 'node_agent_1',
          targetHandle: 'main',
        },
        {
          id: 'edge_2',
          source: 'node_agent_1',
          sourceHandle: 'main',
          target: 'node_if_1',
          targetHandle: 'main',
        },
        {
          id: 'edge_3',
          source: 'node_if_1',
          sourceHandle: 'true',
          target: 'node_save_1',
          targetHandle: 'main',
          label: 'True',
        },
        {
          id: 'edge_4',
          source: 'node_if_1',
          sourceHandle: 'true',
          target: 'node_notify_1',
          targetHandle: 'main',
          label: 'True (Parallel)',
        },
        {
          id: 'edge_5',
          source: 'node_if_1',
          sourceHandle: 'false',
          target: 'node_end_reject',
          targetHandle: 'main',
          label: 'False',
        },
      ],
    },
    {
      id: 'wf_youtube_studio_pipeline',
      name: 'YouTube Video Research & Script Engine',
      description: 'Researches a YouTube niche with live web search, produces a full script, SEO metadata, and thumbnail brief, and persists the package.',
      enabled: false,
      createdAt: now,
      updatedAt: now,
      settings: {
        timeoutMs: 120000,
        maxSteps: 50,
        saveExecutionData: true,
      },
      nodes: [
        {
          id: 'yt_trigger_1',
          type: 'manual_trigger',
          name: 'Manual Trigger',
          position: { x: 60, y: 160 },
          config: {
            payload: JSON.stringify(
              {
                topic: 'How Practical Effects Beat CGI in Modern Cinema',
                channelStyle: 'Video Essay',
              },
              null,
              2
            ),
          },
        },
        {
          id: 'yt_research_1',
          type: 'youtube',
          name: 'YouTube Topic Research',
          position: { x: 380, y: 160 },
          config: {
            operation: 'research_topic',
            topic: '{{ $json.topic }}',
          },
        },
        {
          id: 'yt_package_1',
          type: 'youtube',
          name: 'YouTube Script & SEO Pack',
          position: { x: 700, y: 160 },
          config: {
            operation: 'generate_video_package',
            topic: '{{ $json.topic }}',
          },
        },
        {
          id: 'yt_save_1',
          type: 'save_data',
          name: 'Save YouTube Package',
          position: { x: 1020, y: 160 },
          config: {
            collection: 'youtube_scripts',
            recordKey: '{{ $json.title }}',
            dataExpression: '',
          },
        },
      ],
      edges: [
        {
          id: 'yt_e1',
          source: 'yt_trigger_1',
          sourceHandle: 'main',
          target: 'yt_research_1',
          targetHandle: 'main',
        },
        {
          id: 'yt_e2',
          source: 'yt_research_1',
          sourceHandle: 'main',
          target: 'yt_package_1',
          targetHandle: 'main',
        },
        {
          id: 'yt_e3',
          source: 'yt_package_1',
          sourceHandle: 'main',
          target: 'yt_save_1',
          targetHandle: 'main',
        },
      ],
    },
  ];
}

export const store = new PersistentStore();
