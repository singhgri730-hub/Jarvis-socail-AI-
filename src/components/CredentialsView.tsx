import {
  AlertCircle,
  CheckCircle2,
  KeyRound,
  Loader2,
  Plus,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import React, { useState } from 'react';
import { api } from '../api/client';
import { CredentialProvider, CredentialSummary } from '../shared/types';

interface CredentialsViewProps {
  credentials: CredentialSummary[];
  onRefresh: () => void;
}

interface ProviderFieldSpec {
  key: string;
  label: string;
  placeholder: string;
  secret?: boolean;
}

const PROVIDER_SPECS: Record<
  CredentialProvider,
  { label: string; description: string; fields: ProviderFieldSpec[] }
> = {
  telegram: {
    label: 'Telegram Bot API',
    description: 'Bot token from @BotFather. Verified against official api.telegram.org/getMe.',
    fields: [
      { key: 'botToken', label: 'Bot Token', placeholder: '123456789:AA...', secret: true },
      { key: 'defaultChatId', label: 'Default Chat ID (Optional)', placeholder: '123456789 or @channel' },
    ],
  },
  instagram: {
    label: 'Instagram Graph API',
    description: 'Meta Graph API v21.0 User Access Token and Instagram Business/Creator Account ID.',
    fields: [
      { key: 'igUserId', label: 'IG Business Account ID', placeholder: '17841400000000000' },
      { key: 'accessToken', label: 'Graph API Access Token', placeholder: 'EAAG...', secret: true },
    ],
  },
  youtube: {
    label: 'YouTube Data API v3',
    description: 'Google OAuth 2.0 Access Token with youtube.readonly and youtube.upload scopes.',
    fields: [
      { key: 'accessToken', label: 'OAuth 2.0 Access Token', placeholder: 'ya29....', secret: true },
    ],
  },
  gmail: {
    label: 'Gmail REST API',
    description: 'Google OAuth 2.0 Access Token with gmail.readonly, gmail.compose, or gmail.send scopes.',
    fields: [
      { key: 'accessToken', label: 'OAuth 2.0 Access Token', placeholder: 'ya29....', secret: true },
    ],
  },
  google_sheets: {
    label: 'Google Sheets API v4',
    description: 'Google OAuth 2.0 Access Token with spreadsheets scope.',
    fields: [
      { key: 'accessToken', label: 'OAuth 2.0 Access Token', placeholder: 'ya29....', secret: true },
    ],
  },
  http_bearer: {
    label: 'HTTP Bearer / API Key',
    description: 'Reusable Authorization header for HTTP Request nodes.',
    fields: [
      { key: 'token', label: 'Token / Key', placeholder: 'Secret token', secret: true },
      { key: 'headerName', label: 'Header Name', placeholder: 'Authorization' },
      { key: 'prefix', label: 'Prefix', placeholder: 'Bearer ' },
      { key: 'testUrl', label: 'Optional Verification URL (https://)', placeholder: 'https://api.example.com/me' },
    ],
  },
  openai_compatible: {
    label: 'External OpenAI-Compatible AI',
    description: 'Optional external LLM endpoint (OpenAI, OpenRouter, Groq, Together, etc.). Gemini uses server secrets automatically.',
    fields: [
      { key: 'baseUrl', label: 'API Base URL', placeholder: 'https://api.openai.com/v1' },
      { key: 'apiKey', label: 'Provider API Key', placeholder: 'sk-...', secret: true },
      { key: 'modelName', label: 'Default Model ID', placeholder: 'gpt-4o-mini' },
    ],
  },
  webhook_auth: {
    label: 'Webhook Secret',
    description: 'Shared secret verified in X-Webhook-Secret header on Webhook Trigger endpoints.',
    fields: [
      { key: 'secret', label: 'Webhook Secret (min 8 chars)', placeholder: 'Long random secret', secret: true },
    ],
  },
};

export function CredentialsView({ credentials, onRefresh }: CredentialsViewProps) {
  const [provider, setProvider] = useState<CredentialProvider>('telegram');
  const [name, setName] = useState('');
  const [fields, setFields] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null);

  const spec = PROVIDER_SPECS[provider];

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      setFeedback({ ok: false, text: 'Enter a name for this credential.' });
      return;
    }
    setSaving(true);
    setFeedback(null);
    try {
      await api.saveCredential({ name: name.trim(), provider, fields });
      setName('');
      setFields({});
      setFeedback({
        ok: true,
        text: 'Credential encrypted with AES-256-GCM and stored on the server. Click "Test Connection" to verify against the real provider API.',
      });
      onRefresh();
    } catch (err) {
      setFeedback({ ok: false, text: err instanceof Error ? err.message : 'Failed to save credential' });
    } finally {
      setSaving(false);
    }
  };

  const handleTest = async (id: string) => {
    setTestingId(id);
    setFeedback(null);
    try {
      const res = await api.testCredential(id);
      setFeedback({ ok: res.ok, text: res.message });
      onRefresh();
    } catch (err) {
      setFeedback({ ok: false, text: err instanceof Error ? err.message : 'Connection test failed' });
    } finally {
      setTestingId(null);
    }
  };

  const handleDelete = async (id: string) => {
    try {
      await api.deleteCredential(id);
      onRefresh();
    } catch (err) {
      setFeedback({ ok: false, text: err instanceof Error ? err.message : 'Delete failed' });
    }
  };

  return (
    <div className="flex-1 overflow-y-auto bg-[#0B101B] p-5">
      <div className="max-w-5xl mx-auto space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3 pb-4 border-b border-[#1E293B]">
          <div>
            <h2 className="text-lg font-semibold text-[#F1F5F9]">Encrypted Credentials Vault</h2>
            <p className="text-xs text-[#94A3B8] mt-1 max-w-2xl leading-relaxed">
              Integration credentials are encrypted at rest with AES-256-GCM on the server and never returned in plaintext to the browser. Gemini AI requests automatically use the server environment secret.
            </p>
          </div>
          <div className="flex items-center gap-1.5 text-xs text-[#94A3B8]">
            <ShieldCheck className="w-4 h-4 text-[#22C55E]" />
            <span>AES-256-GCM Vault Active</span>
          </div>
        </div>

        {feedback && (
          <div
            className={`flex items-start gap-2.5 p-3.5 rounded-xl border text-xs ${
              feedback.ok
                ? 'bg-[#14532D]/25 border-[#166534] text-[#86EFAC]'
                : 'bg-[#7F1D1D]/25 border-[#991B1B] text-[#FCA5A5]'
            }`}
          >
            {feedback.ok ? (
              <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
            ) : (
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            )}
            <span>{feedback.text}</span>
          </div>
        )}

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          {/* Add New Credential Form */}
          <form
            onSubmit={handleSave}
            className="lg:col-span-5 rounded-xl border border-[#1E293B] bg-[#121826] p-5 space-y-4 h-fit"
          >
            <div className="flex items-center gap-2 text-sm font-semibold text-[#F1F5F9]">
              <Plus className="w-4 h-4 text-[#F97316]" />
              <span>Add Integration Credential</span>
            </div>

            <div className="space-y-1.5">
              <label htmlFor="cred_provider" className="text-xs font-medium text-[#E2E8F0]">
                Integration Provider
              </label>
              <select
                id="cred_provider"
                value={provider}
                onChange={(e) => {
                  setProvider(e.target.value as CredentialProvider);
                  setFields({});
                }}
                className="w-full px-3 py-2 text-xs rounded-lg bg-[#0B101B] border border-[#243047] text-[#F1F5F9] focus:outline-none focus:border-[#F97316]"
              >
                {(Object.keys(PROVIDER_SPECS) as CredentialProvider[]).map((key) => (
                  <option key={key} value={key}>
                    {PROVIDER_SPECS[key].label}
                  </option>
                ))}
              </select>
              <p className="text-[11px] text-[#64748B]">{spec.description}</p>
            </div>

            <div className="space-y-1.5">
              <label htmlFor="cred_name" className="text-xs font-medium text-[#E2E8F0]">
                Credential Label
              </label>
              <input
                id="cred_name"
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={`My ${spec.label}`}
                className="w-full px-3 py-2 text-xs rounded-lg bg-[#0B101B] border border-[#243047] text-[#F1F5F9] focus:outline-none focus:border-[#F97316]"
              />
            </div>

            {spec.fields.map((f) => (
              <div key={f.key} className="space-y-1.5">
                <label htmlFor={`cred_f_${f.key}`} className="text-xs font-medium text-[#E2E8F0]">
                  {f.label}
                </label>
                <input
                  id={`cred_f_${f.key}`}
                  type={f.secret ? 'password' : 'text'}
                  value={fields[f.key] ?? ''}
                  onChange={(e) => setFields((prev) => ({ ...prev, [f.key]: e.target.value }))}
                  placeholder={f.placeholder}
                  className="w-full px-3 py-2 text-xs font-mono rounded-lg bg-[#0B101B] border border-[#243047] text-[#F1F5F9] focus:outline-none focus:border-[#F97316]"
                />
              </div>
            ))}

            <button
              type="submit"
              disabled={saving}
              className="w-full py-2.5 px-4 text-xs font-semibold rounded-lg bg-[#F97316] hover:bg-[#EA580C] text-white disabled:opacity-50 transition-colors"
            >
              {saving ? 'Encrypting & Saving...' : 'Save Encrypted Credential'}
            </button>
          </form>

          {/* Stored Credentials List */}
          <div className="lg:col-span-7 space-y-3">
            <h3 className="text-xs font-semibold text-[#94A3B8]">
              Stored Credentials ({credentials.length})
            </h3>
            {credentials.length === 0 ? (
              <div className="rounded-xl border border-[#1E293B] bg-[#121826] p-8 text-center text-xs text-[#64748B]">
                No external credentials configured yet. Add Telegram, Instagram Graph API, YouTube Data API, Gmail, or Google Sheets credentials to authorize real API nodes.
              </div>
            ) : (
              credentials.map((cred) => (
                <div
                  key={cred.id}
                  className="rounded-xl border border-[#1E293B] bg-[#121826] p-4 space-y-3"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex items-start gap-2.5 min-w-0">
                      <KeyRound className="w-4 h-4 text-[#F97316] mt-0.5 shrink-0" />
                      <div className="min-w-0">
                        <div className="text-sm font-semibold text-[#F1F5F9] truncate">{cred.name}</div>
                        <div className="text-xs text-[#94A3B8]">
                          {PROVIDER_SPECS[cred.provider]?.label || cred.provider}
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => handleTest(cred.id)}
                        disabled={testingId === cred.id}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border border-[#243047] bg-[#141C2E] hover:bg-[#1E293B] text-[#E2E8F0] transition-colors whitespace-nowrap"
                      >
                        {testingId === cred.id && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                        Test Connection
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDelete(cred.id)}
                        aria-label={`Delete credential ${cred.name}`}
                        className="p-1.5 rounded-md text-[#64748B] hover:text-[#EF4444] hover:bg-[#1E293B]"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </div>

                  <div className="flex flex-wrap gap-x-4 gap-y-1 text-[11px] font-mono text-[#94A3B8]">
                    {Object.entries(cred.maskedFields).map(([k, v]) => (
                      <span key={k}>
                        {k}: <span className="text-[#CBD5E1]">{v || '(empty)'}</span>
                      </span>
                    ))}
                  </div>

                  {cred.lastTestedAt && (
                    <div
                      className={`flex items-start gap-2 text-xs pt-2 border-t border-[#1E293B] ${
                        cred.lastTestSuccess ? 'text-[#86EFAC]' : 'text-[#FCA5A5]'
                      }`}
                    >
                      {cred.lastTestSuccess ? (
                        <CheckCircle2 className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                      ) : (
                        <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                      )}
                      <span className="break-words">{cred.lastTestMessage}</span>
                    </div>
                  )}
                </div>
              ))
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
