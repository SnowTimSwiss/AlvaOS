let backupSources = [];
let backupTargets = [];
let backupSettings = {};
let backupStatus = {};
let backupSystemState = {};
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
    } catch (error) {
        const detail = String(error?.message || '').trim();
        backupNotify(detail ? `Network error: ${detail}` : 'Could not reach AlvaOS. Check your connection.', 'error');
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
// UTILS
// ----------------------------------------------------------------------------

function selectedSources() {
    return Array.from(document.querySelectorAll('.backup-source-toggle:checked'))
        .map((el) => String(el.value || '').trim())
        .filter(Boolean);
}

function selectedBuddyPeerSources(nodeId) {
    const target = String(nodeId || '').trim();
    return Array.from(document.querySelectorAll('.buddy-peer-source-toggle'))
        .filter((el) => String(el.dataset.nodeId || '').trim() === target && !!el.checked)
        .map((el) => String(el.value || '').trim())
        .filter(Boolean);
}

function buddyIncomingOptions() {
    const options = [];
    const seen = new Set();
    const sourceList = Array.isArray(backupSources) ? backupSources : [];
    sourceList
        .filter((item) => String(item?.kind || '').toLowerCase() === 'subvolume')
        .forEach((item) => {
            const path = String(item?.path || '').trim();
            if (!path || seen.has(path)) return;
            seen.add(path);
            options.push({
                path,
                name: String(item?.name || path)
            });
        });
    return options;
}

function setSelectOptions(selectId, selectedValue = '', items = []) {
    const selectEl = document.getElementById(selectId);
    if (!selectEl) return;

    const options = [];
    options.push('<option value="" disabled selected>Choose a location</option>');

    const usedPaths = new Set();

    items.forEach((target) => {
        if (!target.path) return;
        usedPaths.add(target.path);
        options.push(`<option value="${backupEscapeHtml(target.path)}">${backupEscapeHtml(target.name)} (${backupEscapeHtml(target.path)})</option>`);
    });

    // Keep showing a previously configured path if it is no longer available.
    const selectedText = String(selectedValue || '');
    if (selectedText && !usedPaths.has(selectedText)) {
        options.push(`<option value="${backupEscapeHtml(selectedText)}">Previously configured: ${backupEscapeHtml(selectedText)}</option>`);
    }

    selectEl.innerHTML = options.join('');

    if (selectedText) {
        selectEl.value = selectedText;
    } else {
        selectEl.value = "";
    }
}

function setBuddyIncomingPathOptions(selectedValue = '') {
    const selectEl = document.getElementById('buddy-incoming-path');
    if (!selectEl) return;
    const entries = buddyIncomingOptions();
    const options = [];
    const seen = new Set();

    options.push('<option value="" disabled selected>Choose a folder</option>');
    entries.forEach((entry) => {
        seen.add(entry.path);
        options.push(`<option value="${backupEscapeHtml(entry.path)}">${backupEscapeHtml(entry.name)} (${backupEscapeHtml(entry.path)})</option>`);
    });

    const selectedText = String(selectedValue || '');
    if (selectedText && !seen.has(selectedText)) {
        options.push(`<option value="${backupEscapeHtml(selectedText)}">Previously configured: ${backupEscapeHtml(selectedText)}</option>`);
    }
    selectEl.innerHTML = options.join('');
    if (selectedText) {
        selectEl.value = selectedText;
    } else {
        selectEl.value = '';
    }
}

// ----------------------------------------------------------------------------
// RENDER UI
// ----------------------------------------------------------------------------

function renderSources() {
    const container = document.getElementById('backup-sources');
    if (!container) return;
    if (!backupSources.length) {
        container.innerHTML = '<div class="metric-sub">Nothing to back up yet. Create a storage pool and a shared folder first.</div>';
        return;
    }

    const pb = backupSettings.pool_backup || {};
    const configured = new Set((pb.sources || []).map((p) => String(p)));

    container.innerHTML = backupSources.map((source) => `
        <label class="source-item">
            <input class="backup-source-toggle" type="checkbox" value="${backupEscapeHtml(source.path)}" ${configured.has(source.path) ? 'checked' : ''}>
            <div class="source-meta">
                <div class="source-name">${backupEscapeHtml(source.name)}</div>
                <div class="source-path">${backupEscapeHtml(source.path)}</div>
            </div>
        </label>
    `).join('');
}

function renderBuddyPeerSourcePicker(nodeId, configuredSources = []) {
    const normalizedNodeId = String(nodeId || '').trim();
    const selected = new Set((Array.isArray(configuredSources) ? configuredSources : []).map((path) => String(path)));
    const buddySources = (Array.isArray(backupSources) ? backupSources : [])
        .filter((source) => String(source?.kind || '').toLowerCase() === 'subvolume');
    if (!buddySources.length) {
        return '<div class="metric-sub">No shared folders to choose from yet.</div>';
    }
    return `
        <div class="buddy-peer-sources">
            ${buddySources.map((source) => `
                <label class="buddy-peer-source-item">
                    <input
                        type="checkbox"
                        class="buddy-peer-source-toggle"
                        data-node-id="${backupEscapeHtml(normalizedNodeId)}"
                        value="${backupEscapeHtml(source.path)}"
                        ${selected.has(source.path) ? 'checked' : ''}
                    >
                    <div class="source-meta">
                        <div class="source-name">${backupEscapeHtml(source.name)}</div>
                        <div class="source-path">${backupEscapeHtml(source.path)}</div>
                    </div>
                </label>
            `).join('')}
        </div>
    `;
}

function backupFolderName(path) {
    const trimmed = String(path || '').replace(/\/+$/, '');
    return trimmed.split('/').pop() || trimmed || '-';
}

const SNAP_MENU_BTN = '<button type="button" class="menu-btn" aria-label="More actions" aria-haspopup="menu" aria-expanded="false">&#8943;</button>';

// Restore points grouped by day ("Today", "Yesterday", ...). The newest few stay visible, older ones fold away.
function snapshotChunkHtml(entries, rowFn) {
    let lastDay = null;
    return `<div class="snap-list">${entries.map((entry) => {
        const date = new Date(entry.created_at);
        const day = Number.isNaN(date.getTime()) ? 'Earlier' : backupDayLabel(date);
        const head = day !== lastDay ? `<div class="snap-day">${backupEscapeHtml(day)}</div>` : '';
        lastDay = day;
        return head + rowFn(entry);
    }).join('')}</div>`;
}

function snapshotListHtml(entries, rowFn) {
    const VISIBLE = 8;
    const rest = entries.slice(VISIBLE);
    return snapshotChunkHtml(entries.slice(0, VISIBLE), rowFn)
        + (rest.length
            ? `<details class="snap-more"><summary>Show ${rest.length} older</summary>${snapshotChunkHtml(rest, rowFn)}</details>`
            : '');
}

function snapshotTimeOnly(value) {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? '-' : backupTimeLabel(date);
}

function renderDataSnapshots(items) {
    const container = document.getElementById('pool-snapshots-list');
    if (!container) return;
    const snapshots = Array.isArray(items) ? items : [];
    if (!snapshots.length) {
        container.innerHTML = '<div class="metric-sub">No restore points yet. They appear after the first backup.</div>';
        return;
    }

    container.innerHTML = snapshotListHtml(snapshots, (entry) => {
        const snap = backupEscapeHtml(entry.snapshot_path || '');
        const isCopy = entry.snapshot_class === 'copy';
        return `
        <div class="snap-row">
            <div class="snap-info" title="${backupEscapeHtml(entry.source_path)}">
                <div class="snap-when">${backupEscapeHtml(backupFolderName(entry.source_path))}</div>
                <div class="snap-meta">${backupEscapeHtml(snapshotTimeOnly(entry.created_at))}${isCopy ? ' · On the backup disk' : ''}</div>
            </div>
            <div class="snap-actions">
                <button class="btn-secondary backup-browse-btn" data-snapshot-path="${snap}" data-source-path="${backupEscapeHtml(entry.source_path || '')}" data-created-at="${backupEscapeHtml(entry.created_at || '')}"${isCopy && entry.available === false ? ' disabled title="Connect the backup disk first"' : ''}>Get files back</button>
                ${isCopy ? '' : `<div class="menu-wrap">${SNAP_MENU_BTN}
                    <div class="menu-pop" role="menu">
                        <button type="button" role="menuitem" class="menu-item backup-restore-btn" data-snapshot-path="${snap}" data-source-path="${backupEscapeHtml(entry.source_path || '')}">Restore whole folder&hellip;</button>
                        <button type="button" role="menuitem" class="menu-item danger backup-delete-btn" data-snapshot-path="${snap}">Delete restore point&hellip;</button>
                    </div></div>`}
            </div>
        </div>`;
    });
}

function renderSystemSnapshots(items) {
    const container = document.getElementById('system-snapshots-list');
    if (!container) return;
    const snapshots = Array.isArray(items) ? items : [];
    if (!snapshots.length) {
        container.innerHTML = '<div class="metric-sub">No restore points yet. They appear after the first system backup.</div>';
        return;
    }

    container.innerHTML = snapshotListHtml(snapshots, (entry) => {
        const snap = backupEscapeHtml(entry.snapshot_path || '');
        return `
        <div class="snap-row">
            <div class="snap-info">
                <div class="snap-when">${backupEscapeHtml(snapshotTimeOnly(entry.created_at))}</div>
                <div class="snap-meta">Whole system</div>
            </div>
            <div class="snap-actions">
                <button class="btn-secondary backup-system-rollback-btn" data-snapshot-path="${snap}">Go back to this point</button>
                <div class="menu-wrap">${SNAP_MENU_BTN}
                    <div class="menu-pop" role="menu">
                        <button type="button" role="menuitem" class="menu-item danger backup-system-delete-btn" data-snapshot-path="${snap}">Delete restore point&hellip;</button>
                    </div>
                </div>
            </div>
        </div>`;
    });
}

// Map a backup run status into a calm pill and tint the status icon to match.
// A backup that never ran and is not scheduled reads "Not set up"; one that is long overdue says so.
function setStatusPill(pillId, icId, status, error, { notSetUp = false, stale = false, scheduled = false } = {}) {
    const pill = document.getElementById(pillId);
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
        label = scheduled ? 'First copy soon' : 'No copy yet';
    }
    if (pill) {
        pill.className = `pill ${cls}`;
        pill.textContent = label;
    }
    if (ic) {
        ic.classList.toggle('warn', cls !== 'ok');
    }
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
    const outcome = { partial: 'finished with warnings', error: 'failed' }[String(lastStatus || '').toLowerCase()] || '';
    const next = enabled && nextAt ? `Next one: ${backupFormatDate(nextAt)}.` : '';
    if (!lastAt) {
        if (enabled) return `No copy yet. ${next || 'The first one runs soon.'}`.trim();
        return 'No copy yet. Turn on automatic backups or back up now.';
    }
    const last = `Last copy ${backupFormatDate(lastAt)}${outcome ? `, ${outcome}` : ''}.`;
    return `${last} ${enabled ? next : 'Automatic backups are off.'}`.trim();
}

function updateStatusUi() {
    const poolEnabled = !!(backupSettings.pool_backup || {}).enabled;
    const systemEnabled = !!(backupSettings.system_backup || {}).enabled;

    // Data status
    document.getElementById('pool-status-sub').textContent = backupSummaryText(
        poolEnabled, backupStatus.pool_last_run_at, backupStatus.pool_next_run_at, backupStatus.pool_last_status);
    setStatusPill('pool-status-pill', 'pool-status-ic', backupStatus.pool_last_status, backupStatus.pool_last_error, {
        notSetUp: !backupStatus.pool_last_run_at && !poolEnabled,
        scheduled: poolEnabled,
        stale: backupIsStale(backupStatus.pool_last_run_at, poolEnabled, (backupSettings.pool_backup || {}).interval_minutes),
    });

    const poolError = document.getElementById('pool-last-error');
    if (backupStatus.pool_last_error) {
        poolError.textContent = `Error: ${backupStatus.pool_last_error}`;
        poolError.style.display = 'block';
    } else {
        poolError.style.display = 'none';
    }

    // System status
    document.getElementById('system-status-sub').textContent = backupSummaryText(
        systemEnabled, backupStatus.system_last_run_at, backupStatus.system_next_run_at, backupStatus.system_last_status);
    setStatusPill('system-status-pill', 'system-status-ic', backupStatus.system_last_status, backupStatus.system_last_error, {
        notSetUp: !backupStatus.system_last_run_at && !systemEnabled,
        scheduled: systemEnabled,
        stale: backupIsStale(backupStatus.system_last_run_at, systemEnabled, (backupSettings.system_backup || {}).interval_minutes),
    });

    const sysError = document.getElementById('system-last-error');
    if (backupStatus.system_last_error) {
        sysError.textContent = `Error: ${backupStatus.system_last_error}`;
        sysError.style.display = 'block';
    } else {
        sysError.style.display = 'none';
    }

    // System info: only shown when there is something to say.
    const sysSupport = document.getElementById('system-support-info');
    const systemRunBtn = document.getElementById('system-run-btn');
    const unsupported = backupSystemState.supported === false;
    if (unsupported) {
        sysSupport.textContent = `Not available: ${backupSystemState.reason || 'unknown reason'}`;
        sysSupport.style.color = 'var(--accent-danger)';
    } else {
        sysSupport.textContent = 'Yes';
        sysSupport.style.color = 'var(--accent-success)';
    }
    if (systemRunBtn) systemRunBtn.disabled = unsupported;

    const sysPending = document.getElementById('system-pending-rollback');
    if (backupStatus.system_pending_reboot) {
        sysPending.textContent = `AlvaOS goes back to ${backupStatus.system_pending_snapshot_path} the next time it restarts.`;
        sysPending.style.color = 'var(--accent-warning)';
    } else {
        sysPending.textContent = 'None';
        sysPending.style.color = 'var(--text-secondary)';
    }
    const infoGrid = sysSupport.closest('.backup-info-grid');
    if (infoGrid) infoGrid.style.display = unsupported || backupStatus.system_pending_reboot ? '' : 'none';
}

function fillSettingsUi() {
    // Pool Settings
    const pb = backupSettings.pool_backup || {};
    document.getElementById('pool-enabled').checked = !!pb.enabled;
    document.getElementById('pool-interval').value = String(pb.interval_minutes || 1440);
    document.getElementById('pool-keep-last').value = String(pb.keep_last || 30);
    document.getElementById('pool-retention').value = pb.retention === 'count' ? 'count' : 'smart';
    syncRetentionUi();
    document.getElementById('pool-interval').disabled = !pb.enabled;

    // System Settings
    const sb = backupSettings.system_backup || {};
    document.getElementById('system-enabled').checked = !!sb.enabled;
    document.getElementById('system-interval').value = String(sb.interval_minutes || 10080);
    document.getElementById('system-keep-last').value = String(sb.keep_last || 10);
    document.getElementById('system-interval').disabled = !sb.enabled;
}

function fillBuddySettingsUi() {
    setBuddyIncomingPathOptions(buddySettings.incoming_path || '');

    const incomingQuotaEl = document.getElementById('buddy-incoming-quota');
    if (incomingQuotaEl) incomingQuotaEl.value = String(buddySettings.incoming_quota_gb || 200);

    const encryptionEnabledEl = document.getElementById('buddy-encryption-enabled');
    if (encryptionEnabledEl) encryptionEnabledEl.checked = !!buddySettings.encryption_enabled;
    const encryptionPasswordEl = document.getElementById('buddy-encryption-password');
    if (encryptionPasswordEl) {
        encryptionPasswordEl.value = '';
    }
    updateBuddySecurityUi();
}

function updateBuddySecurityUi() {
    const enabledEl = document.getElementById('buddy-encryption-enabled');
    const enabled = !!enabledEl?.checked;
    const passwordEl = document.getElementById('buddy-encryption-password');
    const passwordWrap = document.getElementById('buddy-encryption-settings');
    const stateEl = document.getElementById('buddy-encryption-state');
    const helpEl = document.getElementById('buddy-encryption-help');
    const hasStoredPassword = !!buddySettings?.encryption_password_set;

    if (stateEl) {
        stateEl.textContent = enabled ? 'Enabled' : 'Disabled';
        stateEl.classList.toggle('on', enabled);
        stateEl.classList.toggle('off', !enabled);
    }

    if (passwordWrap) {
        passwordWrap.classList.toggle('disabled', !enabled);
    }

    if (passwordEl) {
        passwordEl.disabled = !enabled;
        if (!enabled) {
            passwordEl.placeholder = 'Enable encryption to set a password';
        } else {
            passwordEl.placeholder = hasStoredPassword
                ? 'Password already set (enter to change)'
                : 'Set encryption password';
        }
    }

    if (helpEl) {
        helpEl.textContent = enabled
            ? 'When enabled, the password is required for restore and rollback.'
            : 'Encryption is disabled. Restores do not require an extra password.';
    }
}

function getRollbackPassphraseIfNeeded() {
    if (!buddySettings?.encryption_enabled) {
        return { ok: true, passphrase: '' };
    }
    return { ok: false, needsPrompt: true, passphrase: '' };
}

async function requestBackupPassphrase(message, confirmLabel = 'Continue') {
    const passphrase = await window.showPrompt(message, {
        type: 'password',
        label: 'Encryption password',
        placeholder: 'Encryption password',
        confirmLabel
    });
    if (passphrase === null) return { ok: false, passphrase: '' };
    if (!String(passphrase).trim()) {
        backupNotify('Encryption password is required', 'warning');
        return { ok: false, passphrase: '' };
    }
    return { ok: true, passphrase: String(passphrase) };
}

function showRebootRequiredDialog() {
    return new Promise((resolve) => {
        let now = false;
        const dlg = openDialog({
            title: 'Restart to finish',
            body: 'The system is set back to the restore point. It is used from the next restart on.',
            actions: `
                <button type="button" id="backup-reboot-later" class="btn-secondary" data-close>Later</button>
                <button type="button" id="backup-reboot-now" class="btn-primary">Restart now</button>`,
            onClose: () => resolve(now),
        });
        dlg.$('#backup-reboot-now').onclick = () => { now = true; dlg.close(); };
    });
}

async function rebootSystemNow() {
    const response = await backupApi('/system/power', {
        method: 'POST',
        json: { action: 'reboot' }
    });
    const data = await backupReadJson(response);
    if (!response || !response.ok) {
        backupNotify(data?.error || 'AlvaOS could not restart', 'error');
        return false;
    }
    if (window.handleConnectionError) {
        window.handleConnectionError();
    } else {
        backupNotify('Restarting\u2026', 'success');
    }
    return true;
}

function buddyPeerField(className, nodeId) {
    const target = String(nodeId || '').trim();
    return Array.from(document.querySelectorAll(`.${className}`))
        .find((el) => String(el.dataset.nodeId || '').trim() === target) || null;
}

function getBuddyTransferPeerId() {
    return String(selectedBuddyRestorePeerId || '').trim();
}

function setBuddyTransferPeerOptions(peers) {
    const listEl = document.getElementById('buddy-restore-buddy-list');
    if (!listEl) return;

    const list = Array.isArray(peers) ? peers : [];
    const previous = String(selectedBuddyRestorePeerId || '').trim();
    listEl.closest('.buddy-restore-layout')?.classList.toggle('single', list.length <= 1);
    if (!list.length) {
        selectedBuddyRestorePeerId = '';
        listEl.innerHTML = '<div class="metric-sub">Nobody paired yet.</div>';
        const labelEl = document.getElementById('buddy-restore-selected-label');
        if (labelEl) labelEl.textContent = 'Restore points';
        return;
    }

    const values = new Set(list.map((peer) => String(peer.node_id || '').trim()));
    selectedBuddyRestorePeerId = values.has(previous) ? previous : String(list[0].node_id || '');

    listEl.innerHTML = list.map((peer) => {
        const nodeId = String(peer.node_id || '').trim();
        const activeClass = nodeId === selectedBuddyRestorePeerId ? ' active' : '';
        const online = peer?.runtime?.online === true ? 'Online' : 'Offline';
        return `
            <button class="buddy-restore-buddy${activeClass}" data-node-id="${backupEscapeHtml(nodeId)}">
                <div><strong>${backupEscapeHtml(peer.name || nodeId || 'Buddy')}</strong></div>
                <div class="metric-sub mono-text">${backupEscapeHtml(nodeId)}</div>
                <div class="metric-sub">${backupEscapeHtml(online)}</div>
            </button>
        `;
    }).join('');

    const selectedPeer = list.find((peer) => String(peer.node_id || '').trim() === selectedBuddyRestorePeerId);
    const labelEl = document.getElementById('buddy-restore-selected-label');
    if (labelEl) {
        const peerName = selectedPeer?.name || selectedBuddyRestorePeerId || 'Buddy';
        labelEl.textContent = `Restore points on ${peerName}`;
    }
}

function renderBuddyRemoteSnapshotsList() {
    const container = document.getElementById('buddy-remote-snapshots-list');
    if (!container) return;
    if (!Array.isArray(buddyRemoteSnapshots) || !buddyRemoteSnapshots.length) {
        container.innerHTML = '<div class="metric-sub">This buddy has no restore points from you yet.</div>';
        return;
    }
    const vault = buddyRemoteVault || {};
    const usage = vault.size_bytes
        ? `<div class="metric-sub buddy-vault-usage">Stored encrypted on this buddy: ${backupEscapeHtml(backupFormatBytes(vault.size_bytes - (vault.free_bytes || 0)))} used of ${backupEscapeHtml(backupFormatBytes(vault.size_bytes))}${vault.listed_at ? ` · as of ${backupEscapeHtml(backupFormatDate(vault.listed_at))}` : ''}</div>`
        : '';
    container.innerHTML = usage + buddyRemoteSnapshots.map((item) => {
        const isVault = item.kind === 'vault';
        const needsPassword = isVault ? Boolean(item.needs_passphrase) : Boolean(item.encrypted);
        const isFullSystem = String(item.source_path || '').trim() === '/';
        const title = isFullSystem
            ? `Whole system <span class="snap-badge">Needs a restart</span>`
            : `<span title="${backupEscapeHtml(item.source_path || '')}">${backupEscapeHtml(backupFolderName(item.source_path))}</span>`;
        const stream = backupEscapeHtml(item.id || '');
        return `
        <div class="buddy-remote-item">
            <div class="buddy-remote-meta">
                <div><strong>${title}</strong></div>
                <div class="metric-sub">${backupEscapeHtml(backupFormatDate(item.created_at))}${isVault ? '' : ` · ${backupEscapeHtml(backupFormatBytes(item.size_bytes))}`}</div>
            </div>
            <div class="buddy-remote-actions">
                <button
                    class="btn-secondary buddy-restore-remote-btn"
                    data-stream-id="${stream}"
                    data-source-path="${backupEscapeHtml(item.source_path || '')}"
                    data-encrypted="${needsPassword ? '1' : '0'}"
                >${isFullSystem ? 'Restore system' : 'Restore folder'}</button>
                <div class="menu-wrap">${SNAP_MENU_BTN}
                    <div class="menu-pop" role="menu">
                        <button type="button" role="menuitem" class="menu-item danger buddy-delete-remote-btn" data-stream-id="${stream}" data-encrypted="${isVault && needsPassword ? '1' : '0'}">Delete on buddy&hellip;</button>
                    </div>
                </div>
            </div>
        </div>`;
    }).join('');
}

function renderBuddyStatus() {
    const identity = buddyState.identity || {};
    const peers = Array.isArray(buddyState.peers) ? buddyState.peers : [];
    const tunnel = buddyState.tunnel || {};

    const supportedEl = document.getElementById('buddy-support-info');
    const tunnelEl = document.getElementById('buddy-tunnel-state');
    const nodeEl = document.getElementById('buddy-node-id');
    const keyEl = document.getElementById('buddy-public-key');
    const peersEl = document.getElementById('buddy-peers-list');

    if (supportedEl) {
        supportedEl.textContent = buddyState.supported ? 'Yes' : 'Limited (pairing and settings only)';
        supportedEl.style.color = buddyState.supported ? 'var(--accent-success)' : 'var(--accent-warning)';
    }
    if (tunnelEl) {
        const tunnelState = String(tunnel.state || 'unknown').toLowerCase();
        tunnelEl.textContent = tunnelState.toUpperCase();
        if (tunnelState === 'up') tunnelEl.style.color = 'var(--accent-success)';
        else if (tunnelState === 'down') tunnelEl.style.color = 'var(--accent-danger)';
        else tunnelEl.style.color = 'var(--text-secondary)';
    }
    if (nodeEl) nodeEl.textContent = identity.node_id || '-';
    if (keyEl) keyEl.textContent = identity.public_key || '-';

    // Calm status pill for the Buddy tab header.
    const buddyPill = document.getElementById('buddy-status-pill');
    const buddyIc = document.getElementById('buddy-status-ic');
    const tunnelUp = String(tunnel.state || '').toLowerCase() === 'up';
    let buddyCls = 'ok';
    let buddyLabel = 'Connected';
    if (!buddyState.supported) {
        buddyCls = 'warn';
        buddyLabel = 'Limited';
    } else if (!peers.length) {
        buddyCls = 'warn';
        buddyLabel = 'Not set up';
    } else if (tunnelUp) {
        buddyCls = 'ok';
        buddyLabel = 'Connected';
    } else {
        buddyCls = 'warn';
        buddyLabel = 'Not connected';
    }
    if (buddyPill) {
        buddyPill.className = `pill ${buddyCls}`;
        buddyPill.textContent = buddyLabel;
    }
    if (buddyIc) buddyIc.classList.toggle('warn', buddyCls !== 'ok');

    if (tunnelEl && (identity.key_error || tunnel.message)) {
        tunnelEl.title = identity.key_error || tunnel.message;
    }

    // One plain sentence about where things stand.
    const statusSub = document.getElementById('buddy-status-sub');
    if (statusSub) {
        const sending = peers.filter((peer) => peer.policy?.enabled === true);
        if (!buddyState.supported) {
            statusSub.textContent = 'AlvaOS Link is off, so buddies cannot connect. Turn it on under Settings \u203a Remote access.';
        } else if (!peers.length) {
            statusSub.textContent = 'Keep an encrypted copy of your files at a friend\'s or family member\'s AlvaOS. Only you can read it.';
        } else if (!tunnelUp) {
            statusSub.textContent = tunnel.message ? `${tunnel.message}. Try Test connection, or reconnect under Technical details.` : 'The connection to your buddies is down. Try Test connection, or reconnect under Technical details.';
        } else if (sending.length) {
            statusSub.textContent = `Sending to ${sending.map((peer) => peer.name || 'a buddy').join(', ')} automatically.`;
        } else {
            statusSub.textContent = 'Paired, but nothing is sent automatically yet. Open Settings on a buddy to turn it on.';
        }
    }

    if (!peersEl) return;
    const restoreCard = document.getElementById('buddy-restore-card');
    if (restoreCard) restoreCard.style.display = peers.length ? '' : 'none';
    const kitCard = document.getElementById('buddy-kit-card');
    if (kitCard) kitCard.hidden = !peers.length;
    const pairBtn = document.getElementById('buddy-pair-btn');
    if (pairBtn) pairBtn.hidden = !peers.length;
    setBuddyTransferPeerOptions(peers);
    if (!peers.length) {
        peersEl.innerHTML = `
            <div class="buddy-empty">
                <span class="buddy-empty-ic" aria-hidden="true">${window.alvaIcon ? window.alvaIcon('users') : ''}</span>
                <p class="metric-sub">Pair with someone you trust. Their AlvaOS keeps an encrypted copy of your files, far from a fire or a break-in.</p>
                <button type="button" class="btn-primary buddy-add-btn">Pair a buddy</button>
                <button type="button" class="btn-quiet buddy-kit-link">Setting up a replacement NAS? Use a recovery kit</button>
            </div>`;
        buddyRemoteSnapshots = [];
        renderBuddyRemoteSnapshotsList();
        return;
    }

    // Keep "More" panels open across a refresh.
    const openPeers = new Set(Array.from(peersEl.querySelectorAll('details.buddy-more[open]'))
        .map((el) => el.dataset.nodeId));

    peersEl.innerHTML = peers.map((peer) => {
        const runtime = peer?.runtime || {};
        const online = runtime.online === true;
        const connected = runtime.connected === true;
        const reachable = online && connected;
        const lastSeenText = runtime.last_seen ? backupFormatDate(runtime.last_seen * 1000) : '';
        const intervalText = { 60: 'every hour', 360: 'every 6 hours', 720: 'every 12 hours', 1440: 'every day', 10080: 'every week' }[Number(peer.policy?.interval_minutes || 1440)] || 'on a schedule';
        const sendingText = peer.policy?.enabled === true
            ? `Sends ${intervalText} at ${peer.policy?.send_time || '02:00'}`
            : 'Automatic sending is off';
        const nodeAttr = backupEscapeHtml(peer.node_id || '');
        const peerName = peer.name || 'this buddy';
        const policyOutgoing = Array.isArray(peer.policy?.outgoing_sources)
            ? peer.policy.outgoing_sources
            : [];

        return `
        <div class="buddy-peer-card">
            <div class="buddy-peer-main">
                <div class="buddy-peer-top">
                    <div>
                        <div class="buddy-peer-header">
                            <strong>${backupEscapeHtml(peer.name || peer.node_id || 'Buddy')}</strong>
                            <span class="buddy-state-pill${reachable ? ' ok' : ''}">${reachable ? 'Online' : 'Offline'}</span>
                        </div>
                        <div class="metric-sub">${backupEscapeHtml(sendingText)}${lastSeenText ? ` &bull; last seen ${backupEscapeHtml(lastSeenText)}` : ''}</div>
                    </div>
                    <div class="buddy-peer-actions">
                        <button class="btn-primary buddy-backup-now-peer-btn" data-node-id="${nodeAttr}">Send backup now</button>
                        <button class="btn-secondary buddy-test-peer-btn" data-node-id="${nodeAttr}">Test connection</button>
                    </div>
                </div>
                ${peer.last_error ? `<div class="metric-sub" style="color: var(--accent-danger);">Error: ${backupEscapeHtml(peer.last_error)}</div>` : ''}
                <details class="buddy-more" data-node-id="${nodeAttr}"${openPeers.has(peer.node_id || '') ? ' open' : ''}>
                <summary>Settings</summary>
                <div class="buddy-more-body">
                    <section class="buddy-section">
                        <h4>Sending to ${backupEscapeHtml(peerName)}</h4>
                        <div class="buddy-fields">
                            <div class="setting-group">
                                <label class="setting-label">Send automatically</label>
                                <label class="toggle">
                                    <input type="checkbox" class="buddy-peer-enabled" data-node-id="${nodeAttr}" ${peer.policy?.enabled === true ? 'checked' : ''}>
                                    <span class="toggle-slider"></span>
                                </label>
                            </div>
                            <div class="setting-group">
                                <label class="setting-label">How often</label>
                                <select class="select-input buddy-peer-interval" data-node-id="${nodeAttr}">
                                    <option value="60" ${String(peer.policy?.interval_minutes || 1440) === '60' ? 'selected' : ''}>Every hour</option>
                                    <option value="360" ${String(peer.policy?.interval_minutes || 1440) === '360' ? 'selected' : ''}>Every 6 hours</option>
                                    <option value="720" ${String(peer.policy?.interval_minutes || 1440) === '720' ? 'selected' : ''}>Every 12 hours</option>
                                    <option value="1440" ${String(peer.policy?.interval_minutes || 1440) === '1440' ? 'selected' : ''}>Every day</option>
                                    <option value="10080" ${String(peer.policy?.interval_minutes || 1440) === '10080' ? 'selected' : ''}>Every week</option>
                                </select>
                            </div>
                            <div class="setting-group">
                                <label class="setting-label">Send at</label>
                                <input type="time" class="select-input buddy-peer-send-time" data-node-id="${nodeAttr}" value="${backupEscapeHtml(peer.policy?.send_time || '02:00')}">
                            </div>
                        </div>
                        <div class="setting-group">
                            <label class="setting-label">Folders to send</label>
                            ${renderBuddyPeerSourcePicker(peer.node_id || '', policyOutgoing)}
                        </div>
                        <div class="setting-group">
                            <label class="setting-label">How long ${backupEscapeHtml(peerName)} keeps restore points</label>
                            <div class="buddy-retention-row">
                                ${[['keep_daily', 'daily', 14], ['keep_weekly', 'weekly', 8], ['keep_monthly', 'monthly', 12]].map(([key, label, fallback]) => `
                                <label class="metric-sub buddy-retention-field">
                                    <input type="number" min="0" max="366" class="select-input buddy-peer-${key}" data-node-id="${nodeAttr}" value="${backupEscapeHtml(String(peer.policy?.[key] ?? fallback))}">
                                    ${label}
                                </label>`).join('')}
                            </div>
                            <div class="metric-sub">The newest is always kept. Older ones are thinned out, and the oldest go first when space runs low.</div>
                        </div>
                        <div class="setting-group">
                            <label class="setting-label">Whole system</label>
                            <div class="metric-sub buddy-hint">Also copy AlvaOS itself, not just your folders. Getting it back needs a restart.</div>
                            <button class="btn-secondary buddy-send-system-peer-btn" data-node-id="${nodeAttr}">Send whole system now</button>
                        </div>
                    </section>
                    <section class="buddy-section">
                        <h4>${backupEscapeHtml(peerName)}'s copies on this NAS</h4>
                        <div class="setting-group">
                            <label class="setting-label">Space they may use here (GB)</label>
                            <input type="number" min="1" max="20000" class="select-input buddy-peer-quota" data-node-id="${nodeAttr}" value="${backupEscapeHtml(String(peer.policy?.max_storage_gb || buddySettings?.incoming_quota_gb || 200))}">
                        </div>
                    </section>
                    <section class="buddy-section">
                        <h4>Connection</h4>
                        <dl class="buddy-facts">
                            <dt>Buddy ID</dt><dd class="mono-text">${backupEscapeHtml(peer.node_id || '-')}</dd>
                            <dt>Link address</dt><dd class="mono-text">${backupEscapeHtml(peer.public_key ? `${peer.public_key.slice(0, 8)}\u2026${peer.public_key.slice(-4)}` : '-')}</dd>
                            <dt>Status</dt><dd>${backupEscapeHtml(peer.status || 'unknown')}</dd>
                        </dl>
                    </section>
                    <div class="buddy-more-footer">
                        <button class="btn-primary buddy-save-peer-policy-btn" data-node-id="${nodeAttr}">Save settings</button>
                        <button class="buddy-remove-peer-btn buddy-remove-link" data-node-id="${nodeAttr}">Remove this buddy</button>
                    </div>
                </div>
                </details>
            </div>
        </div>
    `;
    }).join('');
}

// ----------------------------------------------------------------------------
// ACTIONS
// ----------------------------------------------------------------------------

// Smart keeps a thinning history; "Only the newest ones" shows the count.
function syncRetentionUi() {
    const smart = document.getElementById('pool-retention')?.value !== 'count';
    const help = document.getElementById('pool-retention-help');
    const row = document.getElementById('pool-keep-last-row');
    if (row) row.hidden = smart;
    if (help) {
        help.textContent = smart
            ? 'Every one from the last day, then one per day for a month, one per week for 3 months and one per month for a year.'
            : 'Older restore points are deleted once there are more than this many for a folder.';
    }
}

async function savePoolSettings() {
    const payload = {
        pool_backup: {
            enabled: document.getElementById('pool-enabled').checked,
            interval_minutes: Number(document.getElementById('pool-interval').value || 1440),
            keep_last: Number(document.getElementById('pool-keep-last').value || 30),
            retention: document.getElementById('pool-retention').value === 'count' ? 'count' : 'smart',
            target_path: document.getElementById('pool-target-path').value || '',
            sources: selectedSources()
        }
    };

    const response = await backupApi('/backup/settings', { method: 'POST', json: payload });
    const data = await backupReadJson(response);
    if (!response || !response.ok || !data) {
        backupNotify(data?.error || 'Settings were not saved', 'error');
        return;
    }
    backupSettings = data.settings || backupSettings;
    backupStatus = data.status || backupStatus;
    fillSettingsUi();
    updateStatusUi();
    backupNotify('Settings saved', 'success');
}

async function saveSystemSettings() {
    const payload = {
        system_backup: {
            enabled: document.getElementById('system-enabled').checked,
            interval_minutes: Number(document.getElementById('system-interval').value || 10080),
            keep_last: Number(document.getElementById('system-keep-last').value || 10),
            target_path: document.getElementById('system-target-path').value || ''
        }
    };
    // Note: sources for system are implicit (root)

    const response = await backupApi('/backup/settings', { method: 'POST', json: payload });
    const data = await backupReadJson(response);
    if (!response || !response.ok || !data) {
        backupNotify(data?.error || 'Settings were not saved', 'error');
        return;
    }
    backupSettings = data.settings || backupSettings;
    backupStatus = data.status || backupStatus;
    fillSettingsUi();
    updateStatusUi();
    backupNotify('Settings saved', 'success');
}

async function runPoolBackupNow() {
    const sources = selectedSources();
    if (!sources.length) {
        backupNotify('Choose which folders to back up first (More options).', 'warning');
        return;
    }

    const manualTarget = document.getElementById('pool-run-target-path')?.value
        || document.getElementById('pool-target-path')?.value
        || undefined;

    backupNotify('Backing up your files\u2026', 'info');
    const response = await backupApi('/backup/run', {
        method: 'POST',
        json: {
            backup_type: 'pool',
            sources: sources,
            target_path: manualTarget
        }
    });

    const data = await backupReadJson(response);
    if (!response || !response.ok || !data) {
        const detailFail = Array.isArray(data?.result?.failed) && data.result.failed.length
            ? (data.result.failed[0]?.error || '')
            : '';
        backupNotify(detailFail || data?.error || 'The backup did not work', 'error');
        return;
    }

    const createdCount = Array.isArray(data.created) ? data.created.length : 0;
    const failedCount = Array.isArray(data.failed) ? data.failed.length : 0;
    const firstFailure = Array.isArray(data.failed) && data.failed.length ? (data.failed[0]?.error || '') : '';
    if (failedCount > 0) {
        backupNotify(
            firstFailure || `Backup finished, but ${failedCount} failed`,
            'warning'
        );
    } else {
        backupNotify(`Backup done: ${createdCount} new restore point${createdCount === 1 ? '' : 's'}`, 'success');
    }

    await Promise.all([loadBackupStatus(), loadDataSnapshots()]);
}

async function runSystemBackupNow() {
    if (backupSystemState.supported === false) {
        backupNotify(`System backup is not available here (${backupSystemState.reason || 'unknown reason'})`, 'error');
        return;
    }

    const manualTarget = document.getElementById('system-run-target-path')?.value
        || document.getElementById('system-target-path')?.value
        || undefined;

    backupNotify('Backing up AlvaOS\u2026', 'info');
    const response = await backupApi('/backup/run', {
        method: 'POST',
        json: {
            backup_type: 'system',
            target_path: manualTarget
        }
    });

    const data = await backupReadJson(response);
    if (!response || !response.ok || !data) {
        const detailFail = Array.isArray(data?.result?.failed) && data.result.failed.length
            ? (data.result.failed[0]?.error || '')
            : '';
        backupNotify(detailFail || data?.error || 'The backup did not work', 'error');
        return;
    }

    const createdCount = Array.isArray(data.created) ? data.created.length : 0;
    const failedCount = Array.isArray(data.failed) ? data.failed.length : 0;
    const firstFailure = Array.isArray(data.failed) && data.failed.length ? (data.failed[0]?.error || '') : '';
    if (failedCount > 0) {
        backupNotify(
            firstFailure || `Backup finished, but ${failedCount} failed`,
            'warning'
        );
    } else {
        backupNotify(`Backup done: ${createdCount} new restore point${createdCount === 1 ? '' : 's'}`, 'success');
    }
    await Promise.all([loadBackupStatus(), loadSystemSnapshots()]);
}

async function restoreDataSnapshot(snapshotPath, sourcePath) {
    if (!snapshotPath) return;
    const ok = await window.showConfirm('Restore the whole folder?\nThe folder goes back to how it was at this restore point. What is there now is kept aside, not deleted. To get single files back, use "Get files back" instead.', { confirmLabel: 'Restore folder' });
    if (!ok) return;
    let pass = getRollbackPassphraseIfNeeded();
    if (pass.needsPrompt) {
        pass = await requestBackupPassphrase('Encryption password\nEnter the password to restore from this restore point.', 'Restore folder');
    }
    if (!pass.ok) return;

    backupNotify('Restoring the folder\u2026', 'info');
    const response = await backupApi('/backup/restore', {
        method: 'POST',
        json: {
            snapshot_path: snapshotPath,
            source_path: sourcePath || undefined,
            encryption_passphrase: pass.passphrase || undefined
        }
    });
    const data = await backupReadJson(response);
    if (!response || !response.ok || !data) {
        backupNotify(data?.error || 'The restore did not work', 'error');
        return;
    }
    const restoreResult = (data && typeof data.result === 'object' && data.result) ? data.result : null;
    const pendingRemount = Boolean(restoreResult?.pending_remount);
    const restoreMessage = String(
        data?.message
        || restoreResult?.message
        || (pendingRemount ? 'Restore prepared. Restart to finish.' : 'The folder is back as it was')
    );
    backupNotify(restoreMessage, pendingRemount ? 'warning' : 'success');
    if (pendingRemount) {
        const rebootNow = await showRebootRequiredDialog();
        if (rebootNow) await rebootSystemNow();
    }
    await loadDataSnapshots();
}

async function deleteDataSnapshot(snapshotPath) {
    const snap = String(snapshotPath || '').trim();
    if (!snap) return;
    const ok = await window.showConfirm('Delete this restore point?\nThis cannot be undone. Other restore points are not affected.', { confirmLabel: 'Delete restore point', danger: true });
    if (!ok) return;

    const response = await backupApi('/backup/snapshots', {
        method: 'DELETE',
        json: { snapshot_path: snap }
    });
    const data = await backupReadJson(response);
    if (!response || !response.ok || !data) {
        backupNotify(data?.error || 'The restore point was not deleted', 'error');
        return;
    }
    backupNotify('Restore point deleted', 'success');
    await Promise.all([loadDataSnapshots(), loadBackupStatus()]);
}

async function deleteSystemSnapshot(snapshotPath) {
    const snap = String(snapshotPath || '').trim();
    if (!snap) return;
    const ok = await window.showConfirm('Delete this restore point?\nThis cannot be undone. Other restore points are not affected.', { confirmLabel: 'Delete restore point', danger: true });
    if (!ok) return;

    const response = await backupApi('/backup/snapshots', {
        method: 'DELETE',
        json: { snapshot_path: snap }
    });
    const data = await backupReadJson(response);
    if (!response || !response.ok || !data) {
        backupNotify(data?.error || 'The restore point was not deleted', 'error');
        return;
    }
    backupNotify('Restore point deleted', 'success');
    await Promise.all([loadSystemSnapshots(), loadBackupStatus()]);
}

async function prepareSystemRollback(snapshotPath) {
    if (!snapshotPath) return;
    const ok = await window.showConfirm('Go back to this point?\nAlvaOS goes back to this restore point the next time it restarts. Your files are not touched.', { confirmLabel: 'Go back at next restart' });
    if (!ok) return;
    let pass = getRollbackPassphraseIfNeeded();
    if (pass.needsPrompt) {
        pass = await requestBackupPassphrase('Encryption password\nEnter the password to go back to this restore point.', 'Go back at next restart');
    }
    if (!pass.ok) return;

    const response = await backupApi('/backup/system/rollback', {
        method: 'POST',
        json: {
            snapshot_path: snapshotPath,
            encryption_passphrase: pass.passphrase || undefined
        }
    });
    const data = await backupReadJson(response);
    if (!response || !response.ok || !data) {
        backupNotify(data?.error || 'Going back could not be prepared', 'error');
        return;
    }
    backupNotify('Ready. AlvaOS goes back the next time it restarts.', 'success');
    await loadBackupStatus();
}

// ----------------------------------------------------------------------------
// LOADERS
// ----------------------------------------------------------------------------

async function loadBackupSettings() {
    const response = await backupApi('/backup/settings');
    const data = await backupReadJson(response);
    if (!response || !response.ok || !data) {
        backupNotify('Could not load the backup settings', 'error');
        return;
    }
    backupSettings = data.settings || {};
    backupStatus = data.status || {};
    fillSettingsUi();
    updateStatusUi();

    // We assume targets are loaded separately, but we can try to set values now if targets exist
    // Actually we await loadBackupTargets in init
}

async function loadBackupStatus() {
    const response = await backupApi('/backup/status');
    const data = await backupReadJson(response);
    if (!response || !response.ok || !data) return;
    backupStatus = data.status || backupStatus || {};
    backupSystemState = data.system || backupSystemState || {};
    updateStatusUi();
}

async function loadBuddyStatus() {
    const response = await backupApi('/backup/pairing/status');
    const data = await backupReadJson(response);
    if (!response || !response.ok || !data) {
        backupNotify(data?.error || 'Could not load the buddy status', 'error');
        return;
    }
    buddyState = data;
    buddySettings = data.settings || buddySettings || {};
    fillBuddySettingsUi();
    renderBuddyStatus();
    await loadBuddyRemoteSnapshots();
}

async function loadBuddySettings() {
    const response = await backupApi('/backup/buddy/settings');
    const data = await backupReadJson(response);
    if (!response || !response.ok || !data) {
        backupNotify(data?.error || 'Could not load the buddy settings', 'error');
        return;
    }
    buddySettings = data.settings || {};
    fillBuddySettingsUi();
}

// Pairing with a buddy, in steps: first the choice (I send a code, or I got one), then the page for it.
async function requestBuddyToken(expiresMinutes) {
    const response = await backupApi('/backup/pairing/generate', { method: 'POST', json: { expires_minutes: expiresMinutes } });
    const data = await backupReadJson(response);
    if (!response || !response.ok || !data) throw new Error(data?.error || 'The code could not be made.');
    return data.token || '';
}

async function pairWithBuddyToken(token) {
    const response = await backupApi('/backup/pairing/validate', { method: 'POST', json: { token } });
    const data = await backupReadJson(response);
    if (!response || !response.ok || !data) throw new Error(data?.error || 'Pairing did not work.');
    return data;
}

function openBuddyPairing() {
    const esc = backupEscapeHtml;
    const known = new Set((Array.isArray(buddyState?.peers) ? buddyState.peers : []).map((p) => String(p.node_id || '')));
    let poll = 0;
    const arrived = () => (Array.isArray(buddyState?.peers) ? buddyState.peers : []).find((p) => !known.has(String(p.node_id || '')));
    openFlow({
        title: 'Pair a buddy',
        onClose: () => { clearInterval(poll); loadBuddyStatus(); },
        start: 'choose',
        screens: {
            choose: () => ({
                body: `
                    <p class="flow-lead">A buddy is a friend's or family member's AlvaOS. Each keeps an encrypted copy of the other's data, far away from a fire or a break-in. You pair once, with a code.</p>
                    <div class="flow-choices">
                        <button type="button" class="flow-choice" data-go="make"><span class="fc-ic"><i data-lucide="send" aria-hidden="true"></i></span><span><strong>I send a code</strong><small>Make a code here and send it to your buddy.</small></span></button>
                        <button type="button" class="flow-choice" data-go="paste"><span class="fc-ic"><i data-lucide="clipboard-paste" aria-hidden="true"></i></span><span><strong>I got a code</strong><small>Paste the code your buddy sent you.</small></span></button>
                    </div>
                    <p class="flow-note">AlvaOS Link must be on at both NAS (Settings › Remote access). Nothing to set in either router.</p>`,
            }),
            make: ({ go, dlg }) => ({
                title: 'Make a code',
                body: `
                    <p class="flow-lead">The code works for one buddy, once. Send it by message or email; it is no secret from the NAS, but only your buddy should have it.</p>
                    <label class="setting-label" for="flow-valid">The code is valid</label>
                    <select id="flow-valid" class="select-input">
                        <option value="60">1 hour</option><option value="1440" selected>1 day</option>
                        <option value="10080">1 week</option><option value="0">Until it is used</option>
                    </select>`,
                actions: '<button type="button" class="btn-primary" id="flow-make">Make the code</button>',
                mount: () => {
                    dlg.$('#flow-make').addEventListener('click', async (event) => {
                        event.target.disabled = true;
                        try { go('show', { token: await requestBuddyToken(Number(dlg.$('#flow-valid').value)) }); } catch (err) {
                            backupNotify(err.message, 'error');
                            event.target.disabled = false;
                        }
                    });
                },
            }),
            show: ({ go, data, dlg }) => ({
                title: 'Send this code',
                body: `
                    <p class="flow-lead">Send this code to your buddy. They open <strong>Backup › At a friend\'s › Pair a buddy</strong> and choose <strong>I got a code</strong>.</p>
                    <textarea id="flow-token" class="buddy-token-area" rows="4" readonly data-copy aria-label="Pairing code">${esc(data.token)}</textarea>
                    <p class="flow-wait"><span class="flow-spin" aria-hidden="true"></span><span>Waiting for your buddy… this page notices when they have pasted it.</span></p>`,
                actions: '<button type="button" class="btn-secondary" data-close>Close</button>',
                mount: () => {
                    clearInterval(poll);
                    poll = setInterval(async () => {
                        if (dlg.closed) { clearInterval(poll); return; }
                        try { await loadBuddyStatus(); } catch (e) { return; }
                        const peer = arrived();
                        if (peer) { clearInterval(poll); go('done', { name: peer.name || 'Your buddy' }); }
                    }, 3000);
                },
            }),
            paste: ({ go, dlg }) => ({
                title: 'Paste the code',
                body: `
                    <p class="flow-lead">Paste the code your buddy sent you.</p>
                    <textarea id="flow-paste" class="buddy-token-area" rows="4" data-paste placeholder="The code from your buddy" aria-label="Code from your buddy"></textarea>`,
                actions: '<button type="button" class="btn-primary" id="flow-pair">Pair</button>',
                mount: () => {
                    dlg.$('#flow-pair').addEventListener('click', async (event) => {
                        const token = dlg.$('#flow-paste').value.trim();
                        if (!token) { backupNotify('Paste the code first.', 'warning'); return; }
                        event.target.disabled = true;
                        try {
                            const result = await pairWithBuddyToken(token);
                            await loadBuddyStatus();
                            go('done', { name: arrivedName(result), partial: result?.reciprocal?.success === false ? result.reciprocal.error || 'unknown error' : '' });
                        } catch (err) {
                            backupNotify(err.message, 'error');
                            event.target.disabled = false;
                        }
                    });
                },
            }),
            done: ({ data }) => ({
                title: 'Paired',
                body: `
                    <div class="flow-done"><span class="flow-check" aria-hidden="true"><i data-lucide="check" aria-hidden="true"></i></span>
                        <h3>${esc(data.name)} is your buddy now</h3>
                        <p>${data.partial ? `It worked on this NAS; the other side said: ${esc(data.partial)}. Ask your buddy to check their Backup page.` : 'Choose what to send to them next, on the buddy\'s card.'}</p></div>`,
                actions: '<button type="button" class="btn-primary" data-close>Done</button>',
            }),
        },
    });
    function arrivedName(result) {
        return (arrived() || {}).name || result?.peer?.name || 'Your buddy';
    }
}

async function saveBuddySettings() {
    const encryptionEnabled = !!document.getElementById('buddy-encryption-enabled')?.checked;
    const encryptionPassword = document.getElementById('buddy-encryption-password')?.value || '';
    const incomingPath = document.getElementById('buddy-incoming-path')?.value?.trim() || '';
    if (!incomingPath) {
        backupNotify('Choose a folder for your buddies\' copies first', 'warning');
        return;
    }
    const payload = {
        enabled: true,
        incoming_path: incomingPath,
        incoming_quota_gb: Number(document.getElementById('buddy-incoming-quota')?.value || 200),
        recursive_retention: true,
        encryption_enabled: encryptionEnabled
    };
    if (encryptionPassword.trim()) {
        payload.encryption_password = encryptionPassword.trim();
    }

    const response = await backupApi('/backup/buddy/settings', {
        method: 'POST',
        json: payload
    });
    const data = await backupReadJson(response);
    if (!response || !response.ok || !data) {
        backupNotify(data?.error || 'Settings were not saved', 'error');
        return;
    }
    buddySettings = data.settings || buddySettings;
    fillBuddySettingsUi();
    backupNotify('Settings saved', 'success');
}

async function saveBuddyPeerPolicy(nodeId) {
    const target = String(nodeId || '').trim();
    if (!target) return;
    const enabledEl = buddyPeerField('buddy-peer-enabled', target);
    const intervalEl = buddyPeerField('buddy-peer-interval', target);
    const sendTimeEl = buddyPeerField('buddy-peer-send-time', target);
    const quotaEl = buddyPeerField('buddy-peer-quota', target);

    const payload = {
        enabled: !!enabledEl?.checked,
        interval_minutes: Number(intervalEl?.value || 1440),
        send_time: String(sendTimeEl?.value || '02:00'),
        max_storage_gb: Number(quotaEl?.value || buddySettings?.incoming_quota_gb || 200),
        outgoing_sources: selectedBuddyPeerSources(target)
    };
    for (const key of ['keep_daily', 'keep_weekly', 'keep_monthly']) {
        const el = buddyPeerField(`buddy-peer-${key}`, target);
        if (el && el.value !== '') payload[key] = Number(el.value);
    }

    const response = await backupApi(`/backup/buddy/peers/${encodeURIComponent(target)}/policy`, {
        method: 'POST',
        json: payload
    });
    const data = await backupReadJson(response);
    if (!response || !response.ok || !data) {
        backupNotify(data?.error || 'Settings were not saved', 'error');
        return;
    }
    backupNotify('Settings saved', 'success');
    await loadBuddyStatus();
}

async function restartBuddyTunnel() {
    const response = await backupApi('/backup/pairing/restart', {
        method: 'POST',
        json: {}
    });
    const data = await backupReadJson(response);
    if (!response || !response.ok || !data) {
        backupNotify(data?.error || 'Could not reconnect the buddies', 'error');
        return;
    }
    backupNotify('Buddies reconnected', 'success');
    await loadBuddyStatus();
}

// ----------------------------------------------------------------------------
// RECOVERY KIT
// ----------------------------------------------------------------------------

function renderRecoveryKitStatus(status) {
    const pill = document.getElementById('buddy-kit-pill');
    const text = document.getElementById('buddy-kit-status');
    if (!pill || !text) return;
    if (!status?.exported_at) {
        pill.textContent = 'Not saved';
        pill.className = 'pill warn';
        text.textContent = 'Not saved yet.';
    } else if (status.up_to_date) {
        pill.textContent = 'Up to date';
        pill.className = 'pill ok';
        text.textContent = `Last saved ${backupFormatDate(status.exported_at)}.`;
    } else {
        pill.textContent = 'Outdated';
        pill.className = 'pill warn';
        text.textContent = `Last saved ${backupFormatDate(status.exported_at)}. Your buddies changed since then, so download a new kit.`;
    }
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

async function exportRecoveryKit() {
    const first = await window.showPrompt(
        'Choose a kit password\nThe kit is locked with this password. You need it again to use the kit, and nobody can recover it for you.',
        { type: 'password', label: 'Password (at least 8 characters)', placeholder: 'Kit password', confirmLabel: 'Continue' }
    );
    if (first === null) return;
    if (String(first).length < 8) {
        backupNotify('The password needs at least 8 characters', 'warning');
        return;
    }
    const second = await window.showPrompt('Repeat the password', {
        type: 'password', label: 'Password', placeholder: 'Kit password', confirmLabel: 'Download kit'
    });
    if (second === null) return;
    if (second !== first) {
        backupNotify('The passwords do not match', 'warning');
        return;
    }

    const response = await backupApi('/backup/buddy/recovery-kit', { method: 'POST', json: { passphrase: first } });
    const data = await backupReadJson(response);
    if (!response || !response.ok || !data?.kit) {
        backupNotify(data?.error || 'Could not create the recovery kit', 'error');
        return;
    }
    downloadTextFile(data.filename || 'alvaos-buddy-recovery-kit.txt', data.kit);
    backupNotify('Recovery kit downloaded. Keep it somewhere other than this NAS.', 'success');
    await loadRecoveryKitStatus();
}

// Taking over the identity of a lost NAS from its recovery kit, in steps: the file or the text, then the password.
async function restoreFromKit(kit, passphrase) {
    let response = await backupApi('/backup/buddy/recovery-kit/import', { method: 'POST', json: { kit, passphrase } });
    let data = await backupReadJson(response);
    if (response && response.status === 409 && data?.needs_confirmation) {
        const ok = await window.showConfirm(
            'Replace this NAS\'s identity?\nThis NAS is already paired with buddies. The kit replaces its identity and buddy list with the ones from the kit.',
            { confirmLabel: 'Replace identity', danger: true }
        );
        if (!ok) return null;
        response = await backupApi('/backup/buddy/recovery-kit/import', {
            method: 'POST', json: { kit, passphrase, replace: true }
        });
        data = await backupReadJson(response);
    }
    if (!response || !response.ok || !data) throw new Error(data?.error || 'Could not restore from the recovery kit.');
    await loadBuddyStatus();
    await loadRecoveryKitStatus();
    return data;
}

function importRecoveryKit() {
    const kitScreen = (how) => ({ go, dlg }) => ({
        title: 'Your recovery kit',
        body: `
            <p class="flow-lead">${how === 'file' ? 'Choose the kit file you saved from your old NAS.' : 'Paste the text of the kit.'}</p>
            ${how === 'file'
        ? '<input id="flow-kit-file" type="file" accept=".txt,text/plain" class="select-input" aria-label="Recovery kit file">'
        : '<textarea id="flow-kit-text" rows="4" data-paste placeholder="ALVAKIT1..." aria-label="Recovery kit text"></textarea>'}
            <label class="setting-label" for="flow-kit-pass" style="margin-top:14px">The kit's password</label>
            <input id="flow-kit-pass" type="password" class="select-input" autocomplete="off" placeholder="The password you chose when you saved it">`,
        actions: '<button type="button" class="btn-primary" id="flow-kit-go">Restore</button>',
        mount: () => {
            dlg.$('#flow-kit-go').addEventListener('click', async (event) => {
                const file = dlg.$('#flow-kit-file')?.files?.[0];
                const kit = file ? (await file.text()).trim() : String(dlg.$('#flow-kit-text')?.value || '').trim();
                const passphrase = dlg.$('#flow-kit-pass').value;
                if (!kit) { backupNotify(how === 'file' ? 'Choose the kit file first.' : 'Paste the kit first.', 'warning'); return; }
                if (!passphrase) { backupNotify('Type the kit\'s password.', 'warning'); return; }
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
        screens: {
            choose: () => ({
                body: `
                    <p class="flow-lead">The recovery kit is what you saved from your old NAS. With it this NAS can reach the copies your buddies keep.</p>
                    <div class="flow-choices">
                        <button type="button" class="flow-choice" data-go="file"><span class="fc-ic"><i data-lucide="file-text" aria-hidden="true"></i></span><span><strong>I have the file</strong><small>Choose the kit file from this computer.</small></span></button>
                        <button type="button" class="flow-choice" data-go="text"><span class="fc-ic"><i data-lucide="clipboard-paste" aria-hidden="true"></i></span><span><strong>I have the text</strong><small>Paste what is in the kit.</small></span></button>
                    </div>`,
            }),
            file: kitScreen('file'),
            text: kitScreen('text'),
            done: ({ data }) => ({
                title: 'Restored',
                body: `<div class="flow-done"><span class="flow-check" aria-hidden="true"><i data-lucide="check" aria-hidden="true"></i></span>
                    <h3>This NAS has its old identity back</h3><p>${backupEscapeHtml(data.message || 'Your buddies recognise it again.')}</p></div>`,
                actions: '<button type="button" class="btn-primary" data-close>Done</button>',
            }),
        },
    });
}

async function removeBuddyPeer(nodeId) {
    const target = String(nodeId || '').trim();
    if (!target) return;
    const ok = await window.showConfirm('Remove this buddy?\nYour copies on their NAS and theirs on yours are no longer updated. You can pair again later.', { confirmLabel: 'Remove buddy', danger: true });
    if (!ok) return;

    const response = await backupApi('/backup/pairing/remove', {
        method: 'POST',
        json: { node_id: target }
    });
    const data = await backupReadJson(response);
    if (!response || !response.ok || !data) {
        backupNotify(data?.error || 'The buddy was not removed', 'error');
        return;
    }
    if (data?.reciprocal?.attempted === true && data?.reciprocal?.success === false) {
        backupNotify(
            `Buddy removed locally, but remote cleanup failed: ${data.reciprocal.error || 'unknown error'}`,
            'warning'
        );
    } else {
        backupNotify('Buddy removed', 'success');
    }
    await loadBuddyStatus();
}

async function testBuddyPeerConnection(nodeId) {
    const target = String(nodeId || '').trim();
    if (!target) return;

    const response = await backupApi('/backup/pairing/test', {
        method: 'POST',
        json: { node_id: target }
    });
    const data = await backupReadJson(response);
    if (!response || !response.ok || !data) {
        backupNotify(data?.error || 'The connection test failed', 'error');
        return;
    }

    if (data.connection_ok) {
        backupNotify(data.message || 'Connection test successful', 'success');
    } else {
        backupNotify(data.message || 'The connection test failed', 'warning');
    }
    await loadBuddyStatus();
}

async function sendFullSystemToBuddy(nodeId) {
    const target = String(nodeId || '').trim();
    if (!target) {
        backupNotify('Pick a buddy first', 'warning');
        return;
    }
    const ok = await window.showConfirm(
        'Send the whole system?\n\n'
        + 'This sends an encrypted copy of AlvaOS itself, which can be large. '
        + 'It lets you get the whole system back from this buddy later (that needs a restart).',
        { confirmLabel: 'Send whole system' }
    );
    if (!ok) return;
    await syncBuddyNow(target, null, { system: true });
}

async function syncBuddyNow(preferredNodeId = '', preferredSources = null, options = {}) {
    const requestedNodeId = String(preferredNodeId || '').trim();
    const nodeId = requestedNodeId || getBuddyTransferPeerId();
    if (!nodeId) {
        backupNotify('Pick a buddy first', 'warning');
        return;
    }
    if (requestedNodeId) selectedBuddyRestorePeerId = requestedNodeId;
    const fullSystem = !!options.system;
    const sourceList = Array.isArray(preferredSources)
        ? preferredSources.map((p) => String(p || '').trim()).filter((p) => p.startsWith('/'))
        : null;
    const payload = { node_id: nodeId };
    if (sourceList && sourceList.length) payload.sources = sourceList;
    if (fullSystem) payload.system = true;
    backupNotify(fullSystem ? 'Sending the whole system\u2026' : 'Sending to your buddy\u2026', 'info');
    const response = await backupApi('/backup/buddy/sync', {
        method: 'POST',
        json: payload
    });
    const data = await backupReadJson(response);
    if (!response || !response.ok || !data) {
        backupNotify(data?.error || 'The backup to your buddy did not work', 'error');
        return;
    }
    const firstFailure = Array.isArray(data.failed) && data.failed.length
        ? String(data.failed[0]?.error || '').trim()
        : '';
    if (String(data.status || '') === 'success') {
        backupNotify('Sent to your buddy', 'success');
    } else if (String(data.status || '') === 'partial') {
        backupNotify(firstFailure ? `Buddy backup completed with warnings: ${firstFailure}` : 'Buddy backup completed with warnings', 'warning');
    } else {
        if (firstFailure.toLowerCase().includes('peer is missing api secret')) {
            backupNotify('Buddy backup failed: missing API secret. Remove buddy and pair again once to refresh secure exchange.', 'error');
        } else {
            backupNotify(firstFailure || 'The backup to your buddy did not work', 'error');
        }
    }
    await loadBuddyStatus();
    await loadBuddyRemoteSnapshots();
}

function backupFormatBytes(bytes) {
    return window.alvaosFormatBytes(Number(bytes) || 0);
}

// Shows what was saved at the last sync; `refresh` opens the vault on the buddy to look now.
async function loadBuddyRemoteSnapshots(refresh = false, passphrase = '') {
    const nodeId = getBuddyTransferPeerId();
    if (!nodeId) {
        buddyRemoteSnapshots = [];
        buddyRemoteVault = {};
        renderBuddyRemoteSnapshotsList();
        return;
    }
    const response = refresh
        ? await backupApi('/backup/buddy/remote/snapshots', {
            method: 'POST',
            json: { node_id: nodeId, encryption_passphrase: passphrase || undefined }
        })
        : await backupApi(`/backup/buddy/remote/snapshots?node_id=${encodeURIComponent(nodeId)}`);
    const data = await backupReadJson(response);
    if (!response || !response.ok || !data) {
        backupNotify(data?.error || 'Could not load the buddy\'s restore points', 'error');
        return;
    }
    if (refresh && data.vault_error) {
        if (data.needs_passphrase && !passphrase && /password/i.test(data.vault_error)) {
            // A reinstalled NAS: the vault key on the buddy opens with the encryption password.
            const entered = await requestBackupPassphrase('Unlock this buddy\'s copies\nEnter the encryption password you used for buddy backups.', 'Unlock');
            if (entered.ok) return loadBuddyRemoteSnapshots(true, entered.passphrase);
        } else {
            backupNotify(data.vault_error, 'error');
        }
    }
    buddyRemoteSnapshots = Array.isArray(data.streams) ? data.streams : [];
    buddyRemoteVault = data.vault || {};
    renderBuddyRemoteSnapshotsList();
}

async function restoreBuddyRemoteSnapshot(streamId, sourcePath, encrypted) {
    const nodeId = getBuddyTransferPeerId();
    const stream = String(streamId || '').trim();
    if (!nodeId || !stream) {
        backupNotify('Pick a buddy and a restore point first', 'warning');
        return;
    }
    const isFullSystem = String(sourcePath || '').trim() === '/';
    const confirmMessage = isFullSystem
        ? 'Restore the whole system?\n\nAlvaOS goes back to the buddy\'s copy the next time it restarts. The current system is kept until then.'
        : 'Restore this folder from your buddy?\nThe folder goes back to this restore point. What is there now is moved aside, not deleted.';
    const ok = await window.showConfirm(confirmMessage, { confirmLabel: isFullSystem ? 'Restore system' : 'Restore folder' });
    if (!ok) return;

    let passphrase = '';
    if (encrypted) {
        const entered = await requestBackupPassphrase('Encryption password\nEnter the password you used for buddy backups.', isFullSystem ? 'Restore system' : 'Restore folder');
        if (!entered.ok) return;
        passphrase = entered.passphrase;
    }

    const response = await backupApi('/backup/buddy/restore/remote', {
        method: 'POST',
        json: {
            node_id: nodeId,
            stream_id: stream,
            source_path: String(sourcePath || ''),
            encryption_passphrase: passphrase || undefined
        }
    });
    const data = await backupReadJson(response);
    if (!response || !response.ok || !data) {
        backupNotify(data?.error || 'The restore did not work', 'error');
        return;
    }
    const restoreResult = (data && typeof data.result === 'object' && data.result) ? data.result : null;
    const pendingRemount = Boolean(restoreResult?.pending_remount);
    const restoreMessage = String(
        data?.message
        || restoreResult?.message
        || (pendingRemount ? 'Restore prepared. Restart to finish.' : 'The folder is back as it was')
    );
    backupNotify(restoreMessage, pendingRemount ? 'warning' : 'success');
    if (pendingRemount) {
        const rebootNow = await showRebootRequiredDialog();
        if (rebootNow) await rebootSystemNow();
    }
    await Promise.all([loadBuddyStatus(), loadDataSnapshots(), loadBuddyRemoteSnapshots()]);
}

async function deleteBuddyRemoteSnapshot(streamId, needsPassword = false) {
    const nodeId = getBuddyTransferPeerId();
    const stream = String(streamId || '').trim();
    if (!nodeId || !stream) {
        backupNotify('Pick a buddy and a restore point first', 'warning');
        return;
    }
    const ok = await window.showConfirm('Delete this restore point on your buddy?\nThis cannot be undone. Other restore points are not affected.', { confirmLabel: 'Delete on buddy', danger: true });
    if (!ok) return;
    let passphrase = '';
    if (needsPassword) {
        const entered = await requestBackupPassphrase('Encryption password\nEnter the password you used for buddy backups.', 'Delete on buddy');
        if (!entered.ok) return;
        passphrase = entered.passphrase;
    }

    const response = await backupApi('/backup/buddy/remote/snapshot', {
        method: 'DELETE',
        json: {
            node_id: nodeId,
            stream_id: stream,
            encryption_passphrase: passphrase || undefined
        }
    });
    const data = await backupReadJson(response);
    if (!response || !response.ok || !data) {
        backupNotify(data?.error || 'The restore point was not deleted', 'error');
        return;
    }
    backupNotify('Restore point deleted', 'success');
    await loadBuddyRemoteSnapshots();
}

async function loadBackupSources() {
    const response = await backupApi('/backup/sources');
    const data = await backupReadJson(response);
    if (!response || !response.ok || !data) {
        backupNotify('Could not load the folder list', 'error');
        return;
    }
    backupSources = data.sources || [];
    renderSources();
    setBuddyIncomingPathOptions(buddySettings.incoming_path || '');
    renderBuddyStatus();
}

async function loadBackupTargets() {
    const response = await backupApi('/backup/targets');
    const data = await backupReadJson(response);
    if (!response || !response.ok || !data) {
        backupNotify('Could not load the save locations', 'error');
        return;
    }
    backupTargets = data.targets || [];

    // Pool Target Select
    const pb = backupSettings.pool_backup || {};
    setSelectOptions('pool-target-path', pb.target_path || '', backupTargets);
    setSelectOptions('pool-run-target-path', pb.target_path || '', backupTargets);

    // System Target Select
    const sb = backupSettings.system_backup || {};
    const systemTargets = backupTargets.filter((target) => String(target?.kind || '').toLowerCase() === 'system');
    const filteredSystemTargets = systemTargets.length ? systemTargets : backupTargets;
    setSelectOptions('system-target-path', sb.target_path || '', filteredSystemTargets);
    setSelectOptions('system-run-target-path', sb.target_path || '', filteredSystemTargets);
}

async function loadDataSnapshots() {
    const response = await backupApi('/backup/snapshots?snapshot_class=data');
    const data = await backupReadJson(response);
    if (!response || !response.ok || !data) {
        backupNotify('Could not load the restore points', 'error');
        return;
    }
    // Copies on the backup disk (backup-disk.js) are listed with them.
    const copiesResponse = await backupApi('/backup/snapshots?snapshot_class=copy');
    const copies = copiesResponse && copiesResponse.ok ? ((await backupReadJson(copiesResponse)) || {}).snapshots || [] : [];
    const all = [...(data.snapshots || []), ...copies]
        .sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')));
    renderDataSnapshots(all);
}

async function loadSystemSnapshots() {
    const response = await backupApi('/backup/system/snapshots');
    const data = await backupReadJson(response);
    if (!response || !response.ok || !data) {
        backupNotify('Could not load the restore points', 'error');
        return;
    }
    renderSystemSnapshots(data.snapshots || []);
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
    // Pool Handlers
    document.getElementById('pool-save-settings-btn')?.addEventListener('click', savePoolSettings);
    document.getElementById('pool-retention')?.addEventListener('change', syncRetentionUi);
    document.getElementById('pool-run-btn')?.addEventListener('click', runPoolBackupNow);
    document.getElementById('pool-target-path')?.addEventListener('change', (event) => {
        const runTarget = document.getElementById('pool-run-target-path');
        if (runTarget) runTarget.value = event.target?.value || '';
    });

    // Automatic backups: the toggle and interval save on change, no extra button.
    const saveAutoPool = async () => {
        if (document.getElementById('pool-enabled').checked && !selectedSources().length) {
            backupNotify('Choose which folders to back up under "More options" first.', 'warning');
            fillSettingsUi();
            return;
        }
        await savePoolSettings();
        fillSettingsUi();
    };
    const saveAutoSystem = async () => {
        await saveSystemSettings();
        fillSettingsUi();
    };
    document.getElementById('pool-enabled')?.addEventListener('change', saveAutoPool);
    document.getElementById('pool-interval')?.addEventListener('change', saveAutoPool);
    document.getElementById('system-enabled')?.addEventListener('change', saveAutoSystem);
    document.getElementById('system-interval')?.addEventListener('change', saveAutoSystem);

    // System Handlers
    document.getElementById('system-run-btn')?.addEventListener('click', runSystemBackupNow);
    document.getElementById('system-save-settings-btn')?.addEventListener('click', saveSystemSettings);
    document.getElementById('system-target-path')?.addEventListener('change', (event) => {
        const runTarget = document.getElementById('system-run-target-path');
        if (runTarget) runTarget.value = event.target?.value || '';
    });

    // Delegate Event Listeners for Lists
    document.getElementById('pool-snapshots-list')?.addEventListener('click', (event) => {
        const deleteBtn = event.target.closest('.backup-delete-btn');
        if (deleteBtn) {
            deleteDataSnapshot(deleteBtn.dataset.snapshotPath || '');
            return;
        }
        const browseBtn = event.target.closest('.backup-browse-btn');
        if (browseBtn) {
            window.openSnapshotBrowser(browseBtn.dataset.snapshotPath || '', browseBtn.dataset.sourcePath || '', browseBtn.dataset.createdAt || '');
            return;
        }
        const btn = event.target.closest('.backup-restore-btn');
        if (!btn) return;
        restoreDataSnapshot(btn.dataset.snapshotPath || '', btn.dataset.sourcePath || '');
    });

    document.getElementById('system-snapshots-list')?.addEventListener('click', (event) => {
        const deleteBtn = event.target.closest('.backup-system-delete-btn');
        if (deleteBtn) {
            deleteSystemSnapshot(deleteBtn.dataset.snapshotPath || '');
            return;
        }
        const btn = event.target.closest('.backup-system-rollback-btn');
        if (!btn) return;
        prepareSystemRollback(btn.dataset.snapshotPath || '');
    });

    // Buddy Handlers
    document.getElementById('buddy-restart-tunnel-btn')?.addEventListener('click', restartBuddyTunnel);
    document.getElementById('buddy-pair-btn')?.addEventListener('click', openBuddyPairing);
    document.getElementById('buddy-save-settings-btn')?.addEventListener('click', saveBuddySettings);
    document.getElementById('buddy-kit-export-btn')?.addEventListener('click', exportRecoveryKit);
    document.getElementById('buddy-kit-import-btn')?.addEventListener('click', importRecoveryKit);
    document.getElementById('buddy-encryption-enabled')?.addEventListener('change', updateBuddySecurityUi);
    document.getElementById('buddy-refresh-remote-btn')?.addEventListener('click', () => loadBuddyRemoteSnapshots(true));
    document.getElementById('buddy-peers-list')?.addEventListener('click', (event) => {
        if (event.target.closest('.buddy-add-btn')) {
            openBuddyPairing();
            return;
        }
        if (event.target.closest('.buddy-kit-link')) {
            importRecoveryKit();
            return;
        }
        const saveBtn = event.target.closest('.buddy-save-peer-policy-btn');
        if (saveBtn) {
            saveBuddyPeerPolicy(saveBtn.dataset.nodeId || '');
            return;
        }
        const backupBtn = event.target.closest('.buddy-backup-now-peer-btn');
        if (backupBtn) {
            const nodeId = String(backupBtn.dataset.nodeId || '').trim();
            const selectedNow = selectedBuddyPeerSources(nodeId);
            syncBuddyNow(nodeId, selectedNow);
            return;
        }
        const sendSystemBtn = event.target.closest('.buddy-send-system-peer-btn');
        if (sendSystemBtn) {
            const nodeId = String(sendSystemBtn.dataset.nodeId || '').trim();
            sendFullSystemToBuddy(nodeId);
            return;
        }
        const testBtn = event.target.closest('.buddy-test-peer-btn');
        if (testBtn) {
            testBuddyPeerConnection(testBtn.dataset.nodeId || '');
            return;
        }
        const btn = event.target.closest('.buddy-remove-peer-btn');
        if (!btn) return;
        removeBuddyPeer(btn.dataset.nodeId || '');
    });
    document.getElementById('buddy-restore-buddy-list')?.addEventListener('click', (event) => {
        const btn = event.target.closest('.buddy-restore-buddy');
        if (!btn) return;
        const nodeId = String(btn.dataset.nodeId || '').trim();
        if (!nodeId || nodeId === selectedBuddyRestorePeerId) return;
        selectedBuddyRestorePeerId = nodeId;
        renderBuddyStatus();
        loadBuddyRemoteSnapshots();
    });
    document.getElementById('buddy-remote-snapshots-list')?.addEventListener('click', (event) => {
        const deleteBtn = event.target.closest('.buddy-delete-remote-btn');
        if (deleteBtn) {
            deleteBuddyRemoteSnapshot(deleteBtn.dataset.streamId || '', String(deleteBtn.dataset.encrypted || '') === '1');
            return;
        }
        const btn = event.target.closest('.buddy-restore-remote-btn');
        if (!btn) return;
        restoreBuddyRemoteSnapshot(
            btn.dataset.streamId || '',
            btn.dataset.sourcePath || '',
            String(btn.dataset.encrypted || '') === '1'
        );
    });
}

async function initBackupPage() {
    initTabs();
    initBackupHandlers();

    await loadBackupSettings(); // Load first to have settings for checks
    await Promise.all([
        loadBackupSources(),
        loadBackupTargets(), // Relies on settings for default selection
        loadDataSnapshots(),
        loadSystemSnapshots(),
        loadBackupStatus(),
        loadBuddyStatus(),
        loadBuddySettings(),
        loadRecoveryKitStatus()
    ]);
}

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initBackupPage);
} else {
    initBackupPage();
}
