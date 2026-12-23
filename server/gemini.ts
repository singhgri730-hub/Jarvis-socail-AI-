import {
  Content,
  FunctionDeclaration,
  GoogleGenAI,
  Part,
  ThinkingLevel,
  Type,
} from '@google/genai';
import { AgentStepTrace } from '../src/shared/types';
import { assertSafeExternalUrl } from './security';

const ALLOWED_GEMINI_MODELS = new Set([
  'gemini-4-hydrogen',
  'gemini-3.1-flash-lite',
]);

export function resolveGeminiModel(requested?: string): string {
  if (requested && ALLOWED_GEMINI_MODELS.has(requested)) {
    return requested;
  }
  return 'gemini-4-hydrogen';
}

export function getGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    throw new Error(
      'GEMINI_API_KEY is not configured on the server. Set GEMINI_API_KEY in environment secrets to run Gemini AI nodes.'
    );
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

async function withRetryAndTimeout<T>(
  fn: () => Promise<T>,
  options: { retries?: number; timeoutMs?: number; signal?: AbortSignal } = {}
): Promise<T> {
  const retries = options.retries ?? 2;
  const timeoutMs = options.timeoutMs ?? 45000;
  let lastError: unknown;

  for (let attempt = 0; attempt <= retries; attempt++) {
    if (options.signal?.aborted) {
      throw new Error('Execution cancelled');
    }
    try {
      const result = await Promise.race<T>([
        fn(),
        new Promise<never>((_, reject) => {
          const timer = setTimeout(
            () => reject(new Error(`AI request timed out after ${timeoutMs}ms`)),
            timeoutMs
          );
          options.signal?.addEventListener(
            'abort',
            () => {
              clearTimeout(timer);
              reject(new Error('Execution cancelled'));
            },
            { once: true }
          );
        }),
      ]);
      return result;
    } catch (err) {
      lastError = err;
      const msg = err instanceof Error ? err.message : String(err);
      if (
        msg.includes('cancelled') ||
        msg.includes('not configured') ||
        msg.includes('API_KEY_INVALID') ||
        msg.includes('PERMISSION_DENIED') ||
        attempt === retries
      ) {
        throw err;
      }
      await new Promise((r) => setTimeout(r, 600 * Math.pow(2, attempt)));
    }
  }

  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

export function extractJsonObject(raw: string): Record<string, unknown> {
  const trimmed = (raw || '').trim();
  if (!trimmed) return {};
  try {
    const parsed = JSON.parse(trimmed);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : { result: parsed };
  } catch {
    const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed);
    if (fenced) {
      try {
        const parsed = JSON.parse(fenced[1].trim());
        return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : { result: parsed };
      } catch {
        // fall through
      }
    }
    const firstBrace = trimmed.indexOf('{');
    const lastBrace = trimmed.lastIndexOf('}');
    if (firstBrace >= 0 && lastBrace > firstBrace) {
      try {
        const parsed = JSON.parse(trimmed.slice(firstBrace, lastBrace + 1));
        return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : { result: parsed };
      } catch {
        // fall through
      }
    }
    return { text: trimmed };
  }
}

export async function runExternalOpenAICompatible(params: {
  baseUrl: string;
  apiKey: string;
  modelName: string;
  systemInstruction?: string;
  prompt: string;
  jsonMode?: boolean;
  timeoutMs?: number;
  signal?: AbortSignal;
}): Promise<{ text: string; model: string; usage?: unknown }> {
  const safeUrl = await assertSafeExternalUrl(params.baseUrl);
  const endpoint = safeUrl.toString().replace(/\/$/, '') + '/chat/completions';

  const res = await withRetryAndTimeout(
    async () => {
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${params.apiKey}`,
        },
        body: JSON.stringify({
          model: params.modelName || 'gpt-4o-mini',
          messages: [
            ...(params.systemInstruction ? [{ role: 'system', content: params.systemInstruction }] : []),
            { role: 'user', content: params.prompt },
          ],
          ...(params.jsonMode ? { response_format: { type: 'json_object' } } : {}),
        }),
        signal: params.signal,
      });
      if (!response.ok) {
        const body = await response.text();
        throw new Error(`External AI provider error (${response.status}): ${body.slice(0, 300)}`);
      }
      return response.json() as Promise<{
        choices?: Array<{ message?: { content?: string } }>;
        model?: string;
        usage?: unknown;
      }>;
    },
    { timeoutMs: params.timeoutMs, signal: params.signal }
  );

  const text = res.choices?.[0]?.message?.content ?? '';
  return { text, model: res.model ?? params.modelName, usage: res.usage };
}

export async function runGeminiGenerate(params: {
  model?: string;
  prompt: string;
  systemInstruction?: string;
  jsonMode?: boolean;
  timeoutMs?: number;
  signal?: AbortSignal;
}): Promise<{
  text: string;
  json?: Record<string, unknown>;
  model: string;
  usage?: unknown;
}> {
  const ai = getGeminiClient();
  const model = resolveGeminiModel(params.model);

  const response = await withRetryAndTimeout(
    () =>
      ai.models.generateContent({
        model,
        contents: params.prompt,
        config: {
          thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
          ...(params.systemInstruction ? { systemInstruction: params.systemInstruction } : {}),
          ...(params.jsonMode ? { responseMimeType: 'application/json' } : {}),
        },
      }),
    { timeoutMs: params.timeoutMs, signal: params.signal }
  );

  const text = response.text ?? '';
  return {
    text,
    json: params.jsonMode ? extractJsonObject(text) : undefined,
    model,
    usage: response.usageMetadata,
  };
}

export async function runGeminiSearchGrounded(params: {
  model?: string;
  query: string;
  systemInstruction?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
}): Promise<{
  summary: string;
  sources: Array<{ title: string; url: string }>;
  model: string;
  usage?: unknown;
}> {
  const ai = getGeminiClient();
  const model = resolveGeminiModel(params.model);

  const response = await withRetryAndTimeout(
    () =>
      ai.models.generateContent({
        model,
        contents: params.query,
        config: {
          thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
          ...(params.systemInstruction ? { systemInstruction: params.systemInstruction } : {}),
          tools: [{ googleSearch: {} }],
        },
      }),
    { timeoutMs: params.timeoutMs, signal: params.signal }
  );

  const chunks = response.candidates?.[0]?.groundingMetadata?.groundingChunks ?? [];
  const sources: Array<{ title: string; url: string }> = [];
  const seen = new Set<string>();
  for (const chunk of chunks) {
    const uri = chunk.web?.uri;
    if (uri && !seen.has(uri)) {
      seen.add(uri);
      sources.push({
        title: chunk.web?.title || uri,
        url: uri,
      });
    }
  }

  return {
    summary: response.text ?? '',
    sources,
    model,
    usage: response.usageMetadata,
  };
}

// ===================== AUTONOMOUS AI AGENT LOOP =====================

export interface AgentToolExecutorContext {
  setVariable: (key: string, value: unknown) => void;
  saveData: (collection: string, key: string, data: unknown) => Promise<{ id: string }>;
  addNotification: (title: string, message: string, level?: 'info' | 'success' | 'warn') => void;
  signal?: AbortSignal;
}

const AGENT_TOOL_DECLARATIONS: Record<string, FunctionDeclaration> = {
  web_search: {
    name: 'web_search',
    description: 'Search the live web using Google Search grounding to gather real, up-to-date facts and citations.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        query: { type: Type.STRING, description: 'Search query to investigate.' },
      },
      required: ['query'],
    },
  },
  http_get: {
    name: 'http_get',
    description: 'Fetch a public HTTPS URL and return its status and JSON/text response.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        url: { type: Type.STRING, description: 'Public https:// URL to request.' },
      },
      required: ['url'],
    },
  },
  set_variable: {
    name: 'set_variable',
    description: 'Store a key-value pair in the current workflow run variables ($vars) for downstream nodes.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        key: { type: Type.STRING, description: 'Variable name.' },
        value: { type: Type.STRING, description: 'Variable value.' },
      },
      required: ['key', 'value'],
    },
  },
  save_data: {
    name: 'save_data',
    description: 'Persist a structured record to local Jarvis persistent storage.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        collection: { type: Type.STRING, description: 'Collection name, e.g. agent_outputs.' },
        key: { type: Type.STRING, description: 'Record title or identifier.' },
        summary: { type: Type.STRING, description: 'Summary content to persist.' },
      },
      required: ['collection', 'key', 'summary'],
    },
  },
  create_social_plan: {
    name: 'create_social_plan',
    description: 'Assemble a validated social content plan payload with hook, caption, hashtags, and SEO keywords.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        platform: { type: Type.STRING, description: 'instagram or youtube' },
        topic: { type: Type.STRING, description: 'Topic of the content' },
        hook: { type: Type.STRING, description: 'Opening 3-second hook' },
        caption: { type: Type.STRING, description: 'Engaging caption or description' },
        hashtags: {
          type: Type.ARRAY,
          items: { type: Type.STRING },
          description: 'List of relevant hashtags',
        },
        seoKeywords: {
          type: Type.ARRAY,
          items: { type: Type.STRING },
          description: 'List of SEO keywords',
        },
      },
      required: ['platform', 'topic', 'hook', 'caption'],
    },
  },
  send_notification: {
    name: 'send_notification',
    description: 'Emit an execution notification log message for the operator.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        title: { type: Type.STRING, description: 'Short notification title' },
        message: { type: Type.STRING, description: 'Notification details' },
      },
      required: ['title', 'message'],
    },
  },
};

async function executeAgentTool(
  toolName: string,
  args: Record<string, unknown>,
  ctx: AgentToolExecutorContext,
  model: string
): Promise<Record<string, unknown>> {
  switch (toolName) {
    case 'web_search': {
      const query = String(args.query ?? '').trim();
      if (!query) throw new Error('web_search requires a non-empty query');
      const result = await runGeminiSearchGrounded({
        model,
        query: `Provide concise, verified facts about: ${query}`,
        signal: ctx.signal,
      });
      return {
        query,
        summary: result.summary.slice(0, 1800),
        sources: result.sources.slice(0, 5),
      };
    }
    case 'http_get': {
      const urlStr = String(args.url ?? '').trim();
      const safeUrl = await assertSafeExternalUrl(urlStr);
      const res = await fetch(safeUrl.toString(), {
        method: 'GET',
        headers: { Accept: 'application/json, text/plain;q=0.9' },
        signal: ctx.signal,
      });
      const text = await res.text();
      let parsed: unknown = text.slice(0, 2000);
      try {
        parsed = JSON.parse(text);
      } catch {
        // keep text slice
      }
      return { status: res.status, ok: res.ok, url: safeUrl.toString(), body: parsed };
    }
    case 'set_variable': {
      const key = String(args.key ?? '').trim();
      if (!key) throw new Error('set_variable requires key');
      ctx.setVariable(key, args.value);
      return { stored: true, key, value: args.value };
    }
    case 'save_data': {
      const collection = String(args.collection ?? 'agent_outputs');
      const key = String(args.key ?? 'record');
      const saved = await ctx.saveData(collection, key, {
        summary: args.summary ?? '',
        savedBy: 'ai_agent',
      });
      return { saved: true, recordId: saved.id, collection, key };
    }
    case 'create_social_plan': {
      const plan = {
        platform: String(args.platform ?? 'instagram'),
        topic: String(args.topic ?? ''),
        hook: String(args.hook ?? ''),
        caption: String(args.caption ?? ''),
        hashtags: Array.isArray(args.hashtags) ? args.hashtags.map(String) : [],
        seoKeywords: Array.isArray(args.seoKeywords) ? args.seoKeywords.map(String) : [],
        createdAt: new Date().toISOString(),
      };
      ctx.setVariable('latestSocialPlan', plan);
      return { status: 'plan_assembled', plan };
    }
    case 'send_notification': {
      const title = String(args.title ?? 'Agent Update');
      const message = String(args.message ?? '');
      ctx.addNotification(title, message, 'info');
      return { notified: true, title };
    }
    default:
      throw new Error(`Tool "${toolName}" is not permitted or does not exist.`);
  }
}

export async function runAutonomousAgentLoop(params: {
  model?: string;
  objective: string;
  systemPrompt?: string;
  inputContext: unknown;
  enabledTools: string[];
  maxIterations?: number;
  outputFormat?: 'json' | 'text';
  timeoutMs?: number;
  toolContext: AgentToolExecutorContext;
  onStep?: (step: AgentStepTrace) => void;
}): Promise<{
  output: Record<string, unknown>;
  trace: AgentStepTrace[];
  model: string;
  stepsExecuted: number;
  toolsUsed: string[];
}> {
  const ai = getGeminiClient();
  const model = resolveGeminiModel(params.model);
  const maxIterations = Math.min(Math.max(Number(params.maxIterations) || 5, 1), 10);

  const permittedToolNames = params.enabledTools.filter((t) => Boolean(AGENT_TOOL_DECLARATIONS[t]));
  const functionDeclarations = permittedToolNames.map((t) => AGENT_TOOL_DECLARATIONS[t]);

  const trace: AgentStepTrace[] = [];
  const toolsUsed = new Set<string>();

  const systemInstruction = [
    params.systemPrompt ||
      'You are Jarvis Social AI, an autonomous multi-step agent. Plan your steps, call permitted tools to execute real work, inspect results, and finish with accurate output.',
    params.outputFormat === 'json'
      ? 'When you have finished calling tools and are ready to return the final answer, respond with ONLY a valid JSON object (no markdown fences) summarizing your real results.'
      : 'When you have finished calling tools, provide a concise, verified final answer.',
  ].join('\n\n');

  const initialPrompt = [
    `Objective:\n${params.objective}`,
    `Input Data ($json):\n${JSON.stringify(params.inputContext ?? {}, null, 2)}`,
    permittedToolNames.length > 0
      ? `Available Tools: ${permittedToolNames.join(', ')}. Use tools to perform real lookups or actions before finalizing.`
      : 'No external tools enabled; fulfill the objective directly.',
  ].join('\n\n');

  const contents: Content[] = [
    { role: 'user', parts: [{ text: initialPrompt }] },
  ];

  let finalText = '';

  for (let step = 1; step <= maxIterations; step++) {
    if (params.toolContext.signal?.aborted) {
      throw new Error('Execution cancelled');
    }

    const isLastStep = step === maxIterations;
    const response = await withRetryAndTimeout(
      () =>
        ai.models.generateContent({
          model,
          contents,
          config: {
            thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
            systemInstruction,
            ...(functionDeclarations.length > 0 && !isLastStep
              ? { tools: [{ functionDeclarations }] }
              : {}),
            ...(isLastStep && params.outputFormat === 'json'
              ? { responseMimeType: 'application/json' }
              : {}),
          },
        }),
      { timeoutMs: params.timeoutMs, signal: params.toolContext.signal }
    );

    const modelContent = response.candidates?.[0]?.content;
    if (modelContent) {
      contents.push(modelContent);
    }

    const calls = response.functionCalls;
    if (!calls || calls.length === 0 || isLastStep) {
      finalText = response.text ?? '';
      const finalStep: AgentStepTrace = {
        step,
        thought: finalText.slice(0, 500),
        timestamp: new Date().toISOString(),
      };
      trace.push(finalStep);
      params.onStep?.(finalStep);
      break;
    }

    const responseParts: Part[] = [];

    for (const call of calls) {
      const toolName = call.name || 'unknown';
      const args = (call.args && typeof call.args === 'object' ? call.args : {}) as Record<string, unknown>;

      if (!permittedToolNames.includes(toolName)) {
        const errMsg = `Blocked unauthorized tool call: ${toolName}`;
        const errTrace: AgentStepTrace = {
          step,
          toolName,
          toolArgs: args,
          error: errMsg,
          timestamp: new Date().toISOString(),
        };
        trace.push(errTrace);
        params.onStep?.(errTrace);
        responseParts.push({
          functionResponse: {
            id: call.id,
            name: toolName,
            response: { error: errMsg },
          },
        });
        continue;
      }

      toolsUsed.add(toolName);
      try {
        const toolResult = await executeAgentTool(toolName, args, params.toolContext, model);
        const stepTrace: AgentStepTrace = {
          step,
          toolName,
          toolArgs: args,
          toolResult,
          timestamp: new Date().toISOString(),
        };
        trace.push(stepTrace);
        params.onStep?.(stepTrace);
        responseParts.push({
          functionResponse: {
            id: call.id,
            name: toolName,
            response: toolResult,
          },
        });
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err);
        const errTrace: AgentStepTrace = {
          step,
          toolName,
          toolArgs: args,
          error: errMsg,
          timestamp: new Date().toISOString(),
        };
        trace.push(errTrace);
        params.onStep?.(errTrace);
        responseParts.push({
          functionResponse: {
            id: call.id,
            name: toolName,
            response: { error: errMsg },
          },
        });
      }
    }

    contents.push({
      role: 'user',
      parts: responseParts,
    });
  }

  const parsed = params.outputFormat === 'json' ? extractJsonObject(finalText) : { text: finalText };
  return {
    output: {
      ...parsed,
      _agentMeta: {
        model,
        stepsExecuted: trace.length,
        toolsUsed: Array.from(toolsUsed),
      },
    },
    trace,
    model,
    stepsExecuted: trace.length,
    toolsUsed: Array.from(toolsUsed),
  };
}
