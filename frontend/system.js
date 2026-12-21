// AlvaOS System Settings Logic
// API_BASE is defined in app.js

function showNotification(message, type = 'info') {
    if (window.showToast) {
        window.showToast(message, type);
    } else {
        console.log(`[${type}] ${message}`);
    }
}

function showError(message) {
    showNotification(message, 'error');
}

function showSuccess(message) {
    showNotification(message, 'success');
}

function escapeHtml(value) {
    return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

// One status look for every row: dot + word. tone is on (green), off (grey),
// warn (amber, needs attention) or bad (red).
function setStatus(el, tone, text) {
    if (!el) return;
    el.dataset.tone = tone;
    const t = el.querySelector('.set-status-text');
    if (t) t.textContent = text;
}
window.setStatus = setStatus;

// Persistent page elements (status views; forms live inside modals built on demand)
const els = {
    // Network
    netInterface: document.getElementById('net-interface'),
    netIp: document.getElementById('net-ip'),
    netMask: document.getElementById('net-mask'),
    netGateway: document.getElementById('net-gateway'),
    netDns: document.getElementById('net-dns'),
    hostnameDisplay: document.getElementById('current-hostname-display'),

    // Time
    timeDisplay: document.getElementById('system-time-display'),
    timezoneDisplay: document.getElementById('timezone-display'),

    // Logs
    logViewer: document.getElementById('log-viewer'),

    // UPS (read-only status)
    upsSummary: document.getElementById('ups-summary'),
    upsDevice: document.getElementById('ups-device'),
    upsAcState: document.getElementById('ups-ac-state'),
    upsBatteryState: document.getElementById('ups-battery-state'),
    upsCapacity: document.getElementById('ups-capacity'),
    upsChargeSupport: document.getElementById('ups-charge-support'),
    upsThresholdCurrent: document.getElementById('ups-threshold-current'),
    upsLastAction: document.getElementById('ups-last-action'),

    // Alerts summary
    telegramStatus: document.getElementById('telegram-summary'),
    telegramSummaryChat: document.getElementById('telegram-summary-chat'),

    // 2FA
    tfaStatus: document.getElementById('tfa-status'),
    tfaEnableBtn: document.getElementById('tfa-enable-btn'),
    tfaInstallBtn: document.getElementById('tfa-install-btn'),
    tfaDisableBtn: document.getElementById('tfa-disable-btn'),

    // SSH remote access
    sshStatus: document.getElementById('ssh-status'),
    sshOptions: document.getElementById('ssh-options'),
    sshEnableBtn: document.getElementById('ssh-enable-btn'),
    sshDisableBtn: document.getElementById('ssh-disable-btn'),

    // Watchdog
    watchdogList: document.getElementById('watchdog-service-list'),
    watchdogCheckBtn: document.getElementById('watchdog-check-btn'),
    watchdogLastRun: document.getElementById('watchdog-last-run'),
    watchdogRecoveryLog: document.getElementById('watchdog-recovery-log'),
    watchdogRecoveryItems: document.getElementById('watchdog-recovery-items'),
};

let currentHostname = '';
let currentTimeSettings = {
    timezone: null,
    ntp: null
};

let currentAlertSettings = null;
let currentUpsSettings = null;
let currentUpsStatus = null;

// Modal element references, only set while a modal is open
let telegramModalEls = null;

function getHeaders() {
    const token = localStorage.getItem('alvaos_token');
    return {
        'Authorization': token || '',
        'Content-Type': 'application/json'
    };
}

// Settings dialogs: the shared dialog (openDialog in notifications.js) with a
// short text above the fields and an optional confirm button.
function openSysModal({ title, description = '', bodyHtml = '', confirmLabel = 'Save', cancelLabel = 'Cancel', onConfirm = null, onClose = null }) {
    const dlg = openDialog({
        title: escapeHtml(title),
        body: `${description ? `<p class="sys-modal-text">${description}</p>` : ''}<div class="sys-modal-body">${bodyHtml}</div>`,
        actions: `
            <button type="button" class="btn-secondary sys-modal-cancel" data-close>${escapeHtml(cancelLabel)}</button>
            ${onConfirm ? `<button type="button" class="btn-primary sys-modal-confirm">${escapeHtml(confirmLabel)}</button>` : ''}`,
        onClose: () => { if (onClose) onClose(); },
    });
    const panel = dlg.dialog;
    const modal = dlg.overlay;
    const close = () => dlg.close();
    const confirmBtn = panel.querySelector('.sys-modal-confirm');
    if (confirmBtn && onConfirm) {
        confirmBtn.addEventListener('click', () => onConfirm({ panel, modal, close, confirmBtn }));
    }
    return { panel, modal, close };
}

// --- Data loading ---

async function fetchSettings() {
    try {
        const netRes = await fetch(`${API_BASE}/system/network`, { headers: getHeaders() });

        if (netRes.status === 401) {
            window.location.href = '/login.html';
            return;
        }

        if (netRes.ok) {
            const netData = await netRes.json();
            if (els.netInterface) els.netInterface.textContent = netData.interface || 'N/A';
            if (els.netIp) els.netIp.textContent = netData.ip_address || 'N/A';
            if (els.netMask) els.netMask.textContent = netData.subnet_mask || 'N/A';
            if (els.netGateway) els.netGateway.textContent = netData.gateway || 'N/A';
            if (els.netDns) {
                els.netDns.textContent = (netData.dns && netData.dns.length > 0) ? netData.dns.join('\n') : 'N/A';
            }

            currentHostname = netData.hostname || '';
            if (els.hostnameDisplay) els.hostnameDisplay.textContent = currentHostname || '-';
        } else {
            console.warn('Network fetch failed with status:', netRes.status);
        }
    } catch (e) {
        console.error('Network fetch error:', e);
    }

    try {
        const timeRes = await fetch(`${API_BASE}/system/time`, { headers: getHeaders() });
        if (timeRes.ok) {
            const timeData = await timeRes.json();
            currentTimeSettings.timezone = timeData.timezone || 'UTC';
            currentTimeSettings.ntp = !!timeData.ntp_enabled;
            renderTimeSummary();
        }
    } catch (e) {
        console.warn('Time fetch error', e);
    }

    try {
        const logRes = await fetch(`${API_BASE}/system/logs`, { headers: getHeaders() });
        if (logRes.ok) {
            const logData = await logRes.json();
            if (els.logViewer) {
                els.logViewer.textContent = Array.isArray(logData.logs) ? logData.logs.join('\n') : 'No logs available.';
                els.logViewer.scrollTop = els.logViewer.scrollHeight;
            }
        } else if (els.logViewer) {
            els.logViewer.textContent = 'Could not read the system log. The log service may be busy; try again in a moment.';
        }
    } catch (e) {
        console.warn('Log fetch error', e);
        if (els.logViewer) {
            els.logViewer.textContent = 'Connection error loading logs.';
        }
    }

    await fetchUpsSettings();
    await fetchAlertSettings();
    await fetch2faStatus();
    await fetchSshStatus();
    await fetchWatchdogStatus();
}

// --- Network / Hostname ---

function openHostnameModal() {
    const { panel, close } = openSysModal({
        title: 'Change hostname',
        description: 'The name this server shows on the network. A reboot may be required to apply everywhere.',
        confirmLabel: 'Save hostname',
        bodyHtml: `
            <label class="setting-label" for="m-hostname-input">Hostname</label>
            <input type="text" id="m-hostname-input" class="mono-text" style="width:100%;"
                value="${escapeHtml(currentHostname)}" placeholder="e.g. alvaos">
        `,
        onConfirm: async ({ confirmBtn }) => {
            const input = panel.querySelector('#m-hostname-input');
            const ok = await updateHostname(String(input?.value || '').trim(), confirmBtn);
            if (ok) close();
        }
    });
    panel.querySelector('#m-hostname-input')?.focus();
}

async function updateHostname(newHostname, confirmBtn) {
    if (!newHostname) {
        showError('Hostname cannot be empty.');
        return false;
    }

    // Validate hostname (RFC 1123)
    const hostnamePattern = /^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/;
    if (!hostnamePattern.test(newHostname)) {
        showError('Invalid hostname. Must start/end with alphanumeric, contain only letters, numbers, and hyphens, and be 1-63 characters.');
        return false;
    }

    if (confirmBtn) {
        confirmBtn.disabled = true;
        confirmBtn.textContent = 'Saving…';
    }

    try {
        const res = await fetch(`${API_BASE}/system/hostname`, {
            method: 'PUT',
            headers: getHeaders(),
            body: JSON.stringify({ hostname: newHostname })
        });

        if (res.ok) {
            showNotification('Hostname updated! System may need a reboot.', 'success');
            currentHostname = newHostname;
            if (els.hostnameDisplay) els.hostnameDisplay.textContent = newHostname;
            return true;
        }

        const err = await res.json().catch(() => ({}));
        showError('Failed to update: ' + (err.error || 'Unknown error'));
        return false;
    } catch (error) {
        showError('Connection failed');
        return false;
    } finally {
        if (confirmBtn) {
            confirmBtn.disabled = false;
            confirmBtn.textContent = 'Save hostname';
        }
    }
}

// --- Time ---

function renderTimeSummary() {
    if (els.timezoneDisplay) els.timezoneDisplay.textContent = String(currentTimeSettings.timezone || '-').replace(/_/g, ' ');
    const ntpToggle = document.getElementById('ntp-toggle');
    if (ntpToggle) {
        ntpToggle.disabled = currentTimeSettings.ntp === null;
        ntpToggle.checked = !!currentTimeSettings.ntp;
    }
}

function openTimeModal() {
    const baseZones = ['UTC', 'Europe/Berlin', 'America/New_York', 'Asia/Tokyo'];
    const zones = [...baseZones];
    if (currentTimeSettings.timezone && !zones.includes(currentTimeSettings.timezone)) {
        zones.unshift(currentTimeSettings.timezone);
    }
    const options = zones.map(z =>
        `<option value="${escapeHtml(z)}" ${z === currentTimeSettings.timezone ? 'selected' : ''}>${escapeHtml(z)}</option>`
    ).join('');

    const { panel, close } = openSysModal({
        title: 'Change time zone',
        description: 'Night-time jobs, backups and logs follow this zone.',
        confirmLabel: 'Save time zone',
        bodyHtml: `
            <div class="setting-group">
                <label class="setting-label" for="m-timezone-select">Timezone</label>
                <select id="m-timezone-select" style="width:100%;">${options}</select>
            </div>
        `,
        onConfirm: async ({ confirmBtn }) => {
            const tz = panel.querySelector('#m-timezone-select')?.value;
            const ok = await updateTimeSettings(tz, currentTimeSettings.ntp, confirmBtn);
            if (ok) close();
        }
    });
}

async function updateTimeSettings(timezone, ntp, confirmBtn) {
    const payload = {};

    if (timezone && timezone !== currentTimeSettings.timezone) {
        payload.timezone = timezone;
    }
    if (currentTimeSettings.ntp === null || ntp !== currentTimeSettings.ntp) {
        payload.ntp = ntp;
    }

    if (Object.keys(payload).length === 0) {
        showNotification('Nothing changed.', 'info');
        return false;
    }

    if (confirmBtn) {
        confirmBtn.disabled = true;
        confirmBtn.textContent = 'Saving…';
    }

    try {
        const res = await fetch(`${API_BASE}/system/time`, {
            method: 'POST',
            headers: getHeaders(),
            body: JSON.stringify(payload)
        });
        const data = await res.json().catch(() => ({}));

        if (res.ok) {
            currentTimeSettings.timezone = payload.timezone ?? currentTimeSettings.timezone;
            if (Object.prototype.hasOwnProperty.call(payload, 'ntp')) {
                currentTimeSettings.ntp = payload.ntp;
            }
            renderTimeSummary();

            if (Array.isArray(data.warnings) && data.warnings.length) {
                showNotification(`Time settings updated with warnings:\n${data.warnings.join('\n')}`, 'warning');
            } else {
                showNotification(data.message || 'Time settings updated.', 'success');
            }
            return true;
        }

        showError(`Failed to update time settings: ${data.error || 'Unknown error'}`);
        return false;
    } catch (e) {
        console.error(e);
        showError('Connection failed');
        return false;
    } finally {
        if (confirmBtn) {
            confirmBtn.disabled = false;
            confirmBtn.textContent = 'Save time zone';
        }
    }
}

// --- Battery UPS ---

function renderUpsSettings(data) {
    const settings = data?.settings || currentUpsSettings || {};
    const status = data?.status || currentUpsStatus || {};
    currentUpsSettings = settings;
    currentUpsStatus = status;

    // Only a laptop has a battery: no battery, no row (unless it was set up before).
    const hasBattery = !!status.battery_present || !!settings.enabled;
    const batteryRow = document.getElementById('battery-row');
    const batteryDetails = document.getElementById('battery-details');
    if (batteryRow) batteryRow.hidden = !hasBattery;
    if (batteryDetails) batteryDetails.hidden = !hasBattery;

    if (els.upsSummary) {
        els.upsSummary.innerHTML = '<span class="set-status"><span class="set-status-dot" aria-hidden="true"></span><span class="set-status-text"></span></span>';
        const st = els.upsSummary.firstChild;
        if (settings.enabled) setStatus(st, 'on', `Shuts down at ${Number(settings.shutdown_percent || 20)}%`);
        else setStatus(st, 'off', 'Off');
    }

    if (els.upsDevice) {
        els.upsDevice.textContent = status.battery_present ? (status.battery_name || 'BAT') : 'No battery detected';
    }
    if (els.upsAcState) {
        if (status.on_ac_power === true) {
            els.upsAcState.textContent = 'AC Online';
        } else if (status.on_ac_power === false) {
            els.upsAcState.textContent = 'On Battery';
        } else {
            els.upsAcState.textContent = 'Unknown';
        }
    }
    if (els.upsBatteryState) {
        els.upsBatteryState.textContent = status.battery_status || '-';
    }
    if (els.upsCapacity) {
        els.upsCapacity.textContent = Number.isFinite(status.capacity_percent) ? `${status.capacity_percent}%` : '-';
    }
    if (els.upsChargeSupport) {
        els.upsChargeSupport.textContent = status.charge_limit_supported ? 'Supported' : 'Not supported';
    }
    if (els.upsThresholdCurrent) {
        const end = status?.charge_limit_current?.end_percent;
        els.upsThresholdCurrent.textContent = Number.isFinite(end) ? `${end}%` : '-';
    }
    if (els.upsLastAction) {
        const action = status?.last_action || {};
        if (action.type && action.message) {
            els.upsLastAction.textContent = `${action.type}: ${action.message}`;
        } else {
            els.upsLastAction.textContent = '-';
        }
    }
}

async function fetchUpsSettings() {
    try {
        const res = await fetch(`${API_BASE}/system/power/ups`, { headers: getHeaders() });
        if (res.status === 401) {
            window.location.href = '/login.html';
            return;
        }
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data.success) {
            return;
        }
        renderUpsSettings(data);
    } catch (e) {
        console.warn('UPS settings fetch failed', e);
    }
}

function openUpsModal() {
    const settings = currentUpsSettings || {};
    const status = currentUpsStatus || {};
    const chargeSupported = !!status.charge_limit_supported;

    const { panel, close } = openSysModal({
        title: 'Configure Battery UPS',
        description: 'Use a laptop battery as backup power and shut down safely before it runs out.',
        confirmLabel: 'Save UPS settings',
        bodyHtml: `
            <label style="display:flex; align-items:center; cursor:pointer; margin-bottom:14px;">
                <input type="checkbox" id="m-ups-enabled" style="margin-right:8px;" ${settings.enabled ? 'checked' : ''}>
                <span style="font-size:0.85rem; color:var(--text-secondary);">Enable Battery UPS Mode</span>
            </label>
            <div style="display:grid; grid-template-columns: 1fr 1fr; gap:12px;">
                <div>
                    <label class="setting-label" for="m-ups-charge">Charge Limit (%)</label>
                    <input type="number" id="m-ups-charge" min="50" max="100" style="width:100%;"
                        value="${Number(settings.charge_limit_percent || 80)}" ${chargeSupported ? '' : 'disabled title="This battery does not support configurable charge limits."'}>
                </div>
                <div>
                    <label class="setting-label" for="m-ups-shutdown">Shutdown At (%)</label>
                    <input type="number" id="m-ups-shutdown" min="5" max="80" style="width:100%;"
                        value="${Number(settings.shutdown_percent || 20)}">
                </div>
            </div>
            ${chargeSupported ? '' : '<p class="metric-sub" style="margin-top:10px;">This battery does not support configurable charge limits.</p>'}
        `,
        onConfirm: async ({ confirmBtn }) => {
            const enabled = !!panel.querySelector('#m-ups-enabled')?.checked;
            const chargeLimit = Number(panel.querySelector('#m-ups-charge')?.value || 80);
            const shutdownLimit = Number(panel.querySelector('#m-ups-shutdown')?.value || 20);
            const ok = await saveUpsSettings(enabled, chargeLimit, shutdownLimit, confirmBtn);
            if (ok) close();
        }
    });
}

async function saveUpsSettings(enabled, chargeLimit, shutdownLimit, confirmBtn) {
    if (!Number.isFinite(chargeLimit) || chargeLimit < 50 || chargeLimit > 100) {
        showError('Charge Limit must be between 50 and 100.');
        return false;
    }
    if (!Number.isFinite(shutdownLimit) || shutdownLimit < 5 || shutdownLimit > 80) {
        showError('Shutdown At must be between 5 and 80.');
        return false;
    }
    if (shutdownLimit >= chargeLimit) {
        showError('Shutdown At must be lower than Charge Limit.');
        return false;
    }

    if (confirmBtn) {
        confirmBtn.disabled = true;
        confirmBtn.textContent = 'Saving…';
    }

    try {
        const res = await fetch(`${API_BASE}/system/power/ups`, {
            method: 'POST',
            headers: getHeaders(),
            body: JSON.stringify({
                enabled,
                charge_limit_percent: chargeLimit,
                shutdown_percent: shutdownLimit,
            })
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data.success) {
            showError(data.error || 'Failed to save UPS settings');
            return false;
        }
        renderUpsSettings(data);
        showNotification('Battery UPS settings saved.', 'success');
        return true;
    } catch (e) {
        console.error(e);
        showError('Connection failed while saving UPS settings.');
        return false;
    } finally {
        if (confirmBtn) {
            confirmBtn.disabled = false;
            confirmBtn.textContent = 'Save UPS settings';
        }
    }
}

// --- Alerts / Telegram ---

function renderAlertsSummary() {
    const settings = currentAlertSettings || {};
    const telegram = settings.telegram || {};
    const pairing = settings.pairing || {};

    if (els.telegramStatus) {
        if (telegram.enabled && telegram.paired) setStatus(els.telegramStatus, 'on', 'On');
        else if (telegram.paired) setStatus(els.telegramStatus, 'warn', 'Paired, sending is off');
        else if (pairing.active) setStatus(els.telegramStatus, 'warn', 'Waiting for pairing');
        else setStatus(els.telegramStatus, 'off', 'Off');
    }

    if (els.telegramSummaryChat) {
        els.telegramSummaryChat.textContent = telegram.paired_chat
            ? `Problems that need action are sent to ${telegram.paired_chat}.`
            : 'Problems that need action are sent to your phone right away.';
    }
    const telegramBtn = document.getElementById('configure-telegram-btn');
    if (telegramBtn) telegramBtn.textContent = telegram.paired ? 'Change' : 'Set up';
    if (typeof window.updateWeeklyReport === 'function') window.updateWeeklyReport();
}

function renderTelegramModal() {
    if (!telegramModalEls) return;
    const settings = currentAlertSettings || {};
    const telegram = settings.telegram || {};
    const pairing = settings.pairing || {};

    if (telegramModalEls.enabled) telegramModalEls.enabled.checked = !!telegram.enabled;

    if (telegramModalEls.tokenStatus) {
        telegramModalEls.tokenStatus.textContent = telegram.bot_token_configured
            ? 'Token is configured. Leave the field empty to keep it unchanged.'
            : 'No token saved.';
    }

    if (telegramModalEls.pairingStatus) {
        if (telegram.paired) {
            telegramModalEls.pairingStatus.textContent = 'Paired';
            telegramModalEls.pairingStatus.style.color = 'var(--accent-success)';
        } else if (pairing.active) {
            telegramModalEls.pairingStatus.textContent = 'Pairing pending';
            telegramModalEls.pairingStatus.style.color = 'var(--accent-warning)';
        } else {
            telegramModalEls.pairingStatus.textContent = 'Not paired';
            telegramModalEls.pairingStatus.style.color = 'var(--text-secondary)';
        }
    }

    if (telegramModalEls.pairingCommand) {
        telegramModalEls.pairingCommand.textContent = (pairing.active && pairing.command) ? pairing.command : '-';
    }
    if (telegramModalEls.pairedChat) {
        telegramModalEls.pairedChat.textContent = telegram.paired_chat || '-';
    }
}

function renderAlertSettings(settings) {
    currentAlertSettings = settings || null;
    renderAlertsSummary();
    renderTelegramModal();
}

async function fetchAlertSettings() {
    try {
        const res = await fetch(`${API_BASE}/alerts/settings`, { headers: getHeaders() });
        if (res.status === 401) {
            window.location.href = '/login.html';
            return;
        }
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data.success) {
            if (window.showToast) window.showToast(data.error || 'Failed to load alert settings', 'error');
            return;
        }
        renderAlertSettings(data.settings || {});
    } catch (e) {
        console.warn('Alert settings fetch failed', e);
    }
}

function openTelegramModal() {
    const { panel, close } = openSysModal({
        title: 'Configure Telegram',
        description: 'Pair a Telegram bot to receive critical system alerts.',
        cancelLabel: 'Close',
        onConfirm: null,
        onClose: () => { telegramModalEls = null; },
        bodyHtml: `
            <div class="setting-group">
                <label style="display: flex; align-items: center; cursor: pointer;">
                    <input type="checkbox" id="telegram-enabled-toggle" style="margin-right:8px;">
                    <span style="font-size:0.85rem; color:var(--text-secondary);">Enable Telegram delivery</span>
                </label>
            </div>

            <div class="setting-group">
                <label class="setting-label" for="telegram-bot-token">Bot Token</label>
                <input type="password" id="telegram-bot-token" placeholder="123456789:AA..." autocomplete="off" style="width:100%;">
                <div class="metric-sub" id="telegram-token-status" style="margin-top:6px;">No token saved.</div>
            </div>

            <div style="display:flex; gap:10px; flex-wrap: wrap; margin-bottom: 12px;">
                <button type="button" id="telegram-save-btn" class="btn-primary">Save Settings</button>
                <button type="button" id="telegram-start-pairing-btn" class="btn-secondary">Generate Pairing Code</button>
            </div>

            <div class="list-box" style="margin-bottom: 12px;">
                <div class="list-item">
                    <span>Pairing Status</span>
                    <span id="telegram-pairing-status" class="mono-text">Not paired</span>
                </div>
                <div class="list-item">
                    <span>Pairing Command</span>
                    <span id="telegram-pairing-command" class="mono-text">-</span>
                </div>
                <div class="list-item">
                    <span>Paired Chat</span>
                    <span id="telegram-paired-chat" class="mono-text">-</span>
                </div>
            </div>

            <div style="display:flex; gap:10px; flex-wrap: wrap;">
                <button type="button" id="telegram-check-pairing-btn" class="btn-secondary">Check Pairing</button>
                <button type="button" id="telegram-test-btn" class="btn-secondary">Send Test Alert</button>
                <button type="button" id="telegram-unpair-btn" class="btn-secondary"
                    style="border-color:var(--accent-danger); color:var(--accent-danger);">Unpair</button>
            </div>
        `
    });

    telegramModalEls = {
        enabled: panel.querySelector('#telegram-enabled-toggle'),
        token: panel.querySelector('#telegram-bot-token'),
        tokenStatus: panel.querySelector('#telegram-token-status'),
        pairingStatus: panel.querySelector('#telegram-pairing-status'),
        pairingCommand: panel.querySelector('#telegram-pairing-command'),
        pairedChat: panel.querySelector('#telegram-paired-chat'),
    };

    panel.querySelector('#telegram-save-btn')?.addEventListener('click', saveTelegramSettings);
    panel.querySelector('#telegram-start-pairing-btn')?.addEventListener('click', startTelegramPairing);
    panel.querySelector('#telegram-check-pairing-btn')?.addEventListener('click', checkTelegramPairing);
    panel.querySelector('#telegram-test-btn')?.addEventListener('click', sendTelegramTest);
    panel.querySelector('#telegram-unpair-btn')?.addEventListener('click', unpairTelegram);

    renderTelegramModal();
}

async function saveTelegramSettings() {
    if (!telegramModalEls) return;
    const payload = {
        telegram: {
            enabled: !!telegramModalEls.enabled?.checked,
        }
    };

    const tokenValue = String(telegramModalEls.token?.value || '').trim();
    if (tokenValue) {
        payload.telegram.bot_token = tokenValue;
    }

    try {
        const res = await fetch(`${API_BASE}/alerts/settings`, {
            method: 'POST',
            headers: getHeaders(),
            body: JSON.stringify(payload)
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data.success) {
            showError(data.error || 'Failed to save Telegram settings');
            return;
        }

        if (telegramModalEls.token) telegramModalEls.token.value = '';
        renderAlertSettings(data.settings || {});
        showNotification('Telegram settings saved.', 'success');
    } catch (e) {
        console.error(e);
        showError('Connection failed while saving Telegram settings.');
    }
}

async function startTelegramPairing() {
    try {
        const res = await fetch(`${API_BASE}/alerts/telegram/pairing/start`, {
            method: 'POST',
            headers: getHeaders(),
            body: JSON.stringify({})
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data.success) {
            showError(data.error || 'Failed to create pairing code');
            return;
        }

        if (data.pairing) {
            renderAlertSettings({ ...(currentAlertSettings || {}), pairing: data.pairing, telegram: currentAlertSettings?.telegram || {} });
        }
        showNotification(data.message || 'Pairing code generated.', 'info');
        await fetchAlertSettings();
    } catch (e) {
        console.error(e);
        showError('Connection failed while generating a pairing code.');
    }
}

async function checkTelegramPairing() {
    try {
        const res = await fetch(`${API_BASE}/alerts/telegram/pairing/check`, {
            method: 'POST',
            headers: getHeaders(),
            body: JSON.stringify({})
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data.success) {
            showError(data.error || 'Pairing check failed');
            return;
        }

        if (data.settings) {
            renderAlertSettings(data.settings);
        }

        if (data.paired) {
            showNotification(data.message || 'Telegram pairing complete.', 'success');
        } else {
            showNotification(data.message || 'No matching Telegram pairing message found yet.', 'info');
        }
    } catch (e) {
        console.error(e);
        showError('Connection failed while checking Telegram pairing.');
    }
}

async function sendTelegramTest() {
    try {
        const res = await fetch(`${API_BASE}/alerts/telegram/test`, {
            method: 'POST',
            headers: getHeaders(),
            body: JSON.stringify({})
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data.success) {
            showError(data.error || 'Failed to send test alert');
            return;
        }

        showNotification(data.message || 'Test alert sent.', 'success');
    } catch (e) {
        console.error(e);
        showError('Connection failed while sending test alert.');
    }
}

async function unpairTelegram() {
    const confirmed = await showConfirm('Remove Telegram pairing?\nYou can pair it again later.');
    if (!confirmed) return;

    try {
        const res = await fetch(`${API_BASE}/alerts/telegram/unpair`, {
            method: 'POST',
            headers: getHeaders(),
            body: JSON.stringify({})
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data.success) {
            showError(data.error || 'Failed to remove pairing');
            return;
        }

        if (data.settings) {
            renderAlertSettings(data.settings);
        }
        showNotification(data.message || 'Telegram pairing removed.', 'success');
    } catch (e) {
        console.error(e);
        showError('Connection failed while removing Telegram pairing.');
    }
}

// --- Power actions ---

async function sendPowerAction(action) {
    const question = action === 'reboot'
        ? 'Restart the NAS?\nShares and apps are away for a minute or two. This page reconnects by itself.'
        : 'Shut down the NAS?\nShares, apps and backups stop until you turn it on again with its power button.';
    if (!await showConfirm(question, { confirmLabel: action === 'reboot' ? 'Restart' : 'Shut down' })) return;

    try {
        const res = await fetch(`${API_BASE}/system/power`, {
            method: 'POST',
            headers: getHeaders(),
            body: JSON.stringify({ action })
        });

        if (res.ok) {
            if (window.handleConnectionError) window.handleConnectionError();
        } else {
            const err = await res.json().catch(() => ({}));
            showError('Power action failed: ' + (err.error || 'Unknown error'));
        }
    } catch (e) {
        console.error('Power action error:', e);
        showError('Connection failed');
    }
}

// --- 2FA Management ---

async function fetch2faStatus() {
    try {
        const res = await fetch(`${API_BASE}/auth/2fa/status`, { headers: getHeaders() });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || 'Failed to fetch 2FA status');

        const enabled = !!data.enabled;
        const totpAvailable = !!data.totp_available;

        if (!totpAvailable) setStatus(els.tfaStatus, 'warn', 'Needs an add-on');
        else setStatus(els.tfaStatus, enabled ? 'on' : 'off', enabled ? 'On' : 'Off');

        if (els.tfaEnableBtn) {
            els.tfaEnableBtn.style.display = (!totpAvailable || enabled) ? 'none' : 'block';
        }
        if (els.tfaInstallBtn) {
            els.tfaInstallBtn.style.display = totpAvailable ? 'none' : 'block';
        }
        if (els.tfaDisableBtn) {
            els.tfaDisableBtn.style.display = (totpAvailable && enabled) ? 'block' : 'none';
        }
    } catch (e) {
        console.error('Failed to fetch 2FA status:', e);
    }
}

// --- SSH remote access ---

async function fetchSshStatus() {
    if (!els.sshStatus) return;
    try {
        const res = await fetch(`${API_BASE}/system/ssh`, { headers: getHeaders() });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || 'Failed to fetch SSH status');

        const enabled = !!data.enabled;
        const available = data.available !== false;
        const sshPort = document.getElementById('ssh-port');
        const sshPassword = document.getElementById('ssh-password-login');
        const sshKeys = document.getElementById('ssh-admin-keys');
        if (sshPort && !sshPort.dataset.loaded) { sshPort.value = data.port || 22; sshPort.dataset.loaded = '1'; }
        if (sshPassword && !sshPassword.dataset.loaded) { sshPassword.checked = data.password_login !== false; sshPassword.dataset.loaded = '1'; }
        if (sshKeys && !sshKeys.dataset.loaded) { sshKeys.value = (data.keys || []).join('\n'); sshKeys.dataset.loaded = '1'; }

        if (els.sshOptions) els.sshOptions.hidden = !(available && enabled);
        if (!available) {
            setStatus(els.sshStatus, 'off', 'Not available');
            if (els.sshEnableBtn) els.sshEnableBtn.style.display = 'none';
            if (els.sshDisableBtn) els.sshDisableBtn.style.display = 'none';
            return;
        }

        // Enabled SSH is a deliberate choice: shown as needing a look, never red.
        setStatus(els.sshStatus, enabled ? 'warn' : 'off', enabled ? 'On' : 'Off');
        if (els.sshEnableBtn) els.sshEnableBtn.style.display = enabled ? 'none' : 'block';
        if (els.sshDisableBtn) els.sshDisableBtn.style.display = enabled ? 'block' : 'none';
    } catch (e) {
        setStatus(els.sshStatus, 'off', 'Unknown');
    }
}

async function saveSshSettings(enabled) {
    const button = document.getElementById('ssh-save-settings');
    if (button) { button.disabled = true; button.textContent = 'Saving…'; }
    try {
        const res = await fetch(`${API_BASE}/system/ssh`, {
            method: 'POST', headers: getHeaders(true),
            body: JSON.stringify({ enabled, port: Number(document.getElementById('ssh-port')?.value),
                password_login: !!document.getElementById('ssh-password-login')?.checked,
                keys: (document.getElementById('ssh-admin-keys')?.value || '').split(/\r?\n/).map(k => k.trim()).filter(Boolean) })
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error([data.error || 'Could not save SSH settings.', data.detail].filter(Boolean).join(' '));
        showSuccess('SSH settings saved.');
        await fetchSshStatus();
    } catch (e) { showError(e.message); }
    finally { if (button) { button.disabled = false; button.textContent = 'Save SSH settings'; } }
}

async function setSshAccess(enabled) {
    if (enabled) {
        const confirmed = await showConfirm(
            'Turn on SSH?\n\nThis opens a command line over the network. You sign in as root with an admin public key, or with the admin password while that is allowed. Leave it off unless you need it.', { confirmLabel: 'Turn on SSH' }
        );
        if (!confirmed) return;
    }

    const button = enabled ? els.sshEnableBtn : els.sshDisableBtn;
    const originalText = button?.textContent;
    if (button) {
        button.disabled = true;
        button.textContent = enabled ? 'Turning on…' : 'Turning off…';
    }

    try {
        await saveSshSettings(enabled);
    } catch (e) {
        showError('Could not reach the NAS to change SSH access. Nothing was changed.');
    } finally {
        if (button) {
            button.disabled = false;
            button.textContent = originalText;
        }
    }
}

async function install2faLibrary() {
    if (!await showConfirm('Add two-step sign-in?\nAlvaOS downloads a small add-on for it.', { confirmLabel: 'Download and turn on' })) return;

    const installButton = els.tfaInstallBtn;
    const originalText = installButton?.textContent || 'Add two-step sign-in';
    if (installButton) {
        installButton.disabled = true;
        installButton.textContent = 'Downloading…';
    }

    try {
        const res = await fetch(`${API_BASE}/auth/2fa/install`, {
            method: 'POST',
            headers: getHeaders(),
            body: JSON.stringify({})
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || 'Could not add two-step sign-in.');

        if (window.showToast) window.showToast(data.message || 'Two-step sign-in is ready to turn on.', 'success');
        await fetch2faStatus();
    } catch (e) {
        showError(e.message || 'Could not add two-step sign-in.');
    } finally {
        if (installButton) {
            installButton.disabled = false;
            installButton.textContent = originalText;
        }
    }
}

async function setup2fa() {
    try {
        // 1. Get Secret & QR
        const res = await fetch(`${API_BASE}/auth/2fa/setup`, {
            method: 'POST',
            headers: getHeaders()
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Setup failed');
        const setupSecret = String(data.secret || '').trim();
        if (!setupSecret) throw new Error('Setup failed: missing secret from server');

        const { panel, close } = openSysModal({
            title: 'Setup 2FA',
            description: 'Scan this QR code with your authenticator app (Google Authenticator, Authy, Aegis).',
            confirmLabel: 'Verify & Enable',
            bodyHtml: `
                <img src="${escapeHtml(String(data.qr_code || ''))}" style="width: 200px; height: 200px; margin: 0 auto 1.5rem; display: block; background: white; padding: 10px; border-radius: 8px;" onerror="this.style.display='none';">
                <div class="setting-group" style="text-align: left;">
                    <label class="setting-label" for="tfa-verify-code">Verification Code</label>
                    <input type="text" id="tfa-verify-code" data-paste placeholder="6-digit code" style="width: 100%;">
                </div>
            `,
            onConfirm: async ({ confirmBtn }) => {
                const code = panel.querySelector('#tfa-verify-code')?.value;
                confirmBtn.disabled = true;
                confirmBtn.textContent = 'Verifying…';
                try {
                    const verifyRes = await fetch(`${API_BASE}/auth/2fa/verify-setup`, {
                        method: 'POST',
                        headers: getHeaders(),
                        body: JSON.stringify({ secret: setupSecret, code })
                    });
                    const vData = await verifyRes.json();
                    if (!verifyRes.ok) throw new Error(vData.error || 'Verification failed');

                    close();
                    if (window.showToast) window.showToast('Two-Factor Authentication enabled successfully!', 'success');
                    fetch2faStatus();
                } catch (err) {
                    showError(err.message);
                    confirmBtn.disabled = false;
                    confirmBtn.textContent = 'Verify & Enable';
                }
            }
        });
        panel.querySelector('#tfa-verify-code')?.focus();
    } catch (e) {
        showError(e.message);
    }
}

async function disable2fa() {
    const password = await window.showPrompt('Disable 2FA\nPlease enter your root password to continue.', {
        type: 'password',
        label: 'Root Password',
        placeholder: 'Current root password',
        confirmLabel: 'Disable 2FA'
    });
    if (!password) return;

    try {
        const res = await fetch(`${API_BASE}/auth/2fa/disable`, {
            method: 'POST',
            headers: getHeaders(),
            body: JSON.stringify({ password })
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Failed to disable 2FA');

        if (window.showToast) window.showToast('2FA has been disabled.', 'success');
        fetch2faStatus();
    } catch (e) {
        showError(e.message);
    }
}

// --- Watchdog Management ---

async function fetchWatchdogStatus() {
    try {
        const res = await fetch(`${API_BASE}/watchdog/status`, { headers: getHeaders() });
        const data = await res.json();
        if (!res.ok) return;

        renderWatchdog(data);
    } catch (e) {
        console.error('Watchdog fetch error:', e);
    }
}

function renderWatchdog(data) {
    if (!els.watchdogList) return;

    // Services
    els.watchdogList.innerHTML = '';
    data.services.forEach(svc => {
        const item = document.createElement('div');
        item.className = 'list-item';
        item.innerHTML = `
            <span>${escapeHtml(svc.label)} <small style="color:var(--text-secondary); margin-left:8px;">${escapeHtml(svc.name)}</small></span>
            <span class="status-badge" style="border:none; background:transparent; padding:0;">
                <span class="status-dot" style="background:${svc.active ? 'var(--accent-success)' : (svc.enabled === false ? 'var(--text-tertiary)' : 'var(--accent-danger)')};"></span>
                <span>${svc.active ? 'Running' : (svc.enabled === false ? 'Off' : 'Stopped')}</span>
            </span>
        `;
        els.watchdogList.appendChild(item);
    });

    // Last Run
    if (data.last_check) {
        const date = new Date(data.last_check);
        els.watchdogLastRun.textContent = `Last checked at ${date.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}.`;
    }

    // Recoveries
    if (data.recoveries && data.recoveries.length > 0) {
        els.watchdogRecoveryLog.style.display = 'block';
        els.watchdogRecoveryItems.innerHTML = '';
        data.recoveries.forEach(rec => {
            const date = new Date(rec.timestamp);
            const item = document.createElement('div');
            item.className = 'list-item';
            item.style.fontSize = '0.8rem';
            item.innerHTML = `
                <div style="display:flex; flex-direction:column;">
                    <span style="font-weight:600;">${escapeHtml(rec.label)}</span>
                    <span style="color:var(--text-secondary);">${escapeHtml(date.toLocaleString())}</span>
                    ${rec.error ? `<span style="color:var(--text-secondary); font-size:0.75rem;">${escapeHtml(rec.error)}</span>` : ''}
                </div>
                <span style="color:${rec.recovered ? 'var(--accent-success)' : 'var(--accent-warning)'}; font-weight:600;">
                    ${rec.recovered ? 'Restarted' : 'Could not restart'}
                </span>
            `;
            els.watchdogRecoveryItems.appendChild(item);
        });
    } else {
        els.watchdogRecoveryLog.style.display = 'none';
    }
}

async function runWatchdogCheck() {
    els.watchdogCheckBtn.disabled = true;
    els.watchdogCheckBtn.textContent = 'Checking…';
    try {
        const res = await fetch(`${API_BASE}/watchdog/check`, {
            method: 'POST',
            headers: getHeaders()
        });
        const data = await res.json();
        if (res.ok) {
            renderWatchdog({
                services: data.services,
                last_check: data.last_check,
                recoveries: [] // Fetch full status next to get log
            });
            await fetchWatchdogStatus();
            if (window.showToast) window.showToast('System health check complete.', 'success');
        }
    } catch (e) {
        console.error(e);
    } finally {
        els.watchdogCheckBtn.disabled = false;
        els.watchdogCheckBtn.textContent = 'Check now';
    }
}

// --- Tab switching ---

function renderClock() {
    if (els.timeDisplay) els.timeDisplay.textContent = new Date().toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

// Old addresses (system.html#network, #alerts, ...) open the section that now holds them.
const TAB_ALIASES = {
    network: 'general', time: 'general',
    alerts: 'notifications', link: 'remote',
    hardware: 'power', logs: 'diagnostics', ssh: 'terminal',
};
// Where to scroll inside a section when the old address pointed at a part of it.
const TAB_ANCHORS = {};
// Sections that moved to another page: graphics cards are on the Apps page now.
const MOVED = { graphics: 'apps.html#graphics', gpu: 'apps.html#graphics' };

function setupTabs() {
    const tabBtns = Array.from(document.querySelectorAll('.tab-btn[data-tab]'));
    const tabPanels = document.querySelectorAll('.tab-panel');

    const show = (name) => {
        const btn = tabBtns.find((b) => b.dataset.tab === name);
        if (!btn) return false;
        tabBtns.forEach(b => b.classList.remove('active'));
        tabPanels.forEach(p => p.classList.remove('active'));
        btn.classList.add('active');
        document.getElementById(`tab-${name}`)?.classList.add('active');
        // Panels that poll (Remote access) start when they are opened.
        document.dispatchEvent(new CustomEvent('settings-tab', { detail: name }));
        return true;
    };

    tabBtns.forEach(btn => {
        btn.addEventListener('click', () => {
            show(btn.dataset.tab);
            // Keep the section in the URL (system.html#security), like Storage does.
            history.replaceState(null, '', `#${btn.dataset.tab}`);
        });
    });

    const fromHash = () => {
        const raw = window.location.hash.slice(1);
        if (MOVED[raw]) { window.location.replace(MOVED[raw]); return; }
        const name = TAB_ALIASES[raw] || raw;
        if (!show(name)) return;
        const anchor = TAB_ANCHORS[raw];
        if (anchor && anchor !== `tab-${name}`) setTimeout(() => document.getElementById(anchor)?.scrollIntoView({ block: 'start' }), 60);
    };
    fromHash();
    window.addEventListener('hashchange', fromHash);
}

document.addEventListener('DOMContentLoaded', () => {
    setupTabs();

    setInterval(renderClock, 15000);

    fetchSettings();
    renderClock();
    document.getElementById('ntp-toggle')?.addEventListener('change', async (e) => {
        const want = e.target.checked;
        e.target.disabled = true;
        const ok = await updateTimeSettings(currentTimeSettings.timezone, want);
        if (!ok) e.target.checked = !want;
        e.target.disabled = false;
    });

    document.getElementById('change-hostname-btn')?.addEventListener('click', openHostnameModal);
    document.getElementById('change-time-btn')?.addEventListener('click', openTimeModal);
    document.getElementById('configure-telegram-btn')?.addEventListener('click', openTelegramModal);
    document.getElementById('configure-ups-btn')?.addEventListener('click', openUpsModal);

    document.getElementById('reboot-btn')?.addEventListener('click', () => sendPowerAction('reboot'));
    document.getElementById('shutdown-btn')?.addEventListener('click', () => sendPowerAction('shutdown'));

    els.tfaEnableBtn?.addEventListener('click', setup2fa);
    els.tfaInstallBtn?.addEventListener('click', install2faLibrary);
    els.tfaDisableBtn?.addEventListener('click', disable2fa);
    els.sshEnableBtn?.addEventListener('click', () => setSshAccess(true));
    els.sshDisableBtn?.addEventListener('click', () => setSshAccess(false));
    document.getElementById('ssh-save-settings')?.addEventListener('click', () => saveSshSettings(undefined));
    els.watchdogCheckBtn?.addEventListener('click', runWatchdogCheck);

    // Poll watchdog and UPS status periodically
    setInterval(fetchWatchdogStatus, 30000);
    setInterval(fetchUpsSettings, 30000);
});
