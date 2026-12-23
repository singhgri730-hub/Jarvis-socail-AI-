import { CredentialProvider } from '../src/shared/types';
import { runGeminiGenerate, runGeminiSearchGrounded } from './gemini';
import { assertSafeExternalUrl } from './security';

export interface IntegrationExecutionResult {
  data: Record<string, unknown>;
}

async function fetchJsonChecked(
  url: string,
  init: RequestInit,
  timeoutMs = 20000
): Promise<{ status: number; ok: boolean; headers: Record<string, string>; body: unknown }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const externalSignal = init.signal;
  const onAbort = () => controller.abort();
  externalSignal?.addEventListener('abort', onAbort, { once: true });

  try {
    const res = await fetch(url, {
      ...init,
      signal: controller.signal,
    });
    const text = await res.text();
    let parsed: unknown = text;
    try {
      parsed = text ? JSON.parse(text) : {};
    } catch {
      parsed = text;
    }
    const headers: Record<string, string> = {};
    res.headers.forEach((value, key) => {
      headers[key] = value;
    });
    return { status: res.status, ok: res.ok, headers, body: parsed };
  } finally {
    clearTimeout(timer);
    externalSignal?.removeEventListener('abort', onAbort);
  }
}

// ===================== HTTP REQUEST =====================

export async function executeHttpRequestNode(params: {
  method: string;
  url: string;
  headersJson?: unknown;
  bodyJson?: unknown;
  credentialSecrets?: Record<string, string> | null;
  timeoutMs?: number;
  signal?: AbortSignal;
}): Promise<Record<string, unknown>> {
  const safeUrl = await assertSafeExternalUrl(params.url);
  const method = (params.method || 'GET').toUpperCase();

  let headers: Record<string, string> = {
    'User-Agent': 'Jarvis-Social-AI/5.0',
  };

  if (typeof params.headersJson === 'string' && params.headersJson.trim()) {
    try {
      const parsed = JSON.parse(params.headersJson);
      if (parsed && typeof parsed === 'object') {
        for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
          headers[k] = String(v);
        }
      }
    } catch {
      throw new Error('HTTP Request headers must be valid JSON.');
    }
  } else if (params.headersJson && typeof params.headersJson === 'object') {
    for (const [k, v] of Object.entries(params.headersJson as Record<string, unknown>)) {
      headers[k] = String(v);
    }
  }

  if (params.credentialSecrets?.token) {
    const headerName = params.credentialSecrets.headerName || 'Authorization';
    const prefix = params.credentialSecrets.prefix ?? 'Bearer ';
    headers[headerName] = `${prefix}${params.credentialSecrets.token}`;
  }

  let body: string | undefined;
  if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(method) && params.bodyJson) {
    if (typeof params.bodyJson === 'string' && params.bodyJson.trim()) {
      body = params.bodyJson;
      if (!Object.keys(headers).some((k) => k.toLowerCase() === 'content-type')) {
        headers['Content-Type'] = 'application/json';
      }
    } else if (typeof params.bodyJson === 'object') {
      body = JSON.stringify(params.bodyJson);
      if (!Object.keys(headers).some((k) => k.toLowerCase() === 'content-type')) {
        headers['Content-Type'] = 'application/json';
      }
    }
  }

  const res = await fetchJsonChecked(
    safeUrl.toString(),
    { method, headers, body, signal: params.signal },
    params.timeoutMs ?? 20000
  );

  if (!res.ok) {
    throw new Error(
      `HTTP ${method} ${safeUrl.toString()} failed with status ${res.status}: ${
        typeof res.body === 'string' ? res.body.slice(0, 300) : JSON.stringify(res.body).slice(0, 300)
      }`
    );
  }

  return {
    url: safeUrl.toString(),
    method,
    status: res.status,
    ok: res.ok,
    headers: res.headers,
    data: res.body,
  };
}

// ===================== TELEGRAM =====================

export async function executeTelegramNode(params: {
  operation: string;
  chatId?: string;
  text?: string;
  photoUrl?: string;
  secrets: Record<string, string> | null;
  signal?: AbortSignal;
}): Promise<Record<string, unknown>> {
  const botToken = params.secrets?.botToken?.trim();
  if (!botToken) {
    throw new Error(
      'Telegram credential is not configured. Open the Credentials tab, add a Telegram Bot Token, and assign it to this node.'
    );
  }

  const base = `https://api.telegram.org/bot${encodeURIComponent(botToken)}`;

  if (params.operation === 'getMe') {
    const res = await fetchJsonChecked(`${base}/getMe`, { method: 'GET', signal: params.signal });
    if (!res.ok) {
      throw new Error(`Telegram getMe failed (${res.status}): ${JSON.stringify(res.body)}`);
    }
    return { operation: 'getMe', response: res.body };
  }

  const chatId = (params.chatId || params.secrets?.defaultChatId || '').trim();
  if (!chatId) {
    throw new Error('Telegram requires a Chat ID (e.g. 123456789 or @channel).');
  }

  if (params.operation === 'sendPhoto') {
    const photoUrl = (params.photoUrl || '').trim();
    if (!photoUrl) throw new Error('Telegram sendPhoto requires a valid public Photo URL.');
    await assertSafeExternalUrl(photoUrl);
    const res = await fetchJsonChecked(`${base}/sendPhoto`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: chatId,
        photo: photoUrl,
        caption: params.text || '',
      }),
      signal: params.signal,
    });
    if (!res.ok) {
      throw new Error(`Telegram sendPhoto failed (${res.status}): ${JSON.stringify(res.body)}`);
    }
    return { operation: 'sendPhoto', chatId, delivered: true, response: res.body };
  }

  const text = (params.text || '').trim();
  if (!text) throw new Error('Telegram sendMessage requires message text.');

  const res = await fetchJsonChecked(`${base}/sendMessage`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      chat_id: chatId,
      text,
    }),
    signal: params.signal,
  });

  if (!res.ok) {
    throw new Error(`Telegram sendMessage failed (${res.status}): ${JSON.stringify(res.body)}`);
  }

  return { operation: 'sendMessage', chatId, delivered: true, response: res.body };
}

// ===================== GMAIL =====================

function encodeBase64Url(input: string): string {
  return Buffer.from(input, 'utf8')
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

export async function executeGmailNode(params: {
  operation: string;
  to?: string;
  subject?: string;
  body?: string;
  query?: string;
  secrets: Record<string, string> | null;
  signal?: AbortSignal;
}): Promise<Record<string, unknown>> {
  const accessToken = params.secrets?.accessToken?.trim();
  if (!accessToken) {
    throw new Error(
      'Gmail OAuth Access Token credential is not configured. Add a Gmail credential in the Credentials tab with a valid Google OAuth 2.0 access token (scopes: gmail.readonly, gmail.compose, gmail.send).'
    );
  }

  const authHeaders = {
    Authorization: `Bearer ${accessToken}`,
    'Content-Type': 'application/json',
  };

  if (params.operation === 'getProfile') {
    const res = await fetchJsonChecked(
      'https://gmail.googleapis.com/gmail/v1/users/me/profile',
      { method: 'GET', headers: authHeaders, signal: params.signal }
    );
    if (!res.ok) throw new Error(`Gmail API error (${res.status}): ${JSON.stringify(res.body)}`);
    return { operation: 'getProfile', profile: res.body };
  }

  if (params.operation === 'listMessages') {
    const q = encodeURIComponent(params.query || 'in:inbox');
    const res = await fetchJsonChecked(
      `https://gmail.googleapis.com/gmail/v1/users/me/messages?maxResults=10&q=${q}`,
      { method: 'GET', headers: authHeaders, signal: params.signal }
    );
    if (!res.ok) throw new Error(`Gmail listMessages failed (${res.status}): ${JSON.stringify(res.body)}`);
    return { operation: 'listMessages', query: params.query || 'in:inbox', result: res.body };
  }

  const to = (params.to || '').trim();
  if (!to || !to.includes('@')) {
    throw new Error('Gmail requires a valid recipient email address in "to".');
  }
  const subject = params.subject || '(No Subject)';
  const body = params.body || '';
  const mime = [
    `To: ${to}`,
    `Subject: ${subject}`,
    'Content-Type: text/plain; charset="UTF-8"',
    '',
    body,
  ].join('\r\n');
  const raw = encodeBase64Url(mime);

  if (params.operation === 'createDraft') {
    const res = await fetchJsonChecked(
      'https://gmail.googleapis.com/gmail/v1/users/me/drafts',
      {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ message: { raw } }),
        signal: params.signal,
      }
    );
    if (!res.ok) throw new Error(`Gmail createDraft failed (${res.status}): ${JSON.stringify(res.body)}`);
    return { operation: 'createDraft', to, subject, draft: res.body };
  }

  const res = await fetchJsonChecked(
    'https://gmail.googleapis.com/gmail/v1/users/me/messages/send',
    {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ raw }),
      signal: params.signal,
    }
  );
  if (!res.ok) throw new Error(`Gmail sendMessage failed (${res.status}): ${JSON.stringify(res.body)}`);
  return { operation: 'sendMessage', sent: true, to, subject, message: res.body };
}

// ===================== GOOGLE SHEETS =====================

export async function executeGoogleSheetsNode(params: {
  operation: string;
  spreadsheetId: string;
  range: string;
  valuesJson?: unknown;
  secrets: Record<string, string> | null;
  signal?: AbortSignal;
}): Promise<Record<string, unknown>> {
  const accessToken = params.secrets?.accessToken?.trim();
  if (!accessToken) {
    throw new Error(
      'Google Sheets OAuth Access Token is not configured. Add a Google Sheets credential in the Credentials tab.'
    );
  }

  const spreadsheetId = (params.spreadsheetId || '').trim();
  const range = (params.range || 'Sheet1!A1:E10').trim();
  if (!spreadsheetId) {
    throw new Error('Google Sheets node requires a Spreadsheet ID.');
  }

  const authHeaders = {
    Authorization: `Bearer ${accessToken}`,
    'Content-Type': 'application/json',
  };

  if (params.operation === 'appendRow') {
    let row: unknown[] = [];
    if (typeof params.valuesJson === 'string' && params.valuesJson.trim()) {
      const parsed = JSON.parse(params.valuesJson);
      row = Array.isArray(parsed) ? parsed : [parsed];
    } else if (Array.isArray(params.valuesJson)) {
      row = params.valuesJson;
    } else {
      throw new Error('Google Sheets appendRow requires a JSON array of cell values.');
    }

    const url = `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(
      spreadsheetId
    )}/values/${encodeURIComponent(range)}:append?valueInputOption=USER_ENTERED`;

    const res = await fetchJsonChecked(url, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ values: [row] }),
      signal: params.signal,
    });
    if (!res.ok) throw new Error(`Google Sheets appendRow failed (${res.status}): ${JSON.stringify(res.body)}`);
    return { operation: 'appendRow', spreadsheetId, range, appended: true, response: res.body };
  }

  const url = `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(
    spreadsheetId
  )}/values/${encodeURIComponent(range)}`;
  const res = await fetchJsonChecked(url, {
    method: 'GET',
    headers: authHeaders,
    signal: params.signal,
  });
  if (!res.ok) throw new Error(`Google Sheets readRange failed (${res.status}): ${JSON.stringify(res.body)}`);
  return { operation: 'readRange', spreadsheetId, range, response: res.body };
}

// ===================== INSTAGRAM AUTOMATION =====================

export async function executeInstagramNode(params: {
  operation: string;
  topic?: string;
  mediaType?: string;
  mediaUrl?: string;
  caption?: string;
  creationId?: string;
  secrets: Record<string, string> | null;
  signal?: AbortSignal;
}): Promise<Record<string, unknown>> {
  const op = params.operation || 'generate_reel_package';
  const topic = (params.topic || '').trim();

  // AI-powered content & movie research operations using real Gemini API
  if (op === 'generate_reel_package') {
    if (!topic) throw new Error('Instagram Reel generator requires a topic.');
    const res = await runGeminiGenerate({
      model: 'gemini-4-hydrogen',
      jsonMode: true,
      systemInstruction:
        'You are an expert Instagram Reels strategist. Return strict JSON with keys: topic, reelIdeas (array of 3 objects with title, angle, visualBeat), hook (string), script (string), caption (string), hashtags (array of 12 strings), seoKeywords (array of 8 strings), bestPostTime (string), readyForPublish (boolean true).',
      prompt: `Create a high-retention Instagram Reel production package for: ${topic}`,
      signal: params.signal,
    });
    return {
      platform: 'instagram',
      operation: op,
      ...(res.json ?? { raw: res.text }),
      model: res.model,
    };
  }

  if (op === 'research_movie_topic') {
    if (!topic) throw new Error('Instagram movie topic research requires a movie or topic.');
    const grounded = await runGeminiSearchGrounded({
      model: 'gemini-4-hydrogen',
      query: `Research accurate facts, cast, box office or release milestones, behind-the-scenes trivia, and viral fan discussion points for an Instagram Reel about: ${topic}`,
      signal: params.signal,
    });
    const structured = await runGeminiGenerate({
      model: 'gemini-4-hydrogen',
      jsonMode: true,
      systemInstruction:
        'Convert the verified research notes into a strict JSON movie reel dossier with keys: topic, verifiedFacts (array), viralAngles (array), openingHook (string), captionDraft (string), hashtags (array), seoKeywords (array).',
      prompt: `Topic: ${topic}\n\nVerified Research Notes:\n${grounded.summary}`,
      signal: params.signal,
    });
    return {
      platform: 'instagram',
      operation: op,
      ...(structured.json ?? { summary: grounded.summary }),
      sources: grounded.sources,
      model: grounded.model,
    };
  }

  if (op === 'prepare_calendar') {
    if (!topic) throw new Error('Instagram content calendar requires a niche or topic.');
    const res = await runGeminiGenerate({
      model: 'gemini-4-hydrogen',
      jsonMode: true,
      systemInstruction:
        'Return a strict JSON 7-day Instagram content calendar with keys: niche, weekGoal, days (array of 7 objects with day, format, title, hook, captionBrief, hashtags, seoKeywords, recommendedTimeUtc).',
      prompt: `Build a 7-day Instagram Reels and Carousel content calendar for: ${topic}`,
      signal: params.signal,
    });
    return {
      platform: 'instagram',
      operation: op,
      ...(res.json ?? { raw: res.text }),
      model: res.model,
    };
  }

  // Real Official Meta Instagram Graph API operations
  const accessToken = params.secrets?.accessToken?.trim();
  const igUserId = params.secrets?.igUserId?.trim();
  if (!accessToken || !igUserId) {
    throw new Error(
      'Instagram Graph API credential is not configured. Open the Credentials tab, add an Instagram Business/Creator Graph API Access Token and IG User ID, test the connection, and assign it to this node.'
    );
  }

  const graphBase = `https://graph.facebook.com/v21.0/${encodeURIComponent(igUserId)}`;

  if (op === 'get_insights') {
    const profileUrl = `${graphBase}?fields=id,username,followers_count,media_count&access_token=${encodeURIComponent(
      accessToken
    )}`;
    const insightsUrl = `${graphBase}/insights?metric=reach,impressions,profile_views&period=day&access_token=${encodeURIComponent(
      accessToken
    )}`;

    const [profileRes, insightsRes] = await Promise.all([
      fetchJsonChecked(profileUrl, { method: 'GET', signal: params.signal }),
      fetchJsonChecked(insightsUrl, { method: 'GET', signal: params.signal }),
    ]);

    if (!profileRes.ok) {
      throw new Error(`Instagram Graph API profile error (${profileRes.status}): ${JSON.stringify(profileRes.body)}`);
    }
    return {
      platform: 'instagram',
      operation: op,
      account: profileRes.body,
      insights: insightsRes.ok ? insightsRes.body : { warning: insightsRes.body },
    };
  }

  if (op === 'create_media_container') {
    const mediaUrl = (params.mediaUrl || '').trim();
    if (!mediaUrl) {
      throw new Error('Instagram create_media_container requires a public HTTPS mediaUrl.');
    }
    await assertSafeExternalUrl(mediaUrl);
    const mediaType = params.mediaType || 'REELS';
    const bodyParams = new URLSearchParams();
    bodyParams.set('access_token', accessToken);
    if (params.caption) bodyParams.set('caption', params.caption);
    if (mediaType === 'REELS') {
      bodyParams.set('media_type', 'REELS');
      bodyParams.set('video_url', mediaUrl);
    } else {
      bodyParams.set('image_url', mediaUrl);
    }

    const res = await fetchJsonChecked(`${graphBase}/media`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: bodyParams.toString(),
      signal: params.signal,
    });
    if (!res.ok) {
      throw new Error(`Instagram media container creation failed (${res.status}): ${JSON.stringify(res.body)}`);
    }
    const creationId = (res.body as { id?: string })?.id;
    return {
      platform: 'instagram',
      operation: op,
      creationId,
      published: false,
      response: res.body,
    };
  }

  if (op === 'publish_media') {
    const creationId = (params.creationId || '').trim();
    if (!creationId) {
      throw new Error('Instagram publish_media requires a valid creationId from create_media_container.');
    }
    const bodyParams = new URLSearchParams();
    bodyParams.set('creation_id', creationId);
    bodyParams.set('access_token', accessToken);

    const res = await fetchJsonChecked(`${graphBase}/media_publish`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: bodyParams.toString(),
      signal: params.signal,
    });
    if (!res.ok) {
      throw new Error(`Instagram media_publish failed (${res.status}): ${JSON.stringify(res.body)}`);
    }
    const publishedId = (res.body as { id?: string })?.id;
    if (!publishedId) {
      throw new Error(`Instagram API did not return a published media ID: ${JSON.stringify(res.body)}`);
    }
    return {
      platform: 'instagram',
      operation: op,
      published: true,
      publishedMediaId: publishedId,
      response: res.body,
    };
  }

  throw new Error(`Unsupported Instagram operation: ${op}`);
}

// ===================== YOUTUBE AUTOMATION =====================

export async function executeYouTubeNode(params: {
  operation: string;
  topic?: string;
  title?: string;
  description?: string;
  privacyStatus?: string;
  publishAt?: string;
  videoId?: string;
  secrets: Record<string, string> | null;
  signal?: AbortSignal;
}): Promise<Record<string, unknown>> {
  const op = params.operation || 'generate_video_package';
  const topic = (params.topic || '').trim();

  if (op === 'research_topic') {
    if (!topic) throw new Error('YouTube topic research requires a topic.');
    const grounded = await runGeminiSearchGrounded({
      model: 'gemini-4-hydrogen',
      query: `YouTube audience demand, trending angles, search keywords, and competitive gaps for: ${topic}`,
      signal: params.signal,
    });
    const structured = await runGeminiGenerate({
      model: 'gemini-4-hydrogen',
      jsonMode: true,
      systemInstruction:
        'Convert these YouTube research findings into strict JSON with keys: topic, videoIdeas (array of 5 objects with title, hook, targetAudience), seoKeywords (array of 12 strings), trendingAngles (array of strings).',
      prompt: `Topic: ${topic}\n\nResearch Notes:\n${grounded.summary}`,
      signal: params.signal,
    });
    return {
      platform: 'youtube',
      operation: op,
      ...(structured.json ?? { summary: grounded.summary }),
      sources: grounded.sources,
      model: grounded.model,
    };
  }

  if (op === 'generate_video_package') {
    if (!topic) throw new Error('YouTube video package generator requires a topic.');
    const res = await runGeminiGenerate({
      model: 'gemini-4-hydrogen',
      jsonMode: true,
      systemInstruction:
        'You are a YouTube producer and SEO strategist. Return strict JSON with keys: topic, title (high CTR <= 70 chars), alternateTitles (array of 3), description (with timestamps and CTA), tags (array of 15 SEO tags), seoKeywords (array of 10), thumbnailBrief (object with visualConcept, overlayText, colorMood), script (object with hook0to30s, intro, mainSections array, outroCta).',
      prompt: `Generate a complete YouTube production and SEO package for: ${topic}`,
      signal: params.signal,
    });
    return {
      platform: 'youtube',
      operation: op,
      ...(res.json ?? { raw: res.text }),
      model: res.model,
    };
  }

  if (op === 'prepare_schedule') {
    if (!topic) throw new Error('YouTube publishing schedule requires a channel topic.');
    const res = await runGeminiGenerate({
      model: 'gemini-4-hydrogen',
      jsonMode: true,
      systemInstruction:
        'Return a strict JSON 4-week YouTube publishing schedule with keys: niche, cadence, schedule (array of objects with week, publishAtUtc, format, title, primaryKeyword, thumbnailHook).',
      prompt: `Create a 4-week YouTube long-form + Shorts publishing schedule for: ${topic}`,
      signal: params.signal,
    });
    return {
      platform: 'youtube',
      operation: op,
      ...(res.json ?? { raw: res.text }),
      model: res.model,
    };
  }

  // Real Official YouTube Data API v3 operations
  const accessToken = params.secrets?.accessToken?.trim();
  if (!accessToken) {
    throw new Error(
      'YouTube Data API OAuth Access Token is not configured. Open the Credentials tab, add a YouTube OAuth 2.0 Access Token (scopes: youtube.readonly, youtube.upload), test the connection, and assign it to this node.'
    );
  }

  const authHeaders = {
    Authorization: `Bearer ${accessToken}`,
    Accept: 'application/json',
  };

  if (op === 'get_channel_analytics') {
    const res = await fetchJsonChecked(
      'https://www.googleapis.com/youtube/v3/channels?part=snippet,statistics,contentDetails&mine=true',
      { method: 'GET', headers: authHeaders, signal: params.signal }
    );
    if (!res.ok) {
      throw new Error(`YouTube Data API channels.list failed (${res.status}): ${JSON.stringify(res.body)}`);
    }
    return {
      platform: 'youtube',
      operation: op,
      channelData: res.body,
    };
  }

  if (op === 'check_upload_status') {
    const videoId = (params.videoId || '').trim();
    if (!videoId) {
      throw new Error('YouTube check_upload_status requires a videoId.');
    }
    const res = await fetchJsonChecked(
      `https://www.googleapis.com/youtube/v3/videos?part=status,processingDetails,snippet,statistics&id=${encodeURIComponent(
        videoId
      )}`,
      { method: 'GET', headers: authHeaders, signal: params.signal }
    );
    if (!res.ok) {
      throw new Error(`YouTube videos.list failed (${res.status}): ${JSON.stringify(res.body)}`);
    }
    return {
      platform: 'youtube',
      operation: op,
      videoId,
      statusResponse: res.body,
    };
  }

  if (op === 'initiate_upload') {
    const title = (params.title || '').trim();
    if (!title) {
      throw new Error('YouTube upload initiation requires a video title.');
    }
    const metadata: Record<string, unknown> = {
      snippet: {
        title,
        description: params.description || '',
        categoryId: '24',
      },
      status: {
        privacyStatus: params.publishAt ? 'private' : params.privacyStatus || 'private',
        ...(params.publishAt ? { publishAt: params.publishAt } : {}),
      },
    };

    const res = await fetchJsonChecked(
      'https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status',
      {
        method: 'POST',
        headers: {
          ...authHeaders,
          'Content-Type': 'application/json; charset=UTF-8',
          'X-Upload-Content-Type': 'video/*',
        },
        body: JSON.stringify(metadata),
        signal: params.signal,
      }
    );

    if (!res.ok) {
      throw new Error(
        `YouTube resumable upload initiation failed (${res.status}): ${JSON.stringify(res.body)}`
      );
    }

    const uploadSessionUrl = res.headers['location'];
    if (!uploadSessionUrl) {
      throw new Error('YouTube API did not return a resumable upload session URL.');
    }

    return {
      platform: 'youtube',
      operation: op,
      uploadSessionInitialized: true,
      uploadedBytes: 0,
      uploadSessionUrl,
      metadata,
      note: 'Resumable upload session created on official YouTube Data API v3. Stream video binary bytes to uploadSessionUrl to finalize publication.',
    };
  }

  throw new Error(`Unsupported YouTube operation: ${op}`);
}

// ===================== REAL CREDENTIAL CONNECTION TESTER =====================

export async function testProviderCredential(
  provider: CredentialProvider,
  secrets: Record<string, string>
): Promise<{ ok: boolean; message: string; details?: unknown }> {
  try {
    switch (provider) {
      case 'telegram': {
        const token = secrets.botToken?.trim();
        if (!token) return { ok: false, message: 'Missing botToken field.' };
        const res = await fetchJsonChecked(`https://api.telegram.org/bot${encodeURIComponent(token)}/getMe`, {
          method: 'GET',
        });
        const body = res.body as { ok?: boolean; result?: { username?: string }; description?: string };
        if (res.ok && body?.ok) {
          return {
            ok: true,
            message: `Connected to Telegram bot @${body.result?.username || 'unknown'}.`,
            details: body.result,
          };
        }
        return {
          ok: false,
          message: `Telegram API rejected token (${res.status}): ${body?.description || JSON.stringify(body).slice(0, 180)}`,
        };
      }

      case 'gmail': {
        const token = secrets.accessToken?.trim();
        if (!token) return { ok: false, message: 'Missing Google OAuth accessToken.' };
        const res = await fetchJsonChecked('https://gmail.googleapis.com/gmail/v1/users/me/profile', {
          method: 'GET',
          headers: { Authorization: `Bearer ${token}` },
        });
        if (res.ok) {
          const email = (res.body as { emailAddress?: string })?.emailAddress;
          return { ok: true, message: `Authenticated Gmail account: ${email || 'verified'}.`, details: res.body };
        }
        return {
          ok: false,
          message: `Gmail API rejected token (${res.status}): ${JSON.stringify(res.body).slice(0, 200)}`,
        };
      }

      case 'google_sheets': {
        const token = secrets.accessToken?.trim();
        if (!token) return { ok: false, message: 'Missing Google OAuth accessToken.' };
        const res = await fetchJsonChecked(
          `https://www.googleapis.com/oauth2/v3/tokeninfo?access_token=${encodeURIComponent(token)}`,
          { method: 'GET' }
        );
        if (res.ok) {
          return { ok: true, message: 'Google OAuth token verified with Google tokeninfo.', details: res.body };
        }
        return {
          ok: false,
          message: `Google token verification failed (${res.status}): ${JSON.stringify(res.body).slice(0, 200)}`,
        };
      }

      case 'instagram': {
        const token = secrets.accessToken?.trim();
        const igUserId = secrets.igUserId?.trim();
        if (!token || !igUserId) {
          return { ok: false, message: 'Instagram Graph API requires both accessToken and igUserId.' };
        }
        const res = await fetchJsonChecked(
          `https://graph.facebook.com/v21.0/${encodeURIComponent(igUserId)}?fields=id,username&access_token=${encodeURIComponent(token)}`,
          { method: 'GET' }
        );
        if (res.ok) {
          const username = (res.body as { username?: string })?.username;
          return { ok: true, message: `Verified Instagram account @${username || igUserId}.`, details: res.body };
        }
        return {
          ok: false,
          message: `Instagram Graph API rejected credentials (${res.status}): ${JSON.stringify(res.body).slice(0, 200)}`,
        };
      }

      case 'youtube': {
        const token = secrets.accessToken?.trim();
        if (!token) return { ok: false, message: 'Missing YouTube OAuth accessToken.' };
        const res = await fetchJsonChecked(
          'https://www.googleapis.com/youtube/v3/channels?part=snippet,statistics&mine=true',
          {
            method: 'GET',
            headers: { Authorization: `Bearer ${token}` },
          }
        );
        if (res.ok) {
          const items = (res.body as { items?: Array<{ snippet?: { title?: string } }> })?.items;
          const title = items?.[0]?.snippet?.title;
          return {
            ok: true,
            message: title ? `Connected YouTube channel: ${title}.` : 'YouTube OAuth token verified.',
            details: res.body,
          };
        }
        return {
          ok: false,
          message: `YouTube Data API rejected token (${res.status}): ${JSON.stringify(res.body).slice(0, 200)}`,
        };
      }

      case 'openai_compatible': {
        const baseUrl = secrets.baseUrl?.trim();
        const apiKey = secrets.apiKey?.trim();
        if (!baseUrl || !apiKey) {
          return { ok: false, message: 'Requires both baseUrl and apiKey.' };
        }
        const safeUrl = await assertSafeExternalUrl(baseUrl);
        const res = await fetchJsonChecked(`${safeUrl.toString().replace(/\/$/, '')}/models`, {
          method: 'GET',
          headers: { Authorization: `Bearer ${apiKey}` },
        });
        if (res.ok) {
          return { ok: true, message: `External AI endpoint reachable (${safeUrl.hostname}).` };
        }
        return {
          ok: false,
          message: `External AI endpoint rejected credentials (${res.status}): ${JSON.stringify(res.body).slice(0, 200)}`,
        };
      }

      case 'http_bearer': {
        const token = secrets.token?.trim();
        const testUrl = secrets.testUrl?.trim();
        if (!token) return { ok: false, message: 'Missing bearer token / API key.' };
        if (!testUrl) {
          return {
            ok: false,
            message: 'Provide an optional testUrl (https://...) to test this HTTP Bearer credential against a real endpoint.',
          };
        }
        const safeUrl = await assertSafeExternalUrl(testUrl);
        const headerName = secrets.headerName || 'Authorization';
        const prefix = secrets.prefix ?? 'Bearer ';
        const res = await fetchJsonChecked(safeUrl.toString(), {
          method: 'GET',
          headers: { [headerName]: `${prefix}${token}` },
        });
        if (res.ok) {
          return { ok: true, message: `Endpoint ${safeUrl.hostname} returned HTTP ${res.status}.` };
        }
        return { ok: false, message: `Endpoint returned HTTP ${res.status}.` };
      }

      case 'webhook_auth': {
        const secret = secrets.secret?.trim();
        if (!secret || secret.length < 8) {
          return { ok: false, message: 'Webhook secret must be at least 8 characters.' };
        }
        return { ok: true, message: 'Webhook secret validated locally (ready for X-Webhook-Secret header verification).' };
      }

      default:
        return { ok: false, message: `Unknown provider: ${provider}` };
    }
  } catch (err) {
    return {
      ok: false,
      message: err instanceof Error ? err.message : String(err),
    };
  }
}
