const searchInput = document.getElementById('search-input');
const searchBtn = document.getElementById('search-btn');
const resultsContainer = document.getElementById('results-container');
const jsonContainer = document.getElementById('json-container');
const toggleJsonBtn = document.getElementById('toggle-json');
const copyJsonBtn = document.getElementById('copy-json-btn');
const copyCurlBtn = document.getElementById('copy-curl-btn');
const exportPostmanBtn = document.getElementById('export-postman-btn');
const telemetryStatus = document.getElementById('telemetry-status');
const telemetryLatency = document.getElementById('telemetry-latency');
const telemetryCache = document.getElementById('telemetry-cache');
const telemetryRateLimit = document.getElementById('telemetry-ratelimit');
const telemetryRequestId = document.getElementById('telemetry-request-id');

let isJsonVisible = false;
let isSearching = false;
let lastQuery = '';
let lastRawJson = '';
const livePlaygroundContext = {
    explorer: null,
    webhook: null
};

searchBtn.addEventListener('click', performSearch);
searchInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') performSearch();
});

toggleJsonBtn.addEventListener('click', () => {
    isJsonVisible = !isJsonVisible;
    jsonContainer.classList.toggle('hidden', !isJsonVisible);
    toggleJsonBtn.textContent = isJsonVisible ? 'Hide JSON' : 'Show JSON';
});

async function copyTextWithFeedback(text, button, successLabel) {
    try {
        await navigator.clipboard.writeText(text);
    } catch {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.setAttribute('readonly', '');
        ta.style.position = 'absolute';
        ta.style.left = '-9999px';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
    }

    const originalLabel = button.dataset.originalLabel || button.textContent;
    button.dataset.originalLabel = originalLabel;
    button.textContent = successLabel;
    clearTimeout(button._feedbackTimer);
    button._feedbackTimer = setTimeout(() => {
        button.textContent = originalLabel;
    }, 1600);
}

function getActiveQuery() {
    return (searchInput.value.trim() || lastQuery || 'Daft Punk');
}

function buildCurlCommand(query) {
    const encoded = encodeURIComponent(query);
    return [
        `curl -i -G "https://api.spotify.com/v1/search" \\`,
        `  --data-urlencode "q=${query.replace(/"/g, '\\"')}" \\`,
        `  --data-urlencode "type=track,artist" \\`,
        `  --data-urlencode "limit=10" \\`,
        `  -H "Authorization: Bearer <YOUR_SPOTIFY_ACCESS_TOKEN>"`,
        ``,
        `# Or hit this app's proxy endpoint directly:`,
        `curl -i "${window.location.origin}/api/spotify/search?q=${encoded}"`
    ].join('\n');
}

function buildPostmanCollection(query) {
    return {
        info: {
            name: 'SE Playground — Spotify API Integration',
            description: 'Generated from SE Playground by Halil Aybar. Run step 1 to fetch an OAuth 2.0 Client Credentials token, then run step 2 to search the Spotify catalog.',
            schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json'
        },
        variable: [
            { key: 'spotify_client_id', value: '<YOUR_SPOTIFY_CLIENT_ID>' },
            { key: 'spotify_client_secret', value: '<YOUR_SPOTIFY_CLIENT_SECRET>' },
            { key: 'spotify_access_token', value: '<PASTE_ACCESS_TOKEN_FROM_STEP_1>' },
            { key: 'search_query', value: query }
        ],
        item: [
            {
                name: '1. Get OAuth 2.0 Token (Client Credentials)',
                request: {
                    method: 'POST',
                    header: [
                        { key: 'Content-Type', value: 'application/x-www-form-urlencoded' }
                    ],
                    auth: {
                        type: 'basic',
                        basic: [
                            { key: 'username', value: '{{spotify_client_id}}', type: 'string' },
                            { key: 'password', value: '{{spotify_client_secret}}', type: 'string' }
                        ]
                    },
                    body: {
                        mode: 'urlencoded',
                        urlencoded: [
                            { key: 'grant_type', value: 'client_credentials', type: 'text' }
                        ]
                    },
                    url: {
                        raw: 'https://accounts.spotify.com/api/token',
                        protocol: 'https',
                        host: ['accounts', 'spotify', 'com'],
                        path: ['api', 'token']
                    }
                }
            },
            {
                name: '2. Search Spotify Catalog',
                request: {
                    method: 'GET',
                    header: [
                        { key: 'Authorization', value: 'Bearer {{spotify_access_token}}' }
                    ],
                    url: {
                        raw: `https://api.spotify.com/v1/search?q={{search_query}}&type=track,artist&limit=10`,
                        protocol: 'https',
                        host: ['api', 'spotify', 'com'],
                        path: ['v1', 'search'],
                        query: [
                            { key: 'q', value: '{{search_query}}' },
                            { key: 'type', value: 'track,artist' },
                            { key: 'limit', value: '10' }
                        ]
                    }
                }
            }
        ]
    };
}

copyCurlBtn.addEventListener('click', () => {
    const cmd = buildCurlCommand(getActiveQuery());
    copyTextWithFeedback(cmd, copyCurlBtn, 'Copied cURL!');
});

exportPostmanBtn.addEventListener('click', () => {
    const collection = buildPostmanCollection(getActiveQuery());
    const blob = new Blob([JSON.stringify(collection, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'se-playground-spotify.postman_collection.json';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);

    const originalLabel = exportPostmanBtn.dataset.originalLabel || exportPostmanBtn.textContent;
    exportPostmanBtn.dataset.originalLabel = originalLabel;
    exportPostmanBtn.textContent = 'Exported!';
    clearTimeout(exportPostmanBtn._feedbackTimer);
    exportPostmanBtn._feedbackTimer = setTimeout(() => {
        exportPostmanBtn.textContent = originalLabel;
    }, 1600);
});

copyJsonBtn.addEventListener('click', () => {
    if (!lastRawJson) return;
    copyTextWithFeedback(lastRawJson, copyJsonBtn, 'Copied JSON!');
});

function updateTelemetry({ status, statusText, totalMs, upstreamMs, tokenCache, rateRemaining, rateLimit, requestId }) {
    const label = status ? `${status}${statusText ? ` ${statusText}` : ''}` : 'NETWORK ERR';
    telemetryStatus.textContent = label;
    telemetryStatus.className = 'telemetry-pill ' + (
        status >= 200 && status < 300
            ? 'telemetry-ok'
            : status >= 400 && status < 500
                ? 'telemetry-warn'
                : 'telemetry-error'
    );

    if (upstreamMs !== null && upstreamMs !== undefined) {
        telemetryLatency.textContent = `${upstreamMs}ms upstream (${totalMs}ms total)`;
    } else if (totalMs !== null && totalMs !== undefined) {
        telemetryLatency.textContent = `${totalMs}ms`;
    } else {
        telemetryLatency.textContent = '—';
    }

    telemetryCache.textContent = tokenCache || '—';
    telemetryRateLimit.textContent = (rateRemaining !== null && rateLimit !== null)
        ? `${rateRemaining}/${rateLimit} left`
        : '—';
    telemetryRequestId.textContent = requestId || '—';

    if (status) {
        livePlaygroundContext.explorer = {
            status,
            tokenCache: tokenCache || null,
            requestId: requestId || null
        };
    }
}

async function readJsonResponse(response) {
    const text = await response.text();
    if (!text) return null;
    try {
        return JSON.parse(text);
    } catch {
        return null;
    }
}

function setResultsMessage(message) {
    resultsContainer.replaceChildren();
    const p = document.createElement('p');
    p.className = 'empty-state';
    p.textContent = message;
    resultsContainer.appendChild(p);
}

function createResultCard({ imageUrl, fallbackIcon, name, subtitle, typeLabel }) {
    const card = document.createElement('div');
    card.className = 'result-card';

    if (imageUrl) {
        const img = document.createElement('img');
        img.src = imageUrl;
        img.alt = name;
        img.loading = 'lazy';
        img.className = 'result-image';
        card.appendChild(img);
    } else {
        const placeholder = document.createElement('div');
        placeholder.className = 'result-image result-image-placeholder';
        placeholder.setAttribute('aria-hidden', 'true');
        placeholder.textContent = fallbackIcon;
        card.appendChild(placeholder);
    }

    const info = document.createElement('div');
    info.className = 'result-info';

    const nameEl = document.createElement('div');
    nameEl.className = 'result-name';
    nameEl.textContent = name;

    const artistEl = document.createElement('div');
    artistEl.className = 'result-artist';
    artistEl.textContent = subtitle;

    const typeEl = document.createElement('div');
    typeEl.className = 'result-type';
    typeEl.textContent = typeLabel;

    info.append(nameEl, artistEl, typeEl);
    card.appendChild(info);

    return card;
}

async function performSearch() {
    if (isSearching) return;

    const query = searchInput.value.trim();

    if (!query) {
        setResultsMessage('Please enter a search query');
        return;
    }

    lastQuery = query;
    isSearching = true;
    searchBtn.disabled = true;
    searchInput.disabled = true;
    searchBtn.textContent = 'Searching...';
    setResultsMessage('Loading...');

    const startedAt = performance.now();
    let receivedHttpResponse = false;

    try {
        const searchResponse = await fetch(`/api/spotify/search?q=${encodeURIComponent(query)}`);
        receivedHttpResponse = true;
        const totalMs = Math.round(performance.now() - startedAt);
        const searchData = await readJsonResponse(searchResponse);

        updateTelemetry({
            status: searchResponse.status,
            statusText: searchResponse.statusText,
            totalMs,
            upstreamMs: searchResponse.headers.get('X-Upstream-Latency-Ms'),
            tokenCache: searchResponse.headers.get('X-Token-Cache'),
            rateRemaining: searchResponse.headers.get('X-RateLimit-Remaining'),
            rateLimit: searchResponse.headers.get('X-RateLimit-Limit'),
            requestId: searchResponse.headers.get('X-Request-Id')
        });

        if (!searchResponse.ok) {
            throw new Error(searchData?.error || 'Search failed');
        }

        displayResults(searchData);
        displayJSON(searchData);

    } catch (error) {
        console.error('Search error:', error);
        if (!receivedHttpResponse) {
            updateTelemetry({
                status: 0,
                statusText: '',
                totalMs: Math.round(performance.now() - startedAt),
                upstreamMs: null,
                tokenCache: null,
                rateRemaining: null,
                rateLimit: null,
                requestId: null
            });
        }
        setResultsMessage(`Error: ${error.message}`);
    } finally {
        isSearching = false;
        searchBtn.disabled = false;
        searchInput.disabled = false;
        searchBtn.textContent = 'Search';
    }
}

function displayResults(data) {
    const tracks = data?.tracks?.items || [];
    const artists = data?.artists?.items || [];

    if (tracks.length === 0 && artists.length === 0) {
        setResultsMessage('No results found');
        return;
    }

    const fragment = document.createDocumentFragment();

    tracks.forEach(track => {
        const imageUrl = track.album?.images?.[0]?.url || '';
        const artistNames = (track.artists || []).map(a => a.name).join(', ');

        fragment.appendChild(createResultCard({
            imageUrl,
            fallbackIcon: '🎵',
            name: track.name || 'Untitled Track',
            subtitle: artistNames || 'Unknown Artist',
            typeLabel: '🎵 Track'
        }));
    });

    artists.forEach(artist => {
        const imageUrl = artist.images?.[0]?.url || '';
        const followers = artist.followers?.total?.toLocaleString() || '0';

        fragment.appendChild(createResultCard({
            imageUrl,
            fallbackIcon: '👤',
            name: artist.name || 'Unknown Artist',
            subtitle: `${followers} followers`,
            typeLabel: '👤 Artist'
        }));
    });

    resultsContainer.replaceChildren(fragment);
}

function displayJSON(data) {
    lastRawJson = JSON.stringify(data, null, 2);
    jsonContainer.textContent = lastRawJson;
    copyJsonBtn.disabled = false;
}

const chatMessages = document.getElementById('chat-messages');
const chatInput = document.getElementById('chat-input');
const sendBtn = document.getElementById('send-btn');
const resetChatBtn = document.getElementById('reset-chat-btn');
const starterChips = document.querySelectorAll('.starter-chip');

const initialGreeting = chatMessages.querySelector('.assistant-message .message-content')?.textContent?.trim();
let chatHistory = initialGreeting
    ? [{ role: 'assistant', content: initialGreeting }]
    : [];
let isSending = false;

sendBtn.addEventListener('click', sendMessage);
chatInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') sendMessage();
});

starterChips.forEach(chip => {
    chip.addEventListener('click', () => {
        if (isSending) return;
        const prompt = chip.getAttribute('data-prompt');
        if (!prompt) return;
        chatInput.value = prompt;
        sendMessage();
    });
});

if (resetChatBtn) {
    resetChatBtn.addEventListener('click', () => {
        if (isSending) return;
        chatMessages.replaceChildren();
        chatHistory = [];
        if (initialGreeting) {
            addMessageToChat('assistant', initialGreeting);
            chatHistory.push({ role: 'assistant', content: initialGreeting });
        }
        chatInput.focus();
    });
}

async function sendMessage() {
    if (isSending) return;

    const message = chatInput.value.trim();

    if (!message) return;

    isSending = true;
    addMessageToChat('user', message);
    chatInput.value = '';
    sendBtn.disabled = true;
    chatInput.disabled = true;

    const typingBubble = addTypingIndicator();

    try {
        const response = await fetch('/api/chat', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({
                message: message,
                history: chatHistory,
                playgroundContext: livePlaygroundContext
            })
        });

        const data = await readJsonResponse(response);

        if (!response.ok) {
            throw new Error(data?.error || 'Chat request failed');
        }

        chatHistory = data.history || chatHistory;
        typingBubble.remove();
        addMessageToChat('assistant', data.message);

    } catch (error) {
        console.error('Chat error:', error);
        typingBubble.remove();
        addMessageToChat('assistant', `Sorry, I encountered an error: ${error.message}`);
    } finally {
        isSending = false;
        sendBtn.disabled = false;
        chatInput.disabled = false;
        chatInput.focus();
    }
}

function addMessageToChat(role, content) {
    const messageDiv = document.createElement('div');
    messageDiv.className = `message ${role}-message`;

    const contentDiv = document.createElement('div');
    contentDiv.className = 'message-content';
    contentDiv.textContent = content;

    messageDiv.appendChild(contentDiv);
    chatMessages.appendChild(messageDiv);

    chatMessages.scrollTop = chatMessages.scrollHeight;
    return messageDiv;
}

function addTypingIndicator() {
    const messageDiv = document.createElement('div');
    messageDiv.className = 'message assistant-message typing-indicator';

    const contentDiv = document.createElement('div');
    contentDiv.className = 'message-content';
    contentDiv.textContent = 'Melodia Inc. is typing...';

    messageDiv.appendChild(contentDiv);
    chatMessages.appendChild(messageDiv);
    chatMessages.scrollTop = chatMessages.scrollHeight;

    return messageDiv;
}

const uptimeValue = document.getElementById('uptime-value');
const uptimeStatus = document.getElementById('uptime-status');
const latencyValue = document.getElementById('latency-value');
const latencyStatus = document.getElementById('latency-status');
const errorRateValue = document.getElementById('error-rate-value');
const errorStatus = document.getElementById('error-status');
const triggerIncidentBtn = document.getElementById('trigger-incident-btn');
const eventLogBody = document.getElementById('event-log-body');

let incidentTriggered = false;

const today = new Date();
const chartLabels = Array.from({ length: 7 }, (_, i) => {
    const d = new Date(today);
    d.setDate(today.getDate() - (6 - i));
    return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
});

const healthyWebhookData = [245, 289, 312, 278, 295, 321, 298];
const incidentWebhookData = [245, 289, 312, 278, 295, 321, 74];

const ctx = document.getElementById('webhook-chart').getContext('2d');
const webhookChart = new Chart(ctx, {
    type: 'line',
    data: {
        labels: chartLabels,
        datasets: [{
            label: 'Webhook Events',
            data: [...healthyWebhookData],
            borderColor: '#1DB954',
            backgroundColor: 'rgba(29, 185, 84, 0.1)',
            tension: 0.4,
            fill: true,
            pointBackgroundColor: '#1DB954',
            pointBorderColor: '#fff',
            pointBorderWidth: 2,
            pointRadius: 5,
            pointHoverRadius: 7
        }]
    },
    options: {
        responsive: true,
        maintainAspectRatio: true,
        plugins: {
            legend: {
                display: false
            }
        },
        scales: {
            y: {
                beginAtZero: true,
                grid: {
                    color: '#333'
                },
                ticks: {
                    color: '#B3B3B3'
                }
            },
            x: {
                grid: {
                    color: '#333'
                },
                ticks: {
                    color: '#B3B3B3'
                }
            }
        }
    }
});

function setKpiState(valueEl, statusEl, valueText, statusText, statusClass) {
    valueEl.textContent = valueText;
    statusEl.textContent = statusText;
    statusEl.className = `kpi-status ${statusClass}`;
}

function createEventRow({ timestamp, event, statusCode, isError, responseTime, rowClass }) {
    const tr = document.createElement('tr');
    if (rowClass) tr.className = rowClass;

    const tsCell = document.createElement('td');
    tsCell.textContent = timestamp;

    const eventCell = document.createElement('td');
    eventCell.textContent = event;

    const statusCell = document.createElement('td');
    const badge = document.createElement('span');
    badge.className = `status-badge ${isError ? 'status-error' : 'status-success'}`;
    badge.textContent = statusCode;
    statusCell.appendChild(badge);

    const msCell = document.createElement('td');
    msCell.textContent = responseTime;

    tr.append(tsCell, eventCell, statusCell, msCell);
    return tr;
}

triggerIncidentBtn.addEventListener('click', () => {
    const dataset = webhookChart.data.datasets[0];

    if (incidentTriggered) {
        setKpiState(uptimeValue, uptimeStatus, '99.8%', 'Healthy', 'status-good');
        setKpiState(latencyValue, latencyStatus, '142ms', 'Optimal', 'status-good');
        setKpiState(errorRateValue, errorStatus, '0.3%', 'Healthy', 'status-good');

        dataset.data = [...healthyWebhookData];
        dataset.borderColor = '#1DB954';
        dataset.backgroundColor = 'rgba(29, 185, 84, 0.1)';
        dataset.pointBackgroundColor = '#1DB954';
        webhookChart.update();

        triggerIncidentBtn.textContent = 'Trigger Incident';
        triggerIncidentBtn.classList.remove('btn-secondary');
        triggerIncidentBtn.classList.add('btn-danger');

        const errorRow = document.querySelector('.error-row');
        if (errorRow) errorRow.remove();

        incidentTriggered = false;
    } else {
        setKpiState(uptimeValue, uptimeStatus, '96.4%', 'Degraded', 'status-warn');
        setKpiState(latencyValue, latencyStatus, '1,240ms', 'Elevated', 'status-warn');
        setKpiState(errorRateValue, errorStatus, '8.7%', 'Critical', 'status-bad');

        dataset.data = [...incidentWebhookData];
        dataset.borderColor = '#E22134';
        dataset.backgroundColor = 'rgba(226, 33, 52, 0.12)';
        dataset.pointBackgroundColor = '#E22134';
        webhookChart.update();

        triggerIncidentBtn.textContent = 'Reset Dashboard';
        triggerIncidentBtn.classList.remove('btn-danger');
        triggerIncidentBtn.classList.add('btn-secondary');

        const errorRow = createEventRow({
            timestamp: formatTs(0),
            event: 'webhook.delivery_failed',
            statusCode: '500',
            isError: true,
            responseTime: '—',
            rowClass: 'error-row'
        });
        eventLogBody.insertBefore(errorRow, eventLogBody.firstChild);

        incidentTriggered = true;
    }
});

function formatTs(minutesAgo) {
    const d = new Date(Date.now() - minutesAgo * 60000);
    return d.toISOString().replace('T', ' ').slice(0, 19);
}

const seedEvents = [
    { event: 'playlist.updated', ms: '138ms', minsAgo: 4 },
    { event: 'track.saved',      ms: '145ms', minsAgo: 9 },
    { event: 'user.followed',    ms: '152ms', minsAgo: 16 },
];

seedEvents.forEach(({ event, ms, minsAgo }) => {
    eventLogBody.appendChild(createEventRow({
        timestamp: formatTs(minsAgo),
        event,
        statusCode: '200',
        isError: false,
        responseTime: ms
    }));
});

/* Webhook Signature & Replay Debugger */
const webhookEventSelect = document.getElementById('webhook-event-select');
const webhookSignatureInput = document.getElementById('webhook-signature-input');
const webhookPayloadInput = document.getElementById('webhook-payload-input');
const webhookResignBtn = document.getElementById('webhook-resign-btn');
const webhookVerifyBtn = document.getElementById('webhook-verify-btn');
const webhookCopyCurlBtn = document.getElementById('webhook-copy-curl-btn');
const presetValidBtn = document.getElementById('preset-valid-btn');
const presetTamperBtn = document.getElementById('preset-tamper-btn');
const presetReplayBtn = document.getElementById('preset-replay-btn');

const webhookStatusPill = document.getElementById('webhook-status-pill');
const webhookLatencyEl = document.getElementById('webhook-latency');
const webhookRequestIdEl = document.getElementById('webhook-request-id');
const webhookCheckHeader = document.getElementById('webhook-check-header');
const webhookCheckReplay = document.getElementById('webhook-check-replay');
const webhookCheckHmac = document.getElementById('webhook-check-hmac');
const webhookResponsePre = document.getElementById('webhook-response-pre');

const WEBHOOK_TEMPLATES = {
    'playlist.updated': () => JSON.stringify({
        id: 'evt_8f92a1c4',
        event: 'playlist.updated',
        partner: 'Melodia Inc.',
        data: {
            playlist_id: '37i9dQZF1DXcBWIGoYBM5M',
            tracks_added: 3,
            plan: 'enterprise'
        }
    }, null, 2),
    'subscription.renewed': () => JSON.stringify({
        id: 'evt_4b19d7e2',
        event: 'subscription.renewed',
        partner: 'Melodia Inc.',
        data: {
            customer_id: 'cus_melodia_001',
            amount_cents: 4900,
            currency: 'USD'
        }
    }, null, 2),
    'oauth.token_revoked': () => JSON.stringify({
        id: 'evt_9c31f0a8',
        event: 'oauth.token_revoked',
        partner: 'Melodia Inc.',
        data: {
            client_id: 'melodia_prod_app',
            reason: 'migration_cutover',
            action_required: 'reauthenticate'
        }
    }, null, 2)
};

function setCheckBadge(el, state) {
    if (state === true) {
        el.textContent = 'PASS';
        el.className = 'webhook-check-badge check-pass';
    } else if (state === false) {
        el.textContent = 'FAIL';
        el.className = 'webhook-check-badge check-fail';
    } else {
        el.textContent = 'PENDING';
        el.className = 'webhook-check-badge check-idle';
    }
}

async function signWebhookPayload(rawPayload, timestampOffsetSec = 0) {
    const res = await fetch('/api/webhooks/sign', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ payload: rawPayload, timestampOffsetSec })
    });
    const data = await readJsonResponse(res);
    if (!res.ok || !data?.signatureHeader) {
        throw new Error(data?.error || 'Failed to sign payload');
    }
    return data;
}

function appendWebhookDashboardLog({ eventName, statusCode, isError, ms }) {
    const row = createEventRow({
        timestamp: formatTs(0),
        event: eventName,
        statusCode: String(statusCode),
        isError,
        responseTime: `${ms}ms`
    });
    eventLogBody.insertBefore(row, eventLogBody.firstChild);
    while (eventLogBody.children.length > 8) {
        eventLogBody.removeChild(eventLogBody.lastChild);
    }
}

async function verifyCurrentWebhook() {
    const rawPayload = webhookPayloadInput.value;
    const signatureHeader = webhookSignatureInput.value.trim();

    webhookVerifyBtn.disabled = true;
    webhookVerifyBtn.textContent = 'Verifying...';
    const startedAt = performance.now();

    try {
        const res = await fetch('/api/webhooks/verify', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'X-Webhook-Signature': signatureHeader
            },
            body: rawPayload
        });
        const elapsedMs = Math.max(1, Math.round(performance.now() - startedAt));
        const data = await readJsonResponse(res);
        const requestId = res.headers.get('X-Request-Id') || data?.requestId || '—';

        webhookStatusPill.textContent = `${res.status} ${res.ok ? 'VERIFIED' : (res.status === 401 ? 'INVALID SIGNATURE' : 'REJECTED')}`;
        webhookStatusPill.className = `telemetry-pill ${res.ok ? 'telemetry-ok' : (res.status === 401 ? 'telemetry-error' : 'telemetry-warn')}`;
        webhookLatencyEl.textContent = `${elapsedMs}ms`;
        webhookRequestIdEl.textContent = requestId;

        const checks = data?.checks || {};
        setCheckBadge(webhookCheckHeader, checks.headerFormat);
        setCheckBadge(webhookCheckReplay, checks.headerFormat ? checks.replayWindow : null);
        setCheckBadge(webhookCheckHmac, (checks.headerFormat && checks.replayWindow) ? checks.signatureMatch : null);

        webhookResponsePre.textContent = JSON.stringify(data || { error: 'Empty response' }, null, 2);

        const logEventName = res.ok
            ? `webhook.verified (${data?.eventType || 'event'})`
            : `webhook.${data?.reason || 'rejected'}`;
        livePlaygroundContext.webhook = {
            status: res.status,
            reason: res.ok ? 'verified' : (data?.reason || null),
            eventType: data?.eventType || webhookEventSelect?.value || null,
            requestId: requestId !== '—' ? requestId : null
        };
        appendWebhookDashboardLog({
            eventName: logEventName,
            statusCode: res.status,
            isError: !res.ok,
            ms: elapsedMs
        });
    } catch (error) {
        webhookStatusPill.textContent = 'NETWORK ERR';
        webhookStatusPill.className = 'telemetry-pill telemetry-error';
        webhookResponsePre.textContent = JSON.stringify({ error: error.message }, null, 2);
    } finally {
        webhookVerifyBtn.disabled = false;
        webhookVerifyBtn.textContent = 'Verify Webhook';
    }
}

async function loadAndSignEvent(eventKey) {
    const builder = WEBHOOK_TEMPLATES[eventKey] || WEBHOOK_TEMPLATES['playlist.updated'];
    const raw = builder();
    webhookPayloadInput.value = raw;
    try {
        const signed = await signWebhookPayload(raw, 0);
        webhookSignatureInput.value = signed.signatureHeader;
    } catch (error) {
        webhookSignatureInput.value = '';
        webhookResponsePre.textContent = JSON.stringify({ error: error.message }, null, 2);
    }
}

if (webhookEventSelect) {
    loadAndSignEvent(webhookEventSelect.value);

    webhookEventSelect.addEventListener('change', () => {
        loadAndSignEvent(webhookEventSelect.value);
    });

    webhookResignBtn.addEventListener('click', async () => {
        try {
            webhookResignBtn.disabled = true;
            const signed = await signWebhookPayload(webhookPayloadInput.value, 0);
            webhookSignatureInput.value = signed.signatureHeader;
            webhookResignBtn.textContent = 'Re-Signed!';
            setTimeout(() => { webhookResignBtn.textContent = 'Re-Sign'; }, 1200);
        } catch (error) {
            webhookResponsePre.textContent = JSON.stringify({ error: error.message }, null, 2);
        } finally {
            webhookResignBtn.disabled = false;
        }
    });

    webhookVerifyBtn.addEventListener('click', verifyCurrentWebhook);

    presetValidBtn.addEventListener('click', async () => {
        await loadAndSignEvent(webhookEventSelect.value);
        await verifyCurrentWebhook();
    });

    presetTamperBtn.addEventListener('click', async () => {
        await loadAndSignEvent(webhookEventSelect.value);
        // Alter the raw JSON body AFTER signing to trigger a real HMAC-SHA256 mismatch
        const original = webhookPayloadInput.value;
        webhookPayloadInput.value = original.includes('"enterprise"')
            ? original.replace('"enterprise"', '"enterprise_tampered"')
            : original.includes('4900')
                ? original.replace('4900', '0')
                : original.replace('"migration_cutover"', '"spoofed_reason"');
        await verifyCurrentWebhook();
    });

    presetReplayBtn.addEventListener('click', async () => {
        const builder = WEBHOOK_TEMPLATES[webhookEventSelect.value] || WEBHOOK_TEMPLATES['playlist.updated'];
        const raw = builder();
        webhookPayloadInput.value = raw;
        try {
            const signed = await signWebhookPayload(raw, -600);
            webhookSignatureInput.value = signed.signatureHeader;
            await verifyCurrentWebhook();
        } catch (error) {
            webhookResponsePre.textContent = JSON.stringify({ error: error.message }, null, 2);
        }
    });

    webhookCopyCurlBtn.addEventListener('click', () => {
        const singleLinePayload = webhookPayloadInput.value.replace(/'/g, "'\\''");
        const sig = webhookSignatureInput.value.trim();
        const cmd = [
            `curl -i -X POST "${window.location.origin}/api/webhooks/verify" \\`,
            `  -H "Content-Type: application/json" \\`,
            `  -H "X-Webhook-Signature: ${sig}" \\`,
            `  --data-raw '${singleLinePayload}'`
        ].join('\n');
        copyTextWithFeedback(cmd, webhookCopyCurlBtn, 'Copied cURL!');
    });
}
