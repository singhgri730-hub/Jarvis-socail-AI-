import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import vm from 'node:vm';

const DATA_DIR = path.resolve(process.cwd(), 'data');
const VAULT_KEY_PATH = path.resolve(DATA_DIR, '.vault.key');

let cachedVaultKey: Buffer | null = null;

function ensureDataDir(): void {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
  }
}

export function getVaultKey(): Buffer {
  if (cachedVaultKey) return cachedVaultKey;
  const envKey = process.env.CREDENTIAL_ENCRYPTION_KEY?.trim();
  if (envKey && envKey.length > 0) {
    cachedVaultKey = crypto.createHash('sha256').update(envKey).digest();
    return cachedVaultKey;
  }

  ensureDataDir();
  if (fs.existsSync(VAULT_KEY_PATH)) {
    const raw = fs.readFileSync(VAULT_KEY_PATH, 'utf8').trim();
    if (/^[0-9a-fA-F]{64}$/.test(raw)) {
      cachedVaultKey = Buffer.from(raw, 'hex');
      return cachedVaultKey;
    }
  }

  const generated = crypto.randomBytes(32);
  fs.writeFileSync(VAULT_KEY_PATH, generated.toString('hex'), { mode: 0o600 });
  cachedVaultKey = generated;
  return cachedVaultKey;
}

export interface EncryptedPayload {
  iv: string;
  tag: string;
  ciphertext: string;
}

export function encryptSecretData(data: Record<string, string>): EncryptedPayload {
  const key = getVaultKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const plaintext = JSON.stringify(data);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    iv: iv.toString('hex'),
    tag: tag.toString('hex'),
    ciphertext: encrypted.toString('hex'),
  };
}

export function decryptSecretData(payload: EncryptedPayload): Record<string, string> {
  const key = getVaultKey();
  const decipher = crypto.createDecipheriv(
    'aes-256-gcm',
    key,
    Buffer.from(payload.iv, 'hex')
  );
  decipher.setAuthTag(Buffer.from(payload.tag, 'hex'));
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(payload.ciphertext, 'hex')),
    decipher.final(),
  ]).toString('utf8');
  return JSON.parse(decrypted) as Record<string, string>;
}

export function maskCredentialFields(fields: Record<string, string>): Record<string, string> {
  const masked: Record<string, string> = {};
  for (const [key, val] of Object.entries(fields)) {
    const s = String(val ?? '');
    if (!s) {
      masked[key] = '';
    } else if (/url|endpoint|id|account|email|username/i.test(key) && !/token|secret|key|pass/i.test(key)) {
      masked[key] = s;
    } else if (s.length <= 6) {
      masked[key] = '••••••';
    } else {
      masked[key] = `${s.slice(0, 3)}••••${s.slice(-4)}`;
    }
  }
  return masked;
}

export function timingSafeMatch(expected: string, provided: string): boolean {
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(provided, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

// ===================== SSRF PROTECTION =====================

function isBlockedIpv4(ip: string): boolean {
  const parts = ip.split('.').map((p) => Number(p));
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b] = parts;
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
  if (a >= 224) return true; // multicast / reserved
  return false;
}

function isBlockedIpv6(ip: string): boolean {
  const normalized = ip.toLowerCase();
  if (normalized === '::1' || normalized === '::') return true;
  if (normalized.startsWith('fc') || normalized.startsWith('fd')) return true; // unique local
  if (normalized.startsWith('fe8') || normalized.startsWith('fe9') || normalized.startsWith('fea') || normalized.startsWith('feb')) {
    return true; // link-local
  }
  if (normalized.startsWith('::ffff:')) {
    const mappedV4 = normalized.slice('::ffff:'.length);
    if (net.isIPv4(mappedV4)) {
      return isBlockedIpv4(mappedV4);
    }
  }
  return false;
}

export function isPrivateOrReservedIp(ip: string): boolean {
  if (net.isIPv4(ip)) return isBlockedIpv4(ip);
  if (net.isIPv6(ip)) return isBlockedIpv6(ip);
  return true;
}

export async function assertSafeExternalUrl(rawUrl: string): Promise<URL> {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    throw new Error('URL is required');
  }
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error(`Invalid URL: ${rawUrl}`);
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`Blocked URL protocol "${parsed.protocol}". Only http: and https: are allowed.`);
  }

  const hostname = parsed.hostname.toLowerCase();
  if (
    hostname === 'localhost' ||
    hostname.endsWith('.localhost') ||
    hostname.endsWith('.local') ||
    hostname.endsWith('.internal') ||
    hostname === 'metadata.google.internal'
  ) {
    throw new Error(`Blocked internal/loopback hostname: ${hostname}`);
  }

  const strippedHost = hostname.startsWith('[') && hostname.endsWith(']')
    ? hostname.slice(1, -1)
    : hostname;

  if (net.isIP(strippedHost)) {
    if (isPrivateOrReservedIp(strippedHost)) {
      throw new Error(`Blocked private or reserved IP address: ${strippedHost}`);
    }
    return parsed;
  }

  try {
    const records = await dns.lookup(strippedHost, { all: true });
    if (!records.length) {
      throw new Error(`DNS lookup returned no addresses for ${strippedHost}`);
    }
    for (const rec of records) {
      if (isPrivateOrReservedIp(rec.address)) {
        throw new Error(`Hostname "${strippedHost}" resolves to a blocked private/internal IP (${rec.address})`);
      }
    }
  } catch (err) {
    if (err instanceof Error && err.message.includes('blocked')) {
      throw err;
    }
    throw new Error(`Could not resolve hostname "${strippedHost}": ${err instanceof Error ? err.message : String(err)}`);
  }

  return parsed;
}

// ===================== SAFE EXPRESSION RESOLVER (NO EVAL) =====================

export interface ExpressionContext {
  json: unknown;
  vars: Record<string, unknown>;
  nodes: Record<string, { json: unknown }>;
}

const BLOCKED_KEYS = new Set(['__proto__', 'prototype', 'constructor']);

function parsePathSegments(pathStr: string): string[] {
  const segments: string[] = [];
  let i = 0;
  const len = pathStr.length;

  while (i < len) {
    if (pathStr[i] === '.') {
      i++;
      continue;
    }
    if (pathStr[i] === '[') {
      i++;
      const quote = pathStr[i] === '"' || pathStr[i] === "'" ? pathStr[i] : null;
      if (quote) {
        i++;
        let token = '';
        while (i < len && pathStr[i] !== quote) {
          token += pathStr[i++];
        }
        if (pathStr[i] === quote) i++;
        if (pathStr[i] === ']') i++;
        segments.push(token);
      } else {
        let token = '';
        while (i < len && pathStr[i] !== ']') {
          token += pathStr[i++];
        }
        if (pathStr[i] === ']') i++;
        segments.push(token.trim());
      }
    } else {
      let token = '';
      while (i < len && pathStr[i] !== '.' && pathStr[i] !== '[') {
        token += pathStr[i++];
      }
      if (token.trim()) segments.push(token.trim());
    }
  }

  return segments;
}

function getByPath(root: unknown, pathStr: string): unknown {
  if (!pathStr) return root;
  const segments = parsePathSegments(pathStr);
  let current: unknown = root;
  for (const seg of segments) {
    if (current === null || current === undefined) return undefined;
    if (BLOCKED_KEYS.has(seg)) return undefined;
    if (Array.isArray(current)) {
      const idx = Number(seg);
      if (Number.isInteger(idx) && idx >= 0 && idx < current.length) {
        current = current[idx];
      } else {
        return undefined;
      }
    } else if (typeof current === 'object') {
      current = (current as Record<string, unknown>)[seg];
    } else {
      return undefined;
    }
  }
  return current;
}

function applySafePipe(value: unknown, pipeExpr: string): unknown {
  const trimmed = pipeExpr.trim();
  if (trimmed === 'upper') return String(value ?? '').toUpperCase();
  if (trimmed === 'lower') return String(value ?? '').toLowerCase();
  if (trimmed === 'trim') return String(value ?? '').trim();
  if (trimmed === 'json') return JSON.stringify(value);
  if (trimmed === 'number') {
    const n = Number(value);
    return Number.isNaN(n) ? 0 : n;
  }
  if (trimmed === 'length') {
    if (Array.isArray(value) || typeof value === 'string') return value.length;
    if (value && typeof value === 'object') return Object.keys(value).length;
    return 0;
  }
  const defaultMatch = /^default\((["'])(.*)\1\)$/.exec(trimmed);
  if (defaultMatch) {
    return value === undefined || value === null || value === '' ? defaultMatch[2] : value;
  }
  return value;
}

export function resolveSingleExpression(exprBody: string, ctx: ExpressionContext): unknown {
  const parts = exprBody.split('|').map((p) => p.trim()).filter(Boolean);
  if (parts.length === 0) return '';

  const base = parts[0];
  let value: unknown;

  if (base === '$json') {
    value = ctx.json;
  } else if (base.startsWith('$json.') || base.startsWith('$json[')) {
    value = getByPath(ctx.json, base.slice('$json'.length));
  } else if (base === '$vars') {
    value = ctx.vars;
  } else if (base.startsWith('$vars.') || base.startsWith('$vars[')) {
    value = getByPath(ctx.vars, base.slice('$vars'.length));
  } else if (base.startsWith('$node[')) {
    const nodeMatch = /^\$node\[(?:"([^"]+)"|'([^']+)')\](.*)$/.exec(base);
    if (nodeMatch) {
      const nodeKey = nodeMatch[1] ?? nodeMatch[2];
      const remainder = nodeMatch[3] || '';
      const nodeEntry = ctx.nodes[nodeKey];
      if (!nodeEntry) {
        value = undefined;
      } else if (!remainder || remainder === '.json') {
        value = nodeEntry.json;
      } else if (remainder.startsWith('.json.') || remainder.startsWith('.json[')) {
        value = getByPath(nodeEntry.json, remainder.slice('.json'.length));
      } else {
        value = getByPath(nodeEntry, remainder);
      }
    }
  } else if (base === '$now') {
    value = new Date().toISOString();
  } else {
    // Allow direct shorthand field lookup on $json
    value = getByPath(ctx.json, base);
  }

  for (let i = 1; i < parts.length; i++) {
    value = applySafePipe(value, parts[i]);
  }
  return value;
}

export function resolveTemplateValue(template: unknown, ctx: ExpressionContext): unknown {
  if (typeof template !== 'string') return template;

  const exactMatch = /^\s*\{\{([\s\S]+?)\}\}\s*$/.exec(template);
  if (exactMatch && template.indexOf('{{', exactMatch[0].indexOf('{{') + 2) === -1) {
    const resolved = resolveSingleExpression(exactMatch[1].trim(), ctx);
    return resolved;
  }

  return template.replace(/\{\{([\s\S]+?)\}\}/g, (_, inner: string) => {
    const val = resolveSingleExpression(inner.trim(), ctx);
    if (val === undefined || val === null) return '';
    if (typeof val === 'object') return JSON.stringify(val);
    return String(val);
  });
}

export function resolveConfigDeep<T>(value: T, ctx: ExpressionContext): T {
  if (typeof value === 'string') {
    return resolveTemplateValue(value, ctx) as unknown as T;
  }
  if (Array.isArray(value)) {
    return value.map((item) => resolveConfigDeep(item, ctx)) as unknown as T;
  }
  if (value && typeof value === 'object') {
    const result: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      result[k] = resolveConfigDeep(v, ctx);
    }
    return result as T;
  }
  return value;
}

export function evaluateCondition(
  left: unknown,
  operator: string,
  right: unknown
): boolean {
  switch (operator) {
    case 'is_truthy': {
      if (typeof left === 'string') {
        const l = left.trim().toLowerCase();
        return l !== '' && l !== 'false' && l !== '0' && l !== 'null' && l !== 'undefined';
      }
      return Boolean(left);
    }
    case 'exists':
      return left !== undefined && left !== null && left !== '';
    case 'equals':
      return String(left ?? '').trim().toLowerCase() === String(right ?? '').trim().toLowerCase();
    case 'not_equals':
      return String(left ?? '').trim().toLowerCase() !== String(right ?? '').trim().toLowerCase();
    case 'contains':
      return String(left ?? '').toLowerCase().includes(String(right ?? '').toLowerCase());
    case 'not_contains':
      return !String(left ?? '').toLowerCase().includes(String(right ?? '').toLowerCase());
    case 'gt':
      return Number(left) > Number(right);
    case 'gte':
      return Number(left) >= Number(right);
    case 'lt':
      return Number(left) < Number(right);
    case 'lte':
      return Number(left) <= Number(right);
    default:
      return Boolean(left);
  }
}

// ===================== SANDBOXED CODE EXECUTION =====================

const FORBIDDEN_CODE_PATTERNS = [
  /\bprocess\b/,
  /\brequire\b/,
  /\bchild_process\b/,
  /\bglobalThis\b/,
  /\bFunction\b/,
  /\beval\b/,
  /\bimport\s*\(/,
];

export function runSandboxedCode(
  code: string,
  input: unknown,
  vars: Record<string, unknown>,
  timeoutMs = 2000
): unknown {
  for (const pattern of FORBIDDEN_CODE_PATTERNS) {
    if (pattern.test(code)) {
      throw new Error(`Security policy blocked disallowed identifier in Code Execution node (${pattern.source}).`);
    }
  }

  const safeInput = structuredClone(input ?? {});
  const safeVars = structuredClone(vars ?? {});
  const logs: string[] = [];

  const sandbox = {
    input: safeInput,
    vars: safeVars,
    console: {
      log: (...args: unknown[]) => {
        if (logs.length < 50) {
          logs.push(args.map((a) => (typeof a === 'object' ? JSON.stringify(a) : String(a))).join(' '));
        }
      },
    },
    JSON,
    Math,
    Date,
    Array,
    Object,
    String,
    Number,
    Boolean,
    RegExp,
  };

  const context = vm.createContext(sandbox, {
    codeGeneration: { strings: false, wasm: false },
  });

  const wrapped = `(function() {\n${code}\n})()`;
  const script = new vm.Script(wrapped, { filename: 'jarvis-code-node.js' });
  const output = script.runInContext(context, {
    timeout: Math.min(Math.max(timeoutMs, 100), 5000),
  });

  if (output && typeof output === 'object') {
    return logs.length > 0 ? { ...(output as Record<string, unknown>), _consoleLogs: logs } : output;
  }
  return { result: output, ...(logs.length > 0 ? { _consoleLogs: logs } : {}) };
}
