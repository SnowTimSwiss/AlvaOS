// AlvaOS first-run wizard: welcome, name and password, disks, a shared folder,
// a last check, done. Ends with a NAS that can be used right away. Everything
// after the password can be skipped; the dashboard then shows it as a next step.
//
// Nothing on a disk is erased before the last check: the disk and folder steps
// only collect choices, and "Almost done" applies them, in order, after the
// person has ticked that the disks will be erased.
//
// This page does not load app.js (that would redirect back here before setup
// is complete), so it carries its own small API helper.
(function () {
    const API = '/api/v1';
    const STEPS = ['welcome', 'account', 'storage', 'share', 'review', 'done'];
    // The numbered steps in the progress bar; welcome and done are not counted.
    const NUMBERED = { account: 'Name and password', storage: 'Disks', share: 'Shared folder', review: 'Check and finish' };
    const NAME_RE = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;
    const USER_RE = /^[a-z_][a-z0-9_-]{1,31}$/;
    const SHARE_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,62}$/;
    const RESERVED_USERS = ['root', 'alvaos', 'admin'];
    const POOL_NAME = 'main';   // unless the person types their own
    const POOL_NAME_RE = /^[a-z0-9]([a-z0-9_-]{0,61}[a-z0-9])?$/;   // as the NAS checks it
    const KIND_LABEL = { hdd: 'Hard disk', ssd: 'SSD', usb: 'USB disk' };
    const RAID_TEXT = {
        raid1: ['Safe: a copy on two disks'],
        raid1c3: ['Extra safe: three copies'],
        single: ['More space: no copy'],
    };

    const $ = (id) => document.getElementById(id);
    const state = {
        step: 0,
        suggestedName: '',
        token: '',
        csrf: '',
        accountDone: false,
        hostname: '',
        timezone: '',
        disks: [],
        plan: null,          // what the disk step chose, applied on "Almost done"
        pool: null,          // { id, name, mount_point, how: 'created' | 'imported' | 'existing', raid, disks }
        shareChoice: null,   // what the folder step chose, applied on "Almost done"
        personCreated: '',
        share: null,         // { name, guest, person }
        backup: false,
        backupTried: false,
        poolName: '',        // what was typed for new storage; empty means the default
        nameFailed: false,
        ip: '',
    };

    // ── Helpers ─────────────────────────────────────────────────────────────

    function esc(value) {
        return String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    }

    // One calm sentence; whatever the backend said goes behind "Show details".
    function showError(message, details, action) {
        const box = $('error');
        box.innerHTML = '';
        if (!message) return;
        let text = message;
        let raw = details || '';
        if (!raw && looksTechnical(message)) {
            text = 'That did not work. Try again in a moment.';
            raw = message;
        }
        box.innerHTML = `<p>${esc(text)}</p>${action ? `<button type="button" class="btn-secondary">${esc(action.label)}</button>` : ''}${raw ? `<details><summary>Show details</summary><pre>${esc(raw)}</pre></details>` : ''}`;
        if (action) box.querySelector('button').addEventListener('click', action.run);
        box.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }

    // Command lines, paths and stack traces are for the details, not the sentence.
    function looksTechnical(message) {
        return /sudo|command failed|\/usr\/|\/bin\/|\/dev\/|\/mnt\/|errno|traceback|exception|stderr|exit (code|status)/i.test(message)
            || String(message).length > 160;
    }

    async function api(path, { method = 'GET', json } = {}) {
        const headers = {};
        if (state.token) headers.Authorization = state.token;
        if (method !== 'GET' && state.csrf) headers['X-CSRF-Token'] = state.csrf;
        if (json !== undefined) headers['Content-Type'] = 'application/json';
        let response;
        try {
            response = await fetch(`${API}${path}`, { method, headers, body: json !== undefined ? JSON.stringify(json) : undefined });
        } catch (_e) {
            throw new Error('The NAS did not answer. Check that it is still on, then try again.');
        }
        let data = null;
        try { data = await response.json(); } catch (_e) { /* empty body */ }
        if (!response.ok) {
            const error = new Error((data && data.error) || 'That did not work. Try again in a moment.');
            error.status = response.status;
            throw error;
        }
        return data || {};
    }

    // Decimal units, like on the box the disk came in: a 4 TB disk reads "4 TB",
    // and usable space adds up with the disk sizes next to it.
    function formatBytes(bytes) {
        const units = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];
        let v = Number(bytes) || 0;
        let i = 0;
        while (v >= 1000 && i < units.length - 1) { v /= 1000; i += 1; }
        let text = v >= 100 || i === 0 ? v.toFixed(0) : v.toFixed(1);
        if (Number(text) >= 1000 && i < units.length - 1) { text = '1'; i += 1; }
        return `${text.replace(/\.0$/, '')} ${units[i]}`;
    }

    function diskKind(d) {
        if (d.is_removable) return 'usb';
        return d.rotational === false ? 'ssd' : 'hdd';
    }

    function diskModel(d) {
        return d.model && d.model !== 'Unknown' ? d.model : KIND_LABEL[diskKind(d)];
    }

    // The end of the serial number tells two disks of the same model apart; it
    // is printed on the disk's label too.
    function serialTail(d) {
        const serial = String(d.serial || '').trim();
        if (!serial || serial === 'N/A') return '';
        return `S/N …${serial.slice(-4)}`;
    }

    function diskHealth(d) {
        const problem = d.self_test && d.self_test.problem;
        if (d.smart_status === 'failed' || (problem && problem.severity === 'critical')) {
            return { level: 'bad', label: 'Failing', text: (problem && problem.text) || 'The disk reports that it is failing.' };
        }
        if (problem && problem.severity === 'warning') return { level: 'warn', label: 'Health warning', text: problem.text || '' };
        if (d.smart_status === 'healthy') return { level: 'ok', label: 'Healthy', text: '' };
        return { level: 'unknown', label: 'No health report', text: '' };
    }

    function diskLine(d) {
        return [KIND_LABEL[diskKind(d)], serialTail(d)].filter(Boolean).join(' · ');
    }

    // Copy also works on plain http, where the clipboard API is not offered.
    async function copyText(text, button) {
        let ok = false;
        try {
            if (navigator.clipboard && window.isSecureContext) {
                await navigator.clipboard.writeText(text);
                ok = true;
            }
        } catch (_e) { /* fall back below */ }
        if (!ok) {
            const area = document.createElement('textarea');
            area.value = text;
            area.setAttribute('readonly', '');
            area.style.position = 'fixed';
            area.style.opacity = '0';
            document.body.appendChild(area);
            area.select();
            try { ok = document.execCommand('copy'); } catch (_e) { ok = false; }
            area.remove();
        }
        const original = button.dataset.label || button.textContent;
        button.dataset.label = original;
        button.textContent = ok ? 'Copied' : 'Select and copy';
        setTimeout(() => { button.textContent = original; }, 1600);
    }

    // ── Navigation ──────────────────────────────────────────────────────────

    function current() { return STEPS[state.step]; }

    function setButtons({ next = 'Continue', nextEnabled = true, back = false, skip = false, nextHidden = false, danger = false } = {}) {
        $('btn-next').textContent = next;
        $('btn-next').disabled = !nextEnabled;
        $('btn-next').hidden = nextHidden;
        $('btn-next').classList.toggle('btn-danger', danger);
        $('btn-back').hidden = !back;
        $('btn-skip').hidden = !skip;
    }

    function render() {
        const step = current();
        document.querySelectorAll('.step').forEach((el) => el.classList.toggle('active', el.dataset.step === step));
        document.body.classList.toggle('on-welcome', step === 'welcome');
        const numbered = Object.keys(NUMBERED);
        const index = numbered.indexOf(step);
        document.querySelectorAll('#progress span').forEach((el, i) => el.classList.toggle('done', step === 'done' || i <= index));
        $('step-label').textContent = step === 'done' ? 'All done' : (index >= 0 ? `Step ${index + 1} of ${numbered.length} · ${NUMBERED[step]}` : '');
        showError('');
        if (step === 'welcome') setButtons({ next: 'Get started' });
        if (step === 'account') { setButtons({ next: 'Continue', back: true }); validateAccount(); }
        if (step === 'storage') enterStorage();
        if (step === 'share') enterShare();
        if (step === 'review') enterReview();
        if (step === 'done') enterDone();
        const focusable = document.querySelector('.step.active input:not([type="radio"]):not([type="checkbox"])');
        if (focusable && step !== 'done') focusable.focus({ preventScroll: true });
        window.scrollTo({ top: 0 });
    }

    function go(stepName) {
        state.step = STEPS.indexOf(stepName);
        render();
    }

    async function withBusy(button, label, task) {
        const original = button.textContent;
        button.disabled = true;
        button.textContent = label;
        ['btn-skip', 'btn-back'].forEach((id) => { $(id).disabled = true; });
        try {
            return await task();
        } finally {
            button.disabled = false;
            button.textContent = original;
            ['btn-skip', 'btn-back'].forEach((id) => { $(id).disabled = false; });
        }
    }

    // ── Step 1: name and password ───────────────────────────────────────────

    function cleanName(raw) {
        return String(raw || '').toLowerCase().replace(/[\s_.]+/g, '-').replace(/[^a-z0-9-]/g, '');
    }

    // A rough guess, shown as three bars and one word. Length matters most.
    function passwordStrength(pw) {
        const weak = ['password', '12345678', '123456789', 'qwertyui', 'alvaos12', 'admin123'];
        if (pw.length < 8) return { ok: false, level: 0, word: `${8 - pw.length} more character${8 - pw.length === 1 ? '' : 's'}` };
        if (weak.includes(pw.toLowerCase()) || /^(.)\1+$/.test(pw)) return { ok: false, level: 1, word: 'Too easy to guess' };
        const kinds = [/[a-z]/, /[A-Z]/, /[0-9]/, /[^A-Za-z0-9]/].filter((re) => re.test(pw)).length;
        if (pw.length >= 14 || (pw.length >= 11 && kinds >= 3)) return { ok: true, level: 3, word: 'Strong' };
        if (pw.length >= 10 || kinds >= 3) return { ok: true, level: 2, word: 'Good' };
        return { ok: true, level: 1, word: 'Okay' };
    }

    function validateAccount() {
        const name = cleanName($('nas-name').value);
        const pw = $('password').value;
        const confirm = $('password-confirm').value;

        const nameOk = NAME_RE.test(name);
        $('nas-name-hint').className = !name || nameOk ? '' : 'bad';
        $('nas-name-hint').textContent = name && !nameOk
            ? 'Use letters, numbers and "-", not at the start or end.'
            : `Your computers see it as ${name || '…'}.`;

        const strength = passwordStrength(pw);
        const hint = $('password-hint');
        const meter = $('password-meter');
        meter.hidden = !pw;
        meter.dataset.level = String(strength.level);
        if (!pw) { hint.className = ''; hint.textContent = 'At least 8 characters.'; }
        else { hint.className = strength.ok ? '' : 'bad'; hint.textContent = strength.word; }

        const match = pw && confirm && pw === confirm;
        $('confirm-hint').className = confirm && !match ? 'bad' : '';
        $('confirm-hint').textContent = confirm && !match && confirm.length >= pw.length ? 'Not the same yet.' : '';

        $('btn-next').disabled = !(nameOk && strength.ok && match);
    }

    function watchCapsLock(event) {
        if (typeof event.getModifierState !== 'function') return;
        $('caps-hint').hidden = !event.getModifierState('CapsLock');
    }

    function setupTimezones() {
        let zone = 'UTC';
        try { zone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; } catch (_e) { /* old browser */ }
        let zones = [];
        try { zones = Intl.supportedValuesOf('timeZone'); } catch (_e) { zones = []; }
        if (!zones.includes('UTC')) zones.unshift('UTC');
        if (!zones.includes(zone)) zones.unshift(zone);
        const select = $('tz-select');
        select.innerHTML = zones.map((z) => `<option value="${esc(z)}"${z === zone ? ' selected' : ''}>${esc(z.replace(/_/g, ' '))}</option>`).join('');
        $('tz-name').textContent = zone.replace(/_/g, ' ');
        const openSelect = () => {
            $('tz-summary').hidden = true;
            select.hidden = false;
        };
        $('tz-change').addEventListener('click', () => { openSelect(); select.focus(); });
        // A browser that says UTC is almost never where a home NAS is.
        if (zone === 'UTC') openSelect();
    }

    async function submitAccount() {
        const name = cleanName($('nas-name').value);
        const timezone = $('tz-select').value || 'UTC';
        const data = await api('/setup/complete', { method: 'POST', json: { password: $('password').value, timezone } });
        state.token = data.token || '';
        state.csrf = data.csrf_token || '';
        try {
            localStorage.setItem('alvaos_token', state.token);
            if (state.csrf) localStorage.setItem('alvaos_csrf_token', state.csrf);
            else localStorage.removeItem('alvaos_csrf_token');
            localStorage.setItem('alvaos_nas_name', name);
        } catch (_e) { /* storage off: the wizard still works */ }
        state.accountDone = true;
        state.timezone = timezone;
        state.hostname = state.suggestedName || name;
        if (name !== state.suggestedName) {
            try {
                await api('/system/hostname', { method: 'PUT', json: { hostname: name } });
                state.hostname = name;
            } catch (_e) {
                state.nameFailed = true;
            }
        }
    }

    // ── Step 2: disks ───────────────────────────────────────────────────────
    //
    // One question at a time. Storage from before: keep it or start fresh.
    // Otherwise: the disks as tiles (the right ones already ticked), and with
    // two or more, how safe the files should be. Nothing is erased here; disks
    // with old files on them are erased on "Almost done", after the tick there.

    const DISK_ICON = '<svg class="tile-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M22 12H2"/><path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"/><path d="M6 16h.01M10 16h.01"/></svg>';
    const CHECK_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>';

    function healthy(d) { return ['ok', 'unknown'].includes(diskHealth(d).level); }

    function hasFiles(d) { return !d.usage?.can_add_to_pool && Boolean(d.usage?.can_erase); }

    async function enterStorage() {
        // Once storage is set up there is nothing to choose here any more.
        if (state.pool) {
            go(state.shareChoice || state.share ? 'review' : 'share');
            return;
        }
        setButtons({ next: 'Continue', nextEnabled: false, skip: true });
        const body = $('storage-body');
        body.innerHTML = '';
        $('storage-title').textContent = 'Your disks';
        $('storage-lead').textContent = 'Pick the disks for your files.';
        $('storage-lead').hidden = false;
        $('storage-busy').textContent = 'Looking for disks…';
        $('storage-busy').hidden = false;
        let disks = [];
        let pools = [];
        try {
            const [d, p] = await Promise.all([api('/storage/disks'), api('/storage/pools').catch(() => ({}))]);
            disks = Array.isArray(d.disks) ? d.disks : [];
            pools = Array.isArray(p.pools) ? p.pools : [];
        } catch (e) {
            showError(e.message);
        } finally {
            $('storage-busy').hidden = true;
        }
        if (current() !== 'storage') return;
        state.disks = disks;

        const managed = pools.find((p) => p.is_managed && !p.is_system_pool && p.mount_point);
        if (managed) {
            state.plan = { mode: 'existing', pool: { id: managed.id, name: managed.name, mount_point: managed.mount_point } };
            $('storage-lead').hidden = true;
            body.innerHTML = `<div class="note">Storage is ready: <strong>${esc(managed.name)}</strong>. Nothing on it is changed.</div>`;
            setButtons({ next: 'Continue' });
            return;
        }

        // Old AlvaOS (or other Btrfs) storage on the disks: offer to keep it.
        const old = new Map();
        disks.filter((d) => d.usage?.role === 'other_pool' && d.usage.pool_id).forEach((d) => {
            const entry = old.get(d.usage.pool_id) || { name: d.usage.pool_name || 'storage', disks: 0, bytes: 0 };
            entry.disks += 1;
            entry.bytes += Number(d.size_bytes) || 0;
            old.set(d.usage.pool_id, entry);
        });
        old.forEach((entry, id) => {
            // Usable size when the backend knows it; added-up disk sizes only for one disk.
            const known = pools.find((p) => p.id === id);
            entry.size = known && Number(known.total_bytes) ? Number(known.total_bytes) : (entry.disks === 1 ? entry.bytes : 0);
        });
        state.candidates = disks.filter((d) => d.usage?.can_add_to_pool || d.usage?.can_erase);

        if (!state.candidates.length) {
            state.plan = null;
            $('storage-lead').hidden = true;
            body.innerHTML = `<div class="empty-state">
                ${DISK_ICON}
                <strong>No free disk found</strong>
                <p>Connect a disk, then press Look again.</p>
            </div>`;
            setButtons({ next: 'Look again', skip: true });
            return;
        }

        let html = '';
        if (old.size) {
            $('storage-title').textContent = 'We found your files from before';
            $('storage-lead').hidden = true;
            const keepChecked = (id, i) => (state.plan?.mode === 'import' ? state.plan.importId === id : (state.plan?.mode !== 'new' && i === 0));
            html += `<div class="big-choices stack">${Array.from(old.entries()).map(([id, info], i) => `
                <label class="big-choice">
                    <input type="radio" name="storage-mode" value="import:${esc(id)}" data-name="${esc(info.name)}"${keepChecked(id, i) ? ' checked' : ''}>
                    <span><strong>Keep my files from before</strong><small>${esc(info.name)}${info.size ? ` · ${formatBytes(info.size)}` : ''}</small></span>
                </label>`).join('')}
                <label class="big-choice">
                    <input type="radio" name="storage-mode" value="new"${state.plan?.mode === 'new' ? ' checked' : ''}>
                    <span><strong>Start fresh</strong><small>Erases the disks</small></span>
                </label>
            </div>
            <div id="fresh-block" hidden></div>`;
        } else {
            html += '<div id="fresh-block"></div>';
        }
        body.innerHTML = html;
        body.querySelectorAll('input[name="storage-mode"]').forEach((input) => input.addEventListener('change', updateStorageChoice));
        renderDiskPicker(old);
        updateStorageChoice();
    }

    function renderDiskPicker(old) {
        const block = $('fresh-block');
        const candidates = state.candidates;
        const previous = state.plan && state.plan.mode === 'new' ? new Set(state.plan.devices.map((x) => x.path)) : null;
        // Ticked for you: healthy empty disks, plus the disks of storage from before
        // (only shown once "Start fresh" is chosen). Like with like: hard disks and
        // SSDs together are as slow as the hard disks, so start with the kind that
        // has the most room. Disks with files from elsewhere or problems are never ticked for you.
        const preferred = candidates.filter((d) => healthy(d) && (d.usage?.can_add_to_pool || (old.size && d.usage?.role === 'other_pool')));
        const room = {};
        preferred.forEach((d) => { room[diskKind(d)] = (room[diskKind(d)] || 0) + (Number(d.size_bytes) || 0); });
        const mainKind = Object.keys(room).sort((a, b) => room[b] - room[a])[0];
        const tiles = candidates.map((d, index) => {
            const health = diskHealth(d);
            const pick = previous ? previous.has(d.path) : (preferred.includes(d) && diskKind(d) === mainKind);
            let stateText = '';
            if (health.level === 'bad') stateText = '<span class="health bad">Failing</span>';
            else if (health.level === 'warn') stateText = '<span class="health warn">Reports problems</span>';
            else if (d.usage?.role === 'other_pool') stateText = `<span>Has ${esc(d.usage.pool_name || 'old files')}</span>`;
            else if (hasFiles(d)) stateText = '<span>Has old files</span>';
            else if (health.level === 'ok') stateText = '<span class="health ok">Healthy</span>';
            const tip = [diskModel(d), serialTail(d), health.text, hasFiles(d) ? d.usage.summary : ''].filter(Boolean).join(' · ');
            return `
                <label class="disk-tile" title="${esc(tip)}">
                    <input type="checkbox" class="disk-pick" value="${esc(d.path)}" data-bytes="${Number(d.size_bytes) || 0}"${pick ? ' checked' : ''}>
                    <span class="tile-check">${CHECK_ICON}</span>
                    ${DISK_ICON}
                    <span class="tile-size">${formatBytes(d.size_bytes)}</span>
                    <span class="tile-model">${esc(diskModel(d))}</span>
                    <span class="tile-serial">${esc([`Disk ${index + 1}`, serialTail(d)].filter(Boolean).join(' · '))}</span>
                    ${stateText ? `<span class="tile-state">${stateText}</span>` : ''}
                </label>`;
        }).join('');
        // Say what the two words mean, only when one of them is on a tile.
        const hints = [];
        if (candidates.some((d) => diskHealth(d).level === 'bad')) hints.push('Failing: the disk may stop working soon, better leave it out.');
        if (candidates.some((d) => d.usage?.role !== 'other_pool' && hasFiles(d))) hints.push('Has old files: they are erased if you pick the disk.');
        block.innerHTML = `<div class="disk-tiles">${tiles}</div>${hints.length ? `<small class="tiles-hint">${hints.join(' ')}</small>` : ''}<div id="protection-field"></div>
            <div class="field" id="pool-name-field">
                <label for="pool-name">Name of your storage (optional)</label>
                <input type="text" id="pool-name" value="${esc(state.poolName)}" placeholder="${POOL_NAME}" autocomplete="off" autocapitalize="none" spellcheck="false" maxlength="63" aria-describedby="pool-name-hint">
                <small id="pool-name-hint" aria-live="polite"></small>
            </div>`;
        const nameInput = $('pool-name');
        nameInput.addEventListener('input', () => {
            // Capital letters are not allowed: make them small instead of complaining.
            const at = nameInput.selectionStart;
            nameInput.value = nameInput.value.toLowerCase();
            nameInput.setSelectionRange(at, at);
            state.poolName = nameInput.value.trim();
            updateStorageChoice();
        });
        block.querySelectorAll('.disk-pick').forEach((input) => input.addEventListener('change', updateStorageChoice));
    }

    function storageMode() {
        const checked = document.querySelector('input[name="storage-mode"]:checked');
        if (checked) return checked.value;
        return document.querySelector('input[name="storage-mode"]') ? '' : 'new';
    }

    // Btrfs with c copies: limited by the total over c, and by what is left once
    // the c-1 largest disks are full.
    function usableBytes(sizes, copies) {
        const total = sizes.reduce((a, b) => a + b, 0);
        if (copies <= 1) return total;
        const largest = [...sizes].sort((a, b) => b - a).slice(0, copies - 1).reduce((a, b) => a + b, 0);
        return Math.max(0, Math.min(total / copies, total - largest));
    }

    function updateStorageChoice() {
        const mode = storageMode();
        const fresh = $('fresh-block');
        if (!fresh) return;
        if (mode.startsWith('import:')) {
            fresh.hidden = true;
            const radio = document.querySelector('input[name="storage-mode"]:checked');
            state.plan = { mode: 'import', importId: mode.slice(7), importName: radio?.dataset.name || 'storage' };
            setButtons({ next: 'Continue', skip: true });
            return;
        }
        if (!mode) {
            fresh.hidden = true;
            state.plan = null;
            setButtons({ next: 'Continue', nextEnabled: false, skip: true });
            return;
        }
        fresh.hidden = false;

        const picks = Array.from(document.querySelectorAll('.disk-pick:checked'));
        const sizes = picks.map((p) => Number(p.dataset.bytes) || 0);
        const field = $('protection-field');
        const previous = document.querySelector('input[name="protection"]:checked')?.value
            || (state.plan?.mode === 'new' ? state.plan.raid : '');
        let raid = 'single';
        if (picks.length >= 2) {
            raid = previous || 'raid1';
            if (raid === 'raid1c3' && picks.length < 3) raid = 'raid1';
            const option = (value, title, text, copies, tag) => `<label class="big-choice"><input type="radio" name="protection" value="${value}"${raid === value ? ' checked' : ''}><span><strong>${title}${tag ? `<span class="tag">${tag}</span>` : ''}</strong><small>${text}</small></span><span class="meta">${formatBytes(usableBytes(sizes, copies))}</span></label>`;
            field.innerHTML = `<span class="label">How safe should your files be?</span><div class="big-choices stack">
                ${option('raid1', 'Safe', 'A copy on two disks. One disk may fail.', 2, 'Recommended')}
                ${picks.length >= 3 ? option('raid1c3', 'Extra safe', 'Three copies. Two disks may fail.', 3) : ''}
                ${option('single', 'More space', 'No copy. A failing disk loses files.', 1)}
            </div>`;
            field.querySelectorAll('input').forEach((i) => i.addEventListener('change', updateStorageChoice));
        } else {
            field.innerHTML = '';
        }

        const devices = picks.map((p) => {
            const disk = state.disks.find((d) => d.path === p.value) || { path: p.value };
            return {
                number: state.candidates.findIndex((d) => d.path === p.value) + 1,
                path: p.value, name: disk.name, model: diskModel(disk), serial: serialTail(disk), kind: diskKind(disk),
                bytes: Number(disk.size_bytes) || 0, health: diskHealth(disk),
                hasFiles: hasFiles(disk), filesText: hasFiles(disk) ? (disk.usage.role === 'other_pool' ? `Has ${disk.usage.pool_name || 'old files'}` : 'Has old files') : '',
            };
        });
        state.plan = picks.length ? { mode: 'new', devices, raid, usable: usableBytes(sizes, { raid1: 2, raid1c3: 3 }[raid] || 1) } : null;
        $('pool-name-field').hidden = !picks.length;
        const nameOk = !state.poolName || POOL_NAME_RE.test(state.poolName);
        $('pool-name-hint').className = nameOk ? '' : 'bad';
        $('pool-name-hint').textContent = nameOk ? ''
            : 'Letters, numbers, - and _ only, no spaces. Start and end with a letter or number.';
        setButtons({ next: 'Continue', nextEnabled: picks.length > 0 && nameOk, skip: true });
    }

    async function submitStorage(lookAgain) {
        if (lookAgain) {
            await enterStorage();
            return false;
        }
        return Boolean(state.plan || state.pool);
    }

    // ── Step 3: shared folder ───────────────────────────────────────────────

    function enterShare() {
        if (!state.plan && !state.pool) {
            go('done');
            return;
        }
        if (state.share) {
            go('review');
            return;
        }
        validateShare();
    }

    function shareWanted() {
        const checked = document.querySelector('input[name="share-want"]:checked');
        return checked ? checked.value : '';
    }

    function validateShare() {
        const want = shareWanted();
        $('share-body').hidden = want !== 'yes';
        // Back to the disks only while nothing has been done to them.
        const back = !state.pool;
        if (want !== 'yes') {
            setButtons({ next: 'Continue', nextEnabled: want === 'no', back });
            return;
        }
        const access = document.querySelector('input[name="share-access"]:checked').value;
        $('person-fields').hidden = access !== 'person';
        $('person-password-field').hidden = $('person-same-password').checked;
        const shareName = $('share-name').value.trim();
        const shareOk = SHARE_RE.test(shareName);
        $('share-name-hint').className = shareOk ? '' : 'bad';
        $('share-name-hint').textContent = shareOk || !shareName ? '' : 'Letters, numbers, - and _ only, no spaces.';
        let ok = shareOk;
        if (access === 'person') {
            const user = $('person-name').value.trim().toLowerCase();
            const userOk = USER_RE.test(user) && !RESERVED_USERS.includes(user);
            $('person-name-hint').className = !user || userOk ? '' : 'bad';
            $('person-name-hint').textContent = !user || userOk
                ? 'Your computer asks for it when it opens the folder.'
                : (RESERVED_USERS.includes(user) ? 'This name is taken. Use your own name, like alex.' : 'Start with a letter; use lowercase letters, numbers, - and _.');
            ok = ok && userOk && (state.personCreated === user || $('person-same-password').checked || $('person-password').value.length >= 8);
        }
        setButtons({ next: 'Continue', nextEnabled: ok, back });
    }

    function collectShare() {
        if (shareWanted() !== 'yes') {
            state.shareChoice = null;
            return;
        }
        const guest = document.querySelector('input[name="share-access"]:checked').value === 'everyone';
        const samePassword = $('person-same-password').checked;
        state.shareChoice = {
            name: $('share-name').value.trim(),
            guest,
            user: guest ? '' : $('person-name').value.trim().toLowerCase(),
            samePassword,
            password: guest ? '' : (samePassword ? $('password').value : $('person-password').value),
            backup: $('share-backup').checked,
        };
    }

    // ── Step 4: almost done ─────────────────────────────────────────────────

    function needsErase() {
        return !state.pool && state.plan && state.plan.mode === 'new';
    }

    function enterReview() {
        const plan = state.plan;
        const choice = state.shareChoice;
        const parts = [];
        const change = (step, label) => `<button type="button" class="linklike" data-change="${step}">${label}</button>`;
        const group = (title, action, inner) => `<div class="review-group"><div class="review-head"><h2>${title}</h2>${action}</div>${inner}</div>`;

        parts.push(group('This NAS', '', `<p>${esc(state.hostname || cleanName($('nas-name').value))}</p>`));

        if (state.pool) {
            parts.push(group('Storage', '', `<p>${esc(state.pool.name)} is ready.</p>`));
        } else if (plan && plan.mode === 'new') {
            const [title] = RAID_TEXT[plan.raid] || RAID_TEXT.single;
            parts.push(group('Storage', change('storage', 'Change'), `
                <p><strong>${esc(state.poolName || POOL_NAME)}</strong> · ${formatBytes(plan.usable)} · ${esc(plan.devices.length === 1 ? 'One disk' : title)}</p>
                ${plan.devices.length === 1 ? '<p class="review-risk">No copy: if the disk fails, its files are lost.</p>' : ''}
                <ul class="review-disks">${plan.devices.map((d) => `<li><span>Disk ${d.number} · ${esc(d.model)} · ${formatBytes(d.bytes)}${d.serial ? ` · ${esc(d.serial)}` : ''}</span>${
                    d.hasFiles ? `<small class="review-risk">${esc(d.filesText)}. They will be erased.</small>` : ''}</li>`).join('')}</ul>`));
        } else if (plan && plan.mode === 'import') {
            parts.push(group('Storage', change('storage', 'Change'), `<p>Keep <strong>${esc(plan.importName)}</strong> with your files from before.</p>`));
        } else if (plan && plan.mode === 'existing') {
            parts.push(group('Storage', '', `<p>${esc(plan.pool.name)} is ready.</p>`));
        }

        if (state.share) {
            parts.push(group('Shared folder', '', `<p>${esc(state.share.name)} is ready.</p>`));
        } else if (choice) {
            const who = choice.guest ? 'Everyone at home' : `Just you, as ${esc(choice.user)}`;
            parts.push(group('Shared folder', change('share', 'Change'), `
                <p><strong>${esc(choice.name)}</strong> · ${who}</p>
                ${choice.backup ? '<p class="muted">A restore point every day</p>' : ''}`));
        } else {
            parts.push(group('Shared folder', change('share', 'Add one'), '<p class="muted">Not now</p>'));
        }
        $('review-body').innerHTML = parts.join('');
        $('review-body').querySelectorAll('[data-change]').forEach((b) => b.addEventListener('click', () => go(b.dataset.change)));

        const erase = needsErase();
        $('review-lead').textContent = erase ? 'Check that this is right. Nothing is erased yet.' : 'Check that this is right.';
        $('erase-ack').hidden = !erase;
        $('run-list').hidden = true;
        if (erase) {
            const n = plan.devices.length;
            $('erase-ok-text').textContent = n === 1
                ? 'I understand that this disk will be erased.'
                : `I understand that these ${n} disks will be erased.`;
            const withFiles = plan.devices.filter((d) => d.hasFiles);
            $('erase-ok-more').hidden = !withFiles.length;
            $('erase-ok-more').textContent = withFiles.length === 1
                ? `The files on ${withFiles[0].model} cannot be brought back.`
                : 'The files on them cannot be brought back.';
        }
        updateReviewButton();
    }

    function updateReviewButton() {
        const erase = needsErase();
        const n = erase ? state.plan.devices.length : 0;
        setButtons({
            next: erase ? `Erase ${n === 1 ? 'disk' : `${n} disks`} and finish` : 'Finish setup',
            nextEnabled: !erase || $('erase-ok').checked,
            back: true,
            danger: erase,
        });
    }

    function renderRun(tasks) {
        const list = $('run-list');
        list.hidden = false;
        list.innerHTML = tasks.map((t) => `<li class="${t.status || ''}"><span class="dot">${t.status === 'done' ? '✓' : (t.status === 'failed' ? '!' : '')}</span><span>${esc(t.label)}</span></li>`).join('');
    }

    // A failed task becomes one calm sentence; the backend's words go to "Show details".
    function failure(sentence, e) {
        const error = new Error(sentence);
        error.details = e && e.message ? e.message : '';
        return error;
    }

    async function finish() {
        const plan = state.plan;
        const choice = state.shareChoice;
        const tasks = [];
        if (!state.pool && plan) {
            if (plan.mode === 'new') tasks.push({ label: plan.devices.length === 1 ? 'Setting up the disk' : `Setting up ${plan.devices.length} disks`, run: createPool });
            if (plan.mode === 'import') tasks.push({ label: `Connecting ${plan.importName}`, run: importPool });
            if (plan.mode === 'existing') state.pool = { ...plan.pool, how: 'existing' };
        }
        if (choice && !state.share) {
            tasks.push({ label: `Creating the folder ${choice.name}`, run: createShare });
            if (choice.backup) tasks.push({ label: 'Turning on daily restore points', run: turnOnBackup });
        }
        $('erase-ack').hidden = true;
        renderRun(tasks);
        for (const task of tasks) {
            task.status = 'working';
            renderRun(tasks);
            try {
                await task.run();
                task.status = 'done';
            } catch (e) {
                task.status = 'failed';
                renderRun(tasks);
                throw e;
            }
            renderRun(tasks);
        }
    }

    async function createPool() {
        const plan = state.plan;
        state.wiped = state.wiped || new Set();
        let erasedFiles = false;
        try {
            // Disks with files from before are emptied first (the tick on this page
            // said so); the pool itself only takes empty disks.
            for (const d of plan.devices.filter((x) => x.hasFiles && !state.wiped.has(x.path))) {
                await api(`/storage/disks/${encodeURIComponent(d.name || d.path.replace('/dev/', ''))}/wipe`, { method: 'POST', json: {} });
                state.wiped.add(d.path);
                erasedFiles = true;
            }
            const devices = plan.devices.map((d) => d.path);
            const raid = devices.length >= 2 ? plan.raid : 'single';
            const name = state.poolName || POOL_NAME;
            const result = await api('/storage/pools', { method: 'POST', json: { name, devices, raid_level: raid } });
            state.pool = { id: result.pool_id, name, mount_point: result.mount_point || `/mnt/alvaos/${name}`, how: 'created', raid, disks: devices.length };
        } catch (e) {
            let sentence = 'Storage could not be set up.';
            if (!erasedFiles && !state.wiped.size && e.status && e.status < 500) sentence += ' Nothing was erased.';
            else if (!plan.devices.some((d) => d.hasFiles)) sentence += ' No files were lost.';
            const error = failure(`${sentence} Check the cables, or go back and pick other disks.`, e);
            error.action = { label: 'Pick other disks', run: () => go('storage') };
            throw error;
        }
    }

    async function importPool() {
        const id = state.plan.importId;
        try {
            await api('/storage/pools/import', { method: 'POST', json: { pool_id: id } });
        } catch (e) {
            throw failure('Your storage from before could not be connected. Nothing was erased.', e);
        }
        const pools = (await api('/storage/pools').catch(() => ({}))).pools || [];
        const pool = pools.find((p) => p.id === id) || pools.find((p) => p.is_managed && !p.is_system_pool);
        if (!pool) throw new Error('Your storage was connected but cannot be read yet. Open Storage on the dashboard in a minute.');
        state.pool = { id: pool.id, name: pool.name, mount_point: pool.mount_point, how: 'imported' };
    }

    async function createShare() {
        const c = state.shareChoice;
        if (!c.guest && state.personCreated !== c.user) {
            try {
                await api('/users', { method: 'POST', json: { username: c.user, password: c.password } });
            } catch (e) {
                throw failure(`The name ${c.user} could not be set up. Try another name, or skip the folder for now.`, e);
            }
            state.personCreated = c.user;
        }
        await api('/storage/shares', {
            method: 'POST',
            json: {
                name: c.name,
                pool_id: state.pool.id,
                folder: c.name,
                new_folder: true,
                protocol: 'smb',
                guest_access: c.guest,
                smb_permissions: c.guest ? {} : { [c.user]: 'write' },
            },
        }).catch((e) => { throw failure('The shared folder could not be created. Your storage is ready; try again.', e); });
        state.share = { name: c.name, guest: c.guest, person: c.user };
    }

    // Restore points are a nice extra: when they cannot be turned on, setup
    // still finishes and the done screen says "later".
    async function turnOnBackup() {
        state.backupTried = true;
        try {
            await api('/backup/settings', {
                method: 'POST',
                json: { pool_backup: { enabled: true, interval_minutes: 1440, retention: 'smart', target_path: '', sources: [`${state.pool.mount_point}/${state.share.name}`] } },
            });
            state.backup = true;
        } catch (_e) {
            state.backup = false;
        }
    }

    // ── Done ────────────────────────────────────────────────────────────────

    function webAddress(host) {
        const port = window.location.port ? `:${window.location.port}` : '';
        return `${window.location.protocol}//${host}${port}`;
    }

    function addressRow(who, text) {
        return `<div class="address"><span>${who ? `<span class="who">${esc(who)}</span>` : ''}<code>${esc(text)}</code></span><button type="button" class="btn-secondary copy" data-copy="${esc(text)}">Copy</button></div>`;
    }

    async function enterDone() {
        setButtons({ next: 'Open the dashboard' });
        const host = state.hostname || 'your-nas';
        const items = [];
        items.push(state.nameFailed
            ? ['warn', 'Password set', `The name is still ${esc(host)}. <a href="/system.html#network">Change it in Settings</a>.`]
            : ['ok', `Name: ${esc(host)}`, '']);
        if (state.pool) {
            const detail = state.pool.how === 'created'
                ? ({ raid1: 'With a copy on two disks', raid1c3: 'With three copies' }[state.pool.raid] || 'No copy')
                : (state.pool.how === 'imported' ? 'Your files from before' : '');
            items.push(['ok', 'Storage ready', esc(detail)]);
        } else {
            items.push(['later', 'Storage: later', 'The dashboard reminds you.']);
        }
        if (state.share) {
            items.push(['ok', `Shared folder ${esc(state.share.name)}`, state.share.guest ? 'Everyone at home' : esc(`Sign in as ${state.share.person}`)]);
            items.push(state.backup ? ['ok', 'Daily restore points', ''] : ['later', 'Restore points: later', 'Turn them on in Backup.']);
        } else if (state.pool) {
            items.push(['later', 'Shared folder: later', 'Create one in Storage.']);
        }
        $('done-list').innerHTML = items.map(([kind, title, detail]) => `
            <li><span class="mark${kind === 'ok' ? '' : ` ${kind}`}">${kind === 'ok' ? '✓' : (kind === 'warn' ? '!' : '–')}</span><span><strong>${title}</strong>${detail ? `<small>${detail}</small>` : ''}</span></li>`).join('');

        const renderAddresses = () => {
            // The address in this browser works for sure; a name may not resolve everywhere.
            const here = window.location.hostname;
            const local = ['localhost', '127.0.0.1', '::1', '[::1]'].includes(here);
            const web = local ? (state.ip ? webAddress(state.ip) : webAddress(`${host}.local`)) : window.location.origin;
            let html = `<div class="done-block"><span class="label">Open AlvaOS on your other devices</span>${addressRow('', web)}</div>`;
            if (state.share) {
                const share = state.share.name;
                html += `<div class="done-block"><span class="label">Open ${esc(share)} on a computer</span>
                    ${addressRow('Windows', `\\\\${host}\\${share}`)}
                    ${addressRow('Mac', `smb://${host}.local/${share}`)}</div>`;
            }
            $('done-addresses').innerHTML = html;
            $('done-addresses').querySelectorAll('[data-copy]').forEach((b) => b.addEventListener('click', () => copyText(b.dataset.copy, b)));
        };
        renderAddresses();
        if (!state.ip) {
            try {
                const net = await api('/system/network');
                if (net && net.ip_address) state.ip = net.ip_address;
            } catch (_e) { /* the address in the browser is enough */ }
            if (current() === 'done') renderAddresses();
        }
    }

    // ── Wiring ──────────────────────────────────────────────────────────────

    $('btn-next').addEventListener('click', async () => {
        const button = $('btn-next');
        const step = current();
        showError('');
        try {
            if (step === 'welcome') return go('account');
            if (step === 'account') {
                if (!state.accountDone) await withBusy(button, 'Saving…', submitAccount);
                return go('storage');
            }
            if (step === 'storage') {
                // Decided before withBusy, which changes the button's text.
                const lookAgain = button.textContent === 'Look again';
                const advance = lookAgain ? await withBusy(button, 'Looking…', () => submitStorage(true)) : await submitStorage(false);
                if (advance) go('share');
                return undefined;
            }
            if (step === 'share') {
                collectShare();
                // Storage that is already set up and no folder: nothing left to check.
                if (!state.shareChoice && state.plan && state.plan.mode === 'existing') {
                    state.pool = { ...state.plan.pool, how: 'existing' };
                    return go('done');
                }
                return go('review');
            }
            if (step === 'review') {
                await withBusy(button, 'Working…', finish);
                return go('done');
            }
            if (step === 'done') window.location.href = '/';
        } catch (e) {
            showError(e.message, e.details, e.action);
            if (step === 'account' && e.status === 409) {
                // Setup was already finished (another browser): go and sign in.
                window.location.href = '/login.html';
            }
            if (step === 'review') {
                // Whatever is still to do can be tried again from here.
                $('review-lead').textContent = 'You can try again.';
                // Erasing is agreed to again for each try.
                $('erase-ok').checked = false;
                $('erase-ack').hidden = !needsErase();
                updateReviewButton();
            }
        }
        return undefined;
    });

    $('btn-back').addEventListener('click', () => {
        const step = current();
        if (step === 'account' && !state.accountDone) go('welcome');
        else if (step === 'share' && !state.pool) go('storage');
        // The folder fields still hold what was typed, so going back loses nothing.
        else if (step === 'review') go('share');
    });

    $('btn-skip').addEventListener('click', () => {
        if (current() === 'storage') {
            state.plan = null;
            go('done');
        }
    });

    $('erase-ok').addEventListener('change', updateReviewButton);
    ['nas-name', 'password', 'password-confirm'].forEach((id) => $(id).addEventListener('input', validateAccount));
    ['password', 'password-confirm'].forEach((id) => {
        $(id).addEventListener('keyup', watchCapsLock);
        $(id).addEventListener('keydown', watchCapsLock);
    });
    $('nas-name').addEventListener('blur', () => {
        $('nas-name').value = cleanName($('nas-name').value);
        validateAccount();
    });
    ['share-name', 'person-name', 'person-password'].forEach((id) => $(id).addEventListener('input', validateShare));
    document.querySelectorAll('input[name="share-want"], input[name="share-access"], #person-same-password').forEach((el) => el.addEventListener('change', validateShare));
    document.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' && event.target.tagName === 'INPUT' && event.target.type !== 'checkbox' && event.target.type !== 'radio'
            && !$('btn-next').disabled && !$('btn-next').hidden) {
            event.preventDefault();
            $('btn-next').click();
        }
    });

    async function start() {
        setupTimezones();
        try {
            const status = await api('/setup/status');
            if (status.setup_complete) {
                let token = '';
                try { token = localStorage.getItem('alvaos_token') || ''; } catch (_e) { /* storage off */ }
                window.location.href = token ? '/' : '/login.html';
                return;
            }
            state.suggestedName = cleanName(status.hostname || '');
        } catch (_e) {
            // Show the wizard anyway; the account step reports what fails.
        }
        const suggestion = state.suggestedName && !['localhost', 'debian'].includes(state.suggestedName) ? state.suggestedName : 'alva-home';
        $('nas-name').value = suggestion;
        render();
    }

    start();
})();
