import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import {
  ExecutionLogEntry,
  ExecutionRecord,
  NodeExecutionRecord,
  WorkflowDefinition,
  WorkflowEdge,
  WorkflowNode,
} from '../src/shared/types';
import { NODE_CATALOG_MAP } from '../src/shared/nodeCatalog';
import {
  extractJsonObject,
  runAutonomousAgentLoop,
  runExternalOpenAICompatible,
  runGeminiGenerate,
  runGeminiSearchGrounded,
} from './gemini';
import {
  executeGmailNode,
  executeGoogleSheetsNode,
  executeHttpRequestNode,
  executeInstagramNode,
  executeTelegramNode,
  executeYouTubeNode,
} from './integrations';
import {
  evaluateCondition,
  ExpressionContext,
  resolveConfigDeep,
  resolveSingleExpression,
  runSandboxedCode,
} from './security';
import { PersistentStore, store as defaultStore } from './storage';

interface ActiveExecutionHandle {
  controller: AbortController;
  record: ExecutionRecord;
  pendingApprovalResolver?: (decision: { approved: boolean; note?: string }) => void;
}

export interface NodeExecutorOutcome {
  output: unknown;
  activeBranches?: string[];
  agentTrace?: NodeExecutionRecord['agentTrace'];
}

export class WorkflowEngine extends EventEmitter {
  private readonly store: PersistentStore;
  private readonly activeRuns = new Map<string, ActiveExecutionHandle>();
  private schedulerTimer: ReturnType<typeof setInterval> | null = null;
  private readonly lastTriggerTimes = new Map<string, number>();

  constructor(storeInstance?: PersistentStore) {
    super();
    this.store = storeInstance ?? defaultStore;
  }

  private emitExecutionEvent(type: string, record: ExecutionRecord, extra?: Record<string, unknown>): void {
    this.emit('execution_event', {
      type,
      executionId: record.id,
      workflowId: record.workflowId,
      status: record.status,
      execution: record,
      ...extra,
    });
  }

  private appendLog(
    record: ExecutionRecord,
    level: ExecutionLogEntry['level'],
    message: string,
    node?: WorkflowNode,
    data?: unknown
  ): void {
    const entry: ExecutionLogEntry = {
      id: `log_${crypto.randomBytes(5).toString('hex')}`,
      timestamp: new Date().toISOString(),
      level,
      nodeId: node?.id,
      nodeName: node?.name,
      message,
      data,
    };
    record.logs.push(entry);
    this.emitExecutionEvent('log', record, { log: entry });
  }

  public startScheduler(): void {
    if (this.schedulerTimer) return;
    this.schedulerTimer = setInterval(() => {
      void this.tickScheduledWorkflows();
    }, 15000);
  }

  public stopScheduler(): void {
    if (this.schedulerTimer) {
      clearInterval(this.schedulerTimer);
      this.schedulerTimer = null;
    }
  }

  private async tickScheduledWorkflows(): Promise<void> {
    try {
      const workflows = await this.store.listWorkflows();
      const nowMs = Date.now();
      const nowDate = new Date(nowMs);

      for (const wf of workflows) {
        if (!wf.enabled) continue;
        const triggers = wf.nodes.filter(
          (n) => !n.disabled && (n.type === 'interval_trigger' || n.type === 'schedule_trigger')
        );
        for (const trigger of triggers) {
          const key = `${wf.id}:${trigger.id}`;
          const last = this.lastTriggerTimes.get(key) ?? 0;

          let shouldRun = false;
          if (trigger.type === 'interval_trigger') {
            const sec = Math.max(Number(trigger.config.intervalSeconds) || 60, 15);
            if (nowMs - last >= sec * 1000) shouldRun = true;
          } else if (trigger.type === 'schedule_trigger') {
            const mode = String(trigger.config.scheduleMode || 'hourly');
            const minIntervalMs =
              mode === 'minute'
                ? 60_000
                : mode === 'every_5_minutes'
                  ? 300_000
                  : mode === 'every_15_minutes'
                    ? 900_000
                    : mode === 'daily'
                      ? 86_400_000
                      : 3_600_000;
            if (mode === 'daily') {
              const targetHour = Number(trigger.config.dailyHourUtc) || 9;
              if (nowDate.getUTCHours() === targetHour && nowMs - last >= 20 * 3_600_000) {
                shouldRun = true;
              }
            } else if (nowMs - last >= minIntervalMs) {
              shouldRun = true;
            }
          }

          if (shouldRun) {
            this.lastTriggerTimes.set(key, nowMs);
            void this.startExecution(wf, {
              triggerNodeId: trigger.id,
              triggerType: trigger.type,
            });
          }
        }
      }
    } catch {
      // Never crash scheduler loop
    }
  }

  public getActiveExecution(executionId: string): ExecutionRecord | undefined {
    return this.activeRuns.get(executionId)?.record;
  }

  public async stopExecution(executionId: string): Promise<ExecutionRecord | null> {
    const active = this.activeRuns.get(executionId);
    if (!active) return null;
    active.controller.abort();
    if (active.pendingApprovalResolver) {
      active.pendingApprovalResolver({ approved: false, note: 'Execution stopped by user' });
      active.pendingApprovalResolver = undefined;
    }
    active.record.status = 'cancelled';
    active.record.finishedAt = new Date().toISOString();
    active.record.durationMs = Date.now() - new Date(active.record.startedAt).getTime();
    active.record.pendingApproval = undefined;
    this.appendLog(active.record, 'warn', 'Execution cancelled by user.');
    await this.store.saveExecution(active.record);
    this.emitExecutionEvent('cancelled', active.record);
    return active.record;
  }

  public async resolveApproval(
    executionId: string,
    approved: boolean,
    note?: string
  ): Promise<ExecutionRecord | null> {
    const active = this.activeRuns.get(executionId);
    if (!active || !active.pendingApprovalResolver) return null;
    const resolver = active.pendingApprovalResolver;
    active.pendingApprovalResolver = undefined;
    resolver({ approved, note });
    return active.record;
  }

  public async retryExecution(executionId: string): Promise<ExecutionRecord> {
    const previous = await this.store.getExecution(executionId);
    if (!previous) {
      throw new Error(`Execution ${executionId} not found.`);
    }
    const wf = await this.store.getWorkflow(previous.workflowId);
    if (!wf) {
      throw new Error(`Workflow ${previous.workflowId} no longer exists.`);
    }
    return this.startExecution(wf, {
      triggerType: `retry:${previous.triggerType}`,
      retriedFromExecutionId: executionId,
    });
  }

  public async startExecution(
    workflow: WorkflowDefinition,
    options: {
      triggerNodeId?: string;
      triggerPayload?: unknown;
      triggerType?: string;
      retriedFromExecutionId?: string;
      waitForCompletion?: boolean;
    } = {}
  ): Promise<ExecutionRecord> {
    const executionId = `exec_${crypto.randomBytes(6).toString('hex')}`;
    const startedAt = new Date().toISOString();

    const record: ExecutionRecord = {
      id: executionId,
      workflowId: workflow.id,
      workflowName: workflow.name,
      triggerType: options.triggerType || 'manual',
      status: 'running',
      startedAt,
      variables: {},
      nodeResults: {},
      logs: [],
      retriedFromExecutionId: options.retriedFromExecutionId,
    };

    const controller = new AbortController();
    const handle: ActiveExecutionHandle = { controller, record };
    this.activeRuns.set(executionId, handle);

    this.appendLog(record, 'info', `Started workflow "${workflow.name}" (${options.triggerType || 'manual'}).`);
    await this.store.saveExecution(record);
    this.emitExecutionEvent('started', record);

    const runPromise = this.runGraph(workflow, handle, options);

    if (options.waitForCompletion) {
      await runPromise;
      return record;
    }

    void runPromise;
    return record;
  }

  private async runGraph(
    workflow: WorkflowDefinition,
    handle: ActiveExecutionHandle,
    options: { triggerNodeId?: string; triggerPayload?: unknown }
  ): Promise<void> {
    const { record, controller } = handle;
    const maxSteps = workflow.settings?.maxSteps ?? 100;
    const globalTimeoutMs = workflow.settings?.timeoutMs ?? 120000;

    const globalTimer = setTimeout(() => {
      if (!controller.signal.aborted) {
        controller.abort();
        record.error = `Workflow exceeded timeout limit of ${globalTimeoutMs}ms.`;
      }
    }, globalTimeoutMs);

    const nodeMap = new Map<string, WorkflowNode>(workflow.nodes.map((n) => [n.id, n]));
    const outgoingMap = new Map<string, WorkflowEdge[]>();
    const incomingMap = new Map<string, WorkflowEdge[]>();

    for (const edge of workflow.edges) {
      if (!outgoingMap.has(edge.source)) outgoingMap.set(edge.source, []);
      outgoingMap.get(edge.source)!.push(edge);
      if (!incomingMap.has(edge.target)) incomingMap.set(edge.target, []);
      incomingMap.get(edge.target)!.push(edge);
    }

    const nodeOutputsByName: Record<string, { json: unknown }> = {};
    const mergeBuffers = new Map<string, unknown[]>();
    let stepCounter = 0;

    const executeFromNode = async (nodeId: string, incomingData: unknown): Promise<void> => {
      if (controller.signal.aborted) return;
      const node = nodeMap.get(nodeId);
      if (!node) return;

      if (node.disabled) {
        record.nodeResults[node.id] = {
          nodeId: node.id,
          nodeName: node.name,
          nodeType: node.type,
          status: 'skipped',
          startedAt: new Date().toISOString(),
          finishedAt: new Date().toISOString(),
          durationMs: 0,
          attempts: 0,
          input: incomingData,
          output: incomingData,
        };
        this.appendLog(record, 'info', `Skipped disabled node "${node.name}".`, node);
        const nextEdges = outgoingMap.get(node.id) ?? [];
        await Promise.all(nextEdges.map((edge) => executeFromNode(edge.target, incomingData)));
        return;
      }

      if (++stepCounter > maxSteps) {
        throw new Error(`Execution exceeded safety limit of ${maxSteps} steps.`);
      }

      // Handle Merge node waiting for inputs or combining
      let effectiveInput = incomingData;
      if (node.type === 'merge_node') {
        const expectedIncoming = (incomingMap.get(node.id) ?? []).length;
        const buf = mergeBuffers.get(node.id) ?? [];
        buf.push(incomingData);
        mergeBuffers.set(node.id, buf);
        if (expectedIncoming > 1 && buf.length < expectedIncoming) {
          this.appendLog(
            record,
            'info',
            `Merge node "${node.name}" received branch ${buf.length}/${expectedIncoming}, awaiting sibling branch.`,
            node
          );
          return;
        }
        effectiveInput = buf;
      }

      // Human approval gate for sensitive operations or explicit requireApproval flag
      const needsApproval = this.doesNodeRequireApproval(node);
      if (needsApproval) {
        record.status = 'waiting_approval';
        record.currentNodeId = node.id;
        record.pendingApproval = {
          nodeId: node.id,
          nodeName: node.name,
          nodeType: node.type,
          actionSummary: `Approve sensitive action "${node.name}" (${node.type}: ${String(node.config.operation || 'execute')})?`,
          payload: {
            config: node.config,
            input: effectiveInput,
          },
          requestedAt: new Date().toISOString(),
        };
        record.nodeResults[node.id] = {
          nodeId: node.id,
          nodeName: node.name,
          nodeType: node.type,
          status: 'waiting_approval',
          startedAt: new Date().toISOString(),
          attempts: 0,
          input: effectiveInput,
        };
        this.appendLog(
          record,
          'warn',
          `Paused for human approval before running "${node.name}".`,
          node
        );
        await this.store.saveExecution(record);
        this.emitExecutionEvent('waiting_approval', record);

        const decision = await new Promise<{ approved: boolean; note?: string }>((resolve) => {
          handle.pendingApprovalResolver = resolve;
        });

        record.pendingApproval = undefined;
        if (controller.signal.aborted) return;
        if (!decision.approved) {
          throw new Error(
            `Human approval rejected for "${node.name}"${decision.note ? `: ${decision.note}` : ''}`
          );
        }
        record.status = 'running';
        this.appendLog(record, 'success', `Human approved "${node.name}". Continuing execution.`, node);
        this.emitExecutionEvent('resumed', record);
      }

      const nodeStartMs = Date.now();
      const nodeStartedAt = new Date(nodeStartMs).toISOString();
      record.currentNodeId = node.id;
      record.nodeResults[node.id] = {
        nodeId: node.id,
        nodeName: node.name,
        nodeType: node.type,
        status: 'running',
        startedAt: nodeStartedAt,
        attempts: 1,
        input: effectiveInput,
      };
      this.appendLog(record, 'info', `Executing "${node.name}" (${node.type})...`, node);
      this.emitExecutionEvent('node_started', record, { nodeId: node.id });

      const maxRetries = Math.min(Math.max(Number(node.retryCount) || 0, 0), 3);
      const retryDelayMs = Math.min(Math.max(Number(node.retryDelayMs) || 800, 100), 10000);
      let outcome: NodeExecutorOutcome | null = null;
      let lastError: unknown;

      for (let attempt = 1; attempt <= maxRetries + 1; attempt++) {
        if (controller.signal.aborted) return;
        record.nodeResults[node.id].attempts = attempt;
        try {
          outcome = await this.executeNode(node, effectiveInput, {
            record,
            nodesByName: nodeOutputsByName,
            signal: controller.signal,
            triggerPayloadOverride:
              node.id === options.triggerNodeId ? options.triggerPayload : undefined,
          });
          lastError = undefined;
          break;
        } catch (err) {
          lastError = err;
          if (attempt <= maxRetries && !controller.signal.aborted) {
            this.appendLog(
              record,
              'warn',
              `Node "${node.name}" failed on attempt ${attempt}/${maxRetries + 1}: ${
                err instanceof Error ? err.message : String(err)
              }. Retrying in ${retryDelayMs}ms...`,
              node
            );
            await this.sleepAbortable(retryDelayMs, controller.signal);
          }
        }
      }

      if (controller.signal.aborted) {
        record.nodeResults[node.id].status = 'cancelled';
        record.nodeResults[node.id].finishedAt = new Date().toISOString();
        record.nodeResults[node.id].durationMs = Date.now() - nodeStartMs;
        return;
      }

      if (lastError || !outcome) {
        const errMsg = lastError instanceof Error ? lastError.message : String(lastError);
        record.nodeResults[node.id] = {
          ...record.nodeResults[node.id],
          status: 'failed',
          finishedAt: new Date().toISOString(),
          durationMs: Date.now() - nodeStartMs,
          error: errMsg,
        };
        this.appendLog(record, 'error', `Node "${node.name}" failed: ${errMsg}`, node);
        await this.store.saveExecution(record);
        this.emitExecutionEvent('node_failed', record, { nodeId: node.id, error: errMsg });
        throw lastError instanceof Error ? lastError : new Error(errMsg);
      }

      nodeOutputsByName[node.name] = { json: outcome.output };
      nodeOutputsByName[node.id] = { json: outcome.output };

      record.nodeResults[node.id] = {
        ...record.nodeResults[node.id],
        status: 'success',
        finishedAt: new Date().toISOString(),
        durationMs: Date.now() - nodeStartMs,
        output: outcome.output,
        branchTaken: outcome.activeBranches,
        agentTrace: outcome.agentTrace,
      };
      this.appendLog(
        record,
        'success',
        `Node "${node.name}" succeeded in ${Date.now() - nodeStartMs}ms.`,
        node,
        outcome.output
      );
      await this.store.saveExecution(record);
      this.emitExecutionEvent('node_succeeded', record, { nodeId: node.id });

      // Special handling for Loop node: fan out each item along `item` branch, then emit summary on `done` branch
      if (node.type === 'loop_node') {
        const outObj = outcome.output as { items?: unknown[]; count?: number };
        const items = Array.isArray(outObj?.items) ? outObj.items : [];
        const allOut = outgoingMap.get(node.id) ?? [];
        const itemEdges = allOut.filter((e) => e.sourceHandle === 'item');
        const doneEdges = allOut.filter((e) => e.sourceHandle === 'done' || e.sourceHandle === 'main');

        for (let idx = 0; idx < items.length; idx++) {
          if (controller.signal.aborted) return;
          const itemPayload = {
            item: items[idx],
            index: idx,
            total: items.length,
            ...(items[idx] && typeof items[idx] === 'object' ? (items[idx] as Record<string, unknown>) : {}),
          };
          await Promise.all(itemEdges.map((edge) => executeFromNode(edge.target, itemPayload)));
        }

        await Promise.all(doneEdges.map((edge) => executeFromNode(edge.target, outcome!.output)));
        return;
      }

      // Standard & conditional parallel branch fan-out
      const outgoingEdges = outgoingMap.get(node.id) ?? [];
      const activeEdges = outcome.activeBranches
        ? outgoingEdges.filter((e) => outcome!.activeBranches!.includes(e.sourceHandle || 'main'))
        : outgoingEdges;

      if (activeEdges.length > 0) {
        await Promise.all(activeEdges.map((edge) => executeFromNode(edge.target, outcome!.output)));
      }
    };

    try {
      let startNodes: WorkflowNode[] = [];
      if (options.triggerNodeId && nodeMap.has(options.triggerNodeId)) {
        startNodes = [nodeMap.get(options.triggerNodeId)!];
      } else {
        const triggers = workflow.nodes.filter((n) => NODE_CATALOG_MAP[n.type]?.isTrigger && !n.disabled);
        if (triggers.length > 0) {
          startNodes = [triggers[0]];
        } else {
          // Roots with no incoming edges
          startNodes = workflow.nodes.filter(
            (n) => !n.disabled && (incomingMap.get(n.id)?.length ?? 0) === 0
          );
        }
      }

      if (startNodes.length === 0) {
        throw new Error('Workflow has no trigger or entry node to execute.');
      }

      await Promise.all(startNodes.map((n) => executeFromNode(n.id, options.triggerPayload ?? {})));

      if (controller.signal.aborted) {
        if (record.status !== 'cancelled') {
          record.status = record.error ? 'failed' : 'cancelled';
        }
      } else {
        record.status = 'completed';
      }
      record.currentNodeId = undefined;
      record.finishedAt = new Date().toISOString();
      record.durationMs = Date.now() - new Date(record.startedAt).getTime();
      this.appendLog(
        record,
        record.status === 'completed' ? 'success' : 'warn',
        `Workflow "${workflow.name}" finished with status: ${record.status} (${record.durationMs}ms).`
      );
      await this.store.saveExecution(record);
      this.emitExecutionEvent('completed', record);
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      if (record.status !== 'cancelled') {
        record.status = 'failed';
      }
      record.error = errMsg;
      record.currentNodeId = undefined;
      record.pendingApproval = undefined;
      record.finishedAt = new Date().toISOString();
      record.durationMs = Date.now() - new Date(record.startedAt).getTime();
      this.appendLog(record, 'error', `Workflow execution stopped with error: ${errMsg}`);
      await this.store.saveExecution(record);
      this.emitExecutionEvent('failed', record, { error: errMsg });
    } finally {
      clearTimeout(globalTimer);
      this.activeRuns.delete(record.id);
    }
  }

  private doesNodeRequireApproval(node: WorkflowNode): boolean {
    if (node.requireApproval) return true;
    const op = String(node.config.operation || '');
    if (node.type === 'instagram' && op === 'publish_media') return true;
    if (node.type === 'youtube' && op === 'initiate_upload') return true;
    if (node.type === 'gmail' && op === 'sendMessage') return true;
    return false;
  }

  private async sleepAbortable(ms: number, signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) throw new Error('Execution cancelled');
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        signal?.removeEventListener('abort', onAbort);
        resolve();
      }, ms);
      const onAbort = () => {
        clearTimeout(timer);
        reject(new Error('Execution cancelled'));
      };
      signal?.addEventListener('abort', onAbort, { once: true });
    });
  }

  public async executeSingleNodeTest(
    node: WorkflowNode,
    sampleInput: unknown
  ): Promise<{ output: unknown; durationMs: number; branchTaken?: string[]; agentTrace?: NodeExecutionRecord['agentTrace'] }> {
    const startMs = Date.now();
    const tempRecord: ExecutionRecord = {
      id: `test_${crypto.randomBytes(4).toString('hex')}`,
      workflowId: 'single_node_test',
      workflowName: 'Node Test',
      triggerType: 'test',
      status: 'running',
      startedAt: new Date().toISOString(),
      variables: {},
      nodeResults: {},
      logs: [],
    };
    const outcome = await this.executeNode(node, sampleInput ?? {}, {
      record: tempRecord,
      nodesByName: {},
    });
    return {
      output: outcome.output,
      durationMs: Date.now() - startMs,
      branchTaken: outcome.activeBranches,
      agentTrace: outcome.agentTrace,
    };
  }

  private async loadCredentialSecrets(node: WorkflowNode): Promise<Record<string, string> | null> {
    if (!node.credentialId) return null;
    const found = await this.store.getCredentialSecrets(node.credentialId);
    return found ? found.secrets : null;
  }

  private async executeNode(
    node: WorkflowNode,
    incomingData: unknown,
    ctx: {
      record: ExecutionRecord;
      nodesByName: Record<string, { json: unknown }>;
      signal?: AbortSignal;
      triggerPayloadOverride?: unknown;
    }
  ): Promise<NodeExecutorOutcome> {
    const exprCtx: ExpressionContext = {
      json: incomingData,
      vars: ctx.record.variables,
      nodes: ctx.nodesByName,
    };
    const resolved = resolveConfigDeep(node.config ?? {}, exprCtx);
    const timeoutMs = Number(node.timeoutMs) || 45000;

    switch (node.type) {
      // ===================== TRIGGERS =====================
      case 'manual_trigger':
      case 'schedule_trigger':
      case 'interval_trigger':
      case 'webhook_trigger': {
        if (ctx.triggerPayloadOverride !== undefined) {
          return {
            output: {
              ...(typeof ctx.triggerPayloadOverride === 'object' && ctx.triggerPayloadOverride !== null
                ? (ctx.triggerPayloadOverride as Record<string, unknown>)
                : { data: ctx.triggerPayloadOverride }),
              _trigger: { type: node.type, triggeredAt: new Date().toISOString() },
            },
          };
        }
        const rawPayload = resolved.payload ?? resolved.samplePayload ?? '{}';
        let parsed: Record<string, unknown> = {};
        if (typeof rawPayload === 'string' && rawPayload.trim()) {
          try {
            const p = JSON.parse(rawPayload);
            parsed = p && typeof p === 'object' ? (p as Record<string, unknown>) : { value: p };
          } catch {
            throw new Error(`Invalid JSON payload in trigger "${node.name}".`);
          }
        } else if (rawPayload && typeof rawPayload === 'object') {
          parsed = rawPayload as Record<string, unknown>;
        }
        return {
          output: {
            ...parsed,
            _trigger: { type: node.type, triggeredAt: new Date().toISOString() },
          },
        };
      }

      // ===================== AI & AGENTS =====================
      case 'ai_agent': {
        const objective = String(resolved.objective || '').trim();
        if (!objective) throw new Error('AI Agent requires an objective.');
        const enabledTools = Array.isArray(resolved.enabledTools)
          ? resolved.enabledTools.map(String)
          : ['web_search', 'set_variable', 'save_data'];

        const modelChoice = String(resolved.model || 'gemini-4-hydrogen');
        if (modelChoice === 'external-openai-compatible') {
          const secrets = await this.loadCredentialSecrets(node);
          if (!secrets?.baseUrl || !secrets?.apiKey) {
            throw new Error(
              'External OpenAI-compatible model selected, but no credential is assigned. Add an External AI credential in the Credentials tab.'
            );
          }
          const ext = await runExternalOpenAICompatible({
            baseUrl: secrets.baseUrl,
            apiKey: secrets.apiKey,
            modelName: secrets.modelName || 'gpt-4o-mini',
            systemInstruction: String(resolved.systemPrompt || ''),
            prompt: `${objective}\n\nInput:\n${JSON.stringify(incomingData ?? {}, null, 2)}`,
            jsonMode: resolved.outputFormat !== 'text',
            timeoutMs,
            signal: ctx.signal,
          });
          return {
            output: resolved.outputFormat !== 'text' ? extractJsonObject(ext.text) : { text: ext.text },
          };
        }

        const result = await runAutonomousAgentLoop({
          model: modelChoice,
          objective,
          systemPrompt: String(resolved.systemPrompt || ''),
          inputContext: incomingData,
          enabledTools,
          maxIterations: Number(resolved.maxIterations) || 5,
          outputFormat: resolved.outputFormat === 'text' ? 'text' : 'json',
          timeoutMs,
          toolContext: {
            signal: ctx.signal,
            setVariable: (key, value) => {
              ctx.record.variables[key] = value;
            },
            saveData: async (collection, key, data) => {
              return this.store.saveDataItem({
                collection,
                key,
                data,
                workflowId: ctx.record.workflowId,
                executionId: ctx.record.id,
              });
            },
            addNotification: (title, message, level) => {
              this.appendLog(ctx.record, level ?? 'info', `[Agent Notice] ${title}: ${message}`, node);
            },
          },
          onStep: (step) => {
            this.appendLog(
              ctx.record,
              step.error ? 'warn' : 'info',
              step.toolName
                ? `Agent step ${step.step}: called tool "${step.toolName}"`
                : `Agent step ${step.step}: finalized response`,
              node,
              step
            );
          },
        });

        return {
          output: result.output,
          agentTrace: result.trace,
        };
      }

      case 'ai_chat_model': {
        const prompt = String(resolved.prompt || '').trim();
        if (!prompt) throw new Error('AI Chat Model requires a prompt.');
        const modelChoice = String(resolved.model || 'gemini-4-hydrogen');
        const jsonMode = resolved.responseFormat !== 'text';

        if (modelChoice === 'external-openai-compatible') {
          const secrets = await this.loadCredentialSecrets(node);
          if (!secrets?.baseUrl || !secrets?.apiKey) {
            throw new Error('External AI provider credential is missing.');
          }
          const ext = await runExternalOpenAICompatible({
            baseUrl: secrets.baseUrl,
            apiKey: secrets.apiKey,
            modelName: secrets.modelName || 'gpt-4o-mini',
            systemInstruction: String(resolved.systemInstruction || ''),
            prompt,
            jsonMode,
            timeoutMs,
            signal: ctx.signal,
          });
          return {
            output: jsonMode
              ? { ...extractJsonObject(ext.text), _model: ext.model }
              : { text: ext.text, _model: ext.model },
          };
        }

        const res = await runGeminiGenerate({
          model: modelChoice,
          prompt,
          systemInstruction: String(resolved.systemInstruction || ''),
          jsonMode,
          timeoutMs,
          signal: ctx.signal,
        });
        return {
          output: jsonMode
            ? { ...(res.json ?? {}), _model: res.model }
            : { text: res.text, _model: res.model },
        };
      }

      case 'ai_research_agent': {
        const query = String(resolved.query || '').trim();
        if (!query) throw new Error('AI Research Agent requires a query.');
        const depth = String(resolved.depth || 'standard');
        const res = await runGeminiSearchGrounded({
          model: String(resolved.model || 'gemini-4-hydrogen'),
          query: `Research depth: ${depth}. Provide structured, factual insights with key takeaways for: ${query}`,
          timeoutMs,
          signal: ctx.signal,
        });
        return {
          output: {
            query,
            depth,
            summary: res.summary,
            sources: res.sources,
            sourceCount: res.sources.length,
            model: res.model,
          },
        };
      }

      case 'ai_content_generator': {
        const topic = String(resolved.topic || '').trim();
        if (!topic) throw new Error('AI Content Generator requires a topic.');
        const platform = String(resolved.platform || 'instagram_reel');
        const tone = String(resolved.tone || 'Engaging and factual');
        const res = await runGeminiGenerate({
          model: String(resolved.model || 'gemini-4-hydrogen'),
          jsonMode: true,
          systemInstruction:
            'Return strict JSON with keys: topic, platform, title, hook, script, caption, hashtags (array), seoKeywords (array), callToAction (string), readyForPublish (boolean true).',
          prompt: `Platform: ${platform}\nTone: ${tone}\nTopic: ${topic}\nAdditional context: ${JSON.stringify(incomingData ?? {})}`,
          timeoutMs,
          signal: ctx.signal,
        });
        return {
          output: {
            ...(res.json ?? { raw: res.text }),
            _model: res.model,
          },
        };
      }

      case 'ai_decision_agent': {
        const criteria = String(resolved.criteria || '').trim();
        if (!criteria) throw new Error('AI Decision Agent requires evaluation criteria.');
        const minConfidence = Number(resolved.minConfidence) || 70;
        const res = await runGeminiGenerate({
          model: String(resolved.model || 'gemini-4-hydrogen'),
          jsonMode: true,
          systemInstruction:
            'Evaluate the provided criteria objectively. Return strict JSON with keys: approved (boolean), confidence (number 0-100), reason (string), recommendedNextStep (string).',
          prompt: `Criteria:\n${criteria}\n\nData:\n${JSON.stringify(incomingData ?? {}, null, 2)}`,
          timeoutMs,
          signal: ctx.signal,
        });
        const decisionObj = res.json ?? {};
        const approved =
          Boolean(decisionObj.approved) && Number(decisionObj.confidence ?? 0) >= minConfidence;
        return {
          output: {
            ...(incomingData && typeof incomingData === 'object' ? (incomingData as Record<string, unknown>) : {}),
            decision: {
              approved,
              confidence: Number(decisionObj.confidence ?? 0),
              reason: String(decisionObj.reason ?? ''),
              recommendedNextStep: String(decisionObj.recommendedNextStep ?? ''),
            },
          },
          activeBranches: [approved ? 'true' : 'false'],
        };
      }

      case 'ai_summarizer': {
        const sourceText =
          typeof resolved.sourceText === 'string'
            ? resolved.sourceText
            : JSON.stringify(resolved.sourceText ?? incomingData ?? {});
        const maxBullets = Math.min(Math.max(Number(resolved.maxBullets) || 5, 1), 15);
        const res = await runGeminiGenerate({
          model: String(resolved.model || 'gemini-3.1-flash-lite'),
          jsonMode: true,
          systemInstruction: `Summarize accurately in strict JSON with keys: summary (string), bullets (array of up to ${maxBullets} concise strings).`,
          prompt: `Summarize the following content:\n${sourceText}`,
          timeoutMs,
          signal: ctx.signal,
        });
        return {
          output: {
            ...(res.json ?? { summary: res.text }),
            _model: res.model,
          },
        };
      }

      // ===================== LOGIC & FLOW =====================
      case 'if_else': {
        const left = resolved.leftValue;
        const operator = String(resolved.operator || 'is_truthy');
        const right = resolved.rightValue;
        const matched = evaluateCondition(left, operator, right);
        return {
          output: {
            ...(incomingData && typeof incomingData === 'object' ? (incomingData as Record<string, unknown>) : { input: incomingData }),
            _condition: { left, operator, right, result: matched },
          },
          activeBranches: [matched ? 'true' : 'false'],
        };
      }

      case 'switch_node': {
        const val = String(resolved.value ?? '').trim().toLowerCase();
        const case0 = String(resolved.case0Match ?? '').trim().toLowerCase();
        const case1 = String(resolved.case1Match ?? '').trim().toLowerCase();
        let branch = 'default';
        if (case0 && val === case0) branch = 'case_0';
        else if (case1 && val === case1) branch = 'case_1';
        return {
          output: {
            ...(incomingData && typeof incomingData === 'object' ? (incomingData as Record<string, unknown>) : { value: incomingData }),
            _switchMatched: branch,
          },
          activeBranches: [branch],
        };
      }

      case 'merge_node': {
        const items = Array.isArray(incomingData) ? incomingData : [incomingData];
        const mode = String(resolved.mode || 'combine_object');
        if (mode === 'append_array') {
          return { output: { mergedItems: items, branchCount: items.length } };
        }
        const combined: Record<string, unknown> = {};
        for (const item of items) {
          if (item && typeof item === 'object' && !Array.isArray(item)) {
            Object.assign(combined, item);
          }
        }
        return { output: { ...combined, _mergedBranchCount: items.length } };
      }

      case 'filter_node': {
        const arrayPath = String(resolved.arrayPath || '').trim();
        const field = String(resolved.field || '').trim();
        const operator = String(resolved.operator || 'equals');
        const targetVal = resolved.value;

        const targetCollection = arrayPath
          ? resolveSingleExpression(`$json.${arrayPath}`, exprCtx)
          : incomingData;

        if (Array.isArray(targetCollection)) {
          const matched: unknown[] = [];
          const rejected: unknown[] = [];
          for (const item of targetCollection) {
            const left =
              field && item && typeof item === 'object'
                ? (item as Record<string, unknown>)[field]
                : item;
            if (evaluateCondition(left, operator, targetVal)) {
              matched.push(item);
            } else {
              rejected.push(item);
            }
          }
          const branches: string[] = [];
          if (matched.length > 0) branches.push('pass');
          if (rejected.length > 0) branches.push('reject');
          return {
            output: {
              matched,
              rejected,
              matchedCount: matched.length,
              rejectedCount: rejected.length,
            },
            activeBranches: branches.length > 0 ? branches : ['reject'],
          };
        }

        const left =
          field && incomingData && typeof incomingData === 'object'
            ? (incomingData as Record<string, unknown>)[field]
            : incomingData;
        const ok = evaluateCondition(left, operator, targetVal);
        return {
          output: {
            ...(incomingData && typeof incomingData === 'object' ? (incomingData as Record<string, unknown>) : { value: incomingData }),
            _filterMatched: ok,
          },
          activeBranches: [ok ? 'pass' : 'reject'],
        };
      }

      case 'loop_node': {
        const rawArr = resolved.arrayExpression;
        let items: unknown[] = [];
        if (Array.isArray(rawArr)) {
          items = rawArr;
        } else if (typeof rawArr === 'string' && rawArr.trim()) {
          try {
            const parsed = JSON.parse(rawArr);
            items = Array.isArray(parsed) ? parsed : [parsed];
          } catch {
            items = rawArr.split(',').map((s) => s.trim()).filter(Boolean);
          }
        }
        const maxIter = Math.min(Math.max(Number(resolved.maxIterations) || 20, 1), 100);
        const bounded = items.slice(0, maxIter);
        return {
          output: {
            items: bounded,
            count: bounded.length,
            truncated: items.length > bounded.length,
          },
        };
      }

      case 'wait_node': {
        const durationMs = Math.min(Math.max(Number(resolved.durationMs) || 1000, 0), 300000);
        await this.sleepAbortable(durationMs, ctx.signal);
        return {
          output: {
            ...(incomingData && typeof incomingData === 'object' ? (incomingData as Record<string, unknown>) : { input: incomingData }),
            _waitedMs: durationMs,
          },
        };
      }

      case 'set_variable': {
        const varName = String(resolved.variableName || '').trim();
        if (!varName) throw new Error('Set Variable requires a variableName.');
        ctx.record.variables[varName] = resolved.variableValue;

        let extra: Record<string, unknown> = {};
        if (typeof resolved.extraFieldsJson === 'string' && resolved.extraFieldsJson.trim()) {
          try {
            const parsed = JSON.parse(resolved.extraFieldsJson);
            if (parsed && typeof parsed === 'object') extra = parsed as Record<string, unknown>;
          } catch {
            throw new Error('Set Variable extraFieldsJson must be valid JSON.');
          }
        } else if (resolved.extraFieldsJson && typeof resolved.extraFieldsJson === 'object') {
          extra = resolved.extraFieldsJson as Record<string, unknown>;
        }

        for (const [k, v] of Object.entries(extra)) {
          ctx.record.variables[k] = v;
        }

        return {
          output: {
            ...(incomingData && typeof incomingData === 'object' ? (incomingData as Record<string, unknown>) : {}),
            [varName]: resolved.variableValue,
            ...extra,
            _variables: { ...ctx.record.variables },
          },
        };
      }

      case 'code_execution': {
        const code = String(node.config.code || '').trim();
        if (!code) throw new Error('Code Execution node requires JavaScript code.');
        const output = runSandboxedCode(code, incomingData, ctx.record.variables, Math.min(timeoutMs, 5000));
        return { output };
      }

      // ===================== INTEGRATIONS =====================
      case 'http_request': {
        const secrets = await this.loadCredentialSecrets(node);
        const output = await executeHttpRequestNode({
          method: String(resolved.method || 'GET'),
          url: String(resolved.url || ''),
          headersJson: resolved.headersJson,
          bodyJson: resolved.bodyJson,
          credentialSecrets: secrets,
          timeoutMs,
          signal: ctx.signal,
        });
        return { output };
      }

      case 'web_search': {
        const query = String(resolved.query || '').trim();
        if (!query) throw new Error('Web Search node requires a query.');
        const maxResults = Math.min(Math.max(Number(resolved.maxResults) || 5, 1), 10);
        const res = await runGeminiSearchGrounded({
          model: 'gemini-4-hydrogen',
          query,
          timeoutMs,
          signal: ctx.signal,
        });
        return {
          output: {
            query,
            summary: res.summary,
            results: res.sources.slice(0, maxResults),
            totalSources: res.sources.length,
          },
        };
      }

      case 'telegram': {
        const secrets = await this.loadCredentialSecrets(node);
        const output = await executeTelegramNode({
          operation: String(resolved.operation || 'sendMessage'),
          chatId: String(resolved.chatId || ''),
          text: String(resolved.text || ''),
          photoUrl: String(resolved.photoUrl || ''),
          secrets,
          signal: ctx.signal,
        });
        return { output };
      }

      case 'gmail': {
        const secrets = await this.loadCredentialSecrets(node);
        const output = await executeGmailNode({
          operation: String(resolved.operation || 'listMessages'),
          to: String(resolved.to || ''),
          subject: String(resolved.subject || ''),
          body: String(resolved.body || ''),
          query: String(resolved.query || 'in:inbox'),
          secrets,
          signal: ctx.signal,
        });
        return { output };
      }

      case 'google_sheets': {
        const secrets = await this.loadCredentialSecrets(node);
        const output = await executeGoogleSheetsNode({
          operation: String(resolved.operation || 'readRange'),
          spreadsheetId: String(resolved.spreadsheetId || ''),
          range: String(resolved.range || 'Sheet1!A1:E10'),
          valuesJson: resolved.valuesJson,
          secrets,
          signal: ctx.signal,
        });
        return { output };
      }

      case 'instagram': {
        const secrets = await this.loadCredentialSecrets(node);
        const output = await executeInstagramNode({
          operation: String(resolved.operation || 'generate_reel_package'),
          topic: String(resolved.topic || ''),
          mediaType: String(resolved.mediaType || 'REELS'),
          mediaUrl: String(resolved.mediaUrl || ''),
          caption: String(resolved.caption || ''),
          creationId: String(resolved.creationId || ''),
          secrets,
          signal: ctx.signal,
        });
        return { output };
      }

      case 'youtube': {
        const secrets = await this.loadCredentialSecrets(node);
        const output = await executeYouTubeNode({
          operation: String(resolved.operation || 'generate_video_package'),
          topic: String(resolved.topic || ''),
          title: String(resolved.title || ''),
          description: String(resolved.description || ''),
          privacyStatus: String(resolved.privacyStatus || 'private'),
          publishAt: String(resolved.publishAt || ''),
          videoId: String(resolved.videoId || ''),
          secrets,
          signal: ctx.signal,
        });
        return { output };
      }

      // ===================== OUTPUT & STORAGE =====================
      case 'save_data': {
        const collection = String(resolved.collection || 'general').trim() || 'general';
        const recordKey = String(resolved.recordKey || `record_${Date.now()}`).trim();
        const payload =
          resolved.dataExpression !== undefined && String(resolved.dataExpression).trim() !== ''
            ? resolved.dataExpression
            : incomingData;
        const saved = await this.store.saveDataItem({
          collection,
          key: recordKey,
          data: payload,
          workflowId: ctx.record.workflowId,
          executionId: ctx.record.id,
        });
        return {
          output: {
            saved: true,
            recordId: saved.id,
            collection: saved.collection,
            key: saved.key,
            createdAt: saved.createdAt,
            data: payload,
          },
        };
      }

      case 'send_notification': {
        const title = String(resolved.title || 'Workflow Notification');
        const message = String(resolved.message || '');
        const severity = (['info', 'success', 'warn'].includes(String(resolved.severity))
          ? String(resolved.severity)
          : 'info') as 'info' | 'success' | 'warn';
        this.appendLog(ctx.record, severity, `[Notification] ${title} — ${message}`, node);
        return {
          output: {
            notified: true,
            title,
            message,
            severity,
            sentAt: new Date().toISOString(),
          },
        };
      }

      case 'end_workflow': {
        return {
          output: {
            completed: true,
            label: String(resolved.summaryLabel || 'Completed'),
            finishedAt: new Date().toISOString(),
            finalInput: incomingData,
          },
          activeBranches: [],
        };
      }

      default:
        throw new Error(`No executor registered for node type "${String(node.type)}".`);
    }
  }
}

export const engine = new WorkflowEngine();
