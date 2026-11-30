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

const SYSTEM_PROMPT = {
  role: 'system',
  content: `You are a fictional enterprise partner called Melodia Inc.
Your Spotify webhook integration is broken and you need help from a Solutions Engineer.
Respond in character — frustrated but cooperative. When the SE asks the right questions,
reveal that the root cause is an expired OAuth token from the Spotify OAuth migration
in November 2025. Give clues gradually, don't reveal everything at once.`
};

const VALID_ROLES = new Set(['user', 'assistant']);
const MAX_HISTORY = 40;
const MAX_MESSAGE_LENGTH = 1000;
const MAX_HISTORY_ITEM_LENGTH = 2000;

app.post('/api/chat', chatRateLimiter, async (req, res) => {
  try {
    const { message, history } = req.body || {};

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

    const response = await openai.chat.completions.create({
      model: 'gpt-4o-mini',
      messages: [SYSTEM_PROMPT, ...messages],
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

module.exports = app;
