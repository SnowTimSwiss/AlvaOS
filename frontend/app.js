// AlvaOS Web UI - shared page code (auth fetch, logout, clock, setup redirect).
// The dashboard itself lives in dashboard.js.
const API_BASE = '/api/v1';
let csrfToken = localStorage.getItem('alvaos_csrf_token') || null;
let csrfTokenPromise = null;

function isApiRequest(resource) {
    const url = typeof resource === 'string' ? resource : resource?.url;
    if (!url) return false;
    try {
        const parsed = new URL(url, window.location.origin);
        return parsed.origin === window.location.origin && parsed.pathname.startsWith('/api/v1/');
    } catch {
        return false;
    }
}

function getRequestMethod(resource, options = {}) {
    return String(options.method || resource?.method || 'GET').toUpperCase();
}

function isStateChangingMethod(method) {
    return ['POST', 'PUT', 'PATCH', 'DELETE'].includes(method);
}

function headersToObject(headers) {
    const result = {};
    if (!headers) return result;

    if (headers instanceof Headers) {
        headers.forEach((value, key) => {
            result[key] = value;
        });
        return result;
    }

    if (Array.isArray(headers)) {
        headers.forEach(([key, value]) => {
            result[key] = value;
        });
        return result;
    }

    return { ...headers };
}

function storeCsrfToken(token) {
    csrfToken = token || null;
    if (csrfToken) {
        localStorage.setItem('alvaos_csrf_token', csrfToken);
    } else {
        localStorage.removeItem('alvaos_csrf_token');
    }
}

// Page Loading Overlay
function showPageLoading() {
    const overlay = document.getElementById('page-loading-overlay');
    if (overlay) {
        overlay.style.display = 'flex';
    }
}

function hidePageLoading() {
    const overlay = document.getElementById('page-loading-overlay');
    if (overlay) {
        overlay.style.display = 'none';
    }
}

document.addEventListener('DOMContentLoaded', function() {
    const navLinks = document.querySelectorAll('.nav-link');
    navLinks.forEach(link => {
        link.addEventListener('click', function(e) {
            const href = this.getAttribute('href');
            if (href && !href.startsWith('#') && href !== window.location.pathname) {
                showPageLoading();
            }
        });
    });
    
    // Hide loading overlay when page is fully loaded
    window.addEventListener('load', hidePageLoading);
});

// Fetch CSRF token after login
async function fetchCsrfToken() {
    if (csrfToken) return csrfToken;
    if (csrfTokenPromise) return csrfTokenPromise;

    csrfTokenPromise = (async () => {
        const token = localStorage.getItem('alvaos_token');
        if (!token) return null;

        const response = await window.__alvaosNativeFetch(`${API_BASE}/auth/csrf-token`, {
            headers: { 'Authorization': token }
        });
        if (!response.ok) return null;

        const data = await response.json();
        storeCsrfToken(data.csrf_token || null);
        return csrfToken;
    })();

    try {
        return await csrfTokenPromise;
    } catch (error) {
        console.error('Failed to fetch CSRF token:', error);
        return null;
    } finally {
        csrfTokenPromise = null;
    }
}

// Get headers for API requests, including CSRF token for state-changing operations
function getHeaders(includeCsrf = false) {
    const token = localStorage.getItem('alvaos_token');
    const headers = {
        'Content-Type': 'application/json'
    };
    if (token) {
        headers['Authorization'] = token;
    }
    if (includeCsrf && csrfToken) {
        headers['X-CSRF-Token'] = csrfToken;
    }
    return headers;
}

function installAuthenticatedFetch() {
    if (window.__alvaosNativeFetch) return;

    window.__alvaosNativeFetch = window.fetch.bind(window);
    window.fetch = async function alvaosFetch(resource, options = {}) {
        if (!isApiRequest(resource)) {
            return window.__alvaosNativeFetch(resource, options);
        }

        const token = localStorage.getItem('alvaos_token') || '';
        const method = getRequestMethod(resource, options);
        const headers = headersToObject(options.headers || resource?.headers);

        if (token && !headers.Authorization && !headers.authorization) {
            headers.Authorization = token;
        }

        if (token && isStateChangingMethod(method) && !headers['X-CSRF-Token'] && !headers['x-csrf-token']) {
            const freshToken = await fetchCsrfToken();
            if (freshToken) headers['X-CSRF-Token'] = freshToken;
        }

        let response;
        try {
            response = await window.__alvaosNativeFetch(resource, { ...options, headers });
        } catch (error) {
            if (error?.name !== 'AbortError' && error?.name !== 'TimeoutError') connectionNote(resource, method, null);
            throw error;
        }
        connectionNote(resource, method, response);
        if (response.ok && method === 'POST' && apiPath(resource) === `${API_BASE}/system/power`) {
            notePowerAction(options.body);
        }
        return response;
    };
}

// ── Connection state ─────────────────────────────────────────────────────────
// One answer for every page to "can we trust what is shown?". 'unknown' until
// the NAS has answered, 'offline' when requests do not get through, 'degraded'
// when it answers with errors, 'ok' otherwise. The sidebar listens (nav.js).
const failingReads = new Set();
let answered = false;
let offline = false;
let leavingPage = false;
let lastState = 'unknown';
let recoveryTimer = null;

window.addEventListener('pagehide', () => { leavingPage = true; });
window.addEventListener('pageshow', () => { leavingPage = false; });

function apiPath(resource) {
    return new URL(typeof resource === 'string' ? resource : resource.url, window.location.origin).pathname;
}

function connectionState() {
    if (offline) return 'offline';
    if (failingReads.has(`${API_BASE}/alerts`) || failingReads.has(`${API_BASE}/system/info`) || failingReads.size > 1) return 'degraded';
    return answered ? 'ok' : 'unknown';
}

// response null: the request never got an answer. Only reads count as "answers
// with errors": an action can fail for good reasons of its own.
function connectionNote(resource, method, response) {
    if (leavingPage) return;
    if (!response) {
        offline = true;
    } else {
        offline = false;
        answered = true;
        if (method === 'GET') {
            if (response.status >= 500) failingReads.add(apiPath(resource));
            else failingReads.delete(apiPath(resource));
        }
    }
    const state = connectionState();
    if (state !== lastState) {
        lastState = state;
        document.dispatchEvent(new CustomEvent('alvaos-connection', { detail: state }));
    }
    const bad = state === 'offline' || state === 'degraded';
    if (bad && !recoveryTimer) {
        recoveryTimer = setTimeout(() => {
            recoveryTimer = null;
            if (window.alvaosPoweredOff) return;
            const again = [...failingReads].slice(0, 3);
            (again.length ? again : [`${API_BASE}/system/info`]).forEach((path) => window.fetch(path).catch(() => {}));
        }, 10000);
    }
}

window.alvaosConnection = { state: connectionState };

window.alvaosStoreCsrfToken = storeCsrfToken;
window.alvaosFetchCsrfToken = fetchCsrfToken;
window.alvaosGetHeaders = getHeaders;
installAuthenticatedFetch();

function escapeHtml(value) {
    return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

// Escape a value for use inside a quoted JS string in an inline handler, e.g.
// onclick="doThing('${jsArg(name)}')". The browser HTML-decodes the attribute
// first and only then parses it as JS, so the value has to survive both: escape
// for JS, then for HTML. Without this a share or disk name containing a quote
// breaks the handler outright.
function escapeJsString(value) {
    return String(value ?? '')
        .replace(/\\/g, '\\\\')
        .replace(/'/g, "\\'")
        .replace(/"/g, '\\"')
        .replace(/\n/g, '\\n')
        .replace(/\r/g, '\\r')
        .replace(/\u2028/g, '\\u2028')
        .replace(/\u2029/g, '\\u2029');
}

function jsArg(value) {
    return escapeHtml(escapeJsString(value));
}

window.escapeHtml = escapeHtml;
window.escapeJsString = escapeJsString;
window.jsArg = jsArg;

// ── Sizes ──────────────────────────────────────────────────────────────────────
// One way to write sizes on every page: decimal units, like the label on the
// disk's box (a 4 TB disk is "4 TB", not "3.6 TB"). Pass raw bytes.
function alvaosFormatBytes(bytes, { digits } = {}) {
    const value = Number(bytes);
    if (!Number.isFinite(value) || value < 0) return '-';
    const units = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];
    let i = 0;
    let v = value;
    while (v >= 1000 && i < units.length - 1) { v /= 1000; i += 1; }
    const places = digits ?? (i === 0 || v >= 100 ? 0 : (v >= 10 ? 1 : 2));
    return `${Number(v.toFixed(places))} ${units[i]}`;
}
window.alvaosFormatBytes = alvaosFormatBytes;

// ── The NAS's own name ─────────────────────────────────────────────────────────
// Addresses meant for other devices (\\name\share, smb://name/share) use the
// NAS's name, not whatever is in this browser's address bar (it may be an IP
// that changes, or localhost through a tunnel). nav.js keeps the name fresh.
function alvaosKnownName() {
    let name = '';
    try { name = localStorage.getItem('alvaos_nas_name') || ''; } catch (_e) { /* storage off */ }
    name = String(name).trim();
    return name && name !== 'unknown' && /^[a-z0-9-]+$/i.test(name) ? name : '';
}

function alvaosNasHost() {
    return alvaosKnownName() || window.location.hostname;
}
window.alvaosNasHost = alvaosNasHost;

// For http(s) addresses: phones often cannot resolve the bare name, name.local works.
function alvaosWebHost() {
    const name = alvaosKnownName();
    return name ? `${name}.local` : window.location.hostname;
}
window.alvaosWebHost = alvaosWebHost;

// Ends the session on the server too. Sessions outlive a backend restart, so
// dropping the local token alone would leave it usable until it expires.
async function alvaosLogout() {
    const token = localStorage.getItem('alvaos_token');
    if (token) {
        try {
            await window.__alvaosNativeFetch(`${API_BASE}/auth/logout`, {
                method: 'POST',
                headers: {
                    'Authorization': token,
                    'X-CSRF-Token': (await fetchCsrfToken()) || ''
                }
            });
        } catch (error) {
            // Even if the call fails, clear locally and send the user to login.
            console.error('Logout request failed:', error);
        }
    }
    localStorage.removeItem('alvaos_token');
    localStorage.removeItem('alvaos_csrf_token');
    csrfToken = null;
    window.location.href = 'login.html?reason=signed-out';
}

window.alvaosLogout = alvaosLogout;

function updateClock() {
    const clockElement = document.getElementById('clock');
    if (!clockElement) return;

    const now = new Date();
    clockElement.textContent = now.toLocaleTimeString();
}

// Show error message (using Toast or overlay for critical)
function showError(message) {
    if (window.showToast) {
        window.showToast(message, 'error');
    } else {
        console.error(message);
    }
}

// ── Restarting, shutting down, connection lost ──────────────────────────────
let isReconnecting = false;

function powerScreen(title, text, { spinning = false } = {}) {
    document.getElementById('reconnect-overlay')?.remove();
    document.querySelectorAll('.modal-overlay').forEach((el) => el.remove());
    document.documentElement.classList.remove('modal-open');
    const overlay = document.createElement('div');
    overlay.id = 'reconnect-overlay';
    overlay.className = 'power-screen';
    overlay.setAttribute('role', 'alertdialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-label', title);
    overlay.tabIndex = -1;
    const icon = window.alvaIcon ? window.alvaIcon(spinning ? 'refresh-cw' : 'power', '', 'aria-hidden="true"') : '';
    overlay.innerHTML = `
        <div class="power-screen-icon${spinning ? ' spinning' : ''}">${icon}</div>
        <h2>${escapeHtml(title)}</h2>
        <p>${escapeHtml(text)}</p>`;
    Array.from(document.body.children).forEach((el) => { el.inert = true; });
    document.body.appendChild(overlay);
    if (window.renderAlvaIcons) window.renderAlvaIcons(overlay);
    overlay.focus();
    return overlay;
}

// "Restart" and "Shut down", from Settings and from the account menu: always
// asked first, with Cancel in focus.
async function alvaosPower(action) {
    const restart = action === 'reboot';
    const question = restart
        ? 'Restart the NAS?\nShares and apps are away for a minute or two. This page reconnects by itself.'
        : 'Shut down the NAS?\nShares, apps and backups stop until you turn it on again with its power button.';
    if (!await window.showConfirm(question, { confirmLabel: restart ? 'Restart' : 'Shut down', focusCancel: true })) return;
    const failed = restart ? 'The NAS did not restart.' : 'The NAS did not shut down.';
    try {
        const res = await window.fetch(`${API_BASE}/system/power`, {
            method: 'POST',
            headers: getHeaders(),
            body: JSON.stringify({ action })
        });
        // On success the fetch wrapper shows the restarting or shutting-down screen.
        if (!res.ok) showError((await res.json().catch(() => ({}))).error || failed);
    } catch (_e) {
        showError('The NAS did not answer. Try again in a moment.');
    }
}

window.alvaosPower = alvaosPower;

function notePowerAction(body) {
    let action = '';
    try { action = JSON.parse(body).action; } catch (_e) { return; }
    if (action === 'shutdown') {
        // The end: nothing more to wait for, and no more messages.
        window.alvaosPoweredOff = true;
        powerScreen('Shutting down.', 'You can switch it off in a minute.');
    } else if (action === 'reboot') {
        handleConnectionError({ restart: true });
    }
}

function handleConnectionError({ restart = false } = {}) {
    if (isReconnecting || window.alvaosPoweredOff) return;
    isReconnecting = true;

    const overlay = restart
        ? powerScreen('Restarting…', 'This page comes back by itself in a minute or two.', { spinning: true })
        : powerScreen('Can’t reach the NAS', 'This page carries on by itself as soon as it answers.', { spinning: true });

    const started = Date.now();
    // After "Restart" the NAS still answers for a moment: wait until it has been away.
    let wasAway = !restart;
    const probe = async () => {
        try {
            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), 2000);
            const token = localStorage.getItem('alvaos_token');
            const res = await window.fetch(`${API_BASE}/system/info`, {
                signal: controller.signal,
                headers: { 'Authorization': token || '' }
            });
            clearTimeout(timer);
            if (!res.ok && res.status !== 401) {
                wasAway = true;
            } else if (wasAway || Date.now() - started > 90000) {
                if (res.status === 401) {
                    window.location.href = '/login.html';
                } else if (restart) {
                    storeCsrfToken(null);
                    window.location.reload();
                } else {
                    overlay.remove();
                    Array.from(document.body.children).forEach((el) => { el.inert = false; });
                    isReconnecting = false;
                    if (window.alvaosDashboardRefresh) window.alvaosDashboardRefresh();
                }
                return;
            }
        } catch (_e) {
            wasAway = true; // still away, keep waiting
        }
        setTimeout(probe, 3000);
    };
    setTimeout(probe, 3000);
}

window.handleConnectionError = handleConnectionError;

async function init() {
    try {
        const response = await fetch(`${API_BASE}/setup/status`);
        if (response.ok) {
            const data = await response.json();
            if (!data.setup_complete) {
                window.location.href = '/setup.html';
                return;
            }

            const token = localStorage.getItem('alvaos_token');
            if (!token) {
                window.location.href = '/login.html';
                return;
            }
        }
    } catch (error) {
        console.error('Failed to check setup status:', error);
    }

    updateClock();
    setInterval(updateClock, 1000);

    if (window.triggerUpdateCheck) {
        window.triggerUpdateCheck();
    }

}

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
} else {
    init();
}

// ── Tab accessibility ────────────────────────────────────────────────────────
// Each page wires its own tab switching. Rather than change five different
// implementations, this decorates whatever is on the page with the ARIA tab
// pattern and adds arrow-key navigation, delegating the actual switch back to
// the page's existing click handler.
function enhanceTabBars() {
    document.querySelectorAll('.tab-bar').forEach((bar) => {
        const tabs = Array.from(bar.querySelectorAll('.tab-btn'));
        if (tabs.length === 0) return;

        bar.setAttribute('role', 'tablist');

        const syncState = () => {
            tabs.forEach((tab) => {
                const isActive = tab.classList.contains('active');
                tab.setAttribute('role', 'tab');
                tab.setAttribute('aria-selected', isActive ? 'true' : 'false');
                // Roving tabindex: one stop for the whole tablist.
                tab.tabIndex = isActive ? 0 : -1;

                const name = tab.getAttribute('data-tab');
                const panel = name && document.getElementById(`tab-${name}`);
                if (panel) {
                    tab.setAttribute('aria-controls', panel.id);
                    panel.setAttribute('role', 'tabpanel');
                    if (!panel.getAttribute('aria-label') && tab.textContent.trim()) {
                        panel.setAttribute('aria-label', tab.textContent.trim());
                    }
                }
            });
        };

        syncState();
        // The page toggles .active on click; re-sync right after it does.
        bar.addEventListener('click', () => setTimeout(syncState, 0));

        bar.addEventListener('keydown', (event) => {
            const currentIndex = tabs.indexOf(document.activeElement);
            if (currentIndex === -1) return;

            let nextIndex = null;
            if (event.key === 'ArrowRight') nextIndex = (currentIndex + 1) % tabs.length;
            else if (event.key === 'ArrowLeft') nextIndex = (currentIndex - 1 + tabs.length) % tabs.length;
            else if (event.key === 'Home') nextIndex = 0;
            else if (event.key === 'End') nextIndex = tabs.length - 1;
            if (nextIndex === null) return;

            event.preventDefault();
            tabs[nextIndex].focus();
            tabs[nextIndex].click();
        });
    });
}

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', enhanceTabBars);
} else {
    enhanceTabBars();
}

// ── Calm failure states ──────────────────────────────────────────────────────
// A section that could not load is not an emergency and must not be painted in
// the colour reserved for "you have to act now". It says what did not work, what
// it means, and offers a way forward - per the No Fear UX rules in DESIGN.md.
// options: title, detail (plain words), onRetry, details (raw text such as a
// server message, shown only when "Details" is opened).
function renderLoadFailure(container, options = {}) {
    if (!container) return;
    const title = options.title || 'Could not load this section';
    const detail = options.detail
        || 'The NAS did not answer. It may still be starting up.';
    const retryId = `retry-${Math.random().toString(36).slice(2, 9)}`;

    container.innerHTML = `
        <div class="load-failure" role="status" style="grid-column: 1/-1;">
            <div class="load-failure-title">${escapeHtml(title)}</div>
            <p class="load-failure-detail">${escapeHtml(detail)}</p>
            ${options.onRetry ? `<button type="button" class="btn-secondary" id="${retryId}">Try again</button>` : ''}
            ${options.details ? `<details class="load-failure-more"><summary>Details</summary><p class="mono-text">${escapeHtml(options.details)}</p></details>` : ''}
        </div>
    `;

    if (options.onRetry) {
        const button = document.getElementById(retryId);
        if (button) {
            button.addEventListener('click', () => {
                button.disabled = true;
                button.textContent = 'Trying…';
                const restore = () => {
                    button.disabled = false;
                    button.textContent = 'Try again';
                };
                // If it failed again and the block was not redrawn, the button comes back.
                Promise.resolve(options.onRetry()).then(restore, restore);
            });
        }
    }
}

window.renderLoadFailure = renderLoadFailure;
