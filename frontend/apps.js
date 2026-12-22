// AlvaOS Apps Management
// API_BASE is defined in app.js
let authToken = localStorage.getItem('alvaos_token');

async function apiFetch(url, options = {}) {
    const response = await window.fetch(url, options);
    if (response.status === 401) {
        localStorage.removeItem('alvaos_token');
        window.location.href = '/login.html';
    }
    return response;
}

let installedAppsCache = [];
let containersCache = [];
let selectedAppId = null;
const appDetailsCache = {};
const appUpdateStatusCache = {};
const appUpdateStatusPending = new Set();
const appTogglePending = new Set();
let activeLogsContainerId = null;
let activeLogsRequestId = 0;
let activeTerminalContainerId = null;
let containersLoaded = false;
let containersLoading = false;
let installedLoadRequestId = 0;
let availableAppsLoadPromise = null;
let availableAppsCache = [];
let availableSearchQuery = '';
let availableCategoryFilter = 'all';
let detailDialog = null;
let installedLoadedOnce = false;
let composePoolsLoadPromise = null;

function showNotification(message, type = 'info') {
    if (window.showToast) {
        window.showToast(message, type);
        return;
    }
    if (type === 'error') {
        console.error(message);
    } else {
        console.log(message);
    }
}

function escapeHtml(value) {
    return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

// Strong random value for app secrets the user never types by hand (database
// passwords, signing keys). Uses the browser CSPRNG, not Math.random.
function generateSecret(length = 28) {
    const alphabet = 'abcdefghijkmnopqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    const bytes = new Uint32Array(length);
    crypto.getRandomValues(bytes);
    let out = '';
    for (let i = 0; i < length; i++) {
        out += alphabet[bytes[i] % alphabet.length];
    }
    return out;
}

function setLoadingButtonState(button, isLoading, loadingLabel = 'Loading…') {
    if (!button) return;
    if (isLoading) {
        if (!button.dataset.defaultLabel) {
            button.dataset.defaultLabel = button.textContent.trim() || 'Done';
        }
        button.disabled = true;
        button.textContent = loadingLabel;
        return;
    }

    button.disabled = false;
    if (button.dataset.defaultLabel) {
        button.textContent = button.dataset.defaultLabel;
    }
}

function formatDate(value) {
    if (!value) return 'Unknown';
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return 'Unknown';
    return date.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}

async function loadAppUpdateStatus(appId, forceRefresh = false) {
    if (!appId) return null;
    if (appUpdateStatusPending.has(appId) && !forceRefresh) {
        return appUpdateStatusCache[appId] || null;
    }

    appUpdateStatusPending.add(appId);
    if (!forceRefresh && !appUpdateStatusCache[appId]) {
        appUpdateStatusCache[appId] = { update_status: 'checking', update_available: null };
    }

    try {
        const url = new URL(`${API_BASE}/apps/${appId}/update-status`, window.location.origin);
        if (forceRefresh) url.searchParams.set('force_refresh', '1');

        const response = await apiFetch(url.toString(), {
            headers: { 'Authorization': authToken }
        });
        const payload = await response.json().catch(() => ({}));
        if (!response.ok) {
            throw new Error(payload?.error || 'Failed to load app update status');
        }

        appUpdateStatusCache[appId] = payload || {};
        installedAppsCache = installedAppsCache.map((app) => (
            app.app_id === appId ? { ...app, ...payload } : app
        ));
        return payload;
    } catch (error) {
        appUpdateStatusCache[appId] = {
            update_status: 'unknown',
            update_available: null,
            update_check_error: error.message || 'Failed to load app update status'
        };
        return appUpdateStatusCache[appId];
    } finally {
        appUpdateStatusPending.delete(appId);
        if (selectedAppId === appId) {
            renderInstalledList();
            renderInspector();
        }
    }
}

function setStoreMeta(message) {
    const metaEl = document.getElementById('apps-store-meta');
    if (metaEl) metaEl.textContent = message;
}

function setComposeMeta(message, isError = false) {
    const metaEl = document.getElementById('compose-add-meta');
    if (!metaEl) return;
    metaEl.textContent = message;
    metaEl.style.color = isError ? 'var(--accent-danger)' : 'var(--text-secondary)';
}

function normalizeSearchText(value) {
    return String(value || '').toLowerCase().trim();
}

const CATEGORY_LABELS = { 'Home': 'Smart home', 'Smart Home': 'Smart home' };
function categoryLabel(category) {
    const value = String(category || 'Other');
    if (CATEGORY_LABELS[value]) return CATEGORY_LABELS[value];
    return value.length <= 3 ? value : value.charAt(0).toUpperCase() + value.slice(1).toLowerCase();
}

// Category chips instead of a drop-down: one tap, and they scroll sideways on a phone.
function populateCategoryFilter(apps) {
    const row = document.getElementById('app-category-chips');
    if (!row) return;
    const categories = Array.from(new Set(apps.map((app) => categoryLabel(app?.category)))).sort((a, b) => a.localeCompare(b));
    if (availableCategoryFilter !== 'all' && !categories.includes(availableCategoryFilter)) availableCategoryFilter = 'all';
    row.innerHTML = ['all', ...categories].map((category) => `
        <button type="button" class="chip" data-category="${escapeHtml(category)}" aria-pressed="${availableCategoryFilter === category}">${category === 'all' ? 'All' : escapeHtml(category)}</button>`).join('');
}

function getFilteredAvailableApps() {
    const query = normalizeSearchText(availableSearchQuery);
    const categoryFilter = String(availableCategoryFilter || 'all');

    return availableAppsCache.filter((app) => {
        if (categoryFilter !== 'all' && categoryLabel(app?.category) !== categoryFilter) return false;
        if (!query) return true;
        const haystack = `${app?.name || ''} ${app?.description || ''} ${app?.id || ''} ${categoryLabel(app?.category)}`;
        return normalizeSearchText(haystack).includes(query);
    });
}

// Well-known apps get a short "Popular" row on top while nothing is filtered.
const POPULAR_APPS = ['jellyfin', 'immich', 'nextcloud', 'homeassistant'];

function storeCardHtml(app, installedIds) {
    const installed = installedIds.has(app.id);
    const needs = describeNeeds(app);
    const id = jsArg(app.id);
    return `
        <div class="app-card" role="button" tabindex="0" onclick="showAppDetails('${id}')"
            onkeydown="if (event.key === 'Enter' && event.target === this) showAppDetails('${id}')">
            <div class="app-head">
                <div class="app-icon">${getAppIcon(app)}</div>
                <div class="app-title">
                    <div class="app-name">${escapeHtml(app.name)}</div>
                    <div class="app-sub">${escapeHtml(categoryLabel(app.category))}</div>
                </div>
                ${installed
                    ? `<span class="app-tag">${window.alvaIcon ? window.alvaIcon('circle-check', '', 'aria-hidden="true"') : ''} Installed</span>`
                    : `<button type="button" class="btn-secondary app-cta" aria-label="Install ${escapeHtml(app.name)}" onclick="event.stopPropagation(); installApp('${id}')">Install</button>`}
            </div>
            <p class="app-description">${escapeHtml(app.description)}</p>
            ${needs.conflict && !installed ? `<p class="app-needs warn">${escapeHtml(needs.conflict)}</p>` : ''}
        </div>`;
}

function renderAvailableApps() {
    const container = document.getElementById('apps-container');
    if (!container) return;

    const total = availableAppsCache.length;
    if (total === 0) {
        setStoreMeta('');
        container.innerHTML = `
            <div class="empty-state" style="grid-column: 1/-1;">
                <div class="empty-state-icon">${window.alvaIcon ? window.alvaIcon('package', '', 'aria-hidden="true"') : ''}</div>
                <div>No apps are available right now.</div>
            </div>
        `;
        return;
    }

    const filteredApps = getFilteredAvailableApps();
    const filtering = Boolean(normalizeSearchText(availableSearchQuery)) || availableCategoryFilter !== 'all';
    setStoreMeta(filtering ? `${filteredApps.length} app${filteredApps.length === 1 ? '' : 's'} match.` : '');

    if (filteredApps.length === 0) {
        container.innerHTML = hubHint() + `
            <div class="empty-state" style="grid-column: 1/-1;">
                <div class="empty-state-icon">${window.alvaIcon ? window.alvaIcon('search', '', 'aria-hidden="true"') : ''}</div>
                <div>No apps match. Try another word or category.</div>
            </div>
        `;
        return;
    }

    const installedIds = new Set(installedAppsCache.map((a) => a.app_id));
    const popular = filtering ? [] : POPULAR_APPS.map((id) => availableAppsCache.find((a) => a.id === id)).filter(Boolean);
    if (popular.length >= 3) {
        const popularIds = new Set(popular.map((a) => a.id));
        container.innerHTML = `<h2 class="store-section section-heading" style="grid-column: 1/-1; margin: 0;">Popular</h2>`
            + `<div class="apps-popular">${popular.map((app) => storeCardHtml(app, installedIds)).join('')}</div>`
            + `<h2 class="store-section section-heading" style="grid-column: 1/-1; margin: 12px 0 0;">More apps</h2>`
            + filteredApps.filter((app) => !popularIds.has(app.id)).map((app) => storeCardHtml(app, installedIds)).join('');
        return;
    }
    container.innerHTML = hubHint() + filteredApps.map((app) => storeCardHtml(app, installedIds)).join('');
}

// Files, Photos and the other Hub apps are part of AlvaOS, not store apps.
// Someone looking for them here gets a pointer to the Hub page.
function hubHint() {
    const query = normalizeSearchText(availableSearchQuery);
    if (query.length < 3 || !['hub', 'files', 'photos', 'cloud', 'nextcloud', 'drive'].some((w) => w.startsWith(query) || query.includes(w))) return '';
    return `
        <a class="app-card hub-hint" href="files.html" style="grid-column: 1/-1; text-decoration: none;">
            <div class="app-name">Files and Photos are in the AlvaOS Hub</div>
            <p class="app-description">They are built into AlvaOS: turn them on and choose who sees them on the Hub page.</p>
        </a>`;
}

function normalizeIconPath(iconPath) {
    const value = String(iconPath || '').trim();
    if (!value) return '';
    if (/^https?:\/\//i.test(value)) return value;
    if (value.startsWith('/')) return value;
    return `/${value}`;
}

function getCategoryIconMarkup(category) {
    const icons = {
        'Productivity': 'briefcase',
        'Media': 'film',
        'Development': 'code-xml',
        'Smart Home': 'house',
        'Home': 'house',
        'Network': 'globe',
        'Security': 'shield-check',
        'Monitoring': 'activity',
        'Search': 'search',
        'AI': 'bot',
        'Other': 'package'
    };
    const iconName = icons[category] || 'package';
    return window.alvaIcon ? window.alvaIcon(iconName, '', 'aria-hidden="true"') : '';
}

// AlvaOS's own app icons: a colour and a symbol for what the app does. No
// brand logos (their licences do not allow shipping them with AlvaOS).
const APP_MARKS = {
    nextcloud: ['#0b72b9', 'cloud'],
    jellyfin: ['#6d3bb3', 'play'],
    pihole: ['#b3312a', 'shield-ban'],
    vaultwarden: ['#1d4fb8', 'key-round'],
    immich: ['#c4561a', 'image'],
    transmission: ['#a3283a', 'download'],
    cloudflared: ['#c25a0c', 'globe'],
    uptimekuma: ['#2b7d45', 'activity'],
    ollama: ['#3b3f46', 'cpu'],
    eurooffice: ['#22609e', 'file-text'],
    wireguard: ['#7a1a1d', 'lock'],
    tailscale: ['#3b4252', 'network'],
    openwebui: ['#2d3340', 'message-square'],
    syncthing: ['#1f6f8b', 'refresh-cw'],
    navidrome: ['#8a3a7a', 'play'],
    homeassistant: ['#1b7fa8', 'house'],
    plex: ['#b8791a', 'play'],
    frigate: ['#2a5f8f', 'monitor'],
};

function appMark(appId) {
    const mark = APP_MARKS[String(appId || '').toLowerCase()];
    if (!mark || !window.alvaIcon) return '';
    return `<span class="app-mark" style="--mark: ${mark[0]}">${window.alvaIcon(mark[1], '', 'aria-hidden="true"')}</span>`;
}

function getAppIcon(appOrCategory) {
    if (appOrCategory && typeof appOrCategory === 'object') {
        const mark = appMark(appOrCategory.id || appOrCategory.app_id);
        if (mark) return mark;
        const fallback = getCategoryIconMarkup(appOrCategory.category);
        const iconUrl = normalizeIconPath(appOrCategory.icon);
        if (!iconUrl) return fallback;
        // The category icon stays underneath; the picture covers it only once
        // it has loaded, so a missing icon never shows a broken image.
        return `${fallback}<img class="app-icon-image" src="${escapeHtml(iconUrl)}" alt="" loading="lazy" decoding="async"
            onload="this.classList.add('loaded')" onerror="this.remove()">`;
    }
    return getCategoryIconMarkup(appOrCategory);
}

// Host ports used by installed apps: { 8096: 'Jellyfin' }.
function portsInUse() {
    const used = {};
    installedAppsCache.forEach((app) => {
        getContainersForApp(app.app_id).forEach((container) => {
            parseHostPorts(container.Ports).forEach((port) => { used[port] = app.name || app.app_id; });
        });
    });
    return used;
}

function describeNeeds(app) {
    const needs = app.needs || {};
    const ports = Array.isArray(needs.ports) ? needs.ports : [];
    const folders = Array.isArray(needs.folders) ? needs.folders : [];
    const used = portsInUse();
    const conflict = ports.find((p) => used[p.port]);
    const web = ports.find((p) => /web/i.test(p.description || '')) || ports[0];
    const bits = [];
    if (web) bits.push(`Opens on port ${web.port}`);
    if (ports.length > 1) bits.push(`${ports.length - 1} more port${ports.length > 2 ? 's' : ''}`);
    if (folders.length) bits.push(`${folders.length} folder${folders.length === 1 ? '' : 's'} on your storage`);
    return {
        text: bits.join(' · '),
        conflict: conflict ? `Port ${conflict.port} is already used by ${used[conflict.port]}` : '',
    };
}

function showInstalledApp(appId) {
    setActiveTab('installed');
    selectInstalledApp(appId);
}

function anyDialogOpen() {
    return Array.from(document.querySelectorAll('.modal-overlay')).some((el) => el.style.display !== 'none')
        || Array.from(document.querySelectorAll('.logs-modal')).some((el) => el.style.display === 'flex');
}

// Running / stopped / partly running, in words a person understands.
function appRunState(appId) {
    if (!containersLoaded) return { key: 'unknown', label: '' };
    const own = getContainersForApp(appId);
    const running = own.filter((c) => c.State === 'running').length;
    if (own.length === 0) return { key: 'stopped', label: 'Not started' };
    if (running === own.length) return { key: 'running', label: 'Running' };
    if (running === 0) return { key: 'stopped', label: 'Stopped' };
    return { key: 'partial', label: 'Not fully running' };
}

function appQuickAddress(appId) {
    const port = getContainersForApp(appId).flatMap((c) => parseHostPorts(c.Ports))[0];
    return port ? `${window.location.protocol}//${window.location.hostname}:${port}` : '';
}

function setActiveTab(tabName) {
    document.querySelectorAll('.tab-btn').forEach((btn) => {
        btn.classList.toggle('active', btn.dataset.tab === tabName);
    });

    document.querySelectorAll('.tab-panel').forEach((panel) => {
        panel.classList.remove('active');
    });

    const targetPanel = document.getElementById(`tab-${tabName}`);
    if (targetPanel) targetPanel.classList.add('active');

    if (tabName === 'store') {
        loadAvailableApps();
    } else {
        loadInstalledWorkspace(true);
    }
}

// Tab switching
document.querySelectorAll('.tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
        setActiveTab(btn.dataset.tab);
    });
});

async function fetchInstalledAppsData() {
    const response = await apiFetch(`${API_BASE}/apps/installed`, {
        headers: { 'Authorization': authToken }
    });

    if (!response.ok) throw new Error('Failed to load installed apps');

    const data = await response.json();
    return data.apps || [];
}

async function fetchContainersData() {
    const response = await apiFetch(`${API_BASE}/containers`, {
        headers: { 'Authorization': authToken }
    });

    if (!response.ok) throw new Error('Failed to load containers');

    const data = await response.json();
    return data.containers || [];
}

function isContainerForApp(container, appId) {
    const labels = String(container?.Labels || '');
    const expectedProjectLabel = `com.docker.compose.project=alvaos-${appId}`;
    if (labels.includes(expectedProjectLabel)) return true;

    const namesRaw = String(container?.Names || '');
    const names = namesRaw.split(',').map((v) => v.trim());
    return names.some((name) => name.includes(`alvaos-${appId}`));
}

function getContainersForApp(appId) {
    return containersCache.filter((container) => isContainerForApp(container, appId));
}

function parseHostPorts(portsRaw) {
    const ports = [];
    const value = String(portsRaw || '');
    const matches = value.matchAll(/:(\d+)->\d+\/tcp/g);

    for (const match of matches) {
        const port = Number(match[1]);
        if (!Number.isNaN(port)) ports.push(port);
    }

    return ports;
}

function formatPortBadges(portsRaw) {
    const value = String(portsRaw || '').trim();
    if (!value) return '<span style="color: var(--text-secondary);">&mdash;</span>';

    const seen = new Set();
    const badges = [];

    value.split(',').forEach((part) => {
        const match = part.trim().match(/^(?:.*:(\d+)->)?(\d+)\/(\w+)$/);
        if (!match) return;
        const [, hostPort, containerPort, proto] = match;
        const key = `${hostPort || ''}-${containerPort}-${proto}`;
        if (seen.has(key)) return;
        seen.add(key);

        const protoSuffix = proto.toLowerCase() !== 'tcp' ? `/${proto}` : '';
        const label = hostPort
            ? `${hostPort} → ${containerPort}${protoSuffix}`
            : `${containerPort}${protoSuffix} (internal)`;
        badges.push(`<span class="port-badge">${escapeHtml(label)}</span>`);
    });

    return badges.length ? badges.join('') : '<span style="color: var(--text-secondary);">&mdash;</span>';
}

async function getAppDetails(appId) {
    if (appDetailsCache[appId]) return appDetailsCache[appId];

    try {
        const response = await apiFetch(`${API_BASE}/apps/available/${appId}`, {
            headers: { 'Authorization': authToken }
        });

        if (!response.ok) return null;

        const data = await response.json();
        appDetailsCache[appId] = data;
        return data;
    } catch {
        return null;
    }
}

// `host` is this browser's address by default: right for the Open button. The
// address for other devices passes the NAS's own name.
function buildWebUiUrl(appId, appDetails, appContainers, hostOverride) {
    const host = hostOverride || window.location.hostname || 'localhost';
    let configuredPath = String(
        appDetails?.config_schema?.webui_path || appDetails?.webui_path || '/'
    );
    let webUiPath = configuredPath.startsWith('/') ? configuredPath : `/${configuredPath}`;
    let scheme = 'http';

    if (appId === 'vaultwarden' && window.location.protocol === 'https:') {
        scheme = 'https';
    } else if (appId === 'vaultwarden' && webUiPath === '/') {
        // Vaultwarden web vault needs HTTPS; use admin panel path for HTTP setups.
        webUiPath = '/admin';
    }

    const schemaPorts = appDetails?.config_schema?.ports;
    if (Array.isArray(schemaPorts) && schemaPorts.length > 0) {
        const preferred = schemaPorts.find((item) => {
            const desc = String(item?.description || '').toLowerCase();
            return desc.includes('web') || desc.includes('ui');
        });

        if (!preferred) {
            return null;
        }

        const externalPort = Number(preferred?.external);
        if (!Number.isNaN(externalPort) && externalPort > 0) {
            if (externalPort === 80) return `${scheme}://${host}${webUiPath}`;
            return `${scheme}://${host}:${externalPort}${webUiPath}`;
        }
    }

    for (const container of appContainers) {
        const hostPorts = parseHostPorts(container?.Ports);
        if (hostPorts.length > 0) {
            const port = hostPorts[0];
            if (port === 80) return `${scheme}://${host}${webUiPath}`;
            return `${scheme}://${host}:${port}${webUiPath}`;
        }
    }

    return null;
}

// What an installed app looks like: its own mark, or the catalog's category icon.
function appVisual(app) {
    const meta = availableAppsCache.find((a) => a.id === app.app_id) || {};
    return { id: app.app_id, category: app.category || meta.category, icon: app.icon || meta.icon };
}

function appMenuItem(label, icon, js, danger = false) {
    return `<button type="button" class="menu-item${danger ? ' danger' : ''}" onclick="closeAllInspectorMenus(); ${js}">${window.alvaIcon ? window.alvaIcon(icon) : ''} ${label}</button>`;
}

function installedCardHtml(app) {
    const appId = app.app_id;
    const jsId = jsArg(appId);
    const state = appRunState(appId);
    const toggling = appTogglePending.has(appId);
    const hasContainers = getContainersForApp(appId).length > 0;
    const address = state.key === 'running' ? appQuickAddress(appId) : '';
    const isCustom = String(app.source || 'catalog') === 'custom_compose';
    const cachedUpdate = appUpdateStatusCache[appId] || {};
    const updateReady = (cachedUpdate.update_available ?? app.update_available) === true && !isCustom;
    const word = toggling ? 'Working…' : (state.label || (containersLoading ? 'Checking…' : ''));
    const statusKey = toggling ? 'unknown' : state.key;

    let cta;
    if (toggling) {
        cta = '<button type="button" class="btn-secondary app-cta" disabled>Working…</button>';
    } else if (address) {
        cta = `<a class="btn-secondary app-cta" href="${escapeHtml(address)}" target="_blank" rel="noopener" onclick="event.stopPropagation()">Open</a>`;
    } else if (hasContainers && state.key !== 'running') {
        cta = `<button type="button" class="btn-secondary app-cta" onclick="event.stopPropagation(); toggleAppRunning('${jsId}')">Start</button>`;
    } else {
        cta = `<button type="button" class="btn-secondary app-cta" onclick="event.stopPropagation(); selectInstalledApp('${jsId}')">Details</button>`;
    }

    const anyRunning = getContainersForApp(appId).some((c) => c.State === 'running');
    const menuId = `app-menu-${escapeHtml(appId)}`;
    const menu = `
        <div class="menu-wrap" onclick="event.stopPropagation()">
            <button type="button" class="menu-btn" aria-label="More for ${escapeHtml(app.name || appId)}" onclick="toggleInspectorMenu('${menuId}', event)">&#8943;</button>
            <div class="menu-pop" id="${menuId}">
                ${appMenuItem('Details', 'info', `selectInstalledApp('${jsId}')`)}
                ${hasContainers ? appMenuItem(anyRunning ? 'Stop' : 'Start', 'power', `toggleAppRunning('${jsId}')`) : ''}
                ${hasContainers ? appMenuItem('Restart', 'rotate-cw', `restartApp('${jsId}')`) : ''}
                ${updateReady ? appMenuItem('Update', 'circle-arrow-up', `updateApp('${jsId}')`) : ''}
                ${!isCustom ? appMenuItem('Change folders and ports…', 'folder-open', `showAppSettingsDialog('${jsId}')`) : ''}
                <div class="menu-sep"></div>
                ${appMenuItem('Uninstall…', 'trash-2', `uninstallApp('${jsId}')`, true)}
            </div>
        </div>`;

    return `
        <div class="app-card" role="button" tabindex="0" onclick="selectInstalledApp('${jsId}')"
            onkeydown="if (event.key === 'Enter' && event.target === this) selectInstalledApp('${jsId}')">
            <div class="app-head">
                <div class="app-icon">${getAppIcon(appVisual(app))}</div>
                <div class="app-title">
                    <div class="app-name">${escapeHtml(app.name || appId)}</div>
                    <div class="app-sub">${word ? `<span class="app-status ${statusKey}">${escapeHtml(word)}</span>` : ''}${updateReady ? ` <span class="app-update-dot">&middot; Update ready</span>` : ''}</div>
                </div>
                ${menu}
            </div>
            ${state.key === 'partial' ? '<p class="app-description">Part of this app is stopped. Open Details to restart it.</p>' : ''}
            <div class="app-footer">${cta}</div>
        </div>`;
}

function renderInstalledList() {
    const container = document.getElementById('installed-container');
    if (!container || !installedAppsCache.length) return;
    // Keep an open (…) menu open across a quiet refresh.
    const openMenu = document.querySelector('.menu-pop.open')?.id;
    container.innerHTML = `<div class="apps-grid">${installedAppsCache.map(installedCardHtml).join('')}</div>`;
    if (openMenu) document.getElementById(openMenu)?.classList.add('open');
}

function manageButton(label, js, danger = false) {
    return `<button type="button" class="${danger ? 'btn-danger-quiet' : 'btn-quiet'}" onclick="${js}">${label}</button>`;
}

// The detail of one installed app: a dialog, which is a sheet on a phone.
async function renderInspector() {
    const inspector = document.getElementById('app-inspector');
    if (!inspector) return;

    const selected = installedAppsCache.find((app) => app.app_id === selectedAppId);
    if (!selected) {
        if (detailDialog) detailDialog.close();
        return;
    }

    const selectedAtRender = selected.app_id;
    const appContainers = containersLoaded ? getContainersForApp(selected.app_id) : [];
    const runningCount = appContainers.filter((c) => c.State === 'running').length;
    const appDetails = await getAppDetails(selected.app_id);
    const cachedUpdateState = appUpdateStatusCache[selected.app_id];
    const effectiveUpdateState = cachedUpdateState
        ? { ...selected, ...cachedUpdateState }
        : (
            selected.update_status || selected.update_available != null
                ? selected
                : { ...selected, update_status: selected.source === 'custom_compose' ? 'unsupported' : 'checking' }
        );

    if (selectedAppId !== selectedAtRender || !inspector.isConnected) {
        return;
    }

    if (selected.source !== 'custom_compose' && !appUpdateStatusPending.has(selected.app_id) && !cachedUpdateState) {
        void loadAppUpdateStatus(selected.app_id);
    }

    const webUiUrl = buildWebUiUrl(selected.app_id, appDetails, appContainers);
    const networkUrl = buildWebUiUrl(selected.app_id, appDetails, appContainers, window.alvaosWebHost ? window.alvaosWebHost() : '');
    const appId = selected.app_id;
    const escId = escapeHtml(appId);
    const jsId = jsArg(appId);
    const isCustom = String(selected.source || 'catalog') === 'custom_compose';
    const toggling = appTogglePending.has(appId);
    const updateAvailable = effectiveUpdateState.update_available === true && !isCustom;
    const state = appRunState(appId);
    const name = selected.name || appId;

    const statusBits = [`Installed ${escapeHtml(formatDate(selected.installed_at))}`];
    if (isCustom) {
        statusBits.push('Custom app');
    } else if (updateAvailable) {
        statusBits.push('<span class="app-update-dot">Update ready</span>');
    } else if (String(effectiveUpdateState.update_status || '') === 'checking') {
        statusBits.push('Checking for updates…');
    } else if (effectiveUpdateState.update_available === false) {
        statusBits.push('Up to date');
    }

    // Keep the folded sections as the person left them across a refresh.
    const openStates = Array.from(inspector.querySelectorAll('details.disc')).map((d) => d.open);

    inspector.innerHTML = `
        <div class="detail-head">
            <div class="app-icon">${getAppIcon(appVisual(selected))}</div>
            <div>
                <div class="detail-sub" style="margin-top:0;">
                    <span class="app-status ${toggling ? 'unknown' : state.key}">${escapeHtml(toggling ? 'Working…' : (state.label || (runningCount > 0 ? 'Running' : 'Stopped')))}</span>
                    <span>${statusBits.join(' &middot; ')}</span>
                </div>
            </div>
        </div>

        <div class="detail-actions">
            ${webUiUrl
                ? `<a class="btn-primary" href="${escapeHtml(webUiUrl)}" target="_blank" rel="noopener noreferrer">${window.alvaIcon ? window.alvaIcon('external-link') : ''} Open ${escapeHtml(name)}</a>`
                : (selected.app_id === 'tailscale'
                    ? '<button type="button" class="btn-primary" onclick="openTailscaleSignIn()">Sign in to Tailscale</button>'
                    : '<span class="install-hint">This app has no web page to open.</span>')}
            ${appContainers.length > 0 ? `
                <button type="button" class="btn-secondary" ${toggling ? 'disabled' : ''}
                    onclick="toggleAppRunning('${jsId}')">${toggling ? 'Working…' : (runningCount > 0 ? 'Stop' : 'Start')}</button>
            ` : ''}
            ${updateAvailable ? `
                <button type="button" class="btn-update" onclick="updateApp('${jsId}')">
                    ${window.alvaIcon ? window.alvaIcon('circle-arrow-up') : ''} Update
                </button>
            ` : ''}
        </div>

        ${gpuBlock(selected, escId, jsId)}

        <details class="disc">
            <summary>${window.alvaIcon ? window.alvaIcon('info') : ''} Details <span class="chev">${window.alvaIcon ? window.alvaIcon('chevron-right') : '&rsaquo;'}</span></summary>
            <div class="disc-body">
                <div class="inspector-grid">
                    ${networkUrl ? `
                    <div>
                        <div class="inspector-label">Address on your network</div>
                        <div class="inspector-value mono-text">${escapeHtml(networkUrl)}</div>
                    </div>` : ''}
                    <div>
                        <div class="inspector-label">Where it keeps its files</div>
                        <div class="inspector-value mono-text">${escapeHtml(selected.storage_path || '-')}</div>
                    </div>
                    <div>
                        <div class="inspector-label">Storage pool</div>
                        <div class="inspector-value mono-text">${escapeHtml(selected.pool_path || '-')}</div>
                    </div>
                    ${selected.parent_subvolume ? `
                    <div>
                        <div class="inspector-label">Folder</div>
                        <div class="inspector-value mono-text">${escapeHtml(selected.parent_subvolume)}</div>
                    </div>` : ''}
                    <div>
                        <div class="inspector-label">Source</div>
                        <div class="inspector-value">${isCustom ? 'Custom app' : 'AlvaOS app store'}</div>
                    </div>
                </div>
            </div>
        </details>

        <details class="disc">
            <summary>${window.alvaIcon ? window.alvaIcon('layers') : ''} Advanced: containers${containersLoaded ? ` (${appContainers.length})` : ''} <span class="chev">${window.alvaIcon ? window.alvaIcon('chevron-right') : '&rsaquo;'}</span></summary>
            <div class="disc-body">
                ${containersLoaded ? renderContainerTable(appContainers) : `
                    <div class="empty-state" style="padding: 1.5rem 1rem;">
                        <div>Loading…</div>
                    </div>
                `}
            </div>
        </details>

        <div class="detail-manage">
            ${appContainers.length > 0 ? manageButton('Restart', `restartApp('${jsId}')`) : ''}
            ${!isCustom ? manageButton('Change folders and ports…', `showAppSettingsDialog('${jsId}')`) : ''}
            ${!isCustom ? manageButton('Check for updates', `checkAppForUpdates('${jsId}')`) : ''}
            ${manageButton('Uninstall…', `uninstallApp('${jsId}')`, true)}
        </div>
    `;
    inspector.querySelectorAll('details.disc').forEach((d, i) => { if (openStates[i]) d.open = true; });
    // What the app is for (open it, or sign in) goes where every dialog has its main button.
    const footer = detailDialog?.$('.modal-actions');
    const primary = inspector.querySelector('.detail-actions > .btn-primary');
    if (footer) {
        footer.replaceChildren(...(primary ? [primary] : []));
        footer.hidden = !primary;
    }
    if (window.renderAlvaIcons) window.renderAlvaIcons(inspector);
    const title = detailDialog && detailDialog.$('.modal-title span');
    if (title) title.textContent = name;
}

function renderContainerTable(containers) {
    if (containers.length === 0) {
        return `
            <div class="empty-state" style="padding: 1.5rem 1rem;">
                <div>No containers found for this app.</div>
            </div>
        `;
    }

    return `
        <div class="table-scroll">
        <table class="containers-table">
            <thead>
                <tr>
                    <th>Name</th>
                    <th>Status</th>
                    <th>Image</th>
                    <th>Ports</th>
                    <th>Actions</th>
                </tr>
            </thead>
            <tbody>
                ${containers.map((container, i) => {
                    const isRunning = container.State === 'running';
                    const name = container.Names || (container.ID || '').substring(0, 12);
                    const image = container.Image || 'unknown';
                    const portBadges = formatPortBadges(container.Ports);
                    // Security: Use JSON.stringify to safely embed IDs as a JS string literal,
                    // then HTML-escape the result so its double quotes don't terminate the
                    // (also double-quoted) onclick="..." attribute they sit inside - without
                    // this, the browser truncated the handler at the literal's opening quote
                    // and every container action button below silently did nothing.
                    const idJson = escapeHtml(JSON.stringify(container.ID || ''));

                    return `
                        <tr>
                            <td><span class="mono-text" style="font-size: 0.85rem;">${escapeHtml(name)}</span></td>
                            <td>
                                <span class="container-status ${isRunning ? 'running' : 'stopped'}">${escapeHtml(container.State || 'unknown')}</span>
                            </td>
                            <td style="font-size: 0.85rem;">${escapeHtml(image)}</td>
                            <td style="font-size: 0.85rem; line-height: 1.6;">${portBadges}</td>
                            <td>
                                <div class="container-actions">
                                    ${isRunning
                                        ? `<button class="btn-icon" onclick="stopContainer(${idJson})">Stop</button>`
                                        : `<button class="btn-icon" onclick="startContainer(${idJson})">Start</button>`}
                                    <button class="btn-icon" onclick="openTerminalModal(${idJson})">Terminal</button>
                                    <button class="btn-icon" onclick="viewLogs(${idJson})">Logs</button>
                                    <button class="btn-icon btn-danger" onclick="deleteContainer(${idJson})">Delete</button>
                                </div>
                            </td>
                        </tr>
                    `;
                }).join('')}
            </tbody>
        </table>
        </div>
    `;
}

async function loadInstalledWorkspace(preserveSelection = true) {
    const container = document.getElementById('installed-container');
    if (!container) return;
    const requestId = ++installedLoadRequestId;

    // The first load shows a placeholder; later loads update in place, so the page never blinks.
    if (!installedLoadedOnce) {
        container.innerHTML = `
            <div class="empty-state">
                <div class="empty-state-icon">${window.alvaIcon ? window.alvaIcon('loader-circle', '', 'aria-hidden="true"') : ''}</div>
                <div>Loading your apps…</div>
            </div>
        `;
    }

    try {
        const apps = await fetchInstalledAppsData();
        if (requestId !== installedLoadRequestId) return;
        installedAppsCache = apps;
        installedLoadedOnce = true;

        if (installedAppsCache.length === 0) {
            selectedAppId = null;
            containersLoaded = false;
            containersLoading = false;
            containersCache = [];
            if (detailDialog) detailDialog.close();
            container.innerHTML = `
                <div class="empty-state apps-empty">
                    <div class="empty-state-icon">${window.alvaIcon ? window.alvaIcon('package', '', 'aria-hidden="true"') : ''}</div>
                    <strong>No apps yet</strong>
                    <p>Install your first app from the app store.</p>
                    <button type="button" id="open-store-btn" class="btn-primary">Browse the app store</button>
                </div>
            `;

            const openStoreBtn = document.getElementById('open-store-btn');
            if (openStoreBtn) {
                openStoreBtn.addEventListener('click', () => setActiveTab('store'));
            }
            return;
        }

        if (!preserveSelection || !installedAppsCache.some((app) => app.app_id === selectedAppId)) {
            selectedAppId = detailDialog ? null : installedAppsCache[0].app_id;
        }

        const firstPaint = !containersLoaded;
        if (firstPaint) containersLoading = true;
        renderInstalledList();

        try {
            const containers = await fetchContainersData();
            if (requestId !== installedLoadRequestId) return;
            containersCache = containers;
            containersLoaded = true;
        } catch (containersError) {
            if (requestId !== installedLoadRequestId) return;
            console.error('Error loading containers:', containersError);
            if (firstPaint) { containersCache = []; containersLoaded = false; }
        } finally {
            if (requestId === installedLoadRequestId) {
                containersLoading = false;
                renderInstalledList();
                if (detailDialog) renderInspector();
                // The store marks installed apps and port clashes, so it needs
                // the installed list and the containers too.
                if (availableAppsCache.length) renderAvailableApps();
            }
        }
    } catch (error) {
        if (requestId !== installedLoadRequestId) return;
        console.error('Error loading installed apps:', error);
        if (installedLoadedOnce && installedAppsCache.length) return;   // keep what is on screen
        containersLoaded = false;
        containersLoading = false;
        containersCache = [];
        window.renderLoadFailure(container, {
            title: 'Your apps could not be loaded',
            detail: 'AlvaOS did not answer. Your apps and their files are not affected.',
            onRetry: () => loadInstalledWorkspace(true),
        });
    }
}

function selectInstalledApp(appId) {
    selectedAppId = appId;
    closeAllInspectorMenus();
    renderInstalledList();
    if (detailDialog && !detailDialog.closed) {
        renderInspector();
        return;
    }
    detailDialog = openDialog({
        title: escapeHtml((installedAppsCache.find((a) => a.app_id === appId) || {}).name || appId),
        body: '<div id="app-inspector"></div>',
        size: 'wide',
        className: 'app-detail',
        // The app's main button sits in the footer; the rest loads into the middle.
        actions: ' ',
        steps: [{ room: 380 }],
        onClose: () => { detailDialog = null; },
    });
    renderInspector();
}

async function loadAvailableApps() {
    const container = document.getElementById('apps-container');
    if (!container) return;
    if (availableAppsLoadPromise) return availableAppsLoadPromise;

    availableAppsLoadPromise = (async () => {
        try {
            const response = await apiFetch(`${API_BASE}/apps/available`, {
                headers: { 'Authorization': authToken }
            });

            if (!response.ok) throw new Error('Failed to load apps');

            const data = await response.json();
            availableAppsCache = Array.isArray(data.apps) ? data.apps : [];
            populateCategoryFilter(availableAppsCache);
            renderAvailableApps();
        } catch (error) {
            console.error('Error loading apps:', error);
            availableAppsCache = [];
            setStoreMeta('');
            window.renderLoadFailure(container, {
                title: 'The app store could not be loaded',
                detail: 'Check that the NAS has internet, then try again.',
                onRetry: loadAvailableApps,
            });
        } finally {
            availableAppsLoadPromise = null;
        }
    })();

    return availableAppsLoadPromise;
}

function slugifyAppId(value) {
    return String(value || '')
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9._-]+/g, '-')
        .replace(/[-_.]{2,}/g, '-')
        .replace(/^[-_.]+|[-_.]+$/g, '')
        .slice(0, 64)
        .replace(/[-_.]+$/g, '');
}

let composeDialog = null;

function openComposeDialog() {
    if (composeDialog && !composeDialog.closed) return;
    composeDialog = openDialog({
        title: 'Custom app',
        className: 'compose-dialog',
        body: document.getElementById('compose-template').innerHTML,
        actions: `<button type="button" class="btn-secondary" data-close>Cancel</button>
            <button type="button" id="compose-deploy-btn" class="btn-primary" disabled>Add app</button>`,
        steps: [({ $ }) => { const error = $('#compose-yaml-input-error'); error.style.display = 'block'; error.textContent = 'Error'; }],
        onClose: () => { composeDialog = null; },
    });
    composeDialog.$('#compose-app-name').addEventListener('input', updateComposeDeployButtonState);
    composeDialog.$('#compose-pool-select').addEventListener('change', updateComposeDeployButtonState);
    composeDialog.$('#compose-yaml-input').addEventListener('input', updateComposeDeployButtonState);
    composeDialog.$('#compose-deploy-btn').addEventListener('click', deployComposeApp);
    loadComposePoolOptions();
}

function updateComposeDeployButtonState() {
    const deployBtn = document.getElementById('compose-deploy-btn');
    const nameInput = document.getElementById('compose-app-name');
    const poolSelect = document.getElementById('compose-pool-select');
    const yamlInput = document.getElementById('compose-yaml-input');
    if (!deployBtn || !nameInput || !poolSelect || !yamlInput) return;

    const hasName = String(nameInput.value || '').trim().length > 0;
    const hasPool = String(poolSelect.value || '').trim().length > 0;
    const hasYaml = String(yamlInput.value || '').trim().length > 0;
    deployBtn.disabled = !(hasName && hasPool && hasYaml) || poolSelect.disabled;
}

async function loadComposePoolOptions() {
    const poolSelect = document.getElementById('compose-pool-select');
    if (!poolSelect) return;
    if (composePoolsLoadPromise) return composePoolsLoadPromise;

    const previousValue = String(poolSelect.value || '');
    const deployBtn = document.getElementById('compose-deploy-btn');

    composePoolsLoadPromise = (async () => {
        poolSelect.disabled = true;
        poolSelect.innerHTML = '<option value="">Loading pools…</option>';
        if (deployBtn) deployBtn.disabled = true;

        try {
            const response = await apiFetch(`${API_BASE}/storage/pools`, {
                headers: { 'Authorization': authToken }
            });
            if (!response.ok) throw new Error('Failed to load storage pools');

            const data = await response.json();
            const pools = Array.isArray(data?.pools) ? data.pools : [];

            if (pools.length === 0) {
                poolSelect.innerHTML = '<option value="">No storage pools yet</option>';
                setComposeMeta('Apps need a pool (your disks together). Set one up under Storage first.', true);
                return;
            }

            poolSelect.innerHTML = pools.map((pool) => `
                <option value="${escapeHtml(pool.mount_point)}">${escapeHtml(pool.name)} (${escapeHtml(pool.total_size)} total)</option>
            `).join('');

            if (previousValue && pools.some((pool) => String(pool.mount_point) === previousValue)) {
                poolSelect.value = previousValue;
            }

            poolSelect.disabled = false;
            setComposeMeta('Tip: write ${POOL_PATH} where the file keeps its data.', false);
        } catch (error) {
            console.error('Error loading compose pools:', error);
            poolSelect.innerHTML = '<option value="">Storage pools are not available right now</option>';
            setComposeMeta('The pools could not be loaded. Close this and try again.', true);
        } finally {
            composePoolsLoadPromise = null;
            updateComposeDeployButtonState();
        }
    })();

    return composePoolsLoadPromise;
}

async function deployComposeApp() {
    const nameInput = document.getElementById('compose-app-name');
    const poolSelect = document.getElementById('compose-pool-select');
    const yamlInput = document.getElementById('compose-yaml-input');
    const deployBtn = document.getElementById('compose-deploy-btn');
    if (!nameInput || !poolSelect || !yamlInput || !deployBtn) return;

    const appName = String(nameInput.value || '').trim();
    const poolPath = String(poolSelect.value || '').trim();
    const composeYaml = String(yamlInput.value || '').trim();

    const nameError = document.getElementById('compose-app-name-error');
    const poolError = document.getElementById('compose-pool-select-error');
    const yamlError = document.getElementById('compose-yaml-input-error');
    const setFieldError = (el, message) => {
        if (!el) return;
        el.textContent = message || '';
        el.style.display = message ? 'block' : 'none';
    };
    setFieldError(nameError, '');
    setFieldError(poolError, '');
    setFieldError(yamlError, '');

    const appId = slugifyAppId(appName);

    if (!appName) {
        setFieldError(nameError, 'Enter a name for the app.');
        return;
    }
    if (!appId) {
        setFieldError(nameError, 'Use letters or numbers in the name.');
        return;
    }
    if (!poolPath) {
        setFieldError(poolError, 'Choose where the app keeps its files.');
        return;
    }
    if (!composeYaml) {
        setFieldError(yamlError, 'Paste the Docker Compose file.');
        return;
    }

    setLoadingButtonState(deployBtn, true, 'Adding…');
    const dlg = composeDialog;
    let resolvedAppId = appId;
    try {
        const response = await apiFetch(`${API_BASE}/apps/install/compose`, {
            method: 'POST',
            headers: {
                'Authorization': authToken,
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({
                app_name: appName,
                app_id: appId,
                pool_path: poolPath,
                compose_yaml: composeYaml
            })
        });

        const payload = await response.json();
        if (!response.ok) throw new Error(payload?.error || '');
        resolvedAppId = String(payload?.app_id || appId);
    } catch (error) {
        // The file is still there to correct; the reason is a detail, the sentence stays plain.
        console.error('Compose deploy error:', error);
        const box = dlg?.$('#compose-yaml-input-error');
        if (box) {
            box.style.display = 'block';
            box.innerHTML = `The app was not added. Check the Compose file and try again.${error.message ? `<details class="install-advanced"><summary>Details</summary>${escapeHtml(error.message)}</details>` : ''}`;
        }
        setLoadingButtonState(deployBtn, false);
        updateComposeDeployButtonState();
        return;
    }

    dlg?.close();
    showNotification(`Adding "${appName}"…`, 'info');
    try {
        await waitForAppOperation(resolvedAppId, 'install', 1800);
        showNotification(`"${appName}" is running`, 'success');
        setActiveTab('installed');
    } catch (error) {
        console.error('Compose deploy error:', error);
        showNotification(`"${appName}" could not be added. Open Apps to check on it.`, 'error');
    }
}

// ── Install dialog ──────────────────────────────────────────────────────────
// Simple by default: the app in one sentence, then only what the person has to decide (a password the
// app asks for, which pool when there is more than one). Ports, folders and every other app setting are
// filled in for them and wait under one folded "Advanced".

// Folders with the person's own files (media, photos, downloads) are worth
// pointing at a shared folder; settings, caches and databases are not.
function isYourFilesVolume(volume) {
    const text = `${volume?.description || ''} ${volume?.container_path || ''}`;
    if (/config|cache|database|\bdb\b|log|cert|model|runtime|tunnel|credential|vault|setting/i.test(text)) return false;
    return /media|photo|video|music|movie|tv|download|upload|librar|document|files location|pictures/i.test(text);
}

function suggestShare(volume, shares) {
    const text = `${volume?.description || ''} ${volume?.container_path || ''}`.toLowerCase();
    const wanted = [
        [/photo|picture|upload/, /photo|picture|bilder|fotos/],
        [/media|video|movie|tv|music/, /media|movie|film|video|music|tv/],
        [/download/, /download/],
        [/document/, /document|docs|files/],
    ];
    for (const [volumeRe, shareRe] of wanted) {
        if (volumeRe.test(text)) {
            const hit = shares.find((sh) => shareRe.test(String(sh.name || '').toLowerCase()));
            if (hit) return hit.path;
        }
    }
    return '';
}

// A password a person reads off the screen and types once: four groups of four, no look-alike letters.
function friendlyPassword() {
    return generateSecret(16).match(/.{4}/g).join('-');
}

// "WEBUI_SECRET_KEY" -> "Webui secret key", for catalog entries without a label.
function humanizeEnvKey(key) {
    const words = String(key || '').toLowerCase().split(/[_\s]+/).filter(Boolean).join(' ');
    return words.charAt(0).toUpperCase() + words.slice(1);
}

function firstSentence(text) {
    const value = String(text || '').trim();
    const match = value.match(/^.*?[.!?](\s|$)/);
    return (match ? match[0] : value).trim();
}

// How each app setting is handled: asked, filled by the NAS, or generated and kept under Advanced.
function planEnvEntry(entry, appName, nasTimezone) {
    const key = String(entry?.key || '').trim();
    const required = entry?.required === true;
    const secret = entry?.secret === true || (entry?.secret !== false && /(password|token|secret|key|^pass$)/i.test(key));
    const label = String(entry?.label || '').trim() || humanizeEnvKey(key);
    const plan = { key, required, secret, label, description: String(entry?.description || ''), value: String(entry?.default ?? '') };
    if (entry?.provided === true || entry?.ask === true) {
        // Something only the person has (a token from another service): never made up, never shown again.
        plan.provided = true;
        plan.pattern = String(entry?.pattern || '');
        plan.patternHint = String(entry?.pattern_hint || '');
        plan.where = required || entry?.ask === true ? 'ask' : 'advanced';
    } else if (key === 'TZ') {
        plan.value = nasTimezone || plan.value;
        plan.where = 'advanced';
    } else if (required && secret && entry?.generate === true) {
        // A database password nobody types by hand: made here, kept with the app.
        plan.value = generateSecret();
        plan.where = 'advanced';
    } else if (required && secret) {
        // A password the person signs in with: suggested, shown, and shown again when the app is ready.
        plan.value = friendlyPassword();
        plan.label = String(entry?.label || '').trim() || `Admin password for ${appName}`;
        plan.where = 'ask';
    } else if (required && !plan.value) {
        plan.where = 'ask';
    } else {
        plan.where = 'advanced';
    }
    // Required fields never start with a placeholder such as CHANGEME.
    if (required && /^changeme$/i.test(plan.value)) plan.value = '';
    return plan;
}

function askFieldHtml(plan, idx) {
    const id = `install-env-${idx}`;
    const attrs = `id="${id}" data-env-key="${escapeHtml(plan.key)}" data-env-required="${plan.required}" data-env-label="${escapeHtml(plan.label)}"`;
    if (plan.provided) {
        return `
            <div class="install-field">
                <label for="${id}">${escapeHtml(plan.label)}</label>
                <div class="install-field-row"><input ${attrs} type="${plan.secret ? 'password' : 'text'}" autocomplete="off" spellcheck="false" value=""></div>
                <p class="install-hint">${escapeHtml(plan.description)}</p>
            </div>`;
    }
    if (plan.secret) {
        return `
            <div class="install-field">
                <label for="${id}">${escapeHtml(plan.label)}</label>
                <div class="install-field-row">
                    <input ${attrs} data-env-show-after="true" type="text" class="secret-shown" autocomplete="off" spellcheck="false" value="${escapeHtml(plan.value)}">
                    <button type="button" class="btn-secondary" data-generate-for="${id}">New one</button>
                </div>
            </div>`;
    }
    return `
        <div class="install-field">
            <label for="${id}">${escapeHtml(plan.label)}</label>
            ${plan.description && plan.description !== plan.label ? `<p class="install-hint">${escapeHtml(firstSentence(plan.description))}</p>` : ''}
            <div class="install-field-row"><input ${attrs} type="text" value="${escapeHtml(plan.value)}"></div>
        </div>`;
}

function advancedEnvHtml(plan, idx) {
    const id = `install-env-${idx}`;
    return `
        <div class="install-env" title="${escapeHtml(plan.description)}">
            <label for="${id}">${escapeHtml(plan.label)}<small>${escapeHtml(plan.key)}</small></label>
            <input id="${id}" data-env-key="${escapeHtml(plan.key)}" data-env-required="${plan.required}" data-env-label="${escapeHtml(plan.label)}"
                type="${plan.secret ? 'password' : 'text'}" autocomplete="off" value="${escapeHtml(plan.value)}">
        </div>`;
}

function renderInstallFolders(app, poolSelect, pools, shares) {
    const box = document.getElementById('install-folders');
    const where = document.getElementById('install-where');
    if (!box || !where) return;
    const volumes = Array.isArray(app?.config_schema?.volumes) ? app.config_schema.volumes : [];
    const yours = volumes.filter(isYourFilesVolume);
    const poolName = () => (pools.find((p) => p.mount_point === poolSelect.value) || {}).name || '';
    const appId = app.id || '';

    const shareOptions = (selected) => [
        `<option value="">A new folder for this app</option>`,
        ...shares.map((sh) => `<option value="${escapeHtml(sh.path)}"${sh.path === selected ? ' selected' : ''}>Shared folder "${escapeHtml(sh.name)}"</option>`),
    ].join('');

    const renderWhere = () => {
        where.textContent = poolName() ? `Its files are kept in ${poolName()} › apps › ${appId}.` : '';
    };
    box.innerHTML = yours.map((v, i) => `
        <div class="install-folder">
            <label for="install-folder-${i}">${escapeHtml(v.description || v.container_path)}</label>
            <select id="install-folder-${i}" data-container-path="${escapeHtml(v.container_path)}">${shareOptions(suggestShare(v, shares))}</select>
        </div>`).join('');
    poolSelect.onchange = renderWhere;
    renderWhere();
}

function nextFreePort(port, used) {
    let candidate = port;
    while (used[candidate] && candidate < 65535) candidate += 1;
    return candidate;
}

// Ports already taken by another app move to the next free one by themselves.
function renderInstallPorts(app) {
    const fields = document.getElementById('install-port-fields');
    if (!fields) return;
    const ports = Array.isArray(app?.config_schema?.ports) ? app.config_schema.ports : [];
    const used = portsInUse();
    fields.innerHTML = ports.map((p, i) => {
        const taken = used[p.external];
        const value = taken ? nextFreePort(p.external, used) : p.external;
        return `
            <div class="install-port">
                <label for="install-port-${i}">${escapeHtml(p.description || 'Port')}
                    <small class="${taken ? 'warn' : ''}">${taken ? `${escapeHtml(p.external)} is used by ${escapeHtml(taken)}` : `Port ${escapeHtml(p.internal)}/${escapeHtml(p.protocol || 'tcp')} inside the app`}</small></label>
                <input id="install-port-${i}" type="number" min="1" max="65535" value="${escapeHtml(value)}"
                    data-internal="${escapeHtml(p.internal)}" data-default="${escapeHtml(p.external)}">
            </div>`;
    }).join('');
}

function collectInstallChoices() {
    const volumeMappings = {};
    document.querySelectorAll('#install-folders select[data-container-path]').forEach((select) => {
        if (select.value) volumeMappings[select.dataset.containerPath] = select.value;
    });
    const portMappings = {};
    let badPort = false;
    document.querySelectorAll('#install-port-fields input[data-internal]').forEach((input) => {
        const value = Number(input.value);
        if (!Number.isInteger(value) || value < 1 || value > 65535) badPort = true;
        else if (String(value) !== input.dataset.default) portMappings[input.dataset.internal] = value;
    });
    return { volumeMappings, portMappings, badPort };
}

async function nasTimezone() {
    try {
        const res = await apiFetch(`${API_BASE}/system/time`, { headers: { 'Authorization': authToken } });
        if (res.ok) {
            const tz = (await res.json()).timezone;
            if (tz) return tz;
        }
    } catch (_e) { /* the browser's zone below */ }
    try { return Intl.DateTimeFormat().resolvedOptions().timeZone || ''; } catch (_e) { return ''; }
}

// What the person needs after the install: the password they chose, once more, to keep.
let installShowAfter = [];
let installDialog = null;
const installOpen = () => Boolean(installDialog && !installDialog.closed);
const closeInstall = () => { installDialog?.close(); };

function openInstallDialog() {
    closeInstall();
    installDialog = openDialog({
        title: 'Install app',
        className: 'install-dialog',
        // The app's questions, the progress and the last step come later.
        steps: [{ room: 300 }],
        body: document.getElementById('install-template').innerHTML,
        actions: `<button class="btn-secondary close-modal-btn" type="button">Cancel</button>
            <button id="confirm-install-btn" class="btn-primary" type="button" disabled>Install</button>`,
        onClose: () => { installDialog = null; installPollGeneration += 1; },
    });
}

function setInstallView(view) {
    document.getElementById('install-form').hidden = view !== 'form';
    document.getElementById('install-progress-container').style.display = view === 'progress' ? 'block' : 'none';
    document.getElementById('install-done').hidden = view !== 'done';
}

async function showInstallWizard(appId) {
    installShowAfter = [];
    openInstallDialog();
    const dlg = installDialog;
    const ask = document.getElementById('install-ask');
    const advanced = document.getElementById('install-advanced');
    const envFields = document.getElementById('install-env-fields');
    const nopool = document.getElementById('install-nopool');
    const confirmBtn = document.getElementById('confirm-install-btn');
    const closeBtns = dlg.$$('.close-modal-btn');
    const titleEl = dlg.dialog.querySelector('.modal-title span');
    const progressStatus = document.getElementById('install-progress-status');
    setInstallView('form');
    closeBtns.forEach((btn) => { btn.onclick = closeInstall; });

    try {
        const [appRes, poolsRes, sharesRes, timezone] = await Promise.all([
            apiFetch(`${API_BASE}/apps/available/${appId}`, { headers: { 'Authorization': authToken } }),
            apiFetch(`${API_BASE}/storage/pools`, { headers: { 'Authorization': authToken } }),
            apiFetch(`${API_BASE}/storage/shares`, { headers: { 'Authorization': authToken } }).catch(() => null),
            nasTimezone(),
        ]);
        if (!appRes.ok) throw new Error('The app details could not be loaded.');
        if (!poolsRes.ok) throw new Error('The storage pools could not be loaded.');
        const app = await appRes.json();
        const appName = app.name || appId;
        const pools = (await poolsRes.json()).pools || [];
        if (dlg.closed) return;
        let shares = [];
        try {
            if (sharesRes && sharesRes.ok) shares = ((await sharesRes.json()).shares || []).filter((sh) => sh && sh.path);
        } catch (_e) { shares = []; }

        titleEl.textContent = `Install ${appName}`;
        confirmBtn.textContent = `Install ${appName}`;
        document.getElementById('install-app-desc').textContent = firstSentence(app.description);
        document.getElementById('install-app-icon').innerHTML = getAppIcon({ ...app, id: appId });

        // Where its files go: the only pool by itself; a choice only when there is one to make.
        const usable = pools.filter((p) => p.mount_point && p.mount_point !== '/' && p.is_managed !== false)
            .sort((a, b) => (Number(b.free_bytes) || 0) - (Number(a.free_bytes) || 0));
        const poolOptions = usable.map((p) => `<option value="${escapeHtml(p.mount_point)}">${escapeHtml(p.name)}${p.free_bytes ? ` (${escapeHtml(window.alvaosFormatBytes(p.free_bytes))} free)` : ''}</option>`).join('');
        const askParts = [];
        // What should be known before installing (public on the internet, a token from elsewhere).
        if (app.notice) askParts.push(`<p class="install-notice">${escapeHtml(app.notice)}</p>`);
        if (usable.length > 1) {
            askParts.push(`
                <div class="install-field">
                    <label for="install-pool-select">Keep its files on</label>
                    <select id="install-pool-select">${poolOptions}</select>
                </div>`);
        }

        const schema = Array.isArray(app?.config_schema?.environment) ? app.config_schema.environment : [];
        const plans = schema.map((entry) => planEnvEntry(entry, appName, timezone)).filter((p) => p.key);
        plans.forEach((plan, idx) => {
            if (plan.where === 'ask') askParts.push(askFieldHtml(plan, idx));
        });
        envFields.innerHTML = plans.map((plan, idx) => (plan.where === 'advanced' ? advancedEnvHtml(plan, idx) : '')).join('');
        ask.innerHTML = askParts.join('');
        ask.querySelectorAll('[data-generate-for]').forEach((btn) => {
            btn.addEventListener('click', () => {
                const target = document.getElementById(btn.getAttribute('data-generate-for'));
                if (target) { target.value = friendlyPassword(); target.focus(); }
            });
        });

        // With one pool the select is not shown, but it still says which one.
        let poolSelect = document.getElementById('install-pool-select');
        if (!poolSelect) {
            poolSelect = document.createElement('select');
            poolSelect.id = 'install-pool-select';
            poolSelect.hidden = true;
            poolSelect.innerHTML = poolOptions;
            document.getElementById('install-form').appendChild(poolSelect);
        }

        if (!usable.length) {
            // Nothing to install onto yet: the way there is the only action.
            nopool.hidden = false;
            ask.hidden = true;
            confirmBtn.hidden = false;
            confirmBtn.disabled = false;
            confirmBtn.textContent = 'Set up storage';
            confirmBtn.onclick = () => { window.location.href = 'storage.html'; };
            return;
        }
        ask.hidden = false;
        renderInstallFolders({ ...app, id: appId }, poolSelect, usable, shares);
        renderInstallPorts(app);
        advanced.hidden = false;
        confirmBtn.disabled = false;
        (dlg.$('#install-ask input, #install-ask select') || confirmBtn).focus();

        confirmBtn.onclick = async () => {
            const environmentVars = {};
            const missing = [];
            dlg.$$('[data-env-key]').forEach((inputEl) => {
                const key = inputEl.getAttribute('data-env-key');
                const value = (inputEl.value || '').trim();
                inputEl.style.borderColor = '';
                if (inputEl.getAttribute('data-env-required') === 'true' && (!value || value.toUpperCase() === 'CHANGEME')) {
                    missing.push(inputEl);
                    return;
                }
                if (value !== '') environmentVars[key] = inputEl.value;
            });
            const wrong = plans.find((p) => p.pattern && environmentVars[p.key] && !new RegExp(p.pattern).test(environmentVars[p.key]));
            if (wrong) {
                dlg.$(`[data-env-key="${wrong.key}"]`)?.focus();
                showNotification(`${wrong.label}: ${wrong.patternHint}`, 'warning');
                return;
            }
            if (missing.length) {
                if (missing.some((el) => advanced.contains(el))) advanced.open = true;
                missing.forEach((el) => { el.style.borderColor = 'var(--accent-warning)'; });
                missing[0].focus();
                showNotification(`Still needed: ${missing.map((el) => el.dataset.envLabel).join(', ')}.`, 'warning');
                return;
            }
            const choices = collectInstallChoices();
            if (choices.badPort) {
                advanced.open = true;
                showNotification('Ports are numbers from 1 to 65535.', 'warning');
                return;
            }
            installShowAfter = [...document.querySelectorAll('#install-ask [data-env-show-after]')]
                .map((el) => ({ label: el.dataset.envLabel, value: el.value }));

            confirmBtn.disabled = true;
            confirmBtn.textContent = 'Starting…';
            try {
                const installRes = await apiFetch(`${API_BASE}/apps/install`, {
                    method: 'POST',
                    headers: { 'Authorization': authToken, 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        app_id: appId,
                        pool_path: poolSelect.value,
                        volume_mappings: Object.keys(choices.volumeMappings).length ? choices.volumeMappings : undefined,
                        port_mappings: Object.keys(choices.portMappings).length ? choices.portMappings : undefined,
                        environment_vars: Object.keys(environmentVars).length ? environmentVars : undefined,
                    }),
                });
                if (!installRes.ok) {
                    const errorData = await installRes.json().catch(() => ({}));
                    throw new Error(errorData.error || 'The installation did not start.');
                }
                setInstallView('progress');
                progressStatus.textContent = 'Installing…';
                document.getElementById('install-log-content').textContent = '';
                confirmBtn.hidden = true;
                closeBtns.forEach((btn) => { btn.textContent = 'Close'; });
                pollInstallStatus(appId, appName);
            } catch (error) {
                console.error('Install error:', error);
                showNotification(`${appName} could not be installed. Nothing was changed.`, 'error');
                confirmBtn.disabled = false;
                confirmBtn.textContent = `Install ${appName}`;
            }
        };
    } catch (err) {
        console.error('Install dialog:', err);
        if (dlg.closed) return;
        closeInstall();
        showNotification('The app details could not be loaded. Try again in a moment.', 'error');
    }
}

// Folders and ports of an installed app, changed later. Same choices as the
// install dialog; the app is recreated with the same version and keeps its data.
async function showAppSettingsDialog(appId) {
    const installed = installedAppsCache.find((a) => a.app_id === appId) || {};
    const app = await getAppDetails(appId);
    if (!app) {
        showNotification('The app details could not be loaded.', 'error');
        return;
    }
    let shares = [];
    try {
        const res = await apiFetch(`${API_BASE}/storage/shares`, { headers: { 'Authorization': authToken } });
        if (res.ok) shares = ((await res.json()).shares || []).filter((sh) => sh && sh.path);
    } catch (_e) { shares = []; }

    const volumes = Array.isArray(app?.config_schema?.volumes) ? app.config_schema.volumes.filter(isYourFilesVolume) : [];
    const ports = Array.isArray(app?.config_schema?.ports) ? app.config_schema.ports : [];
    const currentFolders = installed.volume_mappings || {};
    const currentPorts = installed.port_mappings || {};
    const used = portsInUse();
    Object.keys(used).forEach((port) => { if (used[port] === (installed.name || appId)) delete used[port]; });

    const folderOptions = (current) => {
        const known = shares.some((sh) => sh.path === current);
        return [
            `<option value=""${current ? '' : ' selected'}>A new folder for this app</option>`,
            ...shares.map((sh) => `<option value="${escapeHtml(sh.path)}"${sh.path === current ? ' selected' : ''}>Shared folder "${escapeHtml(sh.name)}"</option>`),
            current && !known ? `<option value="${escapeHtml(current)}" selected>${escapeHtml(current)}</option>` : '',
        ].join('');
    };

    const dlg = openDialog({
        title: 'Folders and ports',
        className: 'app-settings',
        size: 'wide',
        actions: `
            <button type="button" class="btn-secondary" data-action="cancel" data-close>Cancel</button>
            <button type="button" class="btn-primary" data-action="save"${!volumes.length && !ports.length ? ' disabled' : ''}>Save and restart</button>`,
        body: `
                <p class="install-hint" style="margin-top:0;">${escapeHtml(installed.name || app.name || appId)} restarts with the new settings. Its own settings and database stay where they are.</p>
                ${volumes.length ? `<div class="install-folders">${volumes.map((v, i) => `
                    <div class="install-folder">
                        <label for="app-set-folder-${i}">${escapeHtml(v.description || v.container_path)}</label>
                        <select id="app-set-folder-${i}" data-container-path="${escapeHtml(v.container_path)}">${folderOptions(currentFolders[v.container_path] || '')}</select>
                    </div>`).join('')}
                    <p class="install-hint">Files are not moved: what is in the old folder stays there.</p></div>` : ''}
                ${ports.length ? `<div class="install-port-fields">${ports.map((p, i) => {
                    const value = Number(currentPorts[p.internal] || currentPorts[String(p.internal)] || p.external);
                    return `
                    <div class="install-port">
                        <span>${escapeHtml(p.description || 'Port')}
                            <small id="app-set-port-note-${i}">Inside the app: ${escapeHtml(p.internal)}/${escapeHtml(p.protocol || 'tcp')}</small></span>
                        <input id="app-set-port-${i}" type="number" min="1" max="65535" value="${escapeHtml(value)}"
                            data-internal="${escapeHtml(p.internal)}" data-default="${escapeHtml(p.external)}" aria-label="${escapeHtml(p.description || 'Port')}">
                    </div>`;
                }).join('')}</div>` : ''}
                ${!volumes.length && !ports.length ? '<p class="install-hint">This app has no folders or ports to choose.</p>' : ''}`,
    });
    const overlay = dlg.dialog;
    const close = () => dlg.close();

    const save = overlay.querySelector('[data-action="save"]');
    const checkPorts = () => {
        let problem = false;
        overlay.querySelectorAll('input[data-internal]').forEach((input, i) => {
            const note = overlay.querySelector(`#app-set-port-note-${i}`);
            const value = Number(input.value);
            const port = ports[i] || {};
            let text = `Inside the app: ${port.internal}/${port.protocol || 'tcp'}`;
            let warn = false;
            if (!Number.isInteger(value) || value < 1 || value > 65535) { text = 'A number from 1 to 65535.'; warn = true; }
            else if (used[value]) { text = `${value} is used by ${used[value]}. ${nextFreePort(value, used)} is free.`; warn = true; }
            if (note) { note.textContent = text; note.classList.toggle('warn', warn); }
            problem = problem || warn;
        });
        save.disabled = problem;
    };
    overlay.querySelectorAll('input[data-internal]').forEach((input) => input.addEventListener('input', checkPorts));
    checkPorts();

    save.onclick = async () => {
        const volumeMappings = {};
        overlay.querySelectorAll('select[data-container-path]').forEach((select) => {
            if (select.value) volumeMappings[select.dataset.containerPath] = select.value;
        });
        const portMappings = {};
        overlay.querySelectorAll('input[data-internal]').forEach((input) => {
            if (String(Number(input.value)) !== input.dataset.default) portMappings[input.dataset.internal] = Number(input.value);
        });
        save.disabled = true;
        save.textContent = 'Restarting…';
        try {
            const res = await apiFetch(`${API_BASE}/apps/${encodeURIComponent(appId)}/settings`, {
                method: 'POST',
                headers: { 'Authorization': authToken, 'Content-Type': 'application/json' },
                body: JSON.stringify({ volume_mappings: volumeMappings, port_mappings: portMappings }),
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(data.error || 'The settings were not changed.');
            await waitForAppOperation(appId, 'reconfigure', 900);
            close();
            showNotification('New folders and ports are in use.', 'success');
            await loadInstalledWorkspace(true);
        } catch (error) {
            showNotification(error.message, 'error');
            save.textContent = 'Save and restart';
            checkPorts();
        }
    };
}

// The graphics card for apps that can use one (Jellyfin, Immich, Ollama):
// one switch; the catalog says which service gets it (backend gpu_manager.app_plan).
function gpuBlock(app, escId, jsId) {
    const g = app.gpu || {};
    if (!g.possible) return '';
    const can = g.on || Boolean(g.card);
    let sub;
    if (g.on && g.card) sub = `Uses the ${escapeHtml(g.card)}.`;
    else if (g.card) sub = `Can use the ${escapeHtml(g.card)}: video converts faster, AI models run faster.`;
    else sub = `${escapeHtml(g.why_not || 'No graphics card is ready.')} <a href="apps.html#graphics" onclick="if (window.alvaosGpu) { event.preventDefault(); window.alvaosGpu.open(); }">Set up the graphics card</a>`;
    // With more than one card that fits (say the processor's and a dedicated one): which one this app uses.
    const choose = (g.choices || []).length > 1 ? `
        <label class="app-gpu-pick">Use
            <select id="gpu-card-${escId}" aria-label="Which graphics card" onchange="pickAppGpuCard('${jsId}', this, ${g.on ? 'true' : 'false'})">
                <option value=""${g.chosen ? '' : ' selected'}>The best fit${g.auto ? `: ${escapeHtml(g.auto)}` : ''}</option>
                ${g.choices.map((c) => `<option value="${escapeHtml(c.slot)}"${c.slot === g.chosen ? ' selected' : ''}>${escapeHtml(c.label)}</option>`).join('')}
            </select></label>` : '';
    return `
        <div class="app-gpu">
            <div class="app-gpu-text">
                <div class="app-gpu-title">${window.alvaIcon ? window.alvaIcon('cpu') : ''} Graphics card</div>
                <div class="app-gpu-sub">${sub}</div>
                ${choose}
                ${g.on && g.after ? `<div class="app-gpu-sub">${escapeHtml(g.after)}</div>` : ''}
            </div>
            <label class="toggle" title="${g.on ? 'On' : 'Off'}"><input type="checkbox"${g.on ? ' checked' : ''}${can ? '' : ' disabled'}
                aria-label="Use the graphics card" onchange="setAppGpu('${jsId}', this)"><span class="toggle-slider"></span></label>
        </div>`;
}

// Another card while the app already uses one: it restarts with the new one. While it is off, the choice
// is only remembered until the switch is turned on.
function pickAppGpuCard(appId, select, isOn) {
    if (!isOn) return;
    const box = select.closest('.app-gpu').querySelector('.toggle input');
    if (box) setAppGpu(appId, box);
}

async function setAppGpu(appId, box) {
    const on = box.checked;
    const picked = document.getElementById(`gpu-card-${appId}`);
    box.disabled = true;
    try {
        const res = await apiFetch(`${API_BASE}/apps/${encodeURIComponent(appId)}/gpu`, {
            method: 'POST',
            headers: { 'Authorization': authToken, 'Content-Type': 'application/json' },
            body: JSON.stringify({ on, card: picked ? picked.value : '' }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || 'The graphics card was not changed.');
        showNotification(on ? 'Giving the app the graphics card. It restarts.' : 'Taking the graphics card away. The app restarts.', 'info');
        await waitForAppOperation(appId, 'gpu', 1800);
        showNotification(on ? 'The app uses the graphics card now.' : 'The app runs without the graphics card now.', 'success');
    } catch (error) {
        showNotification(error.message, 'error');
    }
    await loadInstalledWorkspace(true);
}

// A card opens what fits: the app's own page when it is installed, the install dialog when not.
function showAppDetails(appId) {
    if (installedAppsCache.some((a) => a.app_id === appId)) {
        showInstalledApp(appId);
        return;
    }
    showInstallWizard(appId);
}

// Tailscale has no page of its own: its sign-in link is only in its log, so
// the NAS picks it out (backend/api_tailscale.py).
function openTailscaleSignIn() {
    let timer = null;
    const dlg = openDialog({
        title: 'Sign in to Tailscale',
        size: 'narrow',
        body: '<div id="ts-sign-in" aria-live="polite"><p>Asking Tailscale…</p></div>',
        actions: '<button type="button" class="btn-secondary" data-close>Close</button><a class="btn-primary" id="ts-open" target="_blank" rel="noopener noreferrer" hidden>Open the sign-in page</a>',
        // The longest answers, so that the window is tall enough for them.
        steps: [{ room: 110 }],
        onClose: () => clearTimeout(timer),
    });
    const show = async () => {
        let html = '';
        let url = '';
        try {
            const res = await apiFetch(`${API_BASE}/tailscale/sign-in`, { headers: { 'Authorization': authToken } });
            const data = await res.json();
            if (!res.ok) html = `<p>${escapeHtml(data.error || 'Tailscale did not answer.')}</p>`;
            else if (data.state === 'connected') html = '<p>This NAS is signed in to Tailscale.</p><p class="install-hint">If you entered an address to share, approve its route in the Tailscale admin console.</p>';
            else if (data.url) {
                url = data.url;
                html = `<p>Open the sign-in page and sign in there.</p>
                <p class="install-hint">A link lasts about a minute. This window always shows the newest one.</p>`;
            }
            else html = '<p>Tailscale is starting…</p>';
        } catch (_error) {
            html = '<p>The NAS did not answer. Trying again…</p>';
        }
        if (dlg.closed) return;
        const box = dlg.$('#ts-sign-in');
        if (box && box.dataset.html !== html) { box.dataset.html = html; box.innerHTML = html; }
        const link = dlg.$('#ts-open');
        if (url) link.href = url;
        link.hidden = !url;
        timer = setTimeout(show, 5000);
    };
    show();
}

async function installApp(appId) {
    showInstallWizard(appId);
}

async function showUninstallDialog(appId) {
    return new Promise((resolve) => {
        let result = null;
        const dlg = openDialog({
            title: `Uninstall ${escapeHtml((installedAppsCache.find((a) => a.app_id === appId) || {}).name || appId)}?`,
            danger: true,
            body: `
                <p style="margin-top: 0;">The app stops and is removed from this NAS.</p>
                <label class="modal-check">
                    <input type="checkbox" class="uninstall-keep-data" checked>
                    <span>Keep the app's data</span>
                </label>
                <p class="install-hint">Untick this to delete its data for good.</p>`,
            actions: `
                <button type="button" class="btn-secondary" data-close>Cancel</button>
                <button type="button" class="btn-primary btn-danger" data-action="confirm">Uninstall app</button>`,
            onClose: () => resolve(result),
        });
        dlg.$('[data-action="confirm"]').onclick = () => {
            result = !!dlg.$('.uninstall-keep-data')?.checked;
            dlg.close();
        };
    });
}

async function uninstallApp(appId) {
    const keepData = await showUninstallDialog(appId);
    if (keepData === null) return;

    try {
        const response = await apiFetch(`${API_BASE}/apps/${appId}`, {
            method: 'DELETE',
            headers: {
                'Authorization': authToken,
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({ keep_data: keepData })
        });

        if (!response.ok) {
            const error = await response.json();
            throw new Error(error.error || 'The app could not be uninstalled.');
        }

        showNotification('The app is uninstalled.', 'success');
        await loadInstalledWorkspace(false);

    } catch (error) {
        console.error('Uninstallation error:', error);
        showNotification(`The app could not be uninstalled: ${error.message}`, 'error');
    }
}

function wait(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForAppOperation(appId, expectedAction = 'update', timeoutSeconds = 900) {
    const started = Date.now();

    while (true) {
        if ((Date.now() - started) / 1000 > timeoutSeconds) {
            throw new Error('Timed out while waiting for app operation status');
        }

        const response = await apiFetch(`${API_BASE}/apps/install/status`, {
            headers: { 'Authorization': authToken }
        });

        if (!response.ok) {
            await wait(2000);
            continue;
        }

        const data = await response.json();
        const statusAppId = String(data?.app_id || '');
        const status = String(data?.status || '').toLowerCase();
        const action = String(data?.action || 'install').toLowerCase();

        if (statusAppId !== appId) {
            await wait(1500);
            continue;
        }

        if (expectedAction && action !== String(expectedAction).toLowerCase()) {
            await wait(1500);
            continue;
        }

        if (status === 'success') {
            return data;
        }

        if (status === 'error') {
            throw new Error(data?.message || 'Operation failed');
        }

        await wait(1500);
    }
}

async function updateApp(appId) {
    const appName = (installedAppsCache.find((a) => a.app_id === appId) || {}).name || appId;
    const ok = await window.showConfirm(`Update ${appName}?\nThe app restarts briefly. Its data stays.`, { confirmLabel: `Update ${appName}` });
    if (!ok) return;

    try {
        const response = await apiFetch(`${API_BASE}/apps/${appId}/update`, {
            method: 'POST',
            headers: {
                'Authorization': authToken,
                'Content-Type': 'application/json'
            }
        });

        const payload = await response.json();
        if (!response.ok) {
            throw new Error(payload?.error || 'The update did not start.');
        }

        showNotification(`Updating ${appName}…`, 'info');
        await waitForAppOperation(appId, 'update', 1800);
        showNotification(`${appName} is up to date`, 'success');
        await loadInstalledWorkspace(true);
    } catch (error) {
        console.error('Update error:', error);
        showNotification(`${appName} could not be updated: ${error.message}`, 'error');
    }
}

// Toggle an inspector overflow (...) menu, closing any other open menu first.
function toggleInspectorMenu(id, event) {
    if (event) event.stopPropagation();
    const pop = document.getElementById(id);
    if (!pop) return;
    const willOpen = !pop.classList.contains('open');
    document.querySelectorAll('.menu-pop.open').forEach((m) => {
        if (m !== pop) m.classList.remove('open');
    });
    pop.classList.toggle('open', willOpen);
}

function closeAllInspectorMenus() {
    document.querySelectorAll('.menu-pop.open').forEach((m) => m.classList.remove('open'));
}

// Force a fresh update check from the (...) menu and report the outcome calmly.
async function checkAppForUpdates(appId) {
    showNotification('Checking for updates…', 'info');
    await loadAppUpdateStatus(appId, true);
    if (selectedAppId === appId) await renderInspector();

    const state = appUpdateStatusCache[appId] || {};
    if (state.update_available === true) {
        showNotification('An update is ready.', 'info');
    } else if (state.update_available === false) {
        showNotification('This app is up to date.', 'success');
    } else {
        showNotification(state.update_check_error || 'The update status is not available right now.', 'error');
    }
}

// Restart an app: stop any running containers, then start all of them again.
async function restartApp(appId) {
    if (appTogglePending.has(appId)) return;
    const appContainers = getContainersForApp(appId);
    if (appContainers.length === 0) return;

    appTogglePending.add(appId);
    renderInstalledList();
    if (selectedAppId === appId) await renderInspector();

    try {
        const running = appContainers.filter((c) => c.State === 'running');
        await Promise.allSettled(running.map((c) =>
            apiFetch(`${API_BASE}/containers/${c.ID}/stop`, {
                method: 'POST',
                headers: { 'Authorization': authToken }
            })
        ));
        const results = await Promise.allSettled(appContainers.map((c) =>
            apiFetch(`${API_BASE}/containers/${c.ID}/start`, {
                method: 'POST',
                headers: { 'Authorization': authToken }
            }).then((res) => {
                if (!res.ok) throw new Error(`Failed to start ${c.Names || c.ID}`);
            })
        ));

        const failedCount = results.filter((r) => r.status === 'rejected').length;
        if (failedCount > 0) {
            showNotification(`The app restarted, but ${failedCount} part${failedCount === 1 ? '' : 's'} did not start.`, 'error');
        } else {
            showNotification('The app restarted.', 'success');
        }
    } catch (error) {
        console.error('Restart app error:', error);
        showNotification(`The app could not be restarted: ${error.message}`, 'error');
    } finally {
        appTogglePending.delete(appId);
        await loadInstalledWorkspace(true);
    }
}

async function toggleAppRunning(appId) {
    if (appTogglePending.has(appId)) return;
    const appContainers = getContainersForApp(appId);
    if (appContainers.length === 0) return;

    const anyRunning = appContainers.some((c) => c.State === 'running');
    const action = anyRunning ? 'stop' : 'start';
    const targets = anyRunning
        ? appContainers.filter((c) => c.State === 'running')
        : appContainers.filter((c) => c.State !== 'running');

    appTogglePending.add(appId);
    renderInstalledList();
    if (selectedAppId === appId) await renderInspector();

    try {
        const results = await Promise.allSettled(targets.map((c) =>
            apiFetch(`${API_BASE}/containers/${c.ID}/${action}`, {
                method: 'POST',
                headers: { 'Authorization': authToken }
            }).then((res) => {
                if (!res.ok) throw new Error(`Failed to ${action} ${c.Names || c.ID}`);
            })
        ));

        const failedCount = results.filter((r) => r.status === 'rejected').length;
        if (failedCount > 0) {
            showNotification(`The app could not be ${action === 'stop' ? 'stopped' : 'started'}.`, 'error');
        } else {
            showNotification(`The app is ${action === 'stop' ? 'stopped' : 'running'}.`, 'success');
        }
    } catch (error) {
        console.error('Toggle app running error:', error);
        showNotification(`The app could not be ${action === 'stop' ? 'stopped' : 'started'}: ${error.message}`, 'error');
    } finally {
        appTogglePending.delete(appId);
        await loadInstalledWorkspace(true);
    }
}

async function startContainer(containerId) {
    try {
        const response = await apiFetch(`${API_BASE}/containers/${containerId}/start`, {
            method: 'POST',
            headers: { 'Authorization': authToken }
        });

        if (!response.ok) throw new Error('Failed to start container');

        showNotification('Container started', 'success');
        await loadInstalledWorkspace(true);

    } catch (error) {
        console.error('Start error:', error);
        showNotification(`Failed to start: ${error.message}`, 'error');
    }
}

async function stopContainer(containerId) {
    try {
        const response = await apiFetch(`${API_BASE}/containers/${containerId}/stop`, {
            method: 'POST',
            headers: { 'Authorization': authToken }
        });

        if (!response.ok) throw new Error('Failed to stop container');

        showNotification('Container stopped', 'success');
        await loadInstalledWorkspace(true);

    } catch (error) {
        console.error('Stop error:', error);
        showNotification(`Failed to stop: ${error.message}`, 'error');
    }
}

async function deleteContainer(containerId) {
    const ok = typeof window.showConfirm === 'function'
        ? await window.showConfirm(`Delete container "${containerId}"?\n\nThis force-removes the Docker container. App data volumes are not deleted.`)
        : false;
    if (!ok) return;

    try {
        const response = await apiFetch(`${API_BASE}/containers/${containerId}?force=true`, {
            method: 'DELETE',
            headers: { 'Authorization': authToken }
        });

        if (!response.ok) throw new Error('Failed to delete container');

        showNotification('Container deleted', 'success');
        await loadInstalledWorkspace(true);

    } catch (error) {
        console.error('Delete error:', error);
        showNotification(`Failed to delete: ${error.message}`, 'error');
    }
}

function findContainerById(containerId) {
    return containersCache.find((container) => container.ID === containerId)
        || containersCache.find((container) => String(container.ID || '').startsWith(containerId));
}

function openLogsModal(containerId) {
    const modal = document.getElementById('container-logs-modal');
    const titleEl = document.getElementById('container-logs-title');
    const metaEl = document.getElementById('container-logs-meta');
    const contentEl = document.getElementById('container-logs-content');

    if (!modal || !titleEl || !metaEl || !contentEl) {
        showNotification('Logs modal not available', 'error');
        return;
    }

    activeLogsContainerId = containerId;

    const container = findContainerById(containerId);
    const displayName = container?.Names || containerId;

    titleEl.textContent = `Container Logs: ${displayName}`;
    metaEl.textContent = `Container ID: ${containerId}`;
    contentEl.textContent = 'Loading logs…';

    modal.style.display = 'flex';
    modal.setAttribute('aria-hidden', 'false');

    loadContainerLogs(containerId, true);
}

function closeLogsModal() {
    const modal = document.getElementById('container-logs-modal');
    if (!modal) return;

    modal.style.display = 'none';
    modal.setAttribute('aria-hidden', 'true');
    activeLogsContainerId = null;
}

function openTerminalModal(containerId) {
    const modal = document.getElementById('container-terminal-modal');
    const titleEl = document.getElementById('container-terminal-title');
    const metaEl = document.getElementById('container-terminal-meta');
    const outputEl = document.getElementById('container-terminal-output');
    const inputEl = document.getElementById('container-terminal-input');

    if (!modal || !titleEl || !metaEl || !outputEl || !inputEl) {
        showNotification('Terminal modal not available', 'error');
        return;
    }

    activeTerminalContainerId = containerId;
    const container = findContainerById(containerId);
    const displayName = container?.Names || containerId;

    titleEl.textContent = `Container Terminal: ${displayName}`;
    metaEl.textContent = `Container ID: ${containerId}`;
    outputEl.textContent = '# Connected. Enter a shell command and press Run.\n';
    inputEl.value = '';

    modal.style.display = 'flex';
    modal.setAttribute('aria-hidden', 'false');
    inputEl.focus();
}

function closeTerminalModal() {
    const modal = document.getElementById('container-terminal-modal');
    if (!modal) return;

    modal.style.display = 'none';
    modal.setAttribute('aria-hidden', 'true');
    activeTerminalContainerId = null;
}

function appendTerminalOutput(text) {
    const outputEl = document.getElementById('container-terminal-output');
    if (!outputEl) return;
    outputEl.textContent += `${text}\n`;
    outputEl.scrollTop = outputEl.scrollHeight;
}

async function runTerminalCommand() {
    if (!activeTerminalContainerId) return;

    const inputEl = document.getElementById('container-terminal-input');
    const runBtn = document.getElementById('container-terminal-run-btn');
    if (!inputEl || !runBtn) return;

    const command = String(inputEl.value || '').trim();
    if (!command) {
        showNotification('Type a command first.', 'error');
        return;
    }

    runBtn.disabled = true;
    appendTerminalOutput(`$ ${command}`);

    try {
        const response = await apiFetch(`${API_BASE}/containers/${activeTerminalContainerId}/exec`, {
            method: 'POST',
            headers: {
                'Authorization': authToken,
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({
                command,
                timeout: 120
            })
        });

        const data = await response.json();
        if (!response.ok) {
            throw new Error(data?.error || 'Failed to run command');
        }

        const output = String(data?.output || '').trim();
        if (output) appendTerminalOutput(output);
        appendTerminalOutput(`[exit ${Number(data?.exit_code ?? 1)}]\n`);
    } catch (error) {
        appendTerminalOutput(`Error: ${error.message}\n`);
    } finally {
        runBtn.disabled = false;
        inputEl.focus();
        inputEl.select();
    }
}

function clearTerminalOutput() {
    const outputEl = document.getElementById('container-terminal-output');
    if (!outputEl) return;
    outputEl.textContent = '';
}

async function loadContainerLogs(containerId, scrollToBottom = false) {
    const metaEl = document.getElementById('container-logs-meta');
    const contentEl = document.getElementById('container-logs-content');
    if (!metaEl || !contentEl) return;

    const requestId = ++activeLogsRequestId;

    try {
        const response = await apiFetch(`${API_BASE}/containers/${containerId}/logs?lines=400`, {
            headers: { 'Authorization': authToken }
        });

        if (!response.ok) throw new Error('Failed to fetch logs');

        const data = await response.json();
        if (requestId !== activeLogsRequestId || activeLogsContainerId !== containerId) return;

        contentEl.textContent = data.logs || '(no log output)';
        metaEl.textContent = `Container ID: ${containerId} | Updated: ${new Date().toLocaleTimeString()}`;

        if (scrollToBottom) {
            contentEl.scrollTop = contentEl.scrollHeight;
        }

    } catch (error) {
        if (requestId !== activeLogsRequestId || activeLogsContainerId !== containerId) return;
        console.error('Logs error:', error);
        contentEl.textContent = `Could not read this app's logs.\n\nThe app itself keeps running - only the log view is unavailable.\n\nDetails: ${error.message}`;
        metaEl.textContent = `Container ID: ${containerId} | Error`;
    }
}

function viewLogs(containerId) {
    openLogsModal(containerId);
}

document.getElementById('app-search-input')?.addEventListener('input', (event) => {
    availableSearchQuery = String(event.target?.value || '');
    renderAvailableApps();
});
document.getElementById('app-category-chips')?.addEventListener('click', (event) => {
    const chip = event.target.closest('[data-category]');
    if (!chip) return;
    availableCategoryFilter = chip.dataset.category || 'all';
    populateCategoryFilter(availableAppsCache);
    renderAvailableApps();
});
document.getElementById('container-logs-close-btn')?.addEventListener('click', closeLogsModal);
document.getElementById('container-logs-close-x')?.addEventListener('click', closeLogsModal);
document.getElementById('container-logs-refresh-btn')?.addEventListener('click', () => {
    if (activeLogsContainerId) {
        loadContainerLogs(activeLogsContainerId, false);
    }
});
document.getElementById('container-logs-modal')?.addEventListener('click', (event) => {
    if (event.target?.id === 'container-logs-modal') {
        closeLogsModal();
    }
});
document.getElementById('container-terminal-close-btn')?.addEventListener('click', closeTerminalModal);
document.getElementById('container-terminal-close-x')?.addEventListener('click', closeTerminalModal);
document.getElementById('container-terminal-run-btn')?.addEventListener('click', runTerminalCommand);
document.getElementById('container-terminal-clear-btn')?.addEventListener('click', clearTerminalOutput);
document.getElementById('container-terminal-input')?.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.shiftKey) {
        event.preventDefault();
        runTerminalCommand();
    }
});
document.getElementById('toggle-compose-btn')?.addEventListener('click', openComposeDialog);
document.getElementById('container-terminal-modal')?.addEventListener('click', (event) => {
    if (event.target?.id === 'container-terminal-modal') {
        closeTerminalModal();
    }
});
document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
        closeLogsModal();
        closeTerminalModal();
        closeAllInspectorMenus();
    }
});
// Any click outside an open (...) menu dismisses it. Menu buttons/items call
// stopPropagation, so in-menu clicks never reach this handler.
document.addEventListener('click', closeAllInspectorMenus);

let installPollGeneration = 0;

async function pollInstallStatus(appId, appName = appId) {
    // A newer install (or a reopened dialog) ends this poll loop.
    const generation = ++installPollGeneration;
    const statusEl = document.getElementById('install-progress-status');
    const percentEl = document.getElementById('install-progress-percent');
    const barEl = document.getElementById('install-progress-bar');
    const logEl = document.getElementById('install-log-content');
    const logContainer = document.getElementById('install-log-container');
    const confirmBtn = document.getElementById('confirm-install-btn');
    const dlg = installDialog;

    const poll = async () => {
        if (generation !== installPollGeneration) return;
        try {
            const res = await apiFetch(`${API_BASE}/apps/install/status`, {
                headers: { 'Authorization': authToken }
            });
            if (!res.ok) {
                setTimeout(poll, 2000);
                return;
            }

            const data = await res.json();

            if (data.status === 'idle') {
                setTimeout(poll, 1000);
                return;
            }

            const progress = Number.isFinite(Number(data.progress)) ? Math.max(0, Math.min(100, Number(data.progress))) : null;
            statusEl.textContent = data.message || 'Installing…';
            percentEl.textContent = progress === null ? '' : `${Math.round(progress)}%`;
            barEl.classList.toggle('indeterminate', progress === null);
            barEl.style.width = progress === null ? '' : `${progress}%`;

            if (data.logs && data.logs.length > 0) {
                logEl.textContent = data.logs.join('\n');
                logContainer.scrollTop = logContainer.scrollHeight;
            }

            if (data.status === 'success') {
                loadInstalledWorkspace(true);
                const keep = installShowAfter;
                installShowAfter = [];
                if (keep.length && installOpen()) {
                    // The password they sign in with, once more, before the dialog goes.
                    const done = document.getElementById('install-done');
                    done.innerHTML = `
                        <p><strong>${escapeHtml(appName)} is ready.</strong></p>
                        ${keep.map((k, i) => `
                            <div class="install-field">
                                <label for="install-done-${i}">${escapeHtml(k.label)}</label>
                                <div class="install-field-row">
                                    <input id="install-done-${i}" type="text" class="secret-shown" readonly value="${escapeHtml(k.value)}">
                                    <button type="button" class="btn-secondary" data-copy="install-done-${i}">Copy</button>
                                </div>
                            </div>`).join('')}
                        <p class="install-hint">Save it in your password manager: you sign in to ${escapeHtml(appName)} with it.</p>`;
                    done.querySelectorAll('[data-copy]').forEach((btn) => btn.addEventListener('click', async () => {
                        const input = document.getElementById(btn.dataset.copy);
                        try { await navigator.clipboard.writeText(input.value); btn.textContent = 'Copied'; } catch (_e) { input.select(); }
                    }));
                    setInstallView('done');
                    confirmBtn.hidden = false;
                    confirmBtn.disabled = false;
                    confirmBtn.textContent = 'Done';
                    confirmBtn.onclick = closeInstall;
                    dlg.$$('.close-modal-btn').forEach((btn) => { btn.hidden = true; });
                    confirmBtn.focus();
                    showNotification(`${appName} is installed.`, 'success');
                    return;
                }
                showNotification(`${appName} is installed.`, 'success');
                statusEl.textContent = `${appName} is ready.`;
                setTimeout(() => { if (generation === installPollGeneration) closeInstall(); }, 1500);
                return;
            }

            if (data.status === 'error') {
                showNotification(`${appName} could not be installed. See Details.`, 'error');
                statusEl.textContent = 'The installation did not finish.';
                barEl.classList.remove('indeterminate');
                statusEl.style.color = 'var(--accent-danger)';
                const details = dlg?.$('.install-log-details');
                if (details) details.open = true;
                // Same choices, once more: the install button's handler reads the (hidden) form again.
                confirmBtn.hidden = false;
                confirmBtn.disabled = false;
                confirmBtn.textContent = 'Try again';
                return;
            }

            setTimeout(poll, 1000);

        } catch (error) {
            console.error('Polling error:', error);
            setTimeout(poll, 2000);
        }
    };

    poll();
}

// Default view: installed apps + containers
setActiveTab('installed');

// The page keeps itself current: no Refresh button. A quiet reload every 20 s and when the tab is shown again,
// but never while a dialog is open or an app is being changed.
function quietRefresh() {
    if (document.hidden || anyDialogOpen() || appTogglePending.size || document.querySelector('.menu-pop.open')) return;
    if (document.getElementById('tab-installed')?.classList.contains('active')) loadInstalledWorkspace(true);
}
setInterval(quietRefresh, 20000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) quietRefresh(); });
