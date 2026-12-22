// Monitoring: load, traffic and temperatures over the last hours, and what the
// machine is. The NAS keeps a sample every half minute (/system/history); what
// happens while the page is open is added to the end of each graph.
(function () {
    const API = '/api/v1';
    const LIVE_MS = 5000;
    const HISTORY_MS = 60000;
    const SPAN_MS = 6 * 3600 * 1000;

    const $ = (id) => document.getElementById(id);
    const num = (v) => (v === null || v === undefined || !Number.isFinite(Number(v)) ? null : Number(v));
    const esc = (v) => window.escapeHtml(v);
    const bytes = (v) => window.alvaosFormatBytes(Number(v) || 0);
    const rate = (v) => (v === null ? '-' : (v < 1000 ? 'idle' : `${bytes(v)}/s`));
    const percent = (v) => (v === null ? '-' : `${v.toFixed(0)} %`);
    const degrees = (v) => (v === null ? '-' : `${v.toFixed(0)} °C`);
    const clock = (ts) => new Date(ts).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });

    const CHARTS = {
        cpu: { keys: ['cpu'], max: () => 100, format: percent },
        mem: { keys: ['mem'], max: () => 100, format: percent },
        net: { keys: ['net_rx', 'net_tx'], max: (peak) => Math.max(peak * 1.15, 100000), format: rate },
        disk: { keys: ['disk_read', 'disk_write'], max: (peak) => Math.max(peak * 1.15, 100000), format: rate },
        temp: { keys: ['temp'], max: (peak) => Math.max(Math.ceil((peak + 10) / 10) * 10, 60), format: degrees },
    };

    let server = [];    // samples the NAS kept
    let live = [];      // samples seen by this page since the last kept one
    let last = null;    // counters of the previous live reading

    function points() {
        const after = server.length ? server[server.length - 1].ts : 0;
        const from = Date.now() - SPAN_MS;
        return server.concat(live.filter((s) => s.ts > after)).filter((s) => s.ts >= from);
    }

    function draw(id) {
        const chart = CHARTS[id];
        const plot = $(`${id}-plot`);
        const data = points();
        const values = data.flatMap((s) => chart.keys.map((k) => num(s[k]))).filter((v) => v !== null);
        const newest = data[data.length - 1] || {};
        // A speed needs two readings: until then, the latest one that has it.
        chart.keys.forEach((k, i) => {
            const known = num(newest[k]) === null ? [...data].reverse().find((s) => num(s[k]) !== null) : newest;
            $(`${id}-now-${i}`).textContent = chart.format(num(known?.[k]));
        });

        if (data.length < 2 || values.length < 2) {
            plot.innerHTML = `<div class="mon-empty">${id === 'temp' && data.length > 1 ? 'This machine reports no processor temperature.' : 'Collecting…'}</div>`;
            $(`${id}-max`).textContent = '';
            $(`${id}-from`).textContent = '';
            $(`${id}-to`).textContent = '';
            plot.hover = null;
            return;
        }

        const peak = Math.max(...values);
        const max = chart.max(peak);
        const start = data[0].ts;
        const span = Math.max(data[data.length - 1].ts - start, 1);
        const x = (s) => ((s.ts - start) / span) * 100;
        const paths = chart.keys.map((k, i) => {
            let pen = 'M';
            const d = data.map((s) => {
                const v = num(s[k]);
                if (v === null) { pen = 'M'; return ''; }
                const step = `${pen}${x(s).toFixed(2)} ${(100 - Math.min(v / max, 1) * 100).toFixed(2)}`;
                pen = 'L';
                return step;
            }).join('');
            return `<path class="${i ? 'second' : ''}" d="${d}"/>`;
        }).join('');
        plot.innerHTML = `<svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">${paths}</svg>`;
        plot.hover = { data, x };
        // Graphs of speeds scale to what happened, so say what the top line is.
        $(`${id}-max`).textContent = id === 'net' || id === 'disk' ? `${bytes(max)}/s` : chart.format(max);
        $(`${id}-from`).textContent = clock(start);
        $(`${id}-to`).textContent = 'Now';
        const peakText = chart.format(peak);
        plot.setAttribute('aria-label', `${$(`${id}-title`).textContent} from ${clock(start)} to now, highest ${peakText}`);
    }

    function hover(id, event) {
        const plot = $(`${id}-plot`);
        plot.querySelectorAll('.mon-cross, .mon-tip').forEach((el) => el.remove());
        if (!plot.hover) return;
        const box = plot.getBoundingClientRect();
        const at = ((event.clientX - box.left) / box.width) * 100;
        const { data, x } = plot.hover;
        const near = data.reduce((best, s) => (Math.abs(x(s) - at) < Math.abs(x(best) - at) ? s : best), data[0]);
        const chart = CHARTS[id];
        const names = [...plot.parentElement.querySelectorAll('.mon-legend span')].map((el) => el.firstChild.nextSibling.textContent.trim());
        const cross = document.createElement('div');
        cross.className = 'mon-cross';
        cross.style.left = `${x(near)}%`;
        const tip = document.createElement('div');
        tip.className = 'mon-tip';
        tip.innerHTML = `<div>${esc(clock(near.ts))}</div>` + chart.keys
            .map((k, i) => `<div>${names[i] ? `${esc(names[i])} ` : ''}<strong>${esc(chart.format(num(near[k])))}</strong></div>`).join('');
        plot.append(cross, tip);
        const left = (x(near) / 100) * box.width;
        tip.style.left = `${Math.max(0, Math.min(left + 8, box.width - tip.offsetWidth))}px`;
    }

    function drawAll() { Object.keys(CHARTS).forEach(draw); }

    async function getJson(path) {
        try {
            const signal = window.AbortSignal && AbortSignal.timeout ? AbortSignal.timeout(15000) : undefined;
            const response = await fetch(`${API}${path}`, { signal });
            if (response.status === 401) { window.location.href = '/login.html'; return null; }
            return response.ok ? await response.json() : null;
        } catch (_error) {
            return null;
        }
    }

    function uptime(hours) {
        const total = Math.max(0, Number(hours) || 0);
        const days = Math.floor(total / 24);
        const rest = Math.floor(total % 24);
        const n = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;
        if (days) return `${n(days, 'day')}${rest ? `, ${n(rest, 'hour')}` : ''}`;
        return rest ? n(rest, 'hour') : 'less than an hour';
    }

    function about(data) {
        const set = (id, value) => { $(id).textContent = value || '-'; };
        set('hostname', data.network?.hostname);
        set('ip-address', data.network?.ip_address);
        set('alvaos-version', data.version);
        set('uptime', uptime(data.system?.uptime_hours));
        set('cpu-model', String(data.cpu?.model || '').replace(/\((R|TM)\)/gi, '').replace(/\s+/g, ' ').trim());
        set('cpu-cores', `${data.cpu?.cores ?? '-'} / ${data.cpu?.threads ?? '-'}`);
        set('mem-detail', data.memory?.total_gb ? bytes(data.memory.total_gb * 1024 ** 3) : '');
        set('os-version', [data.system?.os, data.system?.os_version].filter(Boolean).join(' '));
        if (window.alvaosBrandName) window.alvaosBrandName(data.network?.hostname);
    }

    function addLive(data) {
        const now = Date.now();
        const io = data.io || {};
        const perSecond = (key) => {
            const before = num(last?.io?.[key]);
            const after = num(io[key]);
            const seconds = last ? (now - last.ts) / 1000 : 0;
            return before === null || after === null || seconds <= 0 || after < before ? null : (after - before) / seconds;
        };
        const sample = {
            ts: now,
            cpu: num(data.cpu?.usage_percent),
            mem: num(data.memory?.percent),
            temp: num(data.cpu?.temperature_c),
            net_rx: perSecond('net_bytes_recv'), net_tx: perSecond('net_bytes_sent'),
            disk_read: perSecond('disk_read_bytes'), disk_write: perSecond('disk_write_bytes'),
        };
        last = { ts: now, io };
        live.push(sample);
        if (live.length > 720) live.shift();
    }

    let shown = false;

    async function loadSystem() {
        const data = await getJson('/system/info');
        const failure = $('mon-failure');
        if (!data) {
            if (!shown && window.renderLoadFailure) {
                $('mon-grid').hidden = true;
                failure.hidden = false;
                window.renderLoadFailure(failure, { title: 'Could not reach your NAS', onRetry: loadSystem });
            }
            return;
        }
        shown = true;
        failure.hidden = true;
        $('mon-grid').hidden = false;
        about(data);
        addLive(data);
        drawAll();
    }

    async function loadHistory() {
        const data = await getJson('/system/history');
        if (Array.isArray(data?.samples)) {
            server = data.samples;
            drawAll();
        }
    }

    // Asked once. The NAS does not wake a sleeping disk for this: it says "Asleep".
    async function loadDiskTemps() {
        const data = await getJson('/system/disk-temps');
        const disks = (data?.disks || []).filter((d) => d.asleep || num(d.temp) !== null);
        const list = $('temp-list');
        list.hidden = disks.length === 0;
        list.innerHTML = disks.map((d) => `<li><span>${esc(d.model || d.name)}</span><span>${d.asleep ? 'Asleep' : esc(degrees(num(d.temp)))}</span></li>`).join('');
    }

    async function loadGraphics() {
        const data = await getJson('/system/gpu/stats');
        const cards = data?.cards || [];
        $('gpu-card').hidden = cards.length === 0;
        $('gpu-list').innerHTML = cards.map((card) => {
            const facts = [
                num(card.usage) === null ? '' : `${percent(num(card.usage))} busy`,
                num(card.vram_total) === null || num(card.vram_used) === null ? '' : `${bytes(card.vram_used)} of ${bytes(card.vram_total)}`,
                num(card.temp_c) === null ? '' : degrees(num(card.temp_c)),
                num(card.power_w) === null ? '' : `${Number(card.power_w).toFixed(0)} W`,
            ].filter(Boolean).join(' · ');
            const state = card.ready ? esc(facts || 'Ready') : '<a href="apps.html#graphics">Needs a driver</a>';
            return `<li><span>${esc(card.name)}</span><span>${state}</span></li>`;
        }).join('');
    }

    function every(ms, work) {
        const run = async () => {
            if (document.visibilityState !== 'hidden') await work();
            setTimeout(run, ms);
        };
        setTimeout(run, ms);
    }

    async function start() {
        if (!localStorage.getItem('alvaos_token')) return; // app.js redirects to login
        Object.keys(CHARTS).forEach((id) => {
            const plot = $(`${id}-plot`);
            plot.addEventListener('pointermove', (event) => hover(id, event));
            plot.addEventListener('pointerdown', (event) => hover(id, event));
            plot.addEventListener('pointerleave', () => plot.querySelectorAll('.mon-cross, .mon-tip').forEach((el) => el.remove()));
        });
        await loadHistory();
        await loadSystem();
        loadDiskTemps();
        loadGraphics();
        every(LIVE_MS, async () => { await loadSystem(); await loadGraphics(); });
        every(HISTORY_MS, loadHistory);
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', start);
    } else {
        start();
    }
})();
