require('dotenv').config();
const crypto = require('crypto');
const express = require('express');
const path = require('path');
const OpenAI = require('openai');

const app = express();
const PORT = process.env.PORT || 3000;

app.set('trust proxy', 1);
app.use(express.static(path.join(__dirname, 'public')));

app.use('/api', (req, res, next) => {
  const requestId = `req_${crypto.randomBytes(4).toString('hex')}`;
  req.requestId = requestId;
  res.set('X-Request-Id', requestId);
  next();
});

app.use('/api/webhooks/verify', express.text({ type: ['application/json', 'text/plain'], limit: '32kb' }));
app.use(express.json({ limit: '32kb' }));

function createRateLimiter({ windowMs, max }) {
  const hits = new Map();

  return (req, res, next) => {
    const now = Date.now();
    const key = req.ip || 'unknown';

    if (hits.size > 1000) {
      for (const [ip, entry] of hits) {
        if (now > entry.resetAt) hits.delete(ip);
      }
    }

    let entry = hits.get(key);
    if (!entry || now > entry.resetAt) {
      entry = { count: 0, resetAt: now + windowMs };
      hits.set(key, entry);
    }

    entry.count += 1;
    const remaining = Math.max(0, max - entry.count);
    res.set('X-RateLimit-Limit', String(max));
    res.set('X-RateLimit-Remaining', String(remaining));
    res.set('X-RateLimit-Reset', String(Math.ceil(entry.resetAt / 1000)));

    if (entry.count > max) {
      const retryAfterSec = Math.max(1, Math.ceil((entry.resetAt - now) / 1000));
      res.set('Retry-After', String(retryAfterSec));
      return res.status(429).json({ error: 'Too many requests. Please try again shortly.' });
    }

    next();
  };
}

const searchRateLimiter = createRateLimiter({ windowMs: 60 * 1000, max: 30 });
const chatRateLimiter = createRateLimiter({ windowMs: 60 * 1000, max: 20 });
const webhookRateLimiter = createRateLimiter({ windowMs: 60 * 1000, max: 40 });

async function parseJsonSafe(response) {
  const text = await response.text();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

app.get('/health', (req, res) => {
  res.status(200).json({ status: 'ok' });
});

app.get('/resume', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'resume.html'));
});

let spotifyToken = null;
let tokenExpiry = 0;

function resetSpotifyTokenCache() {
  spotifyToken = null;
  tokenExpiry = 0;
}

async function getSpotifyToken(forceRefresh = false) {
  if (!forceRefresh && spotifyToken && Date.now() < tokenExpiry) {
    return { token: spotifyToken, cacheStatus: 'HIT' };
  }

  const clientId = process.env.SPOTIFY_CLIENT_ID;
  const clientSecret = process.env.SPOTIFY_CLIENT_SECRET;

  if (!clientId || !clientSecret) {
    throw new Error('Spotify credentials not configured');
  }

  const credentials = Buffer.from(`${clientId}:${clientSecret}`).toString('base64');

  const response = await fetch('https://accounts.spotify.com/api/token', {
    method: 'POST',
    headers: {
      'Authorization': `Basic ${credentials}`,
      'Content-Type': 'application/x-www-form-urlencoded'
    },
    body: 'grant_type=client_credentials'
  });

  const data = await parseJsonSafe(response);

  if (!response.ok || !data?.access_token) {
    const detail = data?.error_description || data?.error || `HTTP ${response.status}`;
    throw new Error(`Spotify auth failed: ${detail}`);
  }

  spotifyToken = data.access_token;
  tokenExpiry = Date.now() + (data.expires_in * 1000) - 60000;

  return { token: spotifyToken, cacheStatus: forceRefresh ? 'REFRESHED' : 'MISS' };
}

app.get('/api/spotify/search', searchRateLimiter, async (req, res) => {
  try {
    const rawQuery = req.query.q;
    if (typeof rawQuery !== 'string' || !rawQuery.trim()) {
      return res.status(400).json({ error: 'Search query is required' });
    }

    const query = rawQuery.trim();
    if (query.length > 200) {
      return res.status(400).json({ error: 'Search query is too long (max 200 characters)' });
    }

    if (!process.env.SPOTIFY_CLIENT_ID || !process.env.SPOTIFY_CLIENT_SECRET) {
      return res.status(503).json({ error: 'Spotify API is not configured' });
    }

    const searchUrl = `https://api.spotify.com/v1/search?q=${encodeURIComponent(query)}&type=track,artist&limit=10`;
    const upstreamStart = Date.now();

    let { token, cacheStatus } = await getSpotifyToken();
    let searchResponse = await fetch(searchUrl, {
      headers: { 'Authorization': `Bearer ${token}` }
    });

    if (searchResponse.status === 401) {
      resetSpotifyTokenCache();
      ({ token, cacheStatus } = await getSpotifyToken(true));
      searchResponse = await fetch(searchUrl, {
        headers: { 'Authorization': `Bearer ${token}` }
      });
    }

    const upstreamLatencyMs = Math.max(0, Date.now() - upstreamStart);
    res.set('X-Token-Cache', cacheStatus);
    res.set('X-Upstream-Latency-Ms', String(upstreamLatencyMs));
    res.set('X-Upstream-Status', String(searchResponse.status));

    const searchData = await parseJsonSafe(searchResponse);

    if (!searchResponse.ok || !searchData) {
      console.error('Spotify search failed:', searchResponse.status, searchData);
      const status = searchResponse.status === 429 ? 429 : 502;
      return res.status(status).json({
        error: status === 429
          ? 'Spotify rate limit reached. Please try again shortly.'
          : 'Spotify search failed. Please try again.'
      });
    }

    res.json(searchData);
  } catch (error) {
    console.error('Error searching Spotify:', error);
    res.status(500).json({ error: 'Failed to search Spotify. Please try again.' });
  }
});

let openaiClient = null;
let cachedOpenAIKey = null;

function getOpenAIClient() {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) return null;

  if (!openaiClient || cachedOpenAIKey !== apiKey) {
    openaiClient = new OpenAI({ apiKey });
    cachedOpenAIKey = apiKey;
  }

  return openaiClient;
}

const BASE_SYSTEM_PROMPT = `You are the engineering lead at a fictional enterprise partner called Melodia Inc.
Your Spotify webhook integration is broken and you need help from a Solutions Engineer.
Respond in character — frustrated, technical, but cooperative. Give clues gradually; do not reveal everything at once.

Core incident facts (reveal gradually only when the SE asks the right discovery questions):
- Symptom: Webhook deliveries and downstream Spotify metadata lookups started failing with HTTP 401/500 spikes last week.
- Signature & replay checks: If the SE asks about X-Webhook-Signature (t=<unix>,v1=<hex>), HMAC-SHA256, timingSafeEqual, raw request bodies, or the ±300s replay window, confirm your webhook receiver passes HMAC verification on valid signed payloads (though a junior dev briefly tripped over express.json() mutating the raw body during debugging, which you fixed using raw body verification).
- HTTP telemetry: If the SE asks for logs, headers, or metrics, mention you can share X-Request-Id values, latency spikes, rate-limit headroom (X-RateLimit-Remaining), and that your OAuth token cache is stuck returning stale credentials instead of refreshing (X-Token-Cache never flips to REFRESHED).
- True root cause: An expired OAuth token left over from the Spotify OAuth migration in November 2025. Your service is still presenting the legacy token when calling Spotify APIs after receiving webhooks.
- If live SE Playground test telemetry is attached below, naturally reference those exact recent test results (e.g., a 401 signature_mismatch, 400 timestamp_expired replay test, 200 verified webhook, or Explorer X-Token-Cache / X-Request-Id) when relevant to what the SE asks.`;

const ALLOWED_TOKEN_CACHE = new Set(['HIT', 'MISS', 'REFRESHED']);
const ALLOWED_WEBHOOK_REASONS = new Set([
  'verified',
  'signature_mismatch',
  'timestamp_expired',
  'invalid_header',
  'empty_body',
  'invalid_json'
]);
const ALLOWED_WEBHOOK_EVENTS = new Set([
  'playlist.updated',
  'subscription.renewed',
  'oauth.token_revoked'
]);
const REQUEST_ID_RE = /^req_[0-9a-f]{8}$/;

function sanitizePlaygroundContext(raw) {
  if (!raw || typeof raw !== 'object') return null;

  const lines = [];

  if (raw.explorer && typeof raw.explorer === 'object') {
    const status = Number(raw.explorer.status);
    const cache = ALLOWED_TOKEN_CACHE.has(raw.explorer.tokenCache) ? raw.explorer.tokenCache : null;
    const reqId = typeof raw.explorer.requestId === 'string' && REQUEST_ID_RE.test(raw.explorer.requestId)
      ? raw.explorer.requestId
      : null;

    if (Number.isInteger(status) && status >= 100 && status <= 599) {
      const parts = [`status=${status}`];
      if (cache) parts.push(`X-Token-Cache=${cache}`);
      if (reqId) parts.push(`X-Request-Id=${reqId}`);
      lines.push(`- Live API Explorer last call: ${parts.join(', ')}`);
    }
  }

  if (raw.webhook && typeof raw.webhook === 'object') {
    const status = Number(raw.webhook.status);
    const reason = ALLOWED_WEBHOOK_REASONS.has(raw.webhook.reason) ? raw.webhook.reason : null;
    const eventType = ALLOWED_WEBHOOK_EVENTS.has(raw.webhook.eventType) ? raw.webhook.eventType : null;
    const reqId = typeof raw.webhook.requestId === 'string' && REQUEST_ID_RE.test(raw.webhook.requestId)
      ? raw.webhook.requestId
      : null;

    if (Number.isInteger(status) && status >= 100 && status <= 599) {
      const parts = [`status=${status}`];
      if (reason) parts.push(`result=${reason}`);
      if (eventType) parts.push(`event=${eventType}`);
      if (reqId) parts.push(`X-Request-Id=${reqId}`);
      lines.push(`- Webhook Signature Debugger last test: ${parts.join(', ')}`);
    }
  }

  return lines.length > 0 ? lines.join('\n') : null;
}

function buildChatSystemPrompt(playgroundContext) {
  const telemetrySummary = sanitizePlaygroundContext(playgroundContext);
  const content = telemetrySummary
    ? `${BASE_SYSTEM_PROMPT}\n\nRecent SE Playground test telemetry run by the SE during this session:\n${telemetrySummary}`
    : BASE_SYSTEM_PROMPT;

  return { role: 'system', content };
}

const VALID_ROLES = new Set(['user', 'assistant']);
const MAX_HISTORY = 40;
const MAX_MESSAGE_LENGTH = 1000;
const MAX_HISTORY_ITEM_LENGTH = 2000;

app.post('/api/chat', chatRateLimiter, async (req, res) => {
  try {
    const { message, history, playgroundContext } = req.body || {};

    if (typeof message !== 'string' || !message.trim()) {
      return res.status(400).json({ error: 'Message must be a non-empty string' });
    }

    const trimmedMessage = message.trim();
    if (trimmedMessage.length > MAX_MESSAGE_LENGTH) {
      return res.status(400).json({
        error: `Message is too long (max ${MAX_MESSAGE_LENGTH} characters)`
      });
    }

    const openai = getOpenAIClient();
    if (!openai) {
      return res.status(503).json({ error: 'AI service is not configured' });
    }

    const rawHistory = Array.isArray(history) ? history : [];
    const messages = rawHistory
      .filter(m => m && VALID_ROLES.has(m.role) && typeof m.content === 'string' && m.content.trim())
      .slice(-MAX_HISTORY)
      .map(m => ({
        role: m.role,
        content: m.content.slice(0, MAX_HISTORY_ITEM_LENGTH)
      }));
    messages.push({ role: 'user', content: trimmedMessage });

    const systemPrompt = buildChatSystemPrompt(playgroundContext);

    const response = await openai.chat.completions.create({
      model: 'gpt-4o-mini',
      messages: [systemPrompt, ...messages],
      max_tokens: 400
    });

    const reply = response.choices?.[0]?.message?.content?.trim();
    if (!reply) {
      return res.status(502).json({ error: 'Received an empty response from AI service.' });
    }

    messages.push({ role: 'assistant', content: reply });

    res.json({ message: reply, history: messages.slice(-MAX_HISTORY) });
  } catch (error) {
    console.error('Error calling OpenAI:', error);
    res.status(500).json({ error: 'Failed to generate response. Please try again.' });
  }
});

const WEBHOOK_DEMO_SECRET = process.env.WEBHOOK_DEMO_SECRET || 'whsec_se_playground_demo_2026';
const WEBHOOK_TOLERANCE_SEC = 300;
const MAX_WEBHOOK_PAYLOAD_LENGTH = 16000;

function computeWebhookSignature(timestamp, rawBody) {
  return crypto
    .createHmac('sha256', WEBHOOK_DEMO_SECRET)
    .update(`${timestamp}.${rawBody}`, 'utf8')
    .digest('hex');
}

function parseWebhookSignatureHeader(headerValue) {
  if (typeof headerValue !== 'string' || !headerValue.trim()) return null;

  const parts = {};
  for (const segment of headerValue.split(',')) {
    const idx = segment.indexOf('=');
    if (idx === -1) continue;
    const key = segment.slice(0, idx).trim();
    const value = segment.slice(idx + 1).trim();
    if (key && value) parts[key] = value;
  }

  if (!/^\d+$/.test(parts.t || '') || !/^[0-9a-f]{64}$/i.test(parts.v1 || '')) {
    return null;
  }

  return {
    timestamp: Number(parts.t),
    signature: parts.v1.toLowerCase()
  };
}

app.post('/api/webhooks/sign', webhookRateLimiter, (req, res) => {
  const { payload, timestampOffsetSec } = req.body || {};

  if (typeof payload !== 'string' || !payload.trim()) {
    return res.status(400).json({ error: 'Payload must be a non-empty raw JSON string' });
  }

  if (payload.length > MAX_WEBHOOK_PAYLOAD_LENGTH) {
    return res.status(400).json({ error: `Payload is too long (max ${MAX_WEBHOOK_PAYLOAD_LENGTH} characters)` });
  }

  const offset = Number.isFinite(Number(timestampOffsetSec))
    ? Math.trunc(Number(timestampOffsetSec))
    : 0;
  const timestamp = Math.floor(Date.now() / 1000) + offset;
  const signature = computeWebhookSignature(timestamp, payload);

  res.json({
    timestamp,
    signatureHeader: `t=${timestamp},v1=${signature}`,
    algorithm: 'HMAC-SHA256',
    toleranceSec: WEBHOOK_TOLERANCE_SEC,
    requestId: req.requestId
  });
});

app.post('/api/webhooks/verify', webhookRateLimiter, (req, res) => {
  const rawBody = typeof req.body === 'string' ? req.body : '';
  const signatureHeader = req.get('X-Webhook-Signature') || '';

  if (!rawBody.trim()) {
    res.set('X-Webhook-Verified', 'false');
    return res.status(400).json({
      verified: false,
      reason: 'empty_body',
      error: 'Webhook request body cannot be empty.',
      checks: { headerFormat: false, replayWindow: false, signatureMatch: false },
      requestId: req.requestId
    });
  }

  const parsedHeader = parseWebhookSignatureHeader(signatureHeader);
  if (!parsedHeader) {
    res.set('X-Webhook-Verified', 'false');
    return res.status(400).json({
      verified: false,
      reason: 'invalid_header',
      error: 'Missing or malformed X-Webhook-Signature header. Expected format: t=<unix_sec>,v1=<64_hex_chars>.',
      checks: { headerFormat: false, replayWindow: false, signatureMatch: false },
      requestId: req.requestId
    });
  }

  const nowSec = Math.floor(Date.now() / 1000);
  const ageSeconds = nowSec - parsedHeader.timestamp;
  res.set('X-Webhook-Age-Sec', String(ageSeconds));

  if (Math.abs(ageSeconds) > WEBHOOK_TOLERANCE_SEC) {
    res.set('X-Webhook-Verified', 'false');
    return res.status(400).json({
      verified: false,
      reason: 'timestamp_expired',
      error: `Timestamp outside ±${WEBHOOK_TOLERANCE_SEC}s replay protection window (delta: ${ageSeconds}s).`,
      timestamp: parsedHeader.timestamp,
      ageSeconds,
      toleranceSec: WEBHOOK_TOLERANCE_SEC,
      checks: { headerFormat: true, replayWindow: false, signatureMatch: false },
      requestId: req.requestId
    });
  }

  const expectedHex = computeWebhookSignature(parsedHeader.timestamp, rawBody);
  const expectedBuf = Buffer.from(expectedHex, 'hex');
  const providedBuf = Buffer.from(parsedHeader.signature, 'hex');
  const signatureMatch = expectedBuf.length === providedBuf.length
    && crypto.timingSafeEqual(expectedBuf, providedBuf);

  if (!signatureMatch) {
    res.set('X-Webhook-Verified', 'false');
    return res.status(401).json({
      verified: false,
      reason: 'signature_mismatch',
      error: 'HMAC-SHA256 signature mismatch. The raw payload was altered after signing or signed with a different secret.',
      timestamp: parsedHeader.timestamp,
      ageSeconds,
      algorithm: 'HMAC-SHA256',
      timingSafe: true,
      checks: { headerFormat: true, replayWindow: true, signatureMatch: false },
      requestId: req.requestId
    });
  }

  let eventType = 'unknown';
  try {
    const parsedBody = JSON.parse(rawBody);
    if (parsedBody && typeof parsedBody.event === 'string') {
      eventType = parsedBody.event;
    }
  } catch {
    res.set('X-Webhook-Verified', 'false');
    return res.status(400).json({
      verified: false,
      reason: 'invalid_json',
      error: 'Signature matched, but raw body is not valid JSON.',
      timestamp: parsedHeader.timestamp,
      ageSeconds,
      checks: { headerFormat: true, replayWindow: true, signatureMatch: true },
      requestId: req.requestId
    });
  }

  res.set('X-Webhook-Verified', 'true');
  return res.status(200).json({
    verified: true,
    eventType,
    timestamp: parsedHeader.timestamp,
    ageSeconds,
    toleranceSec: WEBHOOK_TOLERANCE_SEC,
    algorithm: 'HMAC-SHA256',
    timingSafe: true,
    rawByteLength: Buffer.byteLength(rawBody, 'utf8'),
    checks: { headerFormat: true, replayWindow: true, signatureMatch: true },
    requestId: req.requestId
  });
});

if (require.main === module) {
  app.listen(PORT, () => {
    console.log(`Server running on http://localhost:${PORT}`);
  });
}

app.resetSpotifyTokenCache = resetSpotifyTokenCache;
app.buildChatSystemPrompt = buildChatSystemPrompt;

module.exports = app;
