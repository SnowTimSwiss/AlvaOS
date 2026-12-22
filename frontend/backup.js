// Backup page. Each tab shows the state and one or two actions; settings,
// restoring and the USB disk open in dialogs.
let backupSources = [];
let backupTargets = [];
let backupSettings = {};
let backupStatus = {};
let backupSystemState = {};
let poolPoints = [];      // restore points of shared folders, newest first (copies on the USB disk included)
let systemPoints = [];    // restore points of AlvaOS itself, newest first
let buddyState = {};
let buddySettings = {};
let buddyRemoteSnapshots = [];
let buddyRemoteVault = {};
let selectedBuddyRestorePeerId = '';

function backupToken() {
    return localStorage.getItem('alvaos_token') || '';
}

function backupNotify(message, type = 'info') {
    if (window.showToast) {
        window.showToast(message, type);
        return;
    }
    if (type === 'error') console.error(message);
    else console.log(message);
}

function backupEscapeHtml(value) {
    return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

const esc = backupEscapeHtml;

function backupDayDiff(date) {
    const startOf = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
    return Math.round((startOf(new Date()) - startOf(date)) / 86400000);
}

// "Today", "Yesterday", a weekday for the last week, then "Tue 16 Dec" (with the year when it is not this one).
function backupDayLabel(date) {
    const diff = backupDayDiff(date);
    if (diff === 0) return 'Today';
    if (diff === 1) return 'Yesterday';
    if (diff === -1) return 'Tomorrow';
    if (diff > 1 && diff < 7) return date.toLocaleDateString([], { weekday: 'long' });
    const opts = { weekday: 'short', day: 'numeric', month: 'short' };
    if (date.getFullYear() !== new Date().getFullYear()) opts.year = 'numeric';
    return date.toLocaleDateString([], opts);
}

function backupTimeLabel(date) {
    return date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

function backupFormatDate(value) {
    if (!value) return '-';
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return '-';
    return `${backupDayLabel(date)}, ${backupTimeLabel(date)}`;
}

// The same inside a sentence: "today at 3:00 AM", "on Tue 16 Dec at 3:00 AM".
function backupWhen(value) {
    const date = new Date(value);
    if (!value || Number.isNaN(date.getTime())) return '';
    const day = backupDayLabel(date);
    const lead = ['Today', 'Yesterday', 'Tomorrow'].includes(day) ? day.toLowerCase() : `on ${day}`;
    return `${lead} at ${backupTimeLabel(date)}`;
}

function backupShortDate(value) {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return '';
    const opts = { day: 'numeric', month: 'short' };
    if (date.getFullYear() !== new Date().getFullYear()) opts.year = 'numeric';
    return date.toLocaleDateString([], opts);
}

function backupFormatBytes(bytes) {
    return window.alvaosFormatBytes(Number(bytes) || 0);
}

function backupFolderName(path) {
    const trimmed = String(path || '').replace(/\/+$/, '');
    return trimmed.split('/').pop() || trimmed || '-';
}

function backupJoinNames(names) {
    if (names.length <= 1) return names[0] || '';
    return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

async function backupApi(path, options = {}) {
    const headers = options.headers || {};
    headers.Authorization = backupToken();
    if (options.json) {
        headers['Content-Type'] = 'application/json';
        options.body = JSON.stringify(options.json);
        delete options.json;
    }
    let response;
    try {
        response = await fetch(`${API_BASE}${path}`, { ...options, headers });
    } catch {
        if (options.method && options.method !== 'GET') backupNotify('AlvaOS did not answer. Check that it is on, then try again.', 'error');
        return null;
    }
    if (response.status === 401) {
        window.location.href = '/login.html';
        return null;
    }
    return response;
}

async function backupReadJson(response) {
    if (!response) return null;
    try {
        return await response.json();
    } catch {
        return null;
    }
}

// ----------------------------------------------------------------------------
// PLAIN WORDS FOR FAILURES
// ----------------------------------------------------------------------------

// The backend's words are for Details. The causes we can name for certain get one sentence and a next
// step; anything else gets the generic sentence, so that no wrong advice is given.
const BACKUP_PROBLEMS = [
    ['vaultfull', /vault on the buddy is full/i,
        'There is no room left at your buddy\u2019s. Ask for more space there or keep fewer copies.'],
    ['full', /No space left on device|Disk quota exceeded/i,
        'There is no free space left.'],
    ['disk', /Input\/output error/i,
        'A disk reported a read or write error. Check your disks under Storage.'],
    ['unplugged', /The backup disk is not connected/i,
        'The backup disk is not connected. Plug it in.'],
    ['unplugged', /The backup disk could not be mounted/i,
        'The backup disk could not be opened. Unplug it and plug it in again.'],
    ['friend', /Buddy is not reachable|HTTPS?ConnectionPool|Max retries exceeded|Failed to establish a new connection/i,
        'Your buddy\u2019s AlvaOS could not be reached.'],
    ['password', /Wrong (encryption )?password|Invalid encryption password/i,
        'The password is not right.'],
];

// Paths and quoted names are the person's own words (a folder called "offline"): never match on them.
function backupProblem(raw) {
    const text = String(raw || '')
        .replace(/(^|[\s(=])'[^'\n]*'/g, '$1')
        .replace(/(^|[\s(=:])"[^"\n]*"/g, '$1')
        .replace(/(^|[\s(=])\/[^\s:;'"]+/g, '$1');   // "Input/output" is not a path
    const hit = BACKUP_PROBLEMS.find(([, re]) => re.test(text));
    return hit ? { kind: hit[0], text: hit[2] } : null;
}

function backupLooksTechnical(text) {
    return /sudo|command (failed|timed out)|btrfs|errno|traceback|exception|stderr|exit (code|status)|HTTP \d{3}|scheduler error|^error:|\/(mnt|dev|usr|var|bin|opt)\/|\[Errno/i.test(text) || text.length > 160;
}

// For toasts: the known cause, else the server's own sentence, else ours.
function backupPlain(raw, fallback) {
    const text = String(raw || '').trim();
    const known = backupProblem(text);
    if (known) return known.text;
    return text && !backupLooksTechnical(text) ? text : fallback;
}

function problemDetails(raw) {
    return raw ? `<details class="bk-raw"><summary>Details</summary><pre>${esc(raw)}</pre></details>` : '';
}

// What happened, whether files are safe, one button for the next step, the raw words folded away.
function showProblem(id, raw, { lead, safe, actions }) {
    const box = document.getElementById(id);
    if (!box) return;
    box.hidden = !raw;
    if (!raw) { box.innerHTML = ''; box.dataset.raw = ''; return; }
    if (box.dataset.raw === raw) return;   // keep Details open across refreshes
    box.dataset.raw = raw;
    const known = backupProblem(raw);
    const kind = known ? known.kind : 'unknown';
    const action = actions[kind] || actions.unknown;
    // After a disk error nothing about the files is certain enough to promise.
    box.innerHTML = `<p><strong>${esc(lead)}</strong> ${esc(known ? known.text : '')} ${esc(kind === 'disk' ? '' : safe)}</p>
        ${action ? `<button type="button" class="btn-secondary">${esc(action.label)}</button>` : ''}
        ${problemDetails(raw)}`;
    box.querySelector('button')?.addEventListener('click', action?.run);
}

// ----------------------------------------------------------------------------
// SMALL PIECES FOR THE DIALOGS
// ----------------------------------------------------------------------------

const POOL_INTERVALS = [[60, 'Every hour'], [360, 'Every 6 hours'], [720, 'Every 12 hours'], [1440, 'Every day'], [10080, 'Every week']];
const SYSTEM_INTERVALS = [[1440, 'Every day'], [10080, 'Every week'], [43200, 'Every month']];

function optionsHtml(items, selected) {
    return items.map(([value, label]) => `<option value="${esc(value)}"${String(value) === String(selected) ? ' selected' : ''}>${esc(label)}</option>`).join('');
}

function toggleHtml(id, checked, label) {
    return `<label class="toggle"><input type="checkbox" id="${id}"${checked ? ' checked' : ''} aria-label="${esc(label)}"><span class="toggle-slider"></span></label>`;
}

// Shared folders by name only; the pool is added when two have the same name.
function shareSources() {
    return (Array.isArray(backupSources) ? backupSources : []).filter((s) => String(s?.kind || 'subvolume').toLowerCase() === 'subvolume');
}

function sourceLabel(path) {
    const list = shareSources();
    const name = backupFolderName(path);
    const same = list.filter((s) => backupFolderName(s.path) === name);
    if (same.length > 1) {
        const hit = list.find((s) => s.path === path);
        if (hit?.pool_name) return `${name} (${hit.pool_name})`;
    }
    return name;
}

function folderChecksHtml(cls, selected) {
    const list = shareSources();
    if (!list.length) return '<p class="bk-hint">No shared folders yet. Make one under Storage first.</p>';
    const chosen = new Set((selected || []).map(String));
    return `<div class="bk-checks">${list.map((s) => `
        <label class="bk-check"><input type="checkbox" class="${cls}" value="${esc(s.path)}"${chosen.has(s.path) ? ' checked' : ''}><span>${esc(sourceLabel(s.path))}</span></label>`).join('')}</div>`;
}

function checkedValues(root, cls) {
    return Array.from(root.querySelectorAll(`.${cls}:checked`)).map((el) => String(el.value || '').trim()).filter(Boolean);
}

function targetLabel(target) {
    const name = String(target?.name || '');
    if (String(target?.kind || '').toLowerCase() === 'system') return 'The system disk';
    return name.replace(/^Pool:\s*/i, '') || backupFolderName(target?.path);
}

function targetSelectHtml(id, selected, items) {
    const list = items.filter((t) => t.path);
    const known = new Set(list.map((t) => t.path));
    const extra = selected && !known.has(selected) ? `<option value="${esc(selected)}" selected>As set before</option>` : '';
    return `<select id="${id}" class="select-input">${list.map((t) => `<option value="${esc(t.path)}"${t.path === selected ? ' selected' : ''}>${esc(targetLabel(t))}</option>`).join('')}${extra}</select>`;
}

// Restore points of one day on one line, the times as buttons. `chip(entry)` gives a button's inner HTML.
function whenListHtml(entries, chip, attrs) {
    const days = [];
    entries.forEach((entry, index) => {
        const date = new Date(entry.created_at);
        const label = Number.isNaN(date.getTime()) ? 'Earlier' : backupDayLabel(date);
        if (!days.length || days[days.length - 1].label !== label) days.push({ label, items: [] });
        days[days.length - 1].items.push({ entry, index });
    });
    return `<div class="when-list">${days.map((day) => `
        <div class="when-day"><div class="when-label">${esc(day.label)}</div>
            <div class="when-times">${day.items.map(({ entry, index }) => `<button type="button" class="when-time" data-index="${index}"${attrs ? attrs(entry) : ''}>${chip(entry)}</button>`).join('')}</div>
        </div>`).join('')}</div>`;
}

function timeOf(entry) {
    const date = new Date(entry.created_at);
    return Number.isNaN(date.getTime()) ? '-' : backupTimeLabel(date);
}

function passwordFieldHtml(id, label = 'Restore password') {
    return `<div class="flow-pass"><label class="setting-label" for="${id}">${esc(label)}</label>
        <input id="${id}" type="password" class="select-input" autocomplete="off"></div>`;
}

// ----------------------------------------------------------------------------
// STATUS ON THE PAGE
// ----------------------------------------------------------------------------

function setState(id, cls, word) {
    const el = document.getElementById(id);
    if (!el) return;
    el.className = `bk-state ${cls}`;
    el.textContent = word;
}

// A backup run status as a dot and a word, and the status icon tinted to match.
function setStatusState(stateId, icId, status, error, { notSetUp = false, stale = false, scheduled = false } = {}) {
    const ic = document.getElementById(icId);
    const value = String(status || '').toLowerCase();
    let cls = 'ok';
    let label = 'Up to date';
    if (error || value === 'error') {
        cls = 'bad';
        label = 'Needs attention';
    } else if (value === 'partial') {
        cls = 'warn';
        label = 'Needs attention';
    } else if (value === 'success' || value === 'ok') {
        if (stale) {
            cls = 'warn';
            label = 'Overdue';
        }
    } else if (notSetUp) {
        cls = 'warn';
        label = 'Not set up';
    } else {
        cls = 'idle';
        label = scheduled ? 'First copy soon' : 'No copy yet';
    }
    setState(stateId, cls, label);
    if (ic) ic.classList.toggle('warn', cls === 'warn' || cls === 'bad');
}

// A copy is overdue once it is much older than the schedule says (or a week old when nothing is scheduled).
function backupIsStale(lastAt, enabled, intervalMinutes) {
    if (!lastAt) return false;
    const last = new Date(lastAt).getTime();
    if (Number.isNaN(last)) return false;
    const limit = enabled ? Math.max(2 * Number(intervalMinutes || 1440), 2880) : 10080;
    return (Date.now() - last) / 60000 > limit;
}

// One plain sentence instead of raw timestamps and status codes.
function backupSummaryText(enabled, lastAt, nextAt, lastStatus) {
    const outcome = { partial: ', with warnings', error: ', it failed' }[String(lastStatus || '').toLowerCase()] || '';
    const next = enabled && nextAt ? `Next ${backupWhen(nextAt)}.` : '';
    if (!lastAt) {
        if (enabled) return `No copy yet. ${next || 'The first one runs soon.'}`.trim();
        return 'No copy yet. Automatic backups are off.';
    }
    const last = `Last copy ${backupWhen(lastAt)}${outcome}.`;
    return `${last} ${enabled ? next : 'Automatic backups are off.'}`.trim();
}

function pointsText(points) {
    if (!points.length) return 'None yet';
    const oldest = points[points.length - 1];
    return `${points.length}, oldest ${backupShortDate(oldest.created_at)}`;
}

function setNote(id, text) {
    const el = document.getElementById(id);
    if (!el) return;
    el.textContent = text || '';
    el.hidden = !text;
}

function updateStatusUi() {
    const pb = backupSettings.pool_backup || {};
    const sb = backupSettings.system_backup || {};

    // Your files
    document.getElementById('pool-status-sub').textContent = backupSummaryText(
        !!pb.enabled, backupStatus.pool_last_run_at, backupStatus.pool_next_run_at, backupStatus.pool_last_status);
    setStatusState('pool-status-state', 'pool-status-ic', backupStatus.pool_last_status, backupStatus.pool_last_error, {
        notSetUp: !backupStatus.pool_last_run_at && !pb.enabled,
        scheduled: !!pb.enabled,
        stale: backupIsStale(backupStatus.pool_last_run_at, !!pb.enabled, pb.interval_minutes),
    });
    const retryPool = { label: 'Back up now', run: () => document.getElementById('pool-run-btn').click() };
    showProblem('pool-last-error', backupStatus.pool_last_error, {
        lead: String(backupStatus.pool_last_status).toLowerCase() === 'partial' ? 'The last backup did not copy everything.' : 'The last backup did not work.',
        safe: 'Your files are safe.',
        actions: {
            full: { label: 'Open Storage', run: () => { window.location.href = 'storage.html'; } },
            disk: { label: 'Open Storage', run: () => { window.location.href = 'storage.html'; } },
            unplugged: retryPool, friend: retryPool, password: retryPool, unknown: retryPool,
        },
    });
    const folders = (pb.sources || []).map((p) => sourceLabel(p));
    const foldersEl = document.getElementById('pool-folders');
    foldersEl.textContent = folders.length ? backupJoinNames(folders) : 'None chosen yet';
    foldersEl.style.color = folders.length ? '' : 'var(--accent-warning)';
    document.getElementById('pool-points').textContent = pointsText(poolPoints.filter((p) => p.snapshot_class !== 'copy'));
    updateCopyRow();

    // System
    const unsupported = backupSystemState.supported === false;
    document.getElementById('system-status-sub').textContent = unsupported
        ? `Not available here: ${backupSystemState.reason || 'this system cannot make restore points'}.`
        : backupSummaryText(!!sb.enabled, backupStatus.system_last_run_at, backupStatus.system_next_run_at, backupStatus.system_last_status);
    setStatusState('system-status-state', 'system-status-ic', backupStatus.system_last_status, backupStatus.system_last_error, {
        notSetUp: !backupStatus.system_last_run_at && !sb.enabled,
        scheduled: !!sb.enabled,
        stale: backupIsStale(backupStatus.system_last_run_at, !!sb.enabled, sb.interval_minutes),
    });
    const retrySystem = { label: 'Back up now', run: () => document.getElementById('system-run-btn').click() };
    showProblem('system-last-error', backupStatus.system_last_error, {
        lead: 'The last backup did not work.',
        safe: 'AlvaOS keeps running and your files are safe.',
        actions: {
            full: { label: 'Keep fewer restore points', run: openSystemSettings },
            disk: { label: 'Open Storage', run: () => { window.location.href = 'storage.html'; } },
            unplugged: retrySystem, friend: retrySystem, password: retrySystem, unknown: retrySystem,
        },
    });
    let pending = '';
    if (backupStatus.system_pending_reboot) {
        const point = systemPoints.find((p) => p.snapshot_path === backupStatus.system_pending_snapshot_path);
        pending = point
            ? `AlvaOS goes back to how it was ${backupWhen(point.created_at)} the next time it restarts.`
            : 'AlvaOS goes back to a restore point the next time it restarts.';
    }
    setNote('system-pending', pending);
    document.getElementById('system-points').textContent = pointsText(systemPoints);
    document.getElementById('system-run-btn').disabled = unsupported;
    document.getElementById('pool-run-btn').disabled = false;
    document.getElementById('system-restore-btn').disabled = unsupported || !systemPoints.length;
    document.getElementById('pool-restore-btn').disabled = !poolPoints.length;
}

function updateCopyRow() {
    const row = document.getElementById('pool-copy-row');
    const disk = window.backupDisk ? window.backupDisk.summary() : { on: false };
    if (!row) return;
    row.hidden = !disk.on;
    const text = document.getElementById('pool-copy-state');
    text.textContent = disk.text || '';
    text.style.color = disk.tone === 'bad' ? 'var(--accent-danger)' : disk.tone === 'warn' ? 'var(--accent-warning)' : '';
    const settingsRow = document.getElementById('ps-disk-state');
    if (settingsRow) {
        settingsRow.textContent = disk.on ? disk.text : 'Keep a second copy on a USB disk.';
        const btn = document.getElementById('ps-disk');
        if (btn) btn.textContent = disk.on ? 'Manage\u2026' : 'Set up\u2026';
    }
}
window.onBackupDiskChange = updateCopyRow;

// ----------------------------------------------------------------------------
// SETTINGS DIALOGS: YOUR FILES AND SYSTEM
// ----------------------------------------------------------------------------

async function saveBackupSettings(payload) {
    const response = await backupApi('/backup/settings', { method: 'POST', json: payload });
    const data = await backupReadJson(response);
    if (!response || !response.ok || !data) {
        backupNotify(backupPlain(data?.error, 'Settings were not saved'), 'error');
        return false;
    }
    backupSettings = data.settings || backupSettings;
    backupStatus = data.status || backupStatus;
    updateStatusUi();
    backupNotify('Settings saved', 'success');
    return true;
}

function openPoolSettings() {
    const pb = backupSettings.pool_backup || {};
    const smart = pb.retention !== 'count';
    const targets = backupTargets.filter((t) => String(t?.kind || '').toLowerCase() !== 'system');
    const dlg = openDialog({
        title: 'Backup settings',
        className: 'bk-settings',
        steps: [({ $ }) => { $('#ps-keep-wrap').hidden = false; $('#ps-disk-state').textContent = 'A USB disk is set up, last copy yesterday'; }],
        body: `
            <div class="bk-field">
                <span class="setting-label">Back up automatically</span>
                <div class="bk-line">${toggleHtml('ps-enabled', !!pb.enabled, 'Back up automatically')}
                    <select id="ps-interval" class="select-input" aria-label="How often">${optionsHtml(POOL_INTERVALS, pb.interval_minutes || 1440)}</select></div>
            </div>
            <div class="bk-field">
                <span class="setting-label">Folders</span>
                ${folderChecksHtml('ps-source', pb.sources || [])}
            </div>
            <div class="bk-field">
                <label class="setting-label" for="ps-retention">Keep restore points</label>
                <div class="bk-line">
                    <select id="ps-retention" class="select-input">
                        <option value="smart"${smart ? ' selected' : ''}>Smart (recommended)</option>
                        <option value="count"${smart ? '' : ' selected'}>Only the newest</option>
                    </select>
                    <span id="ps-keep-wrap" class="bk-line" style="flex:0 0 auto"${smart ? ' hidden' : ''}>
                        <input id="ps-keep" type="number" min="1" max="200" class="select-input" value="${esc(pb.keep_last || 30)}" aria-label="How many">
                        <span class="bk-unit">per folder</span></span>
                </div>
            </div>
            <div class="bk-field">
                <span class="setting-label">USB backup disk</span>
                <div class="bk-row"><div class="bk-row-text"><span id="ps-disk-state"></span></div>
                    <button type="button" class="btn-secondary" id="ps-disk">Set up&hellip;</button></div>
            </div>
            ${targets.length > 1 || (pb.target_path && !targets.some((t) => t.path === pb.target_path)) ? `
            <details class="bk-more"><summary>Where restore points are saved</summary>
                <div class="bk-more-body">${targetSelectHtml('ps-target', pb.target_path || '', targets)}</div>
            </details>` : ''}`,
        actions: `
            <button type="button" class="btn-secondary btn-quiet bk-manage" id="ps-points">Restore points&hellip;</button>
            <button type="button" class="btn-secondary" data-close>Cancel</button>
            <button type="button" class="btn-primary" id="ps-save">Save</button>`,
    });
    updateCopyRow();
    const syncInterval = () => { dlg.$('#ps-interval').disabled = !dlg.$('#ps-enabled').checked; };
    syncInterval();
    dlg.$('#ps-enabled').addEventListener('change', syncInterval);
    dlg.$('#ps-retention').addEventListener('change', () => {
        dlg.$('#ps-keep-wrap').hidden = dlg.$('#ps-retention').value !== 'count';
    });
    dlg.$('#ps-points').addEventListener('click', () => openPointsManager('pool'));
    dlg.$('#ps-disk').addEventListener('click', () => window.backupDisk?.open());
    dlg.$('#ps-save').addEventListener('click', async (event) => {
        const sources = checkedValues(dlg.dialog, 'ps-source');
        const enabled = dlg.$('#ps-enabled').checked;
        if (enabled && !sources.length) {
            backupNotify('Choose at least one folder.', 'warning');
            return;
        }
        event.target.disabled = true;
        const ok = await saveBackupSettings({
            pool_backup: {
                enabled,
                interval_minutes: Number(dlg.$('#ps-interval').value || 1440),
                retention: dlg.$('#ps-retention').value === 'count' ? 'count' : 'smart',
                keep_last: Number(dlg.$('#ps-keep').value || 30),
                target_path: dlg.$('#ps-target')?.value || pb.target_path || targets[0]?.path || '',
                sources,
            },
        });
        if (ok) dlg.close();
        else event.target.disabled = false;
    });
    return dlg;
}

function openSystemSettings() {
    const sb = backupSettings.system_backup || {};
    const system = backupTargets.filter((t) => String(t?.kind || '').toLowerCase() === 'system');
    const targets = system.length ? system : backupTargets;
    const dlg = openDialog({
        title: 'System backup settings',
        className: 'bk-settings',
        body: `
            <div class="bk-field">
                <span class="setting-label">Back up automatically</span>
                <div class="bk-line">${toggleHtml('ss-enabled', !!sb.enabled, 'Back up automatically')}
                    <select id="ss-interval" class="select-input" aria-label="How often">${optionsHtml(SYSTEM_INTERVALS, sb.interval_minutes || 10080)}</select></div>
            </div>
            <div class="bk-field">
                <label class="setting-label" for="ss-keep">Keep the newest</label>
                <div class="bk-line"><input id="ss-keep" type="number" min="1" max="100" class="select-input" value="${esc(sb.keep_last || 10)}">
                    <span class="bk-unit">restore points</span></div>
            </div>
            ${targets.length > 1 ? `
            <details class="bk-more"><summary>Where restore points are saved</summary>
                <div class="bk-more-body">${targetSelectHtml('ss-target', sb.target_path || '', targets)}</div>
            </details>` : ''}`,
        actions: `
            <button type="button" class="btn-secondary btn-quiet bk-manage" id="ss-points">Restore points&hellip;</button>
            <button type="button" class="btn-secondary" data-close>Cancel</button>
            <button type="button" class="btn-primary" id="ss-save">Save</button>`,
    });
    const syncInterval = () => { dlg.$('#ss-interval').disabled = !dlg.$('#ss-enabled').checked; };
    syncInterval();
    dlg.$('#ss-points').addEventListener('click', () => openPointsManager('system'));
    dlg.$('#ss-enabled').addEventListener('change', syncInterval);
    dlg.$('#ss-save').addEventListener('click', async (event) => {
        event.target.disabled = true;
        const ok = await saveBackupSettings({
            system_backup: {
                enabled: dlg.$('#ss-enabled').checked,
                interval_minutes: Number(dlg.$('#ss-interval').value || 10080),
                keep_last: Number(dlg.$('#ss-keep').value || 10),
                target_path: dlg.$('#ss-target')?.value || sb.target_path || targets[0]?.path || '',
            },
        });
        if (ok) dlg.close();
        else event.target.disabled = false;
    });
}

// ----------------------------------------------------------------------------
// BACK UP NOW
// ----------------------------------------------------------------------------

function reportRun(response, data) {
    if (!response || !response.ok || !data) {
        const detailFail = Array.isArray(data?.result?.failed) && data.result.failed.length ? (data.result.failed[0]?.error || '') : '';
        backupNotify(backupPlain(detailFail || data?.error, 'The backup did not work. Your files are safe.'), 'error');
        return;
    }
    const created = Array.isArray(data.created) ? data.created.length : 0;
    const failed = Array.isArray(data.failed) ? data.failed : [];
    if (failed.length) backupNotify(backupPlain(failed[0]?.error, `Backup finished, but ${failed.length} could not be copied.`), 'warning');
    else backupNotify(`Backup done: ${created} new restore point${created === 1 ? '' : 's'}`, 'success');
}

async function runPoolBackupNow(event) {
    const pb = backupSettings.pool_backup || {};
    const sources = pb.sources || [];
    if (!sources.length) {
        backupNotify('Choose which folders to back up first.', 'warning');
        openPoolSettings();
        return;
    }
    const button = event?.currentTarget;
    const label = button?.textContent;
    if (button) { button.disabled = true; button.textContent = 'Backing up\u2026'; }
    backupNotify('Backing up your files\u2026', 'info');
    const response = await backupApi('/backup/run', {
        method: 'POST',
        json: { backup_type: 'pool', sources, target_path: pb.target_path || undefined },
    });
    reportRun(response, await backupReadJson(response));
    if (button) { button.disabled = false; button.textContent = label; }
    await Promise.all([loadBackupStatus(), loadDataSnapshots()]);
}

async function runSystemBackupNow(event) {
    if (backupSystemState.supported === false) return;
    const sb = backupSettings.system_backup || {};
    const button = event?.currentTarget;
    const label = button?.textContent;
    if (button) { button.disabled = true; button.textContent = 'Backing up\u2026'; }
    backupNotify('Backing up AlvaOS\u2026', 'info');
    const response = await backupApi('/backup/run', {
        method: 'POST',
        json: { backup_type: 'system', target_path: sb.target_path || undefined },
    });
    reportRun(response, await backupReadJson(response));
    if (button) { button.disabled = false; button.textContent = label; }
    await Promise.all([loadBackupStatus(), loadSystemSnapshots()]);
}

// ----------------------------------------------------------------------------
// RESTORE: YOUR FILES (what, when, how)
// ----------------------------------------------------------------------------

function restorePasswordNeeded() {
    return !!(buddySettings?.ask_before_restore && buddySettings?.encryption_enabled);
}

function showRebootRequiredDialog() {
    return new Promise((resolve) => {
        let now = false;
        const dlg = openDialog({
            title: 'Restart to finish',
            body: 'It is used from the next restart on.',
            actions: `
                <button type="button" class="btn-secondary" data-close>Later</button>
                <button type="button" id="backup-reboot-now" class="btn-primary">Restart now</button>`,
            onClose: () => resolve(now),
        });
        dlg.$('#backup-reboot-now').onclick = () => { now = true; dlg.close(); };
    });
}

async function rebootSystemNow() {
    const response = await backupApi('/system/power', { method: 'POST', json: { action: 'reboot' } });
    const data = await backupReadJson(response);
    if (!response || !response.ok) {
        backupNotify(backupPlain(data?.error, 'AlvaOS could not restart'), 'error');
        return false;
    }
    if (window.handleConnectionError) window.handleConnectionError();
    else backupNotify('Restarting\u2026', 'success');
    return true;
}

async function finishRestore(data, fallback) {
    const result = (data && typeof data.result === 'object' && data.result) ? data.result : null;
    const pendingRemount = Boolean(result?.pending_remount);
    backupNotify(String(data?.message || result?.message || (pendingRemount ? 'Ready. Restart to finish.' : fallback)), pendingRemount ? 'warning' : 'success');
    if (pendingRemount && await showRebootRequiredDialog()) await rebootSystemNow();
}

async function deleteRestorePoint(snapshotPath) {
    // Name exactly what goes: which folder and from when.
    const point = [...poolPoints, ...systemPoints].find((p) => p.snapshot_path === snapshotPath);
    const what = !point ? 'this restore point'
        : `${systemPoints.includes(point) ? 'AlvaOS itself' : sourceLabel(point.source_path)}, saved ${backupWhen(point.created_at)}`;
    const ok = await window.showConfirm(`Delete this restore point?\n${what}. This cannot be undone. Your files and the other restore points stay.`, { confirmLabel: 'Delete restore point', danger: true });
    if (!ok) return false;
    const response = await backupApi('/backup/snapshots', { method: 'DELETE', json: { snapshot_path: snapshotPath } });
    const data = await backupReadJson(response);
    if (!response || !response.ok || !data) {
        backupNotify(backupPlain(data?.error, 'The restore point was not deleted'), 'error');
        return false;
    }
    backupNotify('Restore point deleted', 'success');
    await Promise.all([loadDataSnapshots(), loadSystemSnapshots(), loadBackupStatus()]);
    return true;
}

function openPoolRestore(startSource) {
    const folders = () => {
        const map = new Map();
        poolPoints.forEach((p) => {
            if (!map.has(p.source_path)) map.set(p.source_path, []);
            map.get(p.source_path).push(p);
        });
        return [...map.entries()].sort((a, b) => sourceLabel(a[0]).localeCompare(sourceLabel(b[0])));
    };
    const pointsOf = (source) => poolPoints.filter((p) => p.source_path === source);
    const only = folders().length === 1 ? folders()[0][0] : '';
    const first = typeof startSource === 'string' ? startSource : only;
    const flow = openFlow({
        title: 'Restore',
        start: first ? 'when' : 'what',
        measure: () => [...(first ? [] : ['what']), ...folders().map(([source]) => ['when', { source }])],
        screens: {
            what: () => {
                const list = folders();
                return {
                    title: 'What do you want back?',
                    body: list.length ? `
                        <div class="flow-choices scroll">${list.map(([source, pts]) => `
                            <button type="button" class="flow-choice" data-source="${esc(source)}">
                                <span class="fc-ic"><i data-lucide="folder" aria-hidden="true"></i></span>
                                <span><strong>${esc(sourceLabel(source))}</strong><small>${pts.length} restore point${pts.length === 1 ? '' : 's'}, newest ${esc(backupWhen(pts[0].created_at))}</small></span>
                            </button>`).join('')}</div>`
                        : '<p class="flow-lead">No restore points yet. They appear after the first backup.</p>',
                    mount: (dlg) => dlg.$$('[data-source]').forEach((el) => el.addEventListener('click', () => flow.go('when', { source: el.dataset.source }))),
                };
            },
            when: ({ data }) => {
                const source = data?.source || first;
                const pts = pointsOf(source);
                const yesterday = pts.some((p) => backupDayDiff(new Date(p.created_at)) === 1);
                return {
                    title: `${sourceLabel(source)}: from when?`,
                    body: pts.length
                        ? `<p class="flow-lead">Deleted something today? ${yesterday ? 'Pick yesterday\u2019s copy.' : 'Pick the newest copy from before.'}</p>
                           ${whenListHtml(pts, (p) => `${esc(timeOf(p))}${p.snapshot_class === 'copy' ? ' <small>USB</small>' : ''}`,
                            (p) => (p.snapshot_class === 'copy' && p.available === false ? ' disabled title="Connect the backup disk first"' : ''))}`
                        : '<p class="flow-lead">No restore points left for this folder.</p>',
                    mount: (dlg) => dlg.$$('.when-time').forEach((el) => el.addEventListener('click', () => {
                        const p = pts[Number(el.dataset.index)];
                        flow.close();
                        window.openSnapshotBrowser(p.snapshot_path, p.source_path, p.created_at, {
                            onBack: () => openPoolRestore(p.source_path),
                            onWhole: p.snapshot_class === 'copy' ? null : () => confirmPutBack(p),
                        });
                    })),
                };
            },
        },
    });
}

// The whole folder goes back: what is there now is kept aside, and it asks first.
function confirmPutBack(p) {
    const needPass = restorePasswordNeeded();
    const dlg = openDialog({
        title: 'Put the folder back?',
        size: 'narrow',
        body: `<p class="flow-lead"><strong>${esc(sourceLabel(p.source_path))}</strong> goes back to how it was ${esc(backupWhen(p.created_at))}. What is there now is kept aside, not deleted.</p>
            ${needPass ? passwordFieldHtml('flow-pass') : ''}`,
        actions: `<button type="button" class="btn-secondary" data-close>Cancel</button>
            <button type="button" class="btn-primary" id="flow-go">Put folder back</button>`,
    });
    dlg.$('#flow-go').addEventListener('click', async (event) => {
        const passphrase = needPass ? dlg.$('#flow-pass').value : '';
        if (needPass && !passphrase) { backupNotify('Type the restore password.', 'warning'); return; }
        event.target.disabled = true;
        event.target.textContent = 'Restoring\u2026';
        const response = await backupApi('/backup/restore', {
            method: 'POST',
            json: { snapshot_path: p.snapshot_path, source_path: p.source_path || undefined, encryption_passphrase: passphrase || undefined },
        });
        const result = await backupReadJson(response);
        if (!response || !response.ok || !result) {
            backupNotify(backupPlain(result?.error, 'The restore did not work. Nothing was changed.'), 'error');
            event.target.disabled = false;
            event.target.textContent = 'Put folder back';
            return;
        }
        dlg.close();
        await finishRestore(result, 'The folder is back as it was');
        await loadDataSnapshots();
    });
}

// ----------------------------------------------------------------------------
// MANAGE RESTORE POINTS (from Settings, away from restoring)
// ----------------------------------------------------------------------------

function openPointsManager(kind) {
    const system = kind === 'system';
    const all = () => (system ? systemPoints : poolPoints.filter((p) => p.snapshot_class !== 'copy'));
    const sources = [...new Set(all().map((p) => p.source_path))].sort((a, b) => sourceLabel(a).localeCompare(sourceLabel(b)));
    let source = sources[0];
    const rows = (list) => list.map((p, i) => `<div class="pm-row"><span>${esc(backupFormatDate(p.created_at))}</span>
                <button type="button" class="bk-danger-link" data-index="${i}">Delete</button></div>`).join('');
    const dlg = openDialog({
        title: system ? 'System restore points' : 'Restore points',
        className: 'bk-settings',
        // As tall as the folder with the most restore points needs.
        steps: system ? [] : sources.map((x) => ({ $ }) => { $('#pm-list').innerHTML = rows(all().filter((p) => p.source_path === x)); }),
        body: `${!system && sources.length > 1 ? `<div class="bk-field"><select id="pm-source" class="select-input" aria-label="Folder">${sources.map((x) => `<option value="${esc(x)}">${esc(sourceLabel(x))}</option>`).join('')}</select></div>` : ''}
            <div id="pm-list" class="pm-list"></div>`,
        actions: '<button type="button" class="btn-secondary" data-close>Close</button>',
    });
    const draw = () => {
        const list = all().filter((p) => system || p.source_path === source);
        dlg.$('#pm-list').innerHTML = list.length ? rows(list) : '<p class="flow-lead">No restore points.</p>';
        dlg.$$('#pm-list [data-index]').forEach((btn) => btn.addEventListener('click', async () => {
            if (await deleteRestorePoint(list[Number(btn.dataset.index)].snapshot_path)) draw();
        }));
    };
    dlg.$('#pm-source')?.addEventListener('change', (event) => { source = event.target.value; draw(); });
    draw();
}

function openBuddyCopiesManager(nodeId) {
    selectedBuddyRestorePeerId = nodeId;
    const name = buddyName(buddyFindPeer(nodeId));
    const dlg = openDialog({
        title: `Copies at ${esc(name)}\u2019s`,
        className: 'bk-settings',
        steps: [{ room: 260 }],
        body: '<div id="pm-list" class="pm-list"><div class="flow-loading">Looking&hellip;</div></div>',
        actions: '<button type="button" class="btn-secondary" data-close>Close</button>',
    });
    const draw = () => {
        const list = buddyRemoteSnapshots;
        dlg.$('#pm-list').innerHTML = list.length
            ? list.map((item, i) => `<div class="pm-row"><span>${esc(item.source_path === '/' ? 'AlvaOS itself' : sourceLabel(item.source_path))}, ${esc(backupFormatDate(item.created_at))}</span>
                <button type="button" class="bk-danger-link" data-index="${i}">Delete</button></div>`).join('')
            : `<p class="flow-lead">${esc(name)} has no copies from you.</p>`;
        dlg.$$('#pm-list [data-index]').forEach((btn) => btn.addEventListener('click', async () => {
            const item = list[Number(btn.dataset.index)];
            selectedBuddyRestorePeerId = nodeId;
            const needs = item.kind === 'vault' && Boolean(item.needs_passphrase);
            if (await deleteBuddyRemoteSnapshot(item.id, needs) && !dlg.closed) draw();
        }));
    };
    loadBuddyRemoteSnapshots().then((ok) => {
        if (dlg.closed) return;
        if (ok) draw();
        else dlg.$('#pm-list').innerHTML = '<p class="flow-lead">Could not load the list. Your copies are not affected.</p>';
    });
}

// ----------------------------------------------------------------------------
// RESTORE: SYSTEM (when, then confirm)
// ----------------------------------------------------------------------------

function openSystemRestore() {
    const flow = openFlow({
        title: 'Go back',
        start: 'when',
        measure: () => ['when', ...(systemPoints.length ? [['confirm', { point: systemPoints[0] }]] : [])],
        screens: {
            when: () => ({
                title: 'Go back to when?',
                body: systemPoints.length
                    ? `${whenListHtml(systemPoints, (p) => esc(timeOf(p)))}
                       <p class="flow-note">If AlvaOS no longer starts, you can also go back from the USB installer.</p>`
                    : '<p class="flow-lead">No restore points yet.</p>',
                mount: (dlg) => dlg.$$('.when-time').forEach((el) => el.addEventListener('click', () => flow.go('confirm', { point: systemPoints[Number(el.dataset.index)] }))),
            }),
            confirm: ({ data }) => {
                const p = data.point;
                const needPass = restorePasswordNeeded();
                return {
                    title: 'Go back to this point?',
                    body: `<p class="flow-lead">AlvaOS goes back to how it was ${esc(backupWhen(p.created_at))} the next time it restarts. Your files are not touched.</p>
                        ${needPass ? passwordFieldHtml('flow-pass') : ''}`,
                    actions: '<button type="button" class="btn-primary" id="flow-go">Go back at next restart</button>',
                    mount: (dlg) => {
                        dlg.$('#flow-go').addEventListener('click', async (event) => {
                            const passphrase = needPass ? dlg.$('#flow-pass').value : '';
                            if (needPass && !passphrase) { backupNotify('Type the restore password.', 'warning'); return; }
                            event.target.disabled = true;
                            const response = await backupApi('/backup/system/rollback', {
                                method: 'POST',
                                json: { snapshot_path: p.snapshot_path, encryption_passphrase: passphrase || undefined },
                            });
                            const result = await backupReadJson(response);
                            if (!response || !response.ok || !result) {
                                backupNotify(backupPlain(result?.error, 'Going back could not be prepared'), 'error');
                                event.target.disabled = false;
                                return;
                            }
                            flow.close();
                            backupNotify('Ready. AlvaOS goes back the next time it restarts.', 'success');
                            await loadBackupStatus();
                            if (await showRebootRequiredDialog()) await rebootSystemNow();
                        });
                    },
                };
            },
        },
    });
}

// ----------------------------------------------------------------------------
// AT A FRIEND'S: STATUS AND THE LIST OF BUDDIES
// ----------------------------------------------------------------------------

const BUDDY_INTERVALS = [[1440, 'Every day'], [10080, 'Every week'], [720, 'Every 12 hours'], [360, 'Every 6 hours'], [60, 'Every hour']];

function buddyPeers() {
    return Array.isArray(buddyState?.peers) ? buddyState.peers : [];
}

function buddyFindPeer(nodeId) {
    return buddyPeers().find((p) => String(p.node_id || '') === String(nodeId || '')) || null;
}

function buddyName(peer) {
    return peer?.name || 'Your buddy';
}

function buddySendingText(peer) {
    const policy = peer.policy || {};
    if (policy.enabled !== true) return 'Sending is off';
    const often = { 60: 'every hour', 360: 'every 6 hours', 720: 'every 12 hours', 1440: 'every day', 10080: 'every week' }[Number(policy.interval_minutes || 1440)] || 'on a schedule';
    const folders = (policy.outgoing_sources || []).map((p) => sourceLabel(p));
    const what = folders.length ? backupJoinNames(folders) : 'Nothing chosen';
    const at = Number(policy.interval_minutes || 1440) >= 1440 ? ` at ${policy.send_time || '02:00'}` : '';
    return `${what}, ${often}${at}`;
}

function renderBuddyStatus() {
    const peers = buddyPeers();
    const tunnel = buddyState.tunnel || {};
    const tunnelUp = String(tunnel.state || '').toLowerCase() === 'up';

    let cls = 'ok';
    let label = 'Connected';
    let sub = '';
    if (!buddyState.supported) {
        cls = 'warn';
        label = 'Limited';
        sub = 'AlvaOS Link is off, so buddies cannot connect. Turn it on under Settings \u203a Remote access.';
    } else if (!peers.length) {
        cls = 'warn';
        label = 'Not set up';
        sub = 'Keep an encrypted copy at a friend\u2019s or family member\u2019s AlvaOS. Only you can read it.';
    } else if (!tunnelUp) {
        cls = 'warn';
        label = 'Not connected';
        sub = 'The connection to your buddies is down right now.';
    } else {
        const sending = peers.filter((p) => p.policy?.enabled === true);
        sub = sending.length
            ? `Sending to ${backupJoinNames(sending.map(buddyName))} automatically.`
            : 'Paired, but nothing is sent automatically yet.';
    }
    setState('buddy-status-state', cls, label);
    document.getElementById('buddy-status-ic')?.classList.toggle('warn', cls !== 'ok');
    const subEl = document.getElementById('buddy-status-sub');
    if (subEl) subEl.textContent = sub;

    document.getElementById('buddy-empty').hidden = !!peers.length;
    document.getElementById('buddy-paired').hidden = !peers.length;
    document.getElementById('buddy-list-card').hidden = !peers.length;

    const list = document.getElementById('buddy-peers-list');
    if (!list || !peers.length) return;
    list.innerHTML = peers.map((peer) => {
        const online = peer?.runtime?.online === true && peer?.runtime?.connected === true;
        const node = esc(peer.node_id || '');
        return `
        <div class="buddy-row">
            <div class="buddy-row-text">
                <div class="buddy-row-name">${esc(buddyName(peer))}<span class="bk-state ${online ? 'ok' : 'idle'}">${online ? 'Online' : 'Offline'}</span></div>
                <div class="buddy-row-sub">${esc(buddySendingText(peer))}</div>
                ${peer.last_error ? `<div class="buddy-row-err">${esc(backupPlain(peer.last_error, 'The last sending did not work.'))}${problemDetails(peer.last_error)}</div>` : ''}
            </div>
            <div class="buddy-row-actions">
                <button type="button" class="btn-secondary buddy-send-btn" data-node-id="${node}">Send now</button>
                <button type="button" class="btn-quiet buddy-peer-settings-btn" data-node-id="${node}">Settings</button>
                <div class="menu-wrap"><button type="button" class="menu-btn" aria-label="More for ${esc(buddyName(peer))}" aria-haspopup="menu" aria-expanded="false">&#8943;</button>
                    <div class="menu-pop" role="menu">
                        <button type="button" role="menuitem" class="menu-item buddy-test-btn" data-node-id="${node}">Test connection</button>
                        <button type="button" role="menuitem" class="menu-item danger buddy-remove-btn" data-node-id="${node}">Remove buddy&hellip;</button>
                    </div>
                </div>
            </div>
        </div>`;
    }).join('');
}

// ----------------------------------------------------------------------------
// AT A FRIEND'S: SETTINGS (one buddy, and for all of them)
// ----------------------------------------------------------------------------

function buddyPolicyPayload(peer, changes) {
    const policy = peer?.policy || {};
    return {
        enabled: policy.enabled === true,
        interval_minutes: Number(policy.interval_minutes || 1440),
        send_time: String(policy.send_time || '02:00'),
        max_storage_gb: Number(policy.max_storage_gb || buddySettings?.incoming_quota_gb || 200),
        outgoing_sources: Array.isArray(policy.outgoing_sources) ? policy.outgoing_sources : [],
        ...changes,
    };
}

async function saveBuddyPeerPolicy(nodeId, payload) {
    const response = await backupApi(`/backup/buddy/peers/${encodeURIComponent(nodeId)}/policy`, { method: 'POST', json: payload });
    const data = await backupReadJson(response);
    if (!response || !response.ok || !data) {
        backupNotify(backupPlain(data?.error, 'Settings were not saved'), 'error');
        return false;
    }
    return true;
}

async function saveBuddyGlobal(changes) {
    const path = changes.incoming_path ?? buddySettings.incoming_path ?? '';
    const payload = {
        enabled: !!path,
        incoming_path: path,
        incoming_quota_gb: Number(buddySettings.incoming_quota_gb || 200),
        recursive_retention: true,
        encryption_enabled: !!buddySettings.encryption_enabled,
        ...changes,
    };
    const response = await backupApi('/backup/buddy/settings', { method: 'POST', json: payload });
    const data = await backupReadJson(response);
    if (!response || !response.ok || !data) {
        backupNotify(backupPlain(data?.error, 'Settings were not saved'), 'error');
        return false;
    }
    buddySettings = data.settings || buddySettings;
    return true;
}

// "When": how often and at what time, with "Only when I press Send now" for off.
function buddyWhenHtml(prefix, enabled, interval, time) {
    return `<div class="bk-line">
        <select id="${prefix}-interval" class="select-input" aria-label="How often">
            ${optionsHtml(BUDDY_INTERVALS, enabled ? interval : 0)}
            <option value="0"${enabled ? '' : ' selected'}>Only when I press Send now</option>
        </select>
        <span class="bk-unit" id="${prefix}-at-label">at</span>
        <input type="time" id="${prefix}-time" class="select-input" value="${esc(time || '02:00')}" aria-label="At what time">
    </div>`;
}

function syncBuddyWhen(dlg, prefix) {
    const value = Number(dlg.$(`#${prefix}-interval`).value);
    const show = value >= 1440;
    dlg.$(`#${prefix}-time`).hidden = !show;
    dlg.$(`#${prefix}-at-label`).hidden = !show;
}

function openBuddyPeerSettings(nodeId) {
    const peer = buddyFindPeer(nodeId);
    if (!peer) return;
    const name = buddyName(peer);
    const policy = peer.policy || {};
    const keep = (key, fallback) => esc(String(policy[key] ?? fallback));
    const dlg = openDialog({
        title: name,
        className: 'bk-settings',
        body: `
            <div class="bk-field">
                <span class="setting-label">What to send</span>
                ${folderChecksHtml('bp-source', policy.outgoing_sources || [])}
            </div>
            <div class="bk-field">
                <span class="setting-label">When</span>
                ${buddyWhenHtml('bp', policy.enabled === true, policy.interval_minutes || 1440, policy.send_time)}
            </div>
            <div class="bk-field">
                <label class="setting-label" for="bp-quota">Space for ${esc(name)}&rsquo;s copies here</label>
                <div class="bk-line"><input id="bp-quota" type="number" min="1" max="20000" class="select-input" value="${esc(policy.max_storage_gb || buddySettings?.incoming_quota_gb || 200)}"><span class="bk-unit">GB</span></div>
            </div>
            <details class="bk-more"><summary>How long ${esc(name)} keeps your copies</summary>
                <div class="bk-more-body"><div class="bk-line">
                    ${[['keep_daily', 'daily', 14], ['keep_weekly', 'weekly', 8], ['keep_monthly', 'monthly', 12]].map(([key, label, fallback]) => `
                        <input type="number" min="0" max="366" class="select-input" id="bp-${key}" value="${keep(key, fallback)}" aria-label="${label}"><span class="bk-unit">${label}</span>`).join('')}
                </div><p class="bk-hint">The newest is always kept.</p></div>
            </details>
            <div class="bk-field"><button type="button" class="btn-secondary" id="bp-copies">Manage copies at ${esc(name)}&rsquo;s&hellip;</button></div>
            <details class="bk-more"><summary>Connection</summary>
                <div class="bk-more-body">
                    <dl class="bk-facts">
                        <dt>Buddy ID</dt><dd class="mono-text">${esc(peer.node_id || '-')}</dd>
                        <dt>Status</dt><dd>${esc(peer.status || 'unknown')}</dd>
                    </dl>
                    <button type="button" class="btn-secondary" id="bp-test">Test connection</button>
                </div>
            </details>`,
        actions: `
            <button type="button" class="bk-danger-link" id="bp-remove">Remove buddy</button>
            <button type="button" class="btn-secondary" data-close>Cancel</button>
            <button type="button" class="btn-primary" id="bp-save">Save</button>`,
    });
    syncBuddyWhen(dlg, 'bp');
    dlg.$('#bp-interval').addEventListener('change', () => syncBuddyWhen(dlg, 'bp'));
    dlg.$('#bp-copies').addEventListener('click', () => openBuddyCopiesManager(peer.node_id));
    dlg.$('#bp-test').addEventListener('click', () => testBuddyPeerConnection(peer.node_id));
    dlg.$('#bp-remove').addEventListener('click', async () => {
        if (await removeBuddyPeer(peer.node_id)) dlg.close();
    });
    dlg.$('#bp-save').addEventListener('click', async (event) => {
        const interval = Number(dlg.$('#bp-interval').value);
        const payload = buddyPolicyPayload(peer, {
            enabled: interval > 0,
            interval_minutes: interval || Number(policy.interval_minutes || 1440),
            send_time: dlg.$('#bp-time').value || '02:00',
            max_storage_gb: Number(dlg.$('#bp-quota').value || 200),
            outgoing_sources: checkedValues(dlg.dialog, 'bp-source'),
        });
        for (const key of ['keep_daily', 'keep_weekly', 'keep_monthly']) {
            const value = dlg.$(`#bp-${key}`).value;
            if (value !== '') payload[key] = Number(value);
        }
        if (payload.enabled && !payload.outgoing_sources.length) {
            backupNotify('Choose at least one folder to send.', 'warning');
            return;
        }
        event.target.disabled = true;
        if (await saveBuddyPeerPolicy(peer.node_id, payload)) {
            backupNotify('Settings saved', 'success');
            dlg.close();
            await loadBuddyStatus();
        } else {
            event.target.disabled = false;
        }
    });
}

function incomingSelectHtml(id, selected) {
    const list = shareSources();
    const known = new Set(list.map((s) => s.path));
    return `<select id="${id}" class="select-input">
        ${selected ? '' : '<option value="" selected>On the system disk (for now)</option>'}
        ${list.map((s) => `<option value="${esc(s.path)}"${s.path === selected ? ' selected' : ''}>${esc(sourceLabel(s.path))}</option>`).join('')}
        ${selected && !known.has(selected) ? `<option value="${esc(selected)}" selected>As set before</option>` : ''}
    </select>`;
}

function openBuddySettings() {
    const identity = buddyState.identity || {};
    const tunnel = buddyState.tunnel || {};
    const hasPassword = !!buddySettings.encryption_password_set;
    const dlg = openDialog({
        title: 'Settings for buddies',
        className: 'bk-settings',
        body: `
            <div class="bk-field">
                <label class="setting-label" for="bs-path">Your buddies&rsquo; copies are kept in</label>
                ${incomingSelectHtml('bs-path', buddySettings.incoming_path || '')}
            </div>
            <div class="bk-field">
                <div class="flow-pass">
                    <label class="setting-label" for="bs-pass">${hasPassword ? 'New backup password (leave empty to keep it)' : 'Backup password (at least 8 characters)'}</label>
                    <input id="bs-pass" type="password" class="select-input" autocomplete="new-password">
                </div>
                <span class="setting-label">Ask for it before restoring on this NAS</span>
                <div class="bk-line">${toggleHtml('bs-ask', !!(buddySettings.ask_before_restore && buddySettings.encryption_enabled), 'Ask for the backup password before restoring')}</div>
            </div>
            <details class="bk-more"><summary>Connection details</summary>
                <div class="bk-more-body">
                    <dl class="bk-facts">
                        <dt>AlvaOS Link</dt><dd>${esc(String(tunnel.state || 'unknown') === 'up' ? 'Connected' : (tunnel.message || 'Not connected'))}</dd>
                        <dt>This NAS</dt><dd class="mono-text">${esc(identity.node_id || '-')}</dd>
                        <dt>Link address</dt><dd class="mono-text">${esc(identity.public_key || '-')}</dd>
                        <dt>Buddies</dt><dd>${esc(buddyState.supported ? 'Fully available' : 'Pairing and settings only')}</dd>
                    </dl>
                    <button type="button" class="btn-secondary" id="bs-reconnect">Reconnect buddies</button>
                </div>
            </details>
            <details class="bk-more"><summary>Replacing a lost NAS</summary>
                <div class="bk-more-body"><button type="button" class="btn-secondary" id="bs-kit">Use a recovery kit&hellip;</button></div>
            </details>`,
        actions: `
            <button type="button" class="btn-secondary" data-close>Cancel</button>
            <button type="button" class="btn-primary" id="bs-save">Save</button>`,
    });
    dlg.$('#bs-reconnect').addEventListener('click', restartBuddyTunnel);
    dlg.$('#bs-kit').addEventListener('click', () => { dlg.close(); importRecoveryKit(); });
    dlg.$('#bs-save').addEventListener('click', async (event) => {
        const ask = dlg.$('#bs-ask').checked;
        const password = dlg.$('#bs-pass').value.trim();
        if ((ask || password) && !hasPassword && password.length < 8) {
            backupNotify('Choose a password with at least 8 characters.', 'warning');
            return;
        }
        const changes = { incoming_path: dlg.$('#bs-path').value, ask_before_restore: ask };
        if (password) { changes.encryption_enabled = true; changes.encryption_password = password; }
        event.target.disabled = true;
        if (await saveBuddyGlobal(changes)) {
            backupNotify('Settings saved', 'success');
            dlg.close();
        } else {
            event.target.disabled = false;
        }
    });
}

// ----------------------------------------------------------------------------
// AT A FRIEND'S: PAIRING, THEN SETTING THE BUDDY UP IN STEPS
// ----------------------------------------------------------------------------

async function requestBuddyToken(expiresMinutes) {
    const response = await backupApi('/backup/pairing/generate', { method: 'POST', json: { expires_minutes: expiresMinutes } });
    const data = await backupReadJson(response);
    if (!response || !response.ok || !data) throw new Error(backupPlain(data?.error, 'The code could not be made.'));
    return data.token || '';
}

async function pairWithBuddyToken(token) {
    const response = await backupApi('/backup/pairing/validate', { method: 'POST', json: { token } });
    const data = await backupReadJson(response);
    if (!response || !response.ok || !data) throw new Error(backupPlain(data?.error, 'Pairing did not work.'));
    return data;
}

function openBuddyPairing() {
    const known = new Set(buddyPeers().map((p) => String(p.node_id || '')));
    const first = known.size === 0;
    let poll = 0;
    let paired = null;
    const arrived = () => buddyPeers().find((p) => !known.has(String(p.node_id || '')));
    // Pairing done: the same dialog goes on with the buddy's settings, from a fresh start.
    const continueWith = (peer) => {
        paired = peer;
        flow.close();
    };
    const flow = openFlow({
        title: 'Pair a buddy',
        onClose: () => {
            clearInterval(poll);
            if (paired) openBuddySetup(paired, { first });
            else loadBuddyStatus();
        },
        start: 'choose',
        measure: ['choose', 'make', ['show', { token: 'x'.repeat(240) }], 'paste'],
        screens: {
            choose: () => ({
                body: `
                    <p class="flow-lead">You keep an encrypted copy at your buddy&rsquo;s AlvaOS, they keep one at yours. You pair once, with a code.</p>
                    <div class="flow-choices">
                        <button type="button" class="flow-choice" data-go="make"><span class="fc-ic"><i data-lucide="send" aria-hidden="true"></i></span><span><strong>I send a code</strong><small>Make a code here and send it to your buddy.</small></span></button>
                        <button type="button" class="flow-choice" data-go="paste"><span class="fc-ic"><i data-lucide="clipboard-paste" aria-hidden="true"></i></span><span><strong>I got a code</strong><small>Paste the code your buddy sent you.</small></span></button>
                    </div>
                    <p class="flow-note">Both need AlvaOS Link on (Settings \u203a Remote access).</p>`,
            }),
            make: ({ go, dlg }) => ({
                title: 'Make a code',
                body: `
                    <label class="setting-label" for="flow-valid">The code works for</label>
                    <select id="flow-valid" class="select-input">
                        <option value="60">1 hour</option><option value="1440" selected>1 day</option>
                        <option value="10080">1 week</option><option value="0">Until it is used</option>
                    </select>
                    <p class="bk-hint">One buddy can use it, once.</p>`,
                actions: '<button type="button" class="btn-primary" id="flow-make">Make the code</button>',
                mount: () => {
                    dlg.$('#flow-make').addEventListener('click', async (event) => {
                        event.target.disabled = true;
                        try { go('show', { token: await requestBuddyToken(Number(dlg.$('#flow-valid').value)) }); } catch (err) {
                            backupNotify(backupPlain(err.message, 'Pairing did not work.'), 'error');
                            event.target.disabled = false;
                        }
                    });
                },
            }),
            show: ({ data, dlg }) => ({
                title: 'Send this code',
                body: `
                    <p class="flow-lead">Your buddy opens <strong>Backup \u203a At a friend&rsquo;s \u203a Pair a buddy</strong> and chooses <strong>I got a code</strong>.</p>
                    <textarea id="flow-token" class="buddy-token-area" rows="4" readonly data-copy aria-label="Pairing code">${esc(data.token)}</textarea>
                    <p class="flow-wait"><span class="flow-spin" aria-hidden="true"></span><span>Waiting for your buddy&hellip;</span></p>`,
                actions: '<button type="button" class="btn-secondary" data-close>Close</button>',
                mount: () => {
                    clearInterval(poll);
                    poll = setInterval(async () => {
                        if (dlg.closed) { clearInterval(poll); return; }
                        try { await loadBuddyStatus(); } catch (e) { return; }
                        const peer = arrived();
                        if (peer) { clearInterval(poll); continueWith(peer); }
                    }, 3000);
                },
            }),
            paste: ({ dlg }) => ({
                title: 'Paste the code',
                body: '<textarea id="flow-paste" class="buddy-token-area" rows="4" data-paste placeholder="The code from your buddy" aria-label="Code from your buddy"></textarea>',
                actions: '<button type="button" class="btn-primary" id="flow-pair">Pair</button>',
                mount: () => {
                    dlg.$('#flow-pair').addEventListener('click', async (event) => {
                        const token = dlg.$('#flow-paste').value.trim();
                        if (!token) { backupNotify('Paste the code first.', 'warning'); return; }
                        event.target.disabled = true;
                        try {
                            const result = await pairWithBuddyToken(token);
                            await loadBuddyStatus();
                            if (result?.reciprocal?.success === false) {
                                backupNotify(`Paired here. ${backupPlain(result.reciprocal.error, 'Your buddy\u2019s AlvaOS could not finish its side.')}`, 'warning');
                            }
                            continueWith(arrived() || result?.peer || null);
                        } catch (err) {
                            backupNotify(backupPlain(err.message, 'Pairing did not work.'), 'error');
                            event.target.disabled = false;
                        }
                    });
                },
            }),
        },
    });
}

// After pairing: what goes to the buddy, when, how much space they get here and, once, the
// backup password. The same fields are under Settings later.
function openBuddySetup(peer, { first = false } = {}) {
    if (!peer || !peer.node_id) { loadBuddyStatus(); return; }
    const name = buddyName(peer);
    const shares = shareSources().map((s) => s.path);
    const poolSources = (backupSettings.pool_backup?.sources || []).filter((p) => shares.includes(p));
    const askPassword = !buddySettings.encryption_password_set;
    const s = {
        sources: poolSources.length ? poolSources : shares,
        interval: 1440,
        time: '02:00',
        quota: Number(peer.policy?.max_storage_gb || buddySettings.incoming_quota_gb || 200),
        path: buddySettings.incoming_path || '',
        ask: false,
        password: '',
    };
    const next = (label = 'Next') => `<button type="button" class="btn-primary" id="flow-next">${label}</button>`;
    const flow = openFlow({
        title: `Set up ${name}`,
        start: 'what',
        measure: () => ['what', 'when', 'space', ...(askPassword ? ['password'] : []), 'done'],
        onClose: () => loadBuddyStatus(),
        screens: {
            what: ({ dlg }) => ({
                title: `What should go to ${name}?`,
                body: folderChecksHtml('flow-source', s.sources),
                actions: next(),
                mount: () => dlg.$('#flow-next').addEventListener('click', () => {
                    s.sources = checkedValues(dlg.dialog, 'flow-source');
                    if (!s.sources.length && shareSources().length) { backupNotify('Choose at least one folder.', 'warning'); return; }
                    flow.go('when');
                }),
            }),
            when: ({ dlg }) => ({
                title: 'When should it be sent?',
                body: buddyWhenHtml('flow', s.interval > 0, s.interval || 1440, s.time),
                actions: next(),
                mount: () => {
                    syncBuddyWhen(dlg, 'flow');
                    dlg.$('#flow-interval').addEventListener('change', () => syncBuddyWhen(dlg, 'flow'));
                    dlg.$('#flow-next').addEventListener('click', () => {
                        s.interval = Number(dlg.$('#flow-interval').value);
                        s.time = dlg.$('#flow-time').value || '02:00';
                        flow.go('space');
                    });
                },
            }),
            space: ({ dlg }) => ({
                title: `How much space may ${name} use here?`,
                body: `
                    <div class="bk-field"><div class="bk-line"><input id="flow-quota" type="number" min="1" max="20000" class="select-input" value="${esc(s.quota)}" aria-label="Space in GB"><span class="bk-unit">GB on this NAS, for ${esc(name)}&rsquo;s copy</span></div></div>
                    ${buddySettings.incoming_path ? '' : `<div class="bk-field"><label class="setting-label" for="flow-path">Keep it in</label>${incomingSelectHtml('flow-path', s.path)}</div>`}`,
                actions: next(askPassword ? 'Next' : 'Save'),
                mount: () => dlg.$('#flow-next').addEventListener('click', (event) => {
                    s.quota = Number(dlg.$('#flow-quota').value || 200);
                    if (dlg.$('#flow-path')) s.path = dlg.$('#flow-path').value;
                    if (askPassword) flow.go('password');
                    else save(event.target);
                }),
            }),
            password: ({ dlg }) => ({
                title: 'Choose a backup password',
                body: `
                    <p class="flow-lead">It locks your copies, so ${esc(name)} cannot read them. You need it to get them back on a new NAS. Write it down: nobody can reset it.</p>
                    <div class="flow-pass">
                        <label class="setting-label" for="flow-pass">Backup password (at least 8 characters)</label>
                        <input id="flow-pass" type="password" class="select-input" autocomplete="new-password">
                        <label class="setting-label" for="flow-pass2" style="margin-top:12px">Repeat it</label>
                        <input id="flow-pass2" type="password" class="select-input" autocomplete="new-password">
                    </div>
                    <label class="bk-check" style="margin-top:12px"><input type="checkbox" id="flow-ask"${s.ask ? ' checked' : ''}><span>Also ask for it before restoring on this NAS</span></label>`,
                actions: next('Save'),
                mount: () => dlg.$('#flow-next').addEventListener('click', (event) => {
                    s.password = dlg.$('#flow-pass').value.trim();
                    s.ask = dlg.$('#flow-ask').checked;
                    if (s.password.length < 8) { backupNotify('Choose a password with at least 8 characters.', 'warning'); return; }
                    if (s.password !== dlg.$('#flow-pass2').value.trim()) { backupNotify('The passwords do not match.', 'warning'); return; }
                    save(event.target);
                }),
            }),
            done: () => ({
                title: 'All set',
                body: `<div class="flow-done"><span class="flow-check" aria-hidden="true"><i data-lucide="circle-check" aria-hidden="true"></i></span>
                    <h3>${esc(name)} is your buddy now</h3>
                    <p>${s.password
        ? 'The first copy is being sent now.'
        : s.interval > 0
        ? `The first copy goes ${s.interval >= 1440 ? `at ${esc(s.time)}` : 'within the hour'}. You can send one now from the list, too.`
        : 'Send a copy any time with Send now.'}</p></div>`,
                actions: '<button type="button" class="btn-primary" data-close>Done</button>',
            }),
        },
    });
    async function save(button) {
        button.disabled = true;
        const ok = await saveBuddyPeerPolicy(peer.node_id, buddyPolicyPayload(peer, {
            enabled: s.interval > 0,
            interval_minutes: s.interval || 1440,
            send_time: s.time,
            max_storage_gb: s.quota,
            outgoing_sources: s.sources,
        }));
        let globalOk = true;
        const changes = {};
        if (s.path && s.path !== buddySettings.incoming_path) changes.incoming_path = s.path;
        if (s.password) { changes.encryption_enabled = true; changes.encryption_password = s.password; changes.ask_before_restore = s.ask; }
        if (ok && Object.keys(changes).length) globalOk = await saveBuddyGlobal(changes);
        if (ok && globalOk) flow.go('done');
        else button.disabled = false;
    }
}

// ----------------------------------------------------------------------------
// AT A FRIEND'S: RESTORE (which buddy, what, when)
// ----------------------------------------------------------------------------

// Shows what was saved at the last sync; `refresh` opens the vault on the buddy to look now.
async function loadBuddyRemoteSnapshots(refresh = false, passphrase = '') {
    const nodeId = String(selectedBuddyRestorePeerId || '').trim();
    buddyRemoteSnapshots = [];
    buddyRemoteVault = {};
    if (!nodeId) return false;
    const response = refresh
        ? await backupApi('/backup/buddy/remote/snapshots', { method: 'POST', json: { node_id: nodeId, encryption_passphrase: passphrase || undefined } })
        : await backupApi(`/backup/buddy/remote/snapshots?node_id=${encodeURIComponent(nodeId)}`);
    const data = await backupReadJson(response);
    if (!response || !response.ok || !data) {
        backupNotify(backupPlain(data?.error, 'Could not load what your buddy keeps'), 'error');
        return false;
    }
    if (refresh && data.vault_error) {
        if (data.needs_passphrase && !passphrase && /password/i.test(data.vault_error)) {
            // A reinstalled NAS: the vault key on the buddy opens with the restore password.
            const entered = await window.showPrompt('Unlock your copies\nType the restore password you used for buddy backups.', {
                type: 'password', label: 'Restore password', confirmLabel: 'Unlock',
            });
            if (entered) return loadBuddyRemoteSnapshots(true, entered);
        } else {
            backupNotify(backupPlain(data.vault_error, 'Your copies could not be opened.'), 'error');
        }
    }
    buddyRemoteSnapshots = Array.isArray(data.streams) ? data.streams : [];
    buddyRemoteVault = data.vault || {};
    return true;
}

function openBuddyRestore() {
    const peers = buddyPeers();
    if (!peers.length) return;
    const isSystem = (path) => String(path || '').trim() === '/';
    const label = (path) => (isSystem(path) ? 'AlvaOS itself' : sourceLabel(path));
    const groups = () => {
        const map = new Map();
        buddyRemoteSnapshots.filter((item) => !isSystem(item.source_path)).forEach((item) => {
            const key = String(item.source_path || '');
            if (!map.has(key)) map.set(key, []);
            map.get(key).push(item);
        });
        return [...map.entries()].sort((a, b) => label(a[0]).localeCompare(label(b[0])));
    };
    const needsPassword = (item) => (item.kind === 'vault' ? Boolean(item.needs_passphrase) : Boolean(item.encrypted));
    const peerName = () => buddyName(buddyFindPeer(selectedBuddyRestorePeerId));

    const whatBody = () => {
        const list = groups();
        const vault = buddyRemoteVault || {};
        const usage = vault.size_bytes ? `Using ${backupFormatBytes(vault.size_bytes - (vault.free_bytes || 0))} at ${peerName()}\u2019s` : '';
        const oldSystem = buddyRemoteSnapshots.some((item) => isSystem(item.source_path));
        return `<div class="flow-choices scroll">
            <button type="button" class="flow-choice" data-config>
                <span class="fc-ic"><i data-lucide="settings" aria-hidden="true"></i></span>
                <span><strong>NAS settings and accounts</strong><small>For a new NAS: people, shared folders, apps, phones.</small></span>
            </button>${list.map(([source, items]) => `
            <button type="button" class="flow-choice" data-source="${esc(source)}">
                <span class="fc-ic"><i data-lucide="folder" aria-hidden="true"></i></span>
                <span><strong>${esc(label(source))}</strong><small>${items.length} cop${items.length === 1 ? 'y' : 'ies'}, newest ${esc(backupWhen(items[0].created_at))}</small></span>
            </button>`).join('')}</div>
            ${list.length ? '' : `<p class="flow-lead">${esc(peerName())} has no folders from you yet.</p>`}
            ${oldSystem ? '<p class="bk-hint">An old copy of AlvaOS itself is still kept there. It cannot be put back: install AlvaOS again, then restore settings and folders.</p>' : ''}
            <div class="flow-foot"><span class="metric-sub">${esc(usage)}</span><button type="button" class="btn-quiet" id="flow-refresh">Check again</button></div>`;
    };

    const flow = openFlow({
        title: 'Restore from a buddy',
        start: peers.length > 1 ? 'who' : 'what',
        // What the buddy keeps is only known after asking: room is kept for it.
        measure: () => [
            ...(peers.length > 1 ? ['who'] : []),
            { title: `What do you want back from ${peers.map(buddyName).sort((a, b) => b.length - a.length)[0]}?`, body: '<div style="height:300px"></div>', back: peers.length > 1 },
            ['confirm', { item: { source_path: shareSources()[0]?.path || '/', created_at: new Date().toISOString(), encrypted: true } }],
            { title: 'Restore these settings?', body: '<div style="height:400px"></div>', actions: '<button type="button" class="btn-primary">Restore settings</button>', back: true },
        ],
        screens: {
            who: () => ({
                title: 'From which buddy?',
                body: `<div class="flow-choices">${peers.map((p) => `
                    <button type="button" class="flow-choice" data-node="${esc(p.node_id)}"><span class="fc-ic"><i data-lucide="users" aria-hidden="true"></i></span>
                        <span><strong>${esc(buddyName(p))}</strong><small>${p?.runtime?.online ? 'Online' : 'Offline'}</small></span></button>`).join('')}</div>`,
                mount: (dlg) => dlg.$$('[data-node]').forEach((el) => el.addEventListener('click', () => flow.go('what', { node: el.dataset.node }))),
            }),
            what: ({ data, dlg }) => {
                selectedBuddyRestorePeerId = data?.node || peers[0].node_id;
                const bind = () => {
                    dlg.body.innerHTML = whatBody();
                    if (window.renderAlvaIcons) window.renderAlvaIcons(dlg.dialog);
                    dlg.$$('[data-source]').forEach((el) => el.addEventListener('click', () => flow.go('when', { node: selectedBuddyRestorePeerId, source: el.dataset.source })));
                    dlg.$('[data-config]').addEventListener('click', () => flow.go('config', { node: selectedBuddyRestorePeerId }));
                    dlg.$('#flow-refresh').addEventListener('click', async (event) => {
                        event.target.disabled = true;
                        event.target.textContent = 'Checking\u2026';
                        await loadBuddyRemoteSnapshots(true);
                        if (!dlg.closed) bind();
                    });
                };
                return {
                    title: `What do you want back from ${peerName()}?`,
                    body: '<div class="flow-loading">Looking&hellip;</div>',
                    mount: async () => {
                        await loadBuddyRemoteSnapshots();
                        if (!dlg.closed) bind();
                    },
                };
            },
            when: ({ data }) => {
                const items = buddyRemoteSnapshots.filter((item) => String(item.source_path || '') === data.source);
                return {
                    title: `${label(data.source)}: from when?`,
                    body: whenListHtml(items, (item) => esc(timeOf(item))),
                    mount: (dlg) => dlg.$$('.when-time').forEach((el) => el.addEventListener('click', () => flow.go('confirm', { item: items[Number(el.dataset.index)] }))),
                };
            },
            confirm: ({ data }) => {
                const item = data.item;
                const needPass = needsPassword(item);
                const go = 'Restore folder';
                return {
                    title: 'Put the folder back?',
                    body: `<p class="flow-lead"><strong>${esc(label(item.source_path))}</strong> goes back to how it was ${esc(backupWhen(item.created_at))}. What is there now is kept aside, not deleted.</p>
                        ${needPass ? passwordFieldHtml('flow-pass') : ''}`,
                    actions: `<button type="button" class="btn-primary" id="flow-go">${go}</button>`,
                    mount: (dlg) => {
                        dlg.$('#flow-go').addEventListener('click', async (event) => {
                            const passphrase = needPass ? dlg.$('#flow-pass').value : '';
                            if (needPass && !passphrase) { backupNotify('Type the restore password.', 'warning'); return; }
                            event.target.disabled = true;
                            event.target.textContent = 'Restoring\u2026';
                            const response = await backupApi('/backup/buddy/restore/remote', {
                                method: 'POST',
                                json: { node_id: selectedBuddyRestorePeerId, stream_id: item.id, source_path: String(item.source_path || ''), encryption_passphrase: passphrase || undefined },
                            });
                            const result = await backupReadJson(response);
                            if (!response || !response.ok || !result) {
                                backupNotify(backupPlain(result?.error, 'The restore did not work'), 'error');
                                event.target.disabled = false;
                                event.target.textContent = go;
                                return;
                            }
                            flow.close();
                            await finishRestore(result, 'The folder is back as it was');
                            await Promise.all([loadBuddyStatus(), loadDataSnapshots()]);
                        });
                    },
                };
            },
            config: ({ data, dlg }) => buddyConfigScreen(flow, dlg, data.node),
            configconfirm: ({ data, dlg }) => buddyConfigConfirm(flow, dlg, data),
            configdone: ({ data }) => buddyConfigDone(data.result),
        },
    });
}

// The NAS's own settings on a buddy (buddy_restore.py): pick a copy, see what is in it, restore.
async function buddyConfigApi(action, body) {
    const response = await backupApi(`/backup/buddy/config/${action}`, { method: 'POST', json: body });
    return { response, data: await backupReadJson(response) };
}

// A screen that loads says so; if the person has moved on meanwhile, the answer is dropped.
const flowLoading = '<div class="flow-loading">Looking&hellip;</div>';

function buddyConfigScreen(flow, dlg, node) {
    const load = async (passphrase) => {
        const marker = dlg.body.firstElementChild;
        const { response, data } = await buddyConfigApi('list', { node_id: node, encryption_passphrase: passphrase || undefined });
        if (dlg.closed || !marker.isConnected) return;
        flow.actions('');
        if (!response || !response.ok || !data) {
            if (/password/i.test(data?.error || '')) {
                dlg.body.innerHTML = `${passwordFieldHtml('flow-pass', 'Backup password')}
                    <p class="bk-hint">${passphrase ? 'That password did not open your copies.' : 'The one you chose on your old NAS.'}</p>`;
                flow.actions('<button type="button" class="btn-primary" id="flow-unlock">Unlock</button>');
                dlg.$('#flow-unlock').addEventListener('click', () => {
                    const value = dlg.$('#flow-pass').value;
                    if (value) { dlg.body.innerHTML = flowLoading; flow.actions(''); load(value); }
                });
            } else dlg.body.innerHTML = `<p class="flow-lead">${esc(backupPlain(data?.error, 'Your settings could not be read.'))}</p>`;
            return;
        }
        const copies = data.copies || [];
        dlg.body.innerHTML = copies.length
            ? whenListHtml(copies, (item) => esc(timeOf(item)))
            : '<p class="flow-lead">No copy of your settings yet. One goes with every backup from now on.</p>';
        dlg.$$('.when-time').forEach((el) => el.addEventListener('click', () => flow.go('configconfirm', { node, entry: copies[Number(el.dataset.index)], passphrase })));
    };
    return { title: 'Settings from when?', body: flowLoading, mount: () => load('') };
}

function buddyConfigConfirm(flow, dlg, { node, entry, passphrase }) {
    const request = { node_id: node, id: entry.id, encryption_passphrase: passphrase || undefined };
    const load = async () => {
        const marker = dlg.body.firstElementChild;
        const { response, data } = await buddyConfigApi('preview', request);
        if (dlg.closed || !marker.isConnected) return;
        if (!response || !response.ok || !data) {
            dlg.body.innerHTML = `<p class="flow-lead">${esc(backupPlain(data?.error, 'This copy could not be read.'))}</p>`;
            return;
        }
        const list = (items) => (items.length ? esc(items.join(', ')) : 'none');
        dlg.body.innerHTML = `
            <dl class="bk-facts"><dt>From</dt><dd>${esc(data.hostname || 'your NAS')}, ${esc(backupWhen(data.created_at))}</dd>
                <dt>People</dt><dd>${list(data.accounts)}</dd><dt>Shared folders</dt><dd>${list(data.shares)}</dd>
                <dt>Apps</dt><dd>${list(data.apps)}</dd></dl>
            ${data.waiting.length ? `<p class="bk-hint">Not here yet: ${list(data.waiting)}. Restore the folders first, or run this again afterwards.</p>` : ''}
            <div style="display:grid;gap:8px;margin:12px 0">
            <label class="bk-check"><input type="checkbox" id="flow-gone"><span>My old NAS is switched off for good</span></label>
            ${data.devices.length ? `<label class="bk-check"><input type="checkbox" id="flow-devices" checked><span>Let these sign in again: ${list(data.devices)}</span></label>` : ''}
            ${data.needs_replace ? '<label class="bk-check"><input type="checkbox" id="flow-replace"><span>Replace the people and settings on this NAS</span></label>' : ''}
            </div>
            <p class="bk-hint">Afterwards you sign in with your old NAS&rsquo;s password.</p>`;
        flow.actions('<button type="button" class="btn-primary" id="flow-config-go">Restore settings</button>');
        dlg.$('#flow-config-go').addEventListener('click', async (event) => {
            if (!dlg.$('#flow-gone').checked) { backupNotify('Switch the old NAS off first, then tick the box.', 'warning'); return; }
            if (data.needs_replace && !dlg.$('#flow-replace').checked) { backupNotify('Tick the box to replace what is on this NAS.', 'warning'); return; }
            event.target.disabled = true;
            event.target.textContent = 'Restoring\u2026';
            const done = await buddyConfigApi('restore', {
                ...request, old_nas_gone: true, replace: Boolean(data.needs_replace),
                devices: dlg.$('#flow-devices') ? dlg.$('#flow-devices').checked : true,
            });
            if (!done.response || !done.response.ok || !done.data) {
                backupNotify(backupPlain(done.data?.error, 'Your settings were not restored.'), 'error');
                event.target.disabled = false;
                event.target.textContent = 'Restore settings';
                return;
            }
            flow.go('configdone', { result: done.data });
        });
    };
    return { title: 'Restore these settings?', body: flowLoading, mount: load };
}

function buddyConfigDone(result) {
    const notes = [];
    if (result.accounts.length) notes.push('For network drives, set each person\u2019s password once again under Users.');
    if (result.shares_waiting.length) notes.push(`Still waiting for their folder: ${result.shares_waiting.join(', ')}. Restore the folders, then restore settings again.`);
    if (result.apps_missing.length) notes.push(`Install again under Apps: ${result.apps_missing.join(', ')}.`);
    if (result.apps_ready.length) notes.push(`Not running yet, save their settings under Apps to start them: ${result.apps_ready.join(', ')}.`);
    notes.push(...(result.problems || []));
    notes.push('Restart the NAS once to finish.');
    return {
        title: 'Settings restored',
        body: `<ul class="flow-lead">${notes.map((n) => `<li>${esc(n)}</li>`).join('')}</ul>`,
        actions: '<button type="button" class="btn-primary" data-close>Done</button>',
    };
}

async function deleteBuddyRemoteSnapshot(streamId, needsPassword = false) {
    const nodeId = String(selectedBuddyRestorePeerId || '').trim();
    if (!nodeId || !streamId) return false;
    const item = buddyRemoteSnapshots.find((x) => String(x.id) === String(streamId));
    const whose = buddyName(buddyFindPeer(nodeId));
    const what = !item ? 'This copy'
        : `${item.source_path === '/' ? 'AlvaOS itself' : sourceLabel(item.source_path)}, saved ${backupWhen(item.created_at)}`;
    const ok = await window.showConfirm(`Delete this copy at ${whose}\u2019s?\n${what}. This cannot be undone. Your files here and the other copies stay.`, { confirmLabel: 'Delete copy', danger: true });
    if (!ok) return false;
    let passphrase = '';
    if (needsPassword) {
        const entered = await window.showPrompt('Restore password\nType the password you use for buddy backups.', { type: 'password', label: 'Restore password', confirmLabel: 'Delete' });
        if (!entered) return false;
        passphrase = entered;
    }
    const response = await backupApi('/backup/buddy/remote/snapshot', {
        method: 'DELETE',
        json: { node_id: nodeId, stream_id: streamId, encryption_passphrase: passphrase || undefined },
    });
    const data = await backupReadJson(response);
    if (!response || !response.ok || !data) {
        backupNotify(backupPlain(data?.error, 'The copy was not deleted'), 'error');
        return false;
    }
    backupNotify('Copy deleted', 'success');
    await loadBuddyRemoteSnapshots();
    return true;
}

// ----------------------------------------------------------------------------
// AT A FRIEND'S: ACTIONS ON A BUDDY
// ----------------------------------------------------------------------------

async function restartBuddyTunnel() {
    const response = await backupApi('/backup/pairing/restart', { method: 'POST', json: {} });
    const data = await backupReadJson(response);
    if (!response || !response.ok || !data) {
        backupNotify(backupPlain(data?.error, 'Could not reconnect the buddies'), 'error');
        return;
    }
    backupNotify('Buddies reconnected', 'success');
    await loadBuddyStatus();
}

async function removeBuddyPeer(nodeId) {
    const target = String(nodeId || '').trim();
    if (!target) return false;
    const ok = await window.showConfirm('Remove this buddy?\nYour copies on their NAS and theirs on yours are no longer updated. You can pair again later.', { confirmLabel: 'Remove buddy', danger: true });
    if (!ok) return false;
    const response = await backupApi('/backup/pairing/remove', { method: 'POST', json: { node_id: target } });
    const data = await backupReadJson(response);
    if (!response || !response.ok || !data) {
        backupNotify(backupPlain(data?.error, 'The buddy was not removed'), 'error');
        return false;
    }
    if (data?.reciprocal?.attempted === true && data?.reciprocal?.success === false) {
        backupNotify('Removed here, but their AlvaOS did not answer.', 'warning');
    } else {
        backupNotify('Buddy removed', 'success');
    }
    await loadBuddyStatus();
    return true;
}

async function testBuddyPeerConnection(nodeId) {
    const response = await backupApi('/backup/pairing/test', { method: 'POST', json: { node_id: nodeId } });
    const data = await backupReadJson(response);
    if (!response || !response.ok || !data) {
        backupNotify(backupPlain(data?.error, 'The connection test failed'), 'error');
        return;
    }
    backupNotify(data.connection_ok ? 'The connection works' : backupPlain(data.message, 'Your buddy\u2019s AlvaOS did not answer.'), data.connection_ok ? 'success' : 'warning');
    await loadBuddyStatus();
}

async function syncBuddyNow(nodeId) {
    const peer = buddyFindPeer(nodeId);
    if (!peer) return;
    const payload = { node_id: nodeId };
    const sources = (peer.policy?.outgoing_sources || []).filter((p) => String(p).startsWith('/'));
    if (sources.length) payload.sources = sources;
    else {
        backupNotify(`Choose what to send to ${buddyName(peer)} first.`, 'warning');
        openBuddyPeerSettings(nodeId);
        return;
    }
    backupNotify(`Sending to ${buddyName(peer)}\u2026`, 'info');
    const response = await backupApi('/backup/buddy/sync', { method: 'POST', json: payload });
    const data = await backupReadJson(response);
    if (!response || !response.ok || !data) {
        backupNotify(backupPlain(data?.error, 'Sending did not work'), 'error');
        return;
    }
    const firstFailure = Array.isArray(data.failed) && data.failed.length ? String(data.failed[0]?.error || '').trim()
        : (data.settings_sent === false ? 'Your folders were sent, but not your settings. Send again later.' : '');
    if (String(data.status || '') === 'success') backupNotify(`Sent to ${buddyName(peer)}`, 'success');
    else if (String(data.status || '') === 'partial') backupNotify(backupPlain(firstFailure, 'Sent, with warnings.'), 'warning');
    else if (firstFailure.toLowerCase().includes('peer is missing api secret')) backupNotify('Sending did not work. Remove this buddy and pair again once.', 'error');
    else backupNotify(backupPlain(firstFailure, 'Sending did not work. Your files are safe.'), 'error');
    await loadBuddyStatus();
}

// ----------------------------------------------------------------------------
// RECOVERY KIT
// ----------------------------------------------------------------------------

function renderRecoveryKitStatus(status) {
    const text = document.getElementById('buddy-kit-status');
    const btn = document.getElementById('buddy-kit-export-btn');
    if (!text) return;
    if (!status?.exported_at) {
        text.textContent = 'Not saved yet';
        text.style.color = 'var(--accent-warning)';
    } else if (status.up_to_date) {
        text.textContent = `Saved ${backupShortDate(status.exported_at)}`;
        text.style.color = '';
    } else {
        text.textContent = 'Out of date';
        text.style.color = 'var(--accent-warning)';
    }
    if (btn) btn.textContent = status?.exported_at && status.up_to_date ? 'Download again' : 'Download';
}

async function loadRecoveryKitStatus() {
    const response = await backupApi('/backup/buddy/recovery-kit');
    const data = await backupReadJson(response);
    if (response && response.ok && data) renderRecoveryKitStatus(data);
}

function downloadTextFile(filename, content) {
    const blob = new Blob([content + '\n'], { type: 'text/plain' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// If this NAS is lost, a new AlvaOS needs the kit to reach the copies at your buddies.
function exportRecoveryKit() {
    const dlg = openDialog({
        title: 'Recovery kit',
        form: true,
        body: `
            <p class="flow-lead">If this NAS is ever lost, a new one needs this file to get your copies back. Keep it somewhere else, like your laptop.</p>
            <label class="setting-label" for="kit-pass">Lock it with a password (at least 8 characters)</label>
            <input id="kit-pass" type="password" class="select-input" autocomplete="new-password">
            <label class="setting-label" for="kit-pass2" style="margin-top:12px">Repeat the password</label>
            <input id="kit-pass2" type="password" class="select-input" autocomplete="new-password">`,
        actions: `
            <button type="button" class="btn-secondary" data-close>Cancel</button>
            <button type="submit" class="btn-primary" id="kit-go">Download</button>`,
    });
    dlg.form.addEventListener('submit', async (event) => {
        event.preventDefault();
        const first = dlg.$('#kit-pass').value;
        if (first.length < 8) { backupNotify('The password needs at least 8 characters', 'warning'); return; }
        if (first !== dlg.$('#kit-pass2').value) { backupNotify('The passwords do not match', 'warning'); return; }
        dlg.$('#kit-go').disabled = true;
        const response = await backupApi('/backup/buddy/recovery-kit', { method: 'POST', json: { passphrase: first } });
        const data = await backupReadJson(response);
        if (!response || !response.ok || !data?.kit) {
            backupNotify(backupPlain(data?.error, 'Could not create the recovery kit'), 'error');
            dlg.$('#kit-go').disabled = false;
            return;
        }
        downloadTextFile(data.filename || 'alvaos-buddy-recovery-kit.txt', data.kit);
        backupNotify('Recovery kit downloaded. Keep it somewhere other than this NAS.', 'success');
        dlg.close();
        await loadRecoveryKitStatus();
    });
}

// Taking over the identity of a lost NAS from its recovery kit, in steps: the file or the text, then the password.
async function restoreFromKit(kit, passphrase) {
    let response = await backupApi('/backup/buddy/recovery-kit/import', { method: 'POST', json: { kit, passphrase, old_nas_gone: true } });
    let data = await backupReadJson(response);
    if (response && response.status === 409 && data?.needs_confirmation) {
        const ok = await window.showConfirm(
            'Replace this NAS\'s identity?\nThis NAS is already paired with buddies. The kit replaces its identity and buddy list with the ones from the kit.',
            { confirmLabel: 'Replace identity', danger: true }
        );
        if (!ok) return null;
        response = await backupApi('/backup/buddy/recovery-kit/import', { method: 'POST', json: { kit, passphrase, old_nas_gone: true, replace: true } });
        data = await backupReadJson(response);
    }
    if (!response || !response.ok || !data) throw new Error(backupPlain(data?.error, 'Could not restore from the recovery kit.'));
    await loadBuddyStatus();
    await loadRecoveryKitStatus();
    return data;
}

function importRecoveryKit() {
    const kitScreen = (how) => ({ go, dlg }) => ({
        title: 'Your recovery kit',
        body: `
            ${how === 'file'
        ? '<label class="setting-label" for="flow-kit-file">The kit file from your old NAS</label><input id="flow-kit-file" type="file" accept=".txt,text/plain" class="select-input">'
        : '<label class="setting-label" for="flow-kit-text">The text of the kit</label><textarea id="flow-kit-text" rows="4" data-paste placeholder="ALVAKIT1..."></textarea>'}
            <label class="setting-label" for="flow-kit-pass" style="margin-top:14px">The kit&rsquo;s password</label>
            <input id="flow-kit-pass" type="password" class="select-input" autocomplete="off">
            <label class="bk-check" style="margin-top:14px"><input type="checkbox" id="flow-kit-gone"><span>My old NAS is switched off for good</span></label>`,
        actions: '<button type="button" class="btn-primary" id="flow-kit-go">Restore</button>',
        mount: () => {
            dlg.$('#flow-kit-go').addEventListener('click', async (event) => {
                const file = dlg.$('#flow-kit-file')?.files?.[0];
                const kit = file ? (await file.text()).trim() : String(dlg.$('#flow-kit-text')?.value || '').trim();
                const passphrase = dlg.$('#flow-kit-pass').value;
                if (!kit) { backupNotify(how === 'file' ? 'Choose the kit file first.' : 'Paste the kit first.', 'warning'); return; }
                if (!passphrase) { backupNotify('Type the kit\'s password.', 'warning'); return; }
                if (!dlg.$('#flow-kit-gone').checked) { backupNotify('Switch the old NAS off first, then tick the box.', 'warning'); return; }
                event.target.disabled = true;
                try {
                    const done = await restoreFromKit(kit, passphrase);
                    if (done) go('done', { message: done.message });
                    else event.target.disabled = false;
                } catch (err) {
                    backupNotify(err.message, 'error');
                    event.target.disabled = false;
                }
            });
        },
    });
    openFlow({
        title: 'Use a recovery kit', start: 'choose',
        measure: ['choose', 'file', 'text', ['done', {}]],
        screens: {
            choose: () => ({
                body: `
                    <p class="flow-lead">With the kit from your old NAS, this NAS can reach the copies your buddies keep.</p>
                    <div class="flow-choices">
                        <button type="button" class="flow-choice" data-go="file"><span class="fc-ic"><i data-lucide="file-text" aria-hidden="true"></i></span><span><strong>I have the file</strong><small>Choose it from this computer.</small></span></button>
                        <button type="button" class="flow-choice" data-go="text"><span class="fc-ic"><i data-lucide="clipboard-paste" aria-hidden="true"></i></span><span><strong>I have the text</strong><small>Paste what is in the kit.</small></span></button>
                    </div>`,
            }),
            file: kitScreen('file'),
            text: kitScreen('text'),
            done: ({ data }) => ({
                title: 'Restored',
                body: `<div class="flow-done"><span class="flow-check" aria-hidden="true"><i data-lucide="circle-check" aria-hidden="true"></i></span>
                    <h3>This NAS has its old identity back</h3><p>${esc(data.message || 'Your buddies recognise it again.')}</p>
                    <p>Next: Restore&hellip; brings back your settings and folders.</p></div>`,
                actions: '<button type="button" class="btn-primary" data-close>Done</button>',
            }),
        },
    });
}

// ----------------------------------------------------------------------------
// LOADERS
// ----------------------------------------------------------------------------

async function loadBackupSettings() {
    const response = await backupApi('/backup/settings');
    const data = await backupReadJson(response);
    if (!response || !response.ok || !data) return false;
    backupSettings = data.settings || {};
    backupStatus = data.status || {};
    updateStatusUi();
    return true;
}

async function loadBackupStatus() {
    const response = await backupApi('/backup/status');
    const data = await backupReadJson(response);
    if (!response || !response.ok || !data) return false;
    backupStatus = data.status || backupStatus || {};
    backupSystemState = data.system || backupSystemState || {};
    updateStatusUi();
    return true;
}

async function loadBuddyStatus() {
    const response = await backupApi('/backup/pairing/status');
    const data = await backupReadJson(response);
    if (!response || !response.ok || !data) {
        setState('buddy-status-state', 'idle', 'Unknown');
        document.getElementById('buddy-status-sub').textContent = 'Could not check your buddies. Your files are safe.';
        return;
    }
    buddyState = data;
    buddySettings = data.settings || buddySettings || {};
    renderBuddyStatus();
    renderPasswordMissing(data.protection);
}

// A buddy that should get folders gets nothing without a backup password: said above the tabs.
function renderPasswordMissing(protection) {
    let box = document.getElementById('buddy-password-missing');
    if (protection?.state !== 'password_missing') { box?.remove(); return; }
    if (!box) {
        box = document.createElement('div');
        box.id = 'buddy-password-missing';
        box.className = 'bk-problem';
        box.style.marginBottom = '14px';
        document.getElementById('bk-content').prepend(box);
    }
    box.innerHTML = `<p><strong>${esc(backupJoinNames(protection.buddies))} has no copy of your files yet: a backup password is missing.</strong></p>
        <button type="button" class="btn-primary">Choose password</button>`;
    box.querySelector('button').addEventListener('click', chooseBackupPassword);
}

function chooseBackupPassword() {
    const dlg = openDialog({
        title: 'Choose a backup password',
        form: true,
        body: `
            <p class="flow-lead">It locks your copies, so your buddy cannot read them. You need it to get them back on a new NAS. Write it down: nobody can reset it.</p>
            <label class="setting-label" for="bp-pass">Backup password (at least 8 characters)</label>
            <input id="bp-pass" type="password" class="select-input" autocomplete="new-password">
            <label class="setting-label" for="bp-pass2" style="margin-top:12px">Repeat it</label>
            <input id="bp-pass2" type="password" class="select-input" autocomplete="new-password">`,
        actions: `
            <button type="button" class="btn-secondary" data-close>Cancel</button>
            <button type="submit" class="btn-primary" id="bp-save">Save and send</button>`,
    });
    dlg.form.addEventListener('submit', async (event) => {
        event.preventDefault();
        const password = dlg.$('#bp-pass').value.trim();
        if (password.length < 8) { backupNotify('Choose a password with at least 8 characters.', 'warning'); return; }
        if (password !== dlg.$('#bp-pass2').value.trim()) { backupNotify('The passwords do not match.', 'warning'); return; }
        dlg.$('#bp-save').disabled = true;
        if (!await saveBuddyGlobal({ encryption_enabled: true, encryption_password: password })) {
            dlg.$('#bp-save').disabled = false;
            return;
        }
        dlg.close();
        backupNotify('Password saved. The first copy is being sent now.', 'success');
        await loadBuddyStatus();
    });
}

async function loadBackupSources() {
    const response = await backupApi('/backup/sources');
    const data = await backupReadJson(response);
    if (!response || !response.ok || !data) return;
    backupSources = data.sources || [];
    updateStatusUi();
    renderBuddyStatus();
}

async function loadBackupTargets() {
    const response = await backupApi('/backup/targets');
    const data = await backupReadJson(response);
    if (response && response.ok && data) backupTargets = data.targets || [];
}

async function loadDataSnapshots() {
    const response = await backupApi('/backup/snapshots?snapshot_class=data');
    const data = await backupReadJson(response);
    if (!response || !response.ok || !data) {
        document.getElementById('pool-points').textContent = 'Could not load';
        return;
    }
    // Copies on the USB backup disk (backup-disk.js) can be restored from too.
    const copiesResponse = await backupApi('/backup/snapshots?snapshot_class=copy');
    const copies = copiesResponse && copiesResponse.ok ? ((await backupReadJson(copiesResponse)) || {}).snapshots || [] : [];
    poolPoints = [...(data.snapshots || []), ...copies]
        .sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')));
    updateStatusUi();
}

async function loadSystemSnapshots() {
    const response = await backupApi('/backup/system/snapshots');
    const data = await backupReadJson(response);
    if (!response || !response.ok || !data) {
        document.getElementById('system-points').textContent = 'Could not load';
        return;
    }
    systemPoints = (data.snapshots || []).slice()
        .sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')));
    updateStatusUi();
}

// ----------------------------------------------------------------------------
// INIT
// ----------------------------------------------------------------------------

const BACKUP_TAB_ALIASES = {
    data: 'pool-backup', files: 'pool-backup', pool: 'pool-backup',
    buddy: 'buddy-backup', friend: 'buddy-backup', friends: 'buddy-backup',
    system: 'system-backup',
};

function showBackupTab(tab) {
    const name = BACKUP_TAB_ALIASES[tab] || tab;
    const button = document.querySelector(`.tab-btn[data-tab="${name}"]`);
    if (!button) return false;
    document.querySelectorAll('.tab-btn').forEach((b) => b.classList.toggle('active', b === button));
    document.querySelectorAll('.tab-panel').forEach((panel) => {
        panel.classList.toggle('active', panel.id === `tab-${name}`);
    });
    return true;
}

function initTabs() {
    document.querySelectorAll('.tab-btn').forEach((btn) => {
        btn.addEventListener('click', () => showBackupTab(btn.dataset.tab));
    });
    const fromHash = () => showBackupTab(window.location.hash.replace('#', ''));
    window.addEventListener('hashchange', fromHash);
    fromHash();
}

// The overflow menu on rows: one open at a time, closed by any other click or Escape.
function closeRowMenus(except) {
    document.querySelectorAll('.menu-pop.open').forEach((pop) => {
        if (pop === except) return;
        pop.classList.remove('open');
        pop.previousElementSibling?.setAttribute('aria-expanded', 'false');
    });
}

function initRowMenus() {
    document.addEventListener('click', (event) => {
        const btn = event.target.closest('.menu-btn');
        const pop = btn ? btn.nextElementSibling : null;
        closeRowMenus(pop);
        if (!btn || !pop) return;
        const open = !pop.classList.contains('open');
        pop.classList.toggle('open', open);
        btn.setAttribute('aria-expanded', String(open));
    });
    document.addEventListener('keydown', (event) => {
        if (event.key === 'Escape') closeRowMenus(null);
    });
}

function initBackupHandlers() {
    initRowMenus();
    const on = (id, fn) => document.getElementById(id)?.addEventListener('click', fn);
    on('pool-run-btn', runPoolBackupNow);
    on('pool-restore-btn', openPoolRestore);
    on('pool-settings-btn', openPoolSettings);
    on('pool-copy-manage', () => window.backupDisk?.open());
    on('system-run-btn', runSystemBackupNow);
    on('system-restore-btn', openSystemRestore);
    on('system-settings-btn', openSystemSettings);
    on('buddy-first-pair-btn', openBuddyPairing);
    on('buddy-pair-btn', openBuddyPairing);
    on('buddy-kit-use-link', importRecoveryKit);
    on('buddy-kit-export-btn', exportRecoveryKit);
    on('buddy-restore-btn', openBuddyRestore);
    on('buddy-settings-btn', openBuddySettings);
    document.getElementById('buddy-peers-list')?.addEventListener('click', (event) => {
        const btn = event.target.closest('[data-node-id]');
        if (!btn) return;
        const nodeId = String(btn.dataset.nodeId || '');
        closeRowMenus(null);
        if (btn.classList.contains('buddy-send-btn')) syncBuddyNow(nodeId);
        else if (btn.classList.contains('buddy-peer-settings-btn')) openBuddyPeerSettings(nodeId);
        else if (btn.classList.contains('buddy-test-btn')) testBuddyPeerConnection(nodeId);
        else if (btn.classList.contains('buddy-remove-btn')) removeBuddyPeer(nodeId);
    });
}

// Without the settings and status nothing on the page is known: one block, no buttons.
async function loadBackupPage() {
    const failure = document.getElementById('bk-failure');
    const content = document.getElementById('bk-content');
    const ok = await loadBackupSettings() && await loadBackupStatus(); // first: the rest reads the settings
    failure.hidden = ok;
    content.hidden = !ok;
    if (!ok) {
        window.renderLoadFailure(failure, {
            title: 'Could not load your backups',
            detail: 'AlvaOS did not answer. Your files and restore points are not affected.',
            onRetry: loadBackupPage,
        });
        return;
    }
    await Promise.all([
        loadBackupSources(),
        loadBackupTargets(),
        loadDataSnapshots(),
        loadSystemSnapshots(),
        loadBuddyStatus(),
        loadRecoveryKitStatus(),
    ]);
}

async function initBackupPage() {
    initTabs();
    initBackupHandlers();
    await loadBackupPage();
}

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initBackupPage);
} else {
    initBackupPage();
}
