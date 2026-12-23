import test from 'node:test';
import assert from 'node:assert/strict';
import {
  assertSafeExternalUrl,
  decryptSecretData,
  encryptSecretData,
  evaluateCondition,
  resolveTemplateValue,
  runSandboxedCode,
  timingSafeMatch,
} from './security';

test('safe expression resolver resolves $json, $vars, $node references, and pipes without eval', () => {
  const ctx = {
    json: {
      topic: 'Dune Messiah',
      meta: { score: 92, tags: ['scifi', 'imax'] },
    },
    vars: { channel: 'JarvisCinema' },
    nodes: {
      'Research Agent': { json: { caption: '  Breaking down Dune Messiah  ' } },
    },
  };

  assert.equal(resolveTemplateValue('{{ $json.topic }}', ctx), 'Dune Messiah');
  assert.equal(resolveTemplateValue('{{ $json.meta.tags[1] | upper }}', ctx), 'IMAX');
  assert.equal(
    resolveTemplateValue('{{ $node["Research Agent"].json.caption | trim }}', ctx),
    'Breaking down Dune Messiah'
  );
  assert.equal(
    resolveTemplateValue('Video for {{ $vars.channel }}: {{ $json.topic }}', ctx),
    'Video for JarvisCinema: Dune Messiah'
  );
  assert.equal(
    resolveTemplateValue('{{ $json.missing | default("fallback") }}', ctx),
    'fallback'
  );
  // Prototype traversal blocked
  assert.equal(resolveTemplateValue('{{ $json.__proto__.polluted }}', ctx), undefined);
});

test('SSRF protection blocks loopback, private ranges, cloud metadata, and non-HTTP schemes', async () => {
  const blockedUrls = [
    'http://127.0.0.1:3000/api/workflows',
    'http://localhost:3000/api/credentials',
    'http://169.254.169.254/latest/meta-data/',
    'http://10.0.0.5/internal',
    'http://192.168.1.1/admin',
    'http://172.16.0.10/secret',
    'http://[::1]:3000/',
    'file:///etc/passwd',
    'javascript:alert(1)',
  ];

  for (const url of blockedUrls) {
    await assert.rejects(() => assertSafeExternalUrl(url), /Blocked|Invalid/);
  }
});

test('AES-256-GCM credential encryption round-trips cleanly', () => {
  const secrets = { botToken: '123456:ABC-DEF-test-token', defaultChatId: '999888' };
  const encrypted = encryptSecretData(secrets);
  assert.notEqual(encrypted.ciphertext, JSON.stringify(secrets));
  const decrypted = decryptSecretData(encrypted);
  assert.deepEqual(decrypted, secrets);
});

test('evaluateCondition handles truthy, equals, contains, and numeric comparisons', () => {
  assert.equal(evaluateCondition(true, 'is_truthy', ''), true);
  assert.equal(evaluateCondition('false', 'is_truthy', ''), false);
  assert.equal(evaluateCondition('Instagram', 'equals', 'instagram'), true);
  assert.equal(evaluateCondition(88, 'gte', 80), true);
  assert.equal(evaluateCondition('Sci-Fi Cinema', 'contains', 'cinema'), true);
});

test('sandboxed code execution transforms input safely and blocks process/require access', () => {
  const out = runSandboxedCode(
    'return { upperTopic: String(input.topic).toUpperCase(), total: vars.count + 1 };',
    { topic: 'interstellar' },
    { count: 4 }
  ) as Record<string, unknown>;

  assert.equal(out.upperTopic, 'INTERSTELLAR');
  assert.equal(out.total, 5);

  assert.throws(
    () => runSandboxedCode('return process.env;', {}, {}),
    /Security policy blocked/
  );
  assert.throws(
    () => runSandboxedCode('const fs = require("fs"); return fs;', {}, {}),
    /Security policy blocked/
  );
});

test('timingSafeMatch compares secrets accurately', () => {
  assert.equal(timingSafeMatch('super-secret-123', 'super-secret-123'), true);
  assert.equal(timingSafeMatch('super-secret-123', 'super-secret-124'), false);
  assert.equal(timingSafeMatch('short', 'longer-string'), false);
});
