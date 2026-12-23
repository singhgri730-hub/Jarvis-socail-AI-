import { NextFunction, Request, Response, Router } from 'express';
import { NODE_CATALOG } from '../src/shared/nodeCatalog';
import { CredentialProvider, WorkflowDefinition, WorkflowNode } from '../src/shared/types';
import { engine } from './engine';
import { testProviderCredential } from './integrations';
import { timingSafeMatch } from './security';
import { store } from './storage';

const VALID_PROVIDERS = new Set<CredentialProvider>([
  'telegram',
  'gmail',
  'google_sheets',
  'instagram',
  'youtube',
  'http_bearer',
  'openai_compatible',
  'webhook_auth',
]);

function apiAuthGuard(req: Request, res: Response, next: NextFunction): void {
  const configuredToken = process.env.JARVIS_API_TOKEN?.trim();
  if (!configuredToken) {
    next();
    return;
  }
  // Webhooks handle their own X-Webhook-Secret authentication
  if (req.path.startsWith('/webhooks/')) {
    next();
    return;
  }
  const authHeader = req.headers.authorization || '';
  const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  if (!bearer || !timingSafeMatch(configuredToken, bearer)) {
    res.status(401).json({ error: 'Unauthorized: invalid or missing API bearer token.' });
    return;
  }
  next();
}

export function createApiRouter(): Router {
  const router = Router();
  router.use(apiAuthGuard);

  // Health & runtime capabilities (never exposes secrets)
  router.get('/health', async (_req, res) => {
    const workflows = await store.listWorkflows();
    const executions = await store.listExecutions();
    const geminiConfigured = Boolean(
      process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY !== 'MY_GEMINI_API_KEY'
    );
    res.json({
      ok: true,
      service: 'Jarvis Social AI V5.0',
      geminiConfigured,
      workflowCount: workflows.length,
      executionCount: executions.length,
      nodeTypesCount: NODE_CATALOG.length,
      timestamp: new Date().toISOString(),
    });
  });

  router.get('/nodes/catalog', (_req, res) => {
    res.json({ nodes: NODE_CATALOG });
  });

  // ===================== WORKFLOWS =====================

  router.get('/workflows', async (_req, res) => {
    try {
      const workflows = await store.listWorkflows();
      res.json({ workflows });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to list workflows' });
    }
  });

  router.get('/workflows/:id', async (req, res) => {
    try {
      const wf = await store.getWorkflow(req.params.id);
      if (!wf) {
        res.status(404).json({ error: 'Workflow not found' });
        return;
      }
      res.json({ workflow: wf });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load workflow' });
    }
  });

  router.post('/workflows', async (req, res) => {
    try {
      const body = req.body as Partial<WorkflowDefinition>;
      if (!body || typeof body.name !== 'string' || !body.name.trim()) {
        res.status(400).json({ error: 'Workflow name is required.' });
        return;
      }
      if (!Array.isArray(body.nodes) || !Array.isArray(body.edges)) {
        res.status(400).json({ error: 'Workflow must include nodes and edges arrays.' });
        return;
      }
      const saved = await store.saveWorkflow({
        id: body.id || '',
        name: body.name.trim(),
        description: String(body.description || ''),
        enabled: Boolean(body.enabled),
        nodes: body.nodes,
        edges: body.edges,
        settings: body.settings ?? {
          timeoutMs: 120000,
          maxSteps: 100,
          saveExecutionData: true,
        },
        createdAt: body.createdAt || new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      });
      res.status(201).json({ workflow: saved });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to save workflow' });
    }
  });

  router.put('/workflows/:id', async (req, res) => {
    try {
      const body = req.body as Partial<WorkflowDefinition>;
      if (!body || typeof body.name !== 'string' || !body.name.trim()) {
        res.status(400).json({ error: 'Workflow name is required.' });
        return;
      }
      const saved = await store.saveWorkflow({
        id: req.params.id,
        name: body.name.trim(),
        description: String(body.description || ''),
        enabled: Boolean(body.enabled),
        nodes: Array.isArray(body.nodes) ? body.nodes : [],
        edges: Array.isArray(body.edges) ? body.edges : [],
        settings: body.settings ?? {
          timeoutMs: 120000,
          maxSteps: 100,
          saveExecutionData: true,
        },
        createdAt: body.createdAt || new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      });
      res.json({ workflow: saved });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to update workflow' });
    }
  });

  router.delete('/workflows/:id', async (req, res) => {
    try {
      const deleted = await store.deleteWorkflow(req.params.id);
      if (!deleted) {
        res.status(404).json({ error: 'Workflow not found' });
        return;
      }
      res.json({ deleted: true, id: req.params.id });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to delete workflow' });
    }
  });

  // ===================== EXECUTIONS & LIVE SSE =====================

  router.get('/executions/stream', (req, res) => {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    const onEvent = (payload: unknown) => {
      res.write(`data: ${JSON.stringify(payload)}\n\n`);
    };

    engine.on('execution_event', onEvent);
    const keepalive = setInterval(() => {
      res.write(': keepalive\n\n');
    }, 20000);

    req.on('close', () => {
      clearInterval(keepalive);
      engine.off('execution_event', onEvent);
      res.end();
    });
  });

  router.get('/executions', async (req, res) => {
    try {
      const workflowId = typeof req.query.workflowId === 'string' ? req.query.workflowId : undefined;
      const executions = await store.listExecutions(workflowId);
      res.json({ executions });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to list executions' });
    }
  });

  router.get('/executions/:id', async (req, res) => {
    try {
      const live = engine.getActiveExecution(req.params.id);
      const record = live ?? (await store.getExecution(req.params.id));
      if (!record) {
        res.status(404).json({ error: 'Execution not found' });
        return;
      }
      res.json({ execution: record });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load execution' });
    }
  });

  router.post('/workflows/:id/execute', async (req, res) => {
    try {
      let workflow = await store.getWorkflow(req.params.id);
      // Allow executing latest unsaved draft if provided in body while still keeping workflow ID
      if (req.body?.workflow && Array.isArray(req.body.workflow.nodes)) {
        workflow = {
          ...(workflow ?? {}),
          ...req.body.workflow,
          id: req.params.id,
        } as WorkflowDefinition;
      }
      if (!workflow) {
        res.status(404).json({ error: 'Workflow not found' });
        return;
      }

      const waitForCompletion = Boolean(req.body?.sync);
      const execution = await engine.startExecution(workflow, {
        triggerNodeId: typeof req.body?.triggerNodeId === 'string' ? req.body.triggerNodeId : undefined,
        triggerPayload: req.body?.payload,
        triggerType: 'manual',
        waitForCompletion,
      });

      res.status(202).json({ execution });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Execution failed to start' });
    }
  });

  router.post('/executions/:id/stop', async (req, res) => {
    try {
      const updated = await engine.stopExecution(req.params.id);
      if (!updated) {
        res.status(404).json({ error: 'Execution is not currently running' });
        return;
      }
      res.json({ execution: updated });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to stop execution' });
    }
  });

  router.post('/executions/:id/retry', async (req, res) => {
    try {
      const execution = await engine.retryExecution(req.params.id);
      res.status(202).json({ execution });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to retry execution' });
    }
  });

  router.post('/executions/:id/approve', async (req, res) => {
    try {
      const approved = Boolean(req.body?.approved);
      const note = typeof req.body?.note === 'string' ? req.body.note : undefined;
      const updated = await engine.resolveApproval(req.params.id, approved, note);
      if (!updated) {
        res.status(404).json({ error: 'No pending human approval found for this execution' });
        return;
      }
      res.json({ execution: updated });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to process approval' });
    }
  });

  // Single-node live test executor
  router.post('/nodes/test', async (req, res) => {
    try {
      const node = req.body?.node as WorkflowNode | undefined;
      if (!node || !node.type) {
        res.status(400).json({ error: 'Valid node definition is required.' });
        return;
      }
      const result = await engine.executeSingleNodeTest(node, req.body?.sampleInput ?? {});
      res.json({ ok: true, ...result });
    } catch (err) {
      res.status(400).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Node test execution failed',
      });
    }
  });

  // ===================== WEBHOOK TRIGGER ENDPOINT =====================

  router.all('/webhooks/:workflowId/:nodeId', async (req, res) => {
    try {
      const workflow = await store.getWorkflow(req.params.workflowId);
      if (!workflow) {
        res.status(404).json({ error: 'Webhook workflow not found' });
        return;
      }
      const triggerNode = workflow.nodes.find(
        (n) => n.id === req.params.nodeId && n.type === 'webhook_trigger'
      );
      if (!triggerNode) {
        res.status(404).json({ error: 'Webhook trigger node not found' });
        return;
      }

      const expectedMethod = String(triggerNode.config.httpMethod || 'POST').toUpperCase();
      if (expectedMethod !== 'ANY' && req.method.toUpperCase() !== expectedMethod) {
        res.status(405).json({ error: `Method ${req.method} not allowed; expected ${expectedMethod}` });
        return;
      }

      const requireSecret = Boolean(triggerNode.config.requireSecret) || Boolean(triggerNode.credentialId);
      if (requireSecret) {
        let expectedSecret = workflow.settings?.webhookSecret || '';
        if (triggerNode.credentialId) {
          const cred = await store.getCredentialSecrets(triggerNode.credentialId);
          if (cred?.secrets?.secret) expectedSecret = cred.secrets.secret;
        }
        const provided = String(
          req.headers['x-webhook-secret'] ||
            (req.headers.authorization?.startsWith('Bearer ')
              ? req.headers.authorization.slice(7)
              : '')
        ).trim();
        if (!expectedSecret || !provided || !timingSafeMatch(expectedSecret, provided)) {
          res.status(401).json({ error: 'Invalid or missing X-Webhook-Secret header.' });
          return;
        }
      }

      const payload = {
        method: req.method,
        query: req.query,
        body: req.body,
        ...(req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {}),
      };

      const execution = await engine.startExecution(workflow, {
        triggerNodeId: triggerNode.id,
        triggerPayload: payload,
        triggerType: 'webhook',
      });

      res.status(202).json({
        accepted: true,
        executionId: execution.id,
        workflowId: workflow.id,
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Webhook execution error' });
    }
  });

  // ===================== CREDENTIALS VAULT =====================

  router.get('/credentials', async (_req, res) => {
    try {
      const credentials = await store.listCredentials();
      res.json({ credentials });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load credentials' });
    }
  });

  router.post('/credentials', async (req, res) => {
    try {
      const { id, name, provider, fields } = req.body as {
        id?: string;
        name?: string;
        provider?: CredentialProvider;
        fields?: Record<string, string>;
      };
      if (!name || !name.trim()) {
        res.status(400).json({ error: 'Credential name is required.' });
        return;
      }
      if (!provider || !VALID_PROVIDERS.has(provider)) {
        res.status(400).json({ error: 'Invalid credential provider.' });
        return;
      }
      if (!fields || typeof fields !== 'object') {
        res.status(400).json({ error: 'Credential fields are required.' });
        return;
      }
      const cleanFields: Record<string, string> = {};
      for (const [k, v] of Object.entries(fields)) {
        cleanFields[k] = String(v ?? '');
      }
      const saved = await store.saveCredential({
        id,
        name: name.trim(),
        provider,
        fields: cleanFields,
      });
      res.status(201).json({ credential: saved });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to save credential' });
    }
  });

  router.post('/credentials/:id/test', async (req, res) => {
    try {
      const loaded = await store.getCredentialSecrets(req.params.id);
      if (!loaded) {
        res.status(404).json({ error: 'Credential not found' });
        return;
      }
      const result = await testProviderCredential(loaded.summary.provider, loaded.secrets);
      const updated = await store.updateCredentialTestStatus(
        req.params.id,
        result.ok,
        result.message
      );
      res.json({
        ok: result.ok,
        message: result.message,
        details: result.details,
        credential: updated,
      });
    } catch (err) {
      res.status(500).json({ ok: false, error: err instanceof Error ? err.message : 'Connection test failed' });
    }
  });

  router.delete('/credentials/:id', async (req, res) => {
    try {
      const deleted = await store.deleteCredential(req.params.id);
      if (!deleted) {
        res.status(404).json({ error: 'Credential not found' });
        return;
      }
      res.json({ deleted: true, id: req.params.id });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to delete credential' });
    }
  });

  // ===================== SAVED DATA EXPLORER =====================

  router.get('/saved-data', async (req, res) => {
    try {
      const collection = typeof req.query.collection === 'string' ? req.query.collection : undefined;
      const items = await store.listSavedData(collection);
      res.json({ items });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to list saved data' });
    }
  });

  router.delete('/saved-data/:id', async (req, res) => {
    try {
      const deleted = await store.deleteSavedDataItem(req.params.id);
      if (!deleted) {
        res.status(404).json({ error: 'Saved record not found' });
        return;
      }
      res.json({ deleted: true, id: req.params.id });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to delete saved record' });
    }
  });

  return router;
}
