const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');

const app = require('../server');

function startTestServer() {
  return new Promise((resolve) => {
    const server = http.createServer(app);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({
        server,
        baseUrl: `http://127.0.0.1:${port}`
      });
    });
  });
}

function makeMockResponse(status, body) {
  const payload = typeof body === 'string' ? body : JSON.stringify(body);
  return {
    ok: status >= 200 && status < 300,
    status,
    async text() {
      return payload;
    }
  };
}

test('GET /health returns 200 ok', async () => {
  const { server, baseUrl } = await startTestServer();
  try {
    const res = await fetch(`${baseUrl}/health`);
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { status: 'ok' });
  } finally {
    server.close();
  }
});

test('GET /api/spotify/search validates missing query and emits request ID + rate-limit headers', async () => {
  const { server, baseUrl } = await startTestServer();
  try {
    const res = await fetch(`${baseUrl}/api/spotify/search`);
    assert.equal(res.status, 400);
    assert.match(res.headers.get('x-request-id') || '', /^req_[0-9a-f]{8}$/);
    assert.equal(res.headers.get('x-ratelimit-limit'), '30');
    assert.ok(Number(res.headers.get('x-ratelimit-remaining')) <= 29);
    assert.ok(res.headers.get('x-ratelimit-reset'));

    const body = await res.json();
    assert.equal(body.error, 'Search query is required');
  } finally {
    server.close();
  }
});

test('GET /api/spotify/search emits OAuth cache telemetry (MISS -> HIT -> REFRESHED on 401)', async () => {
  const originalFetch = global.fetch;
  const originalClientId = process.env.SPOTIFY_CLIENT_ID;
  const originalClientSecret = process.env.SPOTIFY_CLIENT_SECRET;

  process.env.SPOTIFY_CLIENT_ID = 'test-client-id';
  process.env.SPOTIFY_CLIENT_SECRET = 'test-client-secret';
  app.resetSpotifyTokenCache();

  const { server, baseUrl } = await startTestServer();
  let tokenCalls = 0;
  let forceUnauthorizedOnce = false;

  global.fetch = async (url, options) => {
    const urlStr = String(url);
    if (urlStr.startsWith(baseUrl)) {
      return originalFetch(url, options);
    }

    if (urlStr === 'https://accounts.spotify.com/api/token') {
      tokenCalls += 1;
      return makeMockResponse(200, {
        access_token: `mock-token-${tokenCalls}`,
        expires_in: 3600
      });
    }

    if (urlStr.startsWith('https://api.spotify.com/v1/search')) {
      if (forceUnauthorizedOnce) {
        forceUnauthorizedOnce = false;
        return makeMockResponse(401, { error: { status: 401, message: 'Expired token' } });
      }
      return makeMockResponse(200, {
        tracks: { items: [{ name: 'Around the World', artists: [{ name: 'Daft Punk' }], album: { images: [] } }] },
        artists: { items: [] }
      });
    }

    throw new Error(`Unexpected upstream URL: ${urlStr}`);
  };

  try {
    // 1st call -> OAuth cache MISS
    const res1 = await originalFetch(`${baseUrl}/api/spotify/search?q=daft+punk`);
    assert.equal(res1.status, 200);
    assert.equal(res1.headers.get('x-token-cache'), 'MISS');
    assert.equal(res1.headers.get('x-upstream-status'), '200');
    assert.match(res1.headers.get('x-upstream-latency-ms') || '', /^\d+$/);
    assert.match(res1.headers.get('x-request-id') || '', /^req_[0-9a-f]{8}$/);
    assert.equal(tokenCalls, 1);

    // 2nd call -> OAuth cache HIT (no extra token request)
    const res2 = await originalFetch(`${baseUrl}/api/spotify/search?q=daft+punk`);
    assert.equal(res2.status, 200);
    assert.equal(res2.headers.get('x-token-cache'), 'HIT');
    assert.equal(tokenCalls, 1);

    // 3rd call -> upstream 401 forces refresh -> REFRESHED
    forceUnauthorizedOnce = true;
    const res3 = await originalFetch(`${baseUrl}/api/spotify/search?q=daft+punk`);
    assert.equal(res3.status, 200);
    assert.equal(res3.headers.get('x-token-cache'), 'REFRESHED');
    assert.equal(tokenCalls, 2);
  } finally {
    global.fetch = originalFetch;
    if (originalClientId === undefined) delete process.env.SPOTIFY_CLIENT_ID;
    else process.env.SPOTIFY_CLIENT_ID = originalClientId;
    if (originalClientSecret === undefined) delete process.env.SPOTIFY_CLIENT_SECRET;
    else process.env.SPOTIFY_CLIENT_SECRET = originalClientSecret;
    app.resetSpotifyTokenCache();
    server.close();
  }
});

test('POST /api/chat validates empty message and returns telemetry headers', async () => {
  const { server, baseUrl } = await startTestServer();
  try {
    const res = await fetch(`${baseUrl}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: '   ' })
    });
    assert.equal(res.status, 400);
    assert.match(res.headers.get('x-request-id') || '', /^req_[0-9a-f]{8}$/);
    assert.equal(res.headers.get('x-ratelimit-limit'), '20');
  } finally {
    server.close();
  }
});
