import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { WorkflowDefinition } from '../src/shared/types';
import { WorkflowEngine } from './engine';
import { PersistentStore } from './storage';

async function createTempEnv() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'jarvis-test-'));
  const store = new PersistentStore(dir);
  await store.init();
  const engine = new WorkflowEngine(store);
  return { dir, store, engine };
}

test('workflow saves, persists across fresh store reload, executes IF/ELSE + two parallel branches + Merge + Save Data', async () => {
  const { dir, store, engine } = await createTempEnv();
  try {
    const wf: WorkflowDefinition = {
      id: 'wf_test_branching',
      name: 'Branching & Parallel Execution Test',
      description: 'Verifies IF/ELSE decision, two independent branches, Merge, and persistence.',
      enabled: false,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      settings: { timeoutMs: 30000, maxSteps: 50, saveExecutionData: true },
      nodes: [
        {
          id: 'n_trig',
          type: 'manual_trigger',
          name: 'Trigger',
          position: { x: 0, y: 0 },
          config: {
            payload: JSON.stringify({ topic: 'Blade Runner 2049', score: 95 }),
          },
        },
        {
          id: 'n_if',
          type: 'if_else',
          name: 'Score Gate',
          position: { x: 200, y: 0 },
          config: {
            leftValue: '{{ $json.score }}',
            operator: 'gte',
            rightValue: '80',
          },
        },
        {
          id: 'n_branch_a',
          type: 'set_variable',
          name: 'Branch A Var',
          position: { x: 400, y: -80 },
          config: {
            variableName: 'branchA',
            variableValue: 'Hook for {{ $json.topic }}',
            extraFieldsJson: '{"branchAStatus":"ok"}',
          },
        },
        {
          id: 'n_branch_b',
          type: 'code_execution',
          name: 'Branch B Transform',
          position: { x: 400, y: 80 },
          config: {
            code: 'return { slug: input.topic.toLowerCase().replace(/\\s+/g, "-"), branchBStatus: "ok" };',
          },
        },
        {
          id: 'n_false',
          type: 'end_workflow',
          name: 'Rejected Branch',
          position: { x: 400, y: 200 },
          config: { summaryLabel: 'Rejected' },
        },
        {
          id: 'n_merge',
          type: 'merge_node',
          name: 'Merge Branches',
          position: { x: 600, y: 0 },
          config: { mode: 'combine_object' },
        },
        {
          id: 'n_save',
          type: 'save_data',
          name: 'Persist Output',
          position: { x: 800, y: 0 },
          config: {
            collection: 'test_runs',
            recordKey: '{{ $json.slug }}',
            dataExpression: '',
          },
        },
      ],
      edges: [
        { id: 'e1', source: 'n_trig', sourceHandle: 'main', target: 'n_if', targetHandle: 'main' },
        { id: 'e2', source: 'n_if', sourceHandle: 'true', target: 'n_branch_a', targetHandle: 'main' },
        { id: 'e3', source: 'n_if', sourceHandle: 'true', target: 'n_branch_b', targetHandle: 'main' },
        { id: 'e4', source: 'n_if', sourceHandle: 'false', target: 'n_false', targetHandle: 'main' },
        { id: 'e5', source: 'n_branch_a', sourceHandle: 'main', target: 'n_merge', targetHandle: 'main' },
        { id: 'e6', source: 'n_branch_b', sourceHandle: 'main', target: 'n_merge', targetHandle: 'main' },
        { id: 'e7', source: 'n_merge', sourceHandle: 'main', target: 'n_save', targetHandle: 'main' },
      ],
    };

    await store.saveWorkflow(wf);

    // Simulate server restart by instantiating a brand new PersistentStore on same directory
    const reloadedStore = new PersistentStore(dir);
    const reloadedWf = await reloadedStore.getWorkflow('wf_test_branching');
    assert.ok(reloadedWf, 'Workflow must persist after reload');
    assert.equal(reloadedWf!.nodes.length, 7);

    const exec = await engine.startExecution(reloadedWf!, { waitForCompletion: true });
    assert.equal(exec.status, 'completed');
    assert.equal(exec.nodeResults['n_branch_a']?.status, 'success');
    assert.equal(exec.nodeResults['n_branch_b']?.status, 'success');
    assert.equal(exec.nodeResults['n_false'], undefined, 'False branch must not run when condition is true');
    assert.equal(exec.nodeResults['n_merge']?.status, 'success');
    assert.equal(exec.nodeResults['n_save']?.status, 'success');

    const mergeOutput = exec.nodeResults['n_merge']?.output as Record<string, unknown>;
    assert.equal(mergeOutput.branchAStatus, 'ok');
    assert.equal(mergeOutput.branchBStatus, 'ok');
    assert.equal(mergeOutput.slug, 'blade-runner-2049');

    const savedRecords = await store.listSavedData('test_runs');
    assert.equal(savedRecords.length, 1);
    assert.equal(savedRecords[0].key, 'blade-runner-2049');

    // Verify execution history persistence
    const history = await reloadedStore.listExecutions('wf_test_branching');
    assert.equal(history.length, 1);
    assert.equal(history[0].status, 'completed');
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('execution supports live Stop cancellation and Retry', async () => {
  const { dir, store, engine } = await createTempEnv();
  try {
    const wf: WorkflowDefinition = {
      id: 'wf_test_stop_retry',
      name: 'Stop and Retry Test',
      description: 'Tests Wait cancellation and retry.',
      enabled: false,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      settings: { timeoutMs: 30000, maxSteps: 20, saveExecutionData: true },
      nodes: [
        {
          id: 't1',
          type: 'manual_trigger',
          name: 'Start',
          position: { x: 0, y: 0 },
          config: { payload: '{"step": 1}' },
        },
        {
          id: 'w1',
          type: 'wait_node',
          name: 'Long Wait',
          position: { x: 200, y: 0 },
          config: { durationMs: 5000 },
        },
      ],
      edges: [{ id: 'e1', source: 't1', sourceHandle: 'main', target: 'w1', targetHandle: 'main' }],
    };

    await store.saveWorkflow(wf);
    const running = await engine.startExecution(wf, { waitForCompletion: false });
    await new Promise((r) => setTimeout(r, 120));

    const stopped = await engine.stopExecution(running.id);
    assert.ok(stopped);
    assert.equal(stopped!.status, 'cancelled');

    // Update wait duration to quick and retry
    wf.nodes[1].config.durationMs = 50;
    await store.saveWorkflow(wf);

    const retried = await engine.retryExecution(running.id);
    assert.equal(retried.retriedFromExecutionId, running.id);
    await new Promise((r) => setTimeout(r, 250));
    const finished = await store.getExecution(retried.id);
    assert.equal(finished?.status, 'completed');
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('human approval gate pauses execution and resumes cleanly when approved', async () => {
  const { dir, store, engine } = await createTempEnv();
  try {
    const wf: WorkflowDefinition = {
      id: 'wf_test_approval',
      name: 'Approval Gate Test',
      description: 'Tests human-in-the-loop pause and approve.',
      enabled: false,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      settings: { timeoutMs: 30000, maxSteps: 20, saveExecutionData: true },
      nodes: [
        {
          id: 't1',
          type: 'manual_trigger',
          name: 'Start',
          position: { x: 0, y: 0 },
          config: { payload: '{"topic":"Approval Test"}' },
        },
        {
          id: 's1',
          type: 'save_data',
          name: 'Sensitive Save',
          position: { x: 200, y: 0 },
          requireApproval: true,
          config: { collection: 'approved_items', recordKey: '{{ $json.topic }}' },
        },
      ],
      edges: [{ id: 'e1', source: 't1', sourceHandle: 'main', target: 's1', targetHandle: 'main' }],
    };

    await store.saveWorkflow(wf);
    const run = await engine.startExecution(wf, { waitForCompletion: false });
    await new Promise((r) => setTimeout(r, 120));

    const live = engine.getActiveExecution(run.id);
    assert.equal(live?.status, 'waiting_approval');
    assert.equal(live?.pendingApproval?.nodeId, 's1');

    await engine.resolveApproval(run.id, true, 'Approved in test');
    await new Promise((r) => setTimeout(r, 200));

    const done = await store.getExecution(run.id);
    assert.equal(done?.status, 'completed');
    const saved = await store.listSavedData('approved_items');
    assert.equal(saved.length, 1);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('loop and filter nodes process arrays accurately without fabricated data', async () => {
  const { dir, store, engine } = await createTempEnv();
  try {
    const wf: WorkflowDefinition = {
      id: 'wf_test_loop_filter',
      name: 'Loop & Filter Test',
      description: 'Tests Filter and Loop nodes.',
      enabled: false,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      settings: { timeoutMs: 30000, maxSteps: 50, saveExecutionData: true },
      nodes: [
        {
          id: 't1',
          type: 'manual_trigger',
          name: 'Seed Items',
          position: { x: 0, y: 0 },
          config: {
            payload: JSON.stringify({
              items: [
                { title: 'Reel 1', status: 'ready' },
                { title: 'Reel 2', status: 'draft' },
                { title: 'Reel 3', status: 'ready' },
              ],
            }),
          },
        },
        {
          id: 'f1',
          type: 'filter_node',
          name: 'Ready Filter',
          position: { x: 200, y: 0 },
          config: { arrayPath: 'items', field: 'status', operator: 'equals', value: 'ready' },
        },
        {
          id: 'l1',
          type: 'loop_node',
          name: 'Iterate Ready',
          position: { x: 400, y: 0 },
          config: { arrayExpression: '{{ $json.matched }}', maxIterations: 10 },
        },
        {
          id: 'sv1',
          type: 'save_data',
          name: 'Save Each',
          position: { x: 600, y: 0 },
          config: { collection: 'loop_saved', recordKey: '{{ $json.title }}' },
        },
      ],
      edges: [
        { id: 'e1', source: 't1', sourceHandle: 'main', target: 'f1', targetHandle: 'main' },
        { id: 'e2', source: 'f1', sourceHandle: 'pass', target: 'l1', targetHandle: 'main' },
        { id: 'e3', source: 'l1', sourceHandle: 'item', target: 'sv1', targetHandle: 'main' },
      ],
    };

    const exec = await engine.startExecution(wf, { waitForCompletion: true });
    assert.equal(exec.status, 'completed');
    const saved = await store.listSavedData('loop_saved');
    assert.equal(saved.length, 2);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('unconfigured external integration fails honestly instead of faking success', async () => {
  const { dir, engine } = await createTempEnv();
  try {
    const wf: WorkflowDefinition = {
      id: 'wf_test_unconfigured',
      name: 'Unconfigured Telegram Test',
      description: 'Must report configuration error.',
      enabled: false,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      settings: { timeoutMs: 30000, maxSteps: 20, saveExecutionData: true },
      nodes: [
        {
          id: 't1',
          type: 'manual_trigger',
          name: 'Start',
          position: { x: 0, y: 0 },
          config: { payload: '{"caption":"Hello"}' },
        },
        {
          id: 'tg1',
          type: 'telegram',
          name: 'Telegram Unconfigured',
          position: { x: 200, y: 0 },
          config: { operation: 'sendMessage', chatId: '12345', text: '{{ $json.caption }}' },
        },
      ],
      edges: [{ id: 'e1', source: 't1', sourceHandle: 'main', target: 'tg1', targetHandle: 'main' }],
    };

    const exec = await engine.startExecution(wf, { waitForCompletion: true });
    assert.equal(exec.status, 'failed');
    assert.match(exec.error || '', /Telegram credential is not configured/i);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
