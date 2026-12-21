// AlvaOS dashboard: the calm overview.
//
// One status line answers "is it fine, and what do I do next?". Four cards
// (storage, backup, apps, updates) each lead to their page. Live resources are
// small and quiet, with history and hardware details one click away.
//
// Everything the status line says comes from a list of "issues" that the cards
// report. Each issue has a level, one sentence and the page where it is fixed:
//   bad   - action is required now (the only level that is red)
//   warn  - worth a look soon
//   setup - a next step on a NAS that is not fully set up yet (calm blue)
//   info  - good to know, e.g. an update is ready
(function () {
    const API = '/api/v1';
    const SYSTEM_POLL_MS = 5000;
    const SYSTEM_POLL_HIDDEN_MS = 30000;
    const SLOW_POLL_MS = 30000;
    const SLOW_POLL_HIDDEN_MS = 120000;
    const HISTORY_KEY = 'alvaos_dashboard_history_v2';
    const HISTORY_MAX = 120;
    const LEVEL_ORDER = { bad: 0, warn: 1, setup: 2, info: 3 };

    const esc = (v) => window.escapeHtml(v);
    const issues = {};          // source -> [issue]
    let lastUpdated = 0;
    function showUpdated() {
        if (!lastUpdated) return;
        const minutes = Math.floor((Date.now() - lastUpdated) / 60000);
        setText('last-update', minutes < 1 ? 'just now' : (minutes === 1 ? '1 minute ago' : `${minutes} minutes ago`));
    }
    setInterval(showUpdated, 30000);
    let lastSystem = null;      // last /system/info payload
    let lastCounters = null;    // { ts, net, disk } for rate calculation
    let history = [];
    let systemTimer = null;
    let slowTimer = null;
    let systemBusy = false;
    let slowBusy = false;
    let slowLoaded = false;     // no verdict before alerts, backup and apps are known

    // ── Small helpers ────────────────────────────────────────────────────────

    function $(id) { return document.getElementById(id); }

    function setText(id, value) {
        const el = $(id);
        if (el) el.textContent = value;
    }

    function plural(n, one, many) {
        return `${n} ${n === 1 ? one : (many || `${one}s`)}`;
    }

    function num(value) {
        const n = Number(value);
        return Number.isFinite(n) ? n : null;
    }

    function formatBytes(bytes) {
        return window.alvaosFormatBytes(Number(bytes) || 0);
    }

    function formatGb(gb) {
        return formatBytes((Number(gb) || 0) * 1024 ** 3);
    }

    function formatRate(bytesPerSec) {
        if (bytesPerSec === null) return '-';
        if (bytesPerSec < 1000) return 'idle';
        return `${formatBytes(bytesPerSec)}/s`;
    }

    function formatUptime(hours) {
        const total = Math.max(0, Number(hours) || 0);
        const days = Math.floor(total / 24);
        const rest = Math.floor(total % 24);
        if (days > 0) return `${plural(days, 'day')}${rest ? `, ${plural(rest, 'hour')}` : ''}`;
        if (rest > 0) return plural(rest, 'hour');
        return 'less than an hour';
    }

    // "2 hours ago", "yesterday at 02:00", "on 3 Sep"
    function timeAgo(value) {
        const t = new Date(value).getTime();
        if (!Number.isFinite(t)) return '';
        const sec = Math.round((Date.now() - t) / 1000);
        if (sec < 60) return 'just now';
        const min = Math.round(sec / 60);
        if (min < 60) return `${plural(min, 'minute')} ago`;
        const hours = Math.round(min / 60);
        if (hours < 24) return `${plural(hours, 'hour')} ago`;
        const days = Math.round(hours / 24);
        if (days === 1) return 'yesterday';
        if (days < 14) return `${days} days ago`;
        return `on ${new Date(t).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}`;
    }

    // "today at 02:00", "tomorrow at 02:00", "on Mon 6 Oct"
    function whenNext(value) {
        const d = new Date(value);
        if (!Number.isFinite(d.getTime())) return '';
        const time = d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
        const startOfDay = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
        const dayDiff = Math.round((startOfDay(d) - startOfDay(new Date())) / 86400000);
        if (d.getTime() < Date.now()) return 'soon';
        if (dayDiff === 0) return `today at ${time}`;
        if (dayDiff === 1) return `tomorrow at ${time}`;
        return `on ${d.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' })}`;
    }

    function safeRoute(route) {
        const value = String(route || '').trim();
        return /^[a-z0-9_-]+\.html(#[a-z0-9=_-]*)?$/i.test(value) ? value : '';
    }

    const TIMEOUT_MS = 15000;   // no answer after this is "could not check", never a spinner for ever

    function fetchWithTimeout(url) {
        const signal = window.AbortSignal && AbortSignal.timeout ? AbortSignal.timeout(TIMEOUT_MS) : undefined;
        return fetch(url, { signal });
    }

    async function getJson(path) {
        try {
            const response = await fetchWithTimeout(`${API}${path}`);
            if (response.status === 401) {
                window.location.href = '/login.html';
                return null;
            }
            if (!response.ok) return null;
            return await response.json();
        } catch (_error) {
            return null;
        }
    }

    function renderIcons(root) {
        if (window.renderAlvaIcons) window.renderAlvaIcons(root);
    }

    function icon(name) {
        return window.alvaIcon ? window.alvaIcon(name, '', 'aria-hidden="true"') : '';
    }

    // ── Cards ────────────────────────────────────────────────────────────────

    // state: ok | warn | bad | setup | neutral | loading | unknown
    function setCard(key, { state, label, value, sub, listHtml, action }) {
        const card = $(`card-${key}`);
        if (!card) return;
        card.dataset.state = state;
        setText(`card-${key}-state`, label);
        if (value !== undefined) setText(`card-${key}-value`, value);
        setText(`card-${key}-sub`, sub || '');
        const list = $(`card-${key}-list`);
        if (list && listHtml !== undefined) list.innerHTML = listHtml;
        // One short action on an empty card; the whole card is the link.
        const act = $(`card-${key}-action`);
        if (act) {
            act.hidden = !action;
            act.innerHTML = action ? `<span class="btn-secondary">${esc(action)}</span>` : '';
        }
    }

    function setIssues(source, list) {
        issues[source] = Array.isArray(list) ? list : [];
        renderStatusLine();
    }

    function renderStorage(system, alertsPayload) {
        // The backup disk is a pool too, but it is unplugged most of the time
        // and holds copies, not the files: it is shown on the Backup page.
        const pools = (Array.isArray(system?.storage_pools) ? system.storage_pools : []).filter((p) => !p.is_backup_disk);
        if (pools.length === 0) {
            $('card-storage').href = 'storage.html';
            setCard('storage', {
                state: 'setup',
                label: 'Not set up',
                value: 'No storage yet',
                listHtml: '',
                action: 'Set up storage',
            });
            setIssues('storage', [{
                level: 'setup',
                title: 'Next step: set up storage',
                detail: 'Choose the disks AlvaOS may use for your files.',
                href: 'storage.html',
                action: 'Set up storage',
            }]);
            return;
        }

        const mounted = pools.filter((p) => p.mounted && num(p.total_gb) !== null);
        const offline = pools.filter((p) => !p.mounted);
        const total = mounted.reduce((sum, p) => sum + p.total_gb, 0);
        const free = mounted.reduce((sum, p) => sum + (num(p.free_gb) || 0), 0);
        const fullest = mounted.reduce((max, p) => Math.max(max, num(p.percent) || 0), 0);

        // A missing or failing disk only shows up in the alerts, so read it from there.
        const answered = Array.isArray(alertsPayload?.alerts);
        const alerts = answered ? alertsPayload.alerts : [];
        const degraded = alerts.some((a) => /^pool-.*-degraded$/.test(String(a.id || '')));
        const failing = alerts.filter((a) => /^disk-.*-(smart|errors)$/.test(String(a.id || '')));
        const full = mounted.find((p) => (num(p.percent) || 0) >= 85 && (num(p.percent) || 0) === fullest);

        let state = 'ok';
        let label = 'Healthy';
        let href = 'storage.html';
        if (failing.some((a) => a.severity === 'critical')) {
            state = 'bad';
            label = 'Check disks';
            href = 'storage.html#disks';
        } else if (offline.length > 0 || degraded) {
            state = 'bad';
            label = degraded ? 'Disk missing' : 'Offline';
        } else if (fullest >= 95) {
            state = 'bad';
            label = 'Full';
        } else if (failing.length) {
            state = 'warn';
            label = 'Check disks';
            href = 'storage.html#disks';
        } else if (fullest >= 85) {
            state = 'warn';
            label = 'Almost full';
        } else if (!answered) {
            // Without the alerts a failing disk would go unnoticed: no "Healthy".
            state = 'unknown';
            label = 'Unknown';
        }
        if (full && (label === 'Full' || label === 'Almost full')) href = `storage.html#space=${encodeURIComponent(full.id)}`;
        $('card-storage').href = href;

        // One bar for everything: the numbers above it say the rest.
        const usedPct = total > 0 ? Math.max(0, Math.min(100, ((total - free) / total) * 100)) : 0;
        const barState = fullest >= 95 ? 'bad' : (fullest >= 85 ? 'warn' : '');
        const rows = mounted.length > 0
            ? `<div class="ov-bar" role="img" aria-label="${usedPct.toFixed(0)}% used"><span class="${barState}" style="width:${usedPct}%"></span></div>`
            : '';

        // Data checks (btrfs scrub): the most recent one over all pools, and
        // the worst thing any of them found.
        const checks = pools.map((p) => p.last_check).filter((c) => c && typeof c === 'object');
        const damaged = checks.some((c) => Number(c.uncorrectable) > 0);
        const repaired = checks.reduce((sum, c) => sum + (Number(c.errors) || 0), 0);
        const checkLine = damaged ? 'Damaged files found' : (repaired ? `${plural(repaired, 'problem')} repaired` : '');
        if (damaged && state !== 'bad') {
            state = 'bad';
            label = 'Damaged files';
        } else if (repaired && (state === 'ok' || state === 'unknown')) {
            state = 'warn';
            label = 'Check disks';
        }
        const checkHtml = checkLine
            ? `<div class="ov-row"><span class="ov-row-name"><span class="ov-dot ${damaged ? 'bad' : 'warn'}"></span>${esc(checkLine)}</span></div>`
            : '';

        setCard('storage', {
            state,
            label,
            value: mounted.length > 0 ? `${formatGb(free)} free of ${formatGb(total)}` : 'Storage is offline',
            sub: mounted.length > 0 ? '' : 'Your files cannot be reached right now.',
            listHtml: rows + checkHtml,
        });
        // Problems with pools come in through the alerts (with the right
        // wording and link), so the card adds no issues of its own here.
        setIssues('storage', []);
    }

    function renderBackup(statusPayload, buddyPayload) {
        if (!statusPayload) {
            setCard('backup', { state: 'unknown', label: 'Unknown', value: 'Could not check backups', listHtml: '' });
            setIssues('backup', []);
            return;
        }
        const status = statusPayload.status || {};
                const lastRun = status.pool_last_run_at;
        const nextRun = status.pool_next_run_at;
        const error = String(status.pool_last_error || '').trim();
        const found = [];

        let state = 'ok';
        let label = 'Protected';
        let value;
        let sub;
        let action;

        if (error) {
            state = 'bad';
            label = 'Failed';
            value = lastRun ? `Last backup failed ${timeAgo(lastRun)}` : 'The last backup failed';
            sub = '';
            found.push({ level: 'bad', title: 'The last backup did not finish', detail: 'Your files are not protected until it runs again.', href: 'backup.html', action: 'Open backup' });
        } else if (!lastRun && !nextRun) {
            state = 'setup';
            label = 'Not set up';
            value = 'No backups yet';
            sub = '';
            action = 'Set up backup';
            found.push({ level: 'setup', title: 'Next step: turn on backups', detail: 'Keep older versions of your files, and a copy at a friend\'s NAS.', href: 'backup.html', action: 'Set up backup' });
        } else {
            value = lastRun ? `Last backup ${timeAgo(lastRun)}` : 'First backup is scheduled';
            sub = nextRun ? `Next one ${whenNext(nextRun)}` : '';
            if (!nextRun) {
                state = 'neutral';
                label = 'Manual';
            }
        }

        setCard('backup', { state, label, value, sub, listHtml: '', action });
        setIssues('backup', found);
    }

    function isContainerForApp(container, appId) {
        const labels = String(container?.Labels || '');
        if (labels.includes(`com.docker.compose.project=alvaos-${appId}`)) return true;
        return String(container?.Names || '').split(',').some((n) => n.trim().includes(`alvaos-${appId}`));
    }

    // The Hub and AlvaOS Link: the two things people ask for first, so the dashboard says where they stand.
    function renderHub(hub) {
        if (!hub || hub.error) {
            setCard('hub', { state: 'unknown', label: 'Unknown', value: 'Could not check the Hub' });
            return;
        }
        if (!hub.enabled) {
            setCard('hub', { state: 'setup', label: 'Off', value: 'Not turned on', action: 'Turn on the Hub' });
            return;
        }
        const people = (hub.people || []).length;
        setCard('hub', hub.running
            ? { state: 'ok', label: 'On', value: people ? `${plural(people, 'person', 'people')} can use it` : 'Ready for your family', sub: people ? '' : 'Add the people who will use it.' }
            : { state: 'warn', label: 'Starting', value: 'The Hub is starting' });
    }

    function renderLink(link) {
        if (!link || link.error) {
            setCard('link', { state: 'unknown', label: 'Unknown', value: 'Could not check remote access' });
            return;
        }
        if (!link.available) {
            setCard('link', { state: 'warn', label: 'Not running', value: 'Remote access is not running' });
            return;
        }
        if (!link.enabled) {
            setCard('link', { state: 'neutral', label: 'Off', value: 'Only at home', action: 'Turn on' });
            return;
        }
        const peers = (link.peers || []).length;
        setCard('link', link.online
            ? { state: 'ok', label: 'On', value: 'Reachable from anywhere', sub: peers ? `${peers} ${peers === 1 ? 'device' : 'devices'} paired` : '' }
            : { state: 'warn', label: 'Connecting', value: 'Looking for the internet' });
    }

    function renderApps(appsPayload, containersPayload) {
        const apps = Array.isArray(appsPayload?.apps) ? appsPayload.apps : null;
        if (apps === null) {
            setCard('apps', { state: 'unknown', label: 'Unknown', value: 'Could not check apps', listHtml: '' });
            setIssues('apps', []);
            return;
        }
        if (apps.length === 0) {
            setCard('apps', { state: 'neutral', label: 'None yet', value: 'No apps installed', listHtml: '', action: 'Browse apps' });
            setIssues('apps', []);
            return;
        }

        const containers = Array.isArray(containersPayload?.containers) ? containersPayload.containers : null;
        const rows = apps.map((app) => {
            const id = String(app.app_id || '');
            const own = containers ? containers.filter((c) => isContainerForApp(c, id)) : [];
            const running = own.filter((c) => c?.State === 'running').length;
            let status = 'unknown';
            if (containers) {
                if (own.length > 0 && running === own.length) status = 'running';
                else if (running > 0) status = 'partial';
                else status = 'stopped';
            }
            return { id, name: app.name || id, status, update: app.update_available === true };
        });

        const running = rows.filter((r) => r.status === 'running').length;
        const stopped = rows.filter((r) => r.status === 'stopped').length;
        const partial = rows.filter((r) => r.status === 'partial');
        const updates = rows.filter((r) => r.update).length;

        // A stopped app is a choice, not a problem. Only an app that is half
        // running (one of its containers died) is worth a look.
        let state = 'ok';
        let label = `${running} of ${rows.length} running`;
        if (running === rows.length) label = 'All running';
        if (partial.length) {
            state = 'warn';
            label = 'Check';
        } else if (!containers) {
            state = 'unknown';
            label = 'Unknown';
        } else if (running === 0) {
            state = 'neutral';
            label = 'All stopped';
        }

        const parts = [];
        if (stopped) parts.push(`${stopped} stopped`);
        if (updates) parts.push(plural(updates, 'update') + ' ready');

        setCard('apps', {
            state,
            label,
            value: plural(apps.length, 'app') + ' installed',
            sub: containers ? parts.join(', ') : 'Could not check which apps are running.',
            listHtml: '',
        });
        setIssues('apps', partial.map((r) => ({
            level: 'warn',
            title: `${r.name} is not fully running`,
            detail: 'Part of the app stopped. Restarting it usually helps.',
            href: 'apps.html',
            action: 'Open apps',
        })));
    }

    // notifications.js stores the time of the last check that got an answer.
    function updateConfirmed() {
        const at = Number(localStorage.getItem('alvaos_update_last_check') || 0);
        return Date.now() - at < 24 * 3600 * 1000;
    }

    function renderUpdates(available, version) {
        const current = lastSystem?.version ? `AlvaOS ${lastSystem.version}` : 'AlvaOS';
        if (!available && !updateConfirmed()) {
            setCard('updates', updateWaitOver
                ? { state: 'unknown', label: 'Unknown', value: 'Not checked lately', sub: 'Open Updates to check.' }
                : { state: 'loading', label: 'Checking', value: '' });
            setIssues('updates', []);
            return;
        }
        if (available) {
            setCard('updates', {
                state: 'info',
                label: 'Ready',
                value: `${version ? `AlvaOS ${version}` : 'An update'} is ready`,
                action: 'Update',
            });
            // News, not a problem: the Updates card and the sidebar say it, the
            // headline keeps answering "is everything OK?".
            setIssues('updates', []);
        } else {
            setCard('updates', {
                state: 'ok',
                label: 'Up to date',
                value: `${current} is up to date`,
            });
            setIssues('updates', []);
        }
    }

    let updateWaitOver = false;

    // notifications.js decides whether an update is available and tells us.
    window.alvaosDashboardUpdates = renderUpdates;

    function alertsToIssues(payload) {
        const alerts = Array.isArray(payload?.alerts) ? payload.alerts : [];
        return alerts.map((a) => {
            const severity = String(a.severity || '').toLowerCase();
            let href = safeRoute(a.route);
            let action = a.action_label || 'Open';
            // Load alerts point at the dashboard itself: open the details instead.
            if (href === 'index.html') {
                href = '#live-resources';
                action = 'Show details';
            }
            return {
                level: severity === 'critical' ? 'bad' : (severity === 'warning' ? 'warn' : 'info'),
                title: a.title || 'Something needs a look',
                detail: a.message || '',
                href,
                action,
            };
        });
    }

    // ── Status line ──────────────────────────────────────────────────────────

    function allIssues() {
        return ['alerts', 'storage', 'backup', 'apps', 'updates']
            .flatMap((key) => issues[key] || [])
            .sort((a, b) => LEVEL_ORDER[a.level] - LEVEL_ORDER[b.level]);
    }

    // What could not be asked: said in the status line, with "Try again".
    function unanswered() {
        const retry = { level: 'warn', action: 'Try again', retry: true, href: '#' };
        if (!lastSystem) return { ...retry, title: 'Could not reach your NAS', detail: 'It may still be starting up.' };
        if (slowLoaded && !lastAlerts) return { ...retry, title: 'Could not check your NAS', detail: 'Problems may not be shown right now.' };
        return null;
    }

    function renderStatusLine() {
        const line = $('status-line');
        if (!line || (!lastSystem && !systemFailed) || (lastSystem && !slowLoaded)) return;

        const unknown = unanswered();
        const list = unknown ? [unknown, ...allIssues()].sort((a, b) => LEVEL_ORDER[a.level] - LEVEL_ORDER[b.level]) : allIssues();
        const top = list[0];
        const iconEl = $('status-line-icon');
        const action = $('status-line-action');
        const host = lastSystem?.network?.hostname || 'Your NAS';

        let level = 'ok';
        let iconName = 'circle-check-big';
        if (top) {
            level = top.level;
            iconName = { bad: 'circle-alert', warn: 'triangle-alert', setup: 'circle-arrow-up', info: 'info' }[top.level] || 'info';
        }
        line.dataset.level = level;
        iconEl.innerHTML = icon(iconName);
        renderIcons(iconEl);

        if (!top) {
            setText('status-line-title', 'Everything is fine');
            setText('status-line-sub', 'Nothing needs your attention.');
            action.hidden = true;
        } else {
            setText('status-line-title', top.title);
            setText('status-line-sub', top.detail || `${host} is running. Everything else is fine.`);
            if (top.href) {
                action.hidden = false;
                action.href = top.href;
                action.onclick = top.retry ? (event) => { event.preventDefault(); refresh(); } : null;
                action.textContent = top.action || 'Open';
                action.className = `status-line-action ${top.level === 'bad' ? 'btn-primary' : 'btn-secondary'}`;
            } else {
                action.hidden = true;
            }
        }

        const more = $('status-more');
        // One next step is enough: the others are in "Getting started".
        const rest = list.slice(1).filter((issue) => issue.level !== 'setup').slice(0, 4);
        if (rest.length === 0) {
            more.hidden = true;
            more.innerHTML = '';
        } else {
            more.hidden = false;
            more.innerHTML = rest.map((issue) => `
                <li class="status-more-item" data-level="${issue.level}">
                    <span class="ov-dot ${issue.level === 'bad' ? 'bad' : (issue.level === 'warn' ? 'warn' : 'info')}"></span>
                    <span class="status-more-title">${esc(issue.title)}</span>
                    ${issue.href ? `<a href="${esc(issue.href)}">${esc(issue.action || 'Open')}</a>` : ''}
                </li>`).join('')
                + (list.length > 5 ? `<li class="status-more-item status-more-count">and ${list.length - 5} more</li>` : '');
        }

        // The brand block in the sidebar follows the status line.
        if (window.alvaosBrandStatus) window.alvaosBrandStatus(level);
    }

    // ── Live resources ───────────────────────────────────────────────────────

    function loadHistory() {
        try {
            const parsed = JSON.parse(localStorage.getItem(HISTORY_KEY) || '[]');
            const cutoff = Date.now() - 4 * 3600 * 1000;
            history = Array.isArray(parsed) ? parsed.filter((s) => s && s.ts >= cutoff).slice(-HISTORY_MAX) : [];
        } catch (_error) {
            history = [];
        }
    }

    function saveHistory() {
        try { localStorage.setItem(HISTORY_KEY, JSON.stringify(history.slice(-HISTORY_MAX))); } catch (_error) { /* quota */ }
    }

    function sparkPath(values, min, max) {
        const pts = values.map((v, i) => [i, v]).filter(([, v]) => Number.isFinite(v));
        if (pts.length < 2) return '';
        const span = Math.max(max - min, 0.0001);
        const xDiv = Math.max(values.length - 1, 1);
        return pts.map(([i, v], n) => {
            const x = (i / xDiv) * 100;
            const y = 30 - Math.max(0, Math.min(1, (v - min) / span)) * 28 - 1;
            return `${n ? 'L' : 'M'}${x.toFixed(2)} ${y.toFixed(2)}`;
        }).join(' ');
    }

    function renderSpark(key, values, { min, max, format }) {
        const finite = values.filter(Number.isFinite);
        const latest = finite.length ? finite[finite.length - 1] : null;
        setText(`history-${key}-current`, latest === null ? 'n/a' : format(latest));
        const lo = min ?? (finite.length ? Math.min(...finite) : 0);
        const hi = max ?? (finite.length ? Math.max(...finite, lo + 1) : 1);
        const path = $(`history-${key}-path`);
        if (path) path.setAttribute('d', sparkPath(values, lo, hi));
    }

    function renderHistory() {
        if (!$('live-resources')?.open) return;
        const s = history.slice(-HISTORY_MAX);
        renderSpark('cpu', s.map((x) => x.cpu), { min: 0, max: 100, format: (v) => `${v.toFixed(0)} %` });
        renderSpark('mem', s.map((x) => x.mem), { min: 0, max: 100, format: (v) => `${v.toFixed(0)} %` });
        const net = s.map((x) => x.net);
        const netPeak = Math.max(0, ...net.filter(Number.isFinite));
        renderSpark('net', net, { min: 0, max: Math.max(netPeak * 1.25, 100000), format: (v) => formatRate(v) });
    }

    function rate(prev, next, seconds) {
        if (prev === null || next === null || seconds <= 0 || next < prev) return null;
        return (next - prev) / seconds;
    }

    function renderLive(data) {
        const cpu = num(data?.cpu?.usage_percent) || 0;
        const mem = num(data?.memory?.percent) || 0;
        const temp = num(data?.cpu?.temperature_c);

        setText('live-cpu', `${cpu.toFixed(0)} %`);
        setText('live-mem', `${mem.toFixed(0)} %`);

        const io = data?.io || {};
        const now = Date.now();
        const counters = {
            ts: now,
            rx: num(io.net_bytes_recv), tx: num(io.net_bytes_sent),
            rd: num(io.disk_read_bytes), wr: num(io.disk_write_bytes),
        };
        let netRate = null;
        if (lastCounters) {
            const sec = (now - lastCounters.ts) / 1000;
            const rx = rate(lastCounters.rx, counters.rx, sec);
            const tx = rate(lastCounters.tx, counters.tx, sec);
            const rd = rate(lastCounters.rd, counters.rd, sec);
            const wr = rate(lastCounters.wr, counters.wr, sec);
            if (rx !== null && tx !== null) {
                netRate = rx + tx;
                setText('live-net', formatRate(netRate));
            }
            if (rd !== null && wr !== null) {
                setText('live-disk', formatRate(rd + wr));
            }
        }
        lastCounters = counters;

        history.push({ ts: now, cpu, mem, net: netRate, temp });
        if (history.length > HISTORY_MAX) history = history.slice(-HISTORY_MAX);
        saveHistory();
        renderHistory();

        // Details
        setText('hostname', data?.network?.hostname || '-');
        if (window.alvaosBrandName) window.alvaosBrandName(data?.network?.hostname);
        setText('ip-address', data?.network?.ip_address || '-');
        setText('uptime', formatUptime(data?.system?.uptime_hours));
        setText('cpu-model', String(data?.cpu?.model || '-').replace(/\((R|TM)\)/gi, '').replace(/\s+/g, ' ').trim());
        setText('cpu-cores', `${data?.cpu?.cores ?? '-'} / ${data?.cpu?.threads ?? '-'}`);
        setText('mem-detail', formatGb(data?.memory?.total_gb));
        setText('os-version', data?.system?.os || '-');
        setText('alvaos-version', data?.version || '-');
        lastUpdated = Date.now();
        showUpdated();
    }

    // ── Polling ──────────────────────────────────────────────────────────────

    let lastAlerts = null;

    let systemFailed = false;

    // No answer from the NAS: say so instead of leaving "Checking" and "Loading" up.
    function systemUnreachable() {
        if (lastSystem) return;
        systemFailed = true;
        for (const key of ['storage', 'backup', 'apps', 'hub', 'link', 'updates']) {
            if ($(`card-${key}`)?.dataset.state === 'loading') setCard(key, { state: 'unknown', label: 'Unknown', value: 'Could not check' });
        }
        renderStatusLine();
    }

    async function pollSystem() {
        if (systemBusy) return;
        systemBusy = true;
        try {
            let response;
            try {
                response = await fetchWithTimeout(`${API}/system/info`);
            } catch (_error) {
                systemUnreachable();
                if (window.handleConnectionError) window.handleConnectionError();
                return;
            }
            if (response.status === 401) {
                window.location.href = '/login.html';
                return;
            }
            const data = response.ok ? await response.json().catch(() => null) : null;
            if (!data) {
                systemUnreachable();
                return;
            }
            lastSystem = data;
            systemFailed = false;
            renderLive(data);
            renderStorage(data, lastAlerts);
        } finally {
            systemBusy = false;
        }
    }

    async function pollSlow() {
        if (slowBusy) return;
        slowBusy = true;
        try {
            const [alerts, backup, buddy, apps, containers, hub, link] = await Promise.all([
                getJson('/alerts'),
                getJson('/backup/status'),
                getJson('/backup/pairing/status'),
                getJson('/apps/installed'),
                getJson('/containers'),
                getJson('/hub'),
                getJson('/link'),
            ]);
            lastAlerts = alerts;
            setIssues('alerts', alertsToIssues(alerts));
            if (lastSystem) renderStorage(lastSystem, alerts);
            renderBackup(backup, buddy);
            renderApps(apps, containers);
            renderHub(hub);
            renderLink(link);
            slowLoaded = true;
            renderStatusLine();
        } finally {
            slowBusy = false;
        }
    }

    function hidden() { return document.visibilityState === 'hidden'; }

    function scheduleSystem(delay) {
        clearTimeout(systemTimer);
        systemTimer = setTimeout(async () => {
            await pollSystem();
            scheduleSystem();
        }, delay ?? (hidden() ? SYSTEM_POLL_HIDDEN_MS : SYSTEM_POLL_MS));
    }

    function scheduleSlow(delay) {
        clearTimeout(slowTimer);
        slowTimer = setTimeout(async () => {
            await pollSlow();
            scheduleSlow();
        }, delay ?? (hidden() ? SLOW_POLL_HIDDEN_MS : SLOW_POLL_MS));
    }

    async function refresh() {
        await pollSystem();
        await pollSlow();
    }

    window.alvaosDashboardRefresh = refresh;

    async function start() {
        if (!$('status-line')) return;
        if (!localStorage.getItem('alvaos_token')) return; // app.js redirects to login

        loadHistory();
        const live = $('live-resources');
        live.addEventListener('toggle', renderHistory);
        // Alerts about load link to "#live-resources": open the details there.
        const openFromHash = () => {
            if (window.location.hash === '#live-resources') {
                live.open = true;
                live.scrollIntoView({ behavior: 'smooth', block: 'start' });
            }
        };
        window.addEventListener('hashchange', openFromHash);

        // Until notifications.js reports, assume the cached answer.
        renderUpdates(localStorage.getItem('alvaos_update_available') === 'true',
            localStorage.getItem('alvaos_update_version') || '');

        setTimeout(() => {
            updateWaitOver = true;
            if ($('card-updates').dataset.state === 'loading') renderUpdates(false, '');
        }, 20000);
        await pollSystem();
        renderUpdates(localStorage.getItem('alvaos_update_available') === 'true',
            localStorage.getItem('alvaos_update_version') || '');
        await pollSlow();
        openFromHash();
        scheduleSystem();
        scheduleSlow();

        document.addEventListener('visibilitychange', () => {
            if (hidden()) {
                scheduleSystem();
                scheduleSlow();
            } else {
                scheduleSystem(300);
                scheduleSlow(600);
            }
        });
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', start);
    } else {
        start();
    }
})();
