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
    const POOL_NAME = 'main';
    const KIND_LABEL = { hdd: 'Hard disk', ssd: 'SSD', usb: 'USB disk' };
    const RAID_TEXT = {
        raid1: ['Mirrored', 'One disk can fail without losing anything.'],
        raid1c3: ['Three copies', 'Two disks can fail at the same time without losing anything.'],
        single: ['All space, no copy', 'If a disk fails, the files on it are lost.'],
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
        nameFailed: false,
        ip: '',
    };

    // ── Helpers ─────────────────────────────────────────────────────────────

    function esc(value) {
        return String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    }

    function showError(message) {
        $('error').textContent = message || '';
        if (message) $('error').scrollIntoView({ block: 'nearest', behavior: 'smooth' });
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
        // For people who know their way around: once the password is set, the
        // rest of the guided setup can be left for the dashboard.
        $('btn-exit').hidden = !(state.accountDone && current() !== 'done');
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
        ['btn-skip', 'btn-exit', 'btn-back'].forEach((id) => { $(id).disabled = true; });
        try {
            return await task();
        } finally {
            button.disabled = false;
            button.textContent = original;
            ['btn-skip', 'btn-exit', 'btn-back'].forEach((id) => { $(id).disabled = false; });
        }
    }

    // ── Step 1: name and password ───────────────────────────────────────────

    function cleanName(raw) {
        return String(raw || '').toLowerCase().replace(/[\s_.]+/g, '-').replace(/[^a-z0-9-]/g, '');
    }

    function validateAccount() {
        const name = cleanName($('nas-name').value);
        const pw = $('password').value;
        const confirm = $('password-confirm').value;

        const nameOk = NAME_RE.test(name);
        $('nas-name-hint').className = !name || nameOk ? '' : 'bad';
        if (name && !nameOk) $('nas-name-hint').textContent = 'Use letters, numbers and "-", and do not start or end with "-".';
        else $('nas-name-hint').innerHTML = `Letters, numbers and "-". Your computers will find it as <span id="nas-name-preview">${esc(name || '…')}</span>.`;

        const weak = ['password', '12345678', '123456789', 'qwertyui', 'alvaos12', 'admin123'];
        const pwOk = pw.length >= 8 && !weak.includes(pw.toLowerCase());
        const hint = $('password-hint');
        if (!pw) { hint.className = ''; hint.textContent = 'You sign in to AlvaOS with this. At least 8 characters; a short sentence is easy to remember and hard to guess.'; }
        else if (!pwOk) { hint.className = 'bad'; hint.textContent = pw.length < 8 ? `${8 - pw.length} more character${8 - pw.length === 1 ? '' : 's'}.` : 'This password is too easy to guess.'; }
        else { hint.className = 'good'; hint.textContent = `${pw.length >= 14 ? 'Strong password.' : 'Good. Longer is even better.'} Keep it somewhere safe: it cannot be reset from the sign-in page.`; }

        const match = pw && confirm && pw === confirm;
        $('confirm-hint').className = confirm ? (match ? 'good' : 'bad') : '';
        $('confirm-hint').textContent = confirm ? (match ? 'Matches.' : 'The two passwords are not the same yet.') : '';

        $('btn-next').disabled = !(nameOk && pwOk && match);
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

    async function enterStorage() {
        // Once storage is set up there is nothing to choose here any more.
        if (state.pool) {
            go(state.shareChoice || state.share ? 'review' : 'share');
            return;
        }
        setButtons({ next: 'Continue', nextEnabled: false, skip: true });
        const body = $('storage-body');
        body.innerHTML = '';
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
            body.innerHTML = `<div class="note">Storage is already set up: <strong>${esc(managed.name)}</strong>. Nothing is changed on its disks.</div>`;
            setButtons({ next: 'Continue' });
            return;
        }

        const old = new Map();
        disks.filter((d) => d.usage?.role === 'other_pool' && d.usage.pool_id).forEach((d) => {
            const entry = old.get(d.usage.pool_id) || { name: d.usage.pool_name || 'storage', disks: 0 };
            entry.disks += 1;
            old.set(d.usage.pool_id, entry);
        });
        const empty = disks.filter((d) => d.usage?.can_add_to_pool);
        // Disks with something on them from before (another system, an old pool):
        // they can be erased here, after typing ERASE.
        const dirty = disks.filter((d) => d.usage?.can_erase);
        const previous = state.plan && state.plan.mode === 'new' ? new Set(state.plan.devices.map((x) => x.path)) : null;

        const dirtyHtml = !dirty.length ? '' : `<div class="field"><span class="label">${empty.length || old.size ? 'Disks with old data' : 'These disks still have data on them'}</span>
                <small class="erase-hint">AlvaOS only uses a disk with something on it after you erase it.</small>
                <div class="choice-list">${dirty.map((d) => {
                    const health = diskHealth(d);
                    return `
                    <div class="choice erase-row" data-disk="${esc(d.name)}" title="${esc(d.path)}">
                        <span><strong>${esc(diskModel(d))}</strong><small>${esc(diskLine(d))}${health.level !== 'unknown' ? ` · <span class="health ${health.level}">${health.label}</span>` : ''}</small><small>${esc(d.usage.summary || 'Has files on it')}</small></span>
                        <span class="meta size">${formatBytes(d.size_bytes)}</span>
                        <button type="button" class="btn-secondary erase-btn">Erase…</button>
                    </div>`;
                }).join('')}</div></div>`;

        let html = '';
        if (old.size) {
            html += `<div class="field"><span class="label">Found storage from before</span><div class="choice-list">${
                Array.from(old.entries()).map(([id, info], i) => `
                    <label class="choice">
                        <input type="radio" name="storage-mode" value="import:${esc(id)}" data-name="${esc(info.name)}"${(state.plan?.mode === 'import' ? state.plan.importId === id : i === 0) ? ' checked' : ''}>
                        <span><strong>Keep your files from before</strong><small>"${esc(info.name)}" on ${info.disks === 1 ? 'one disk' : `${info.disks} disks`}. Everything on it stays as it is.</small></span>
                        <span></span>
                    </label>`).join('')}
                ${empty.length ? `<label class="choice"><input type="radio" name="storage-mode" value="new"${state.plan?.mode === 'new' ? ' checked' : ''}><span><strong>Set up new storage instead</strong><small>On the empty disks below.</small></span><span></span></label>` : ''}
            </div></div>`;
        }

        if (empty.length) {
            // Like with like: hard disks and SSDs in one pool make the whole pool as
            // slow as the hard disks and waste the SSD. Start with the kind that has
            // the most space on healthy disks; the others stay free (for apps, or a
            // pool of their own). A disk that reports problems is never ticked for you.
            const healthy = empty.filter((d) => ['ok', 'unknown'].includes(diskHealth(d).level));
            const room = {};
            healthy.forEach((d) => { room[diskKind(d)] = (room[diskKind(d)] || 0) + (Number(d.size_bytes) || 0); });
            const mainKind = Object.keys(room).sort((a, b) => room[b] - room[a])[0];
            const kinds = new Set(empty.map(diskKind));
            const anyBad = empty.some((d) => !['ok', 'unknown'].includes(diskHealth(d).level));
            html += `<div class="field" id="new-storage"><span class="label">${empty.length === 1 ? 'This disk will be used' : 'Disks to use'}</span><div class="choice-list">${
                empty.map((d) => {
                    const health = diskHealth(d);
                    const pick = previous ? previous.has(d.path) : (diskKind(d) === mainKind && ['ok', 'unknown'].includes(health.level));
                    return `
                    <label class="choice" title="${esc(d.path)}">
                        <input type="checkbox" class="disk-pick" value="${esc(d.path)}" data-bytes="${Number(d.size_bytes) || 0}"${pick ? ' checked' : ''}>
                        <span><strong>${esc(diskModel(d))}</strong><small>${esc(diskLine(d))} · <span class="health ${health.level}">${health.label}</span></small>${
                            health.text ? `<small class="health-text">${esc(health.text)} Use it only for files you also have somewhere else.</small>` : ''}</span>
                        <span class="meta size">${formatBytes(d.size_bytes)}</span>
                    </label>`;
                }).join('')}</div>${
                    kinds.size > 1 ? '<small class="pick-hint">Only disks of one kind are ticked: hard disks and SSDs together are only as fast as the slowest disk. The others stay free for later.</small>' : ''}${
                    anyBad ? '<small class="pick-hint">A disk that reports problems is not ticked.</small>' : ''}</div>
${dirtyHtml}
                <div class="field" id="protection-field"></div>
                <div class="note quiet" id="erase-note"></div>`;
        } else if (!old.size && !dirty.length) {
            html += `<div class="empty-state">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M22 12H2"/><path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"/><path d="M6 16h.01M10 16h.01"/></svg>
                <strong>No free disk found</strong>
                <p>Connect a disk and press Look again. AlvaOS never uses the disk it runs from.</p>
            </div>`;
        }
        if (!empty.length) html += dirtyHtml;
        body.innerHTML = html;
        body.querySelectorAll('.erase-btn').forEach((btn) => btn.addEventListener('click', () => askErase(btn)));

        body.querySelectorAll('input[name="storage-mode"], .disk-pick').forEach((input) => input.addEventListener('change', updateStorageChoice));
        if (!empty.length && !old.size) {
            state.plan = null;
            setButtons({ next: 'Look again', skip: true });
            return;
        }
        updateStorageChoice();
    }

    // Erasing a disk with files on it is the one thing here that cannot be
    // undone, so it asks like Backup does: name the disk and type ERASE.
    function askErase(btn) {
        const row = btn.closest('.erase-row');
        if (row.querySelector('.erase-confirm')) return;
        const disk = state.disks.find((d) => d.name === row.dataset.disk) || {};
        btn.hidden = true;
        const label = [diskModel(disk), serialTail(disk), formatBytes(disk.size_bytes)].filter(Boolean).join(', ');
        row.insertAdjacentHTML('beforeend', `
            <div class="erase-confirm">
                <p>Everything on <strong>${esc(label)}</strong> is erased for good${disk.usage?.summary ? `: ${esc(disk.usage.summary)}` : ''}. It cannot be brought back.</p>
                <label for="erase-type-${esc(row.dataset.disk)}">Type ERASE to confirm</label>
                <input type="text" id="erase-type-${esc(row.dataset.disk)}" class="erase-type" autocomplete="off" spellcheck="false" autocapitalize="characters">
                <div class="erase-actions">
                    <button type="button" class="btn-quiet erase-cancel">Cancel</button>
                    <button type="button" class="btn-primary btn-danger erase-go" disabled>Erase disk</button>
                </div>
            </div>`);
        const input = row.querySelector('.erase-type');
        const goBtn = row.querySelector('.erase-go');
        input.addEventListener('input', () => { goBtn.disabled = input.value.trim().toUpperCase() !== 'ERASE'; });
        input.addEventListener('keydown', (event) => {
            if (event.key === 'Enter') {
                event.preventDefault();
                event.stopPropagation();
                if (!goBtn.disabled) goBtn.click();
            }
        });
        row.querySelector('.erase-cancel').addEventListener('click', () => {
            row.querySelector('.erase-confirm').remove();
            btn.hidden = false;
            btn.focus();
        });
        goBtn.addEventListener('click', async () => {
            goBtn.disabled = true;
            input.disabled = true;
            goBtn.textContent = 'Erasing…';
            try {
                await api(`/storage/disks/${encodeURIComponent(row.dataset.disk)}/wipe`, { method: 'POST', json: {} });
                enterStorage();
            } catch (e) {
                showError(e.message);
                goBtn.textContent = 'Erase disk';
                input.disabled = false;
                goBtn.disabled = false;
            }
        });
        input.focus();
    }

    function storageMode() {
        const checked = document.querySelector('input[name="storage-mode"]:checked');
        return checked ? checked.value : 'new';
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
        const newBlock = $('new-storage');
        if (mode.startsWith('import:')) {
            if (newBlock) {
                newBlock.hidden = true;
                $('protection-field').hidden = true;
                $('erase-note').hidden = true;
            }
            const radio = document.querySelector('input[name="storage-mode"]:checked');
            state.plan = { mode: 'import', importId: mode.slice(7), importName: radio?.dataset.name || 'storage' };
            setButtons({ next: 'Continue', skip: true });
            return;
        }
        if (!newBlock) return;
        newBlock.hidden = false;
        $('protection-field').hidden = false;
        $('erase-note').hidden = false;

        const picks = Array.from(document.querySelectorAll('.disk-pick:checked'));
        const sizes = picks.map((p) => Number(p.dataset.bytes) || 0);
        const field = $('protection-field');
        const previous = document.querySelector('input[name="protection"]:checked')?.value
            || (state.plan?.mode === 'new' ? state.plan.raid : '');
        let raid = 'single';
        if (picks.length >= 2) {
            raid = previous || 'raid1';
            if (raid === 'raid1c3' && picks.length < 3) raid = 'raid1';
            const usable = (copies) => `${formatBytes(usableBytes(sizes, copies))} usable`;
            const option = (value, title, text, meta) => `<label class="choice"><input type="radio" name="protection" value="${value}"${raid === value ? ' checked' : ''}><span><strong>${title}</strong><small>${text}</small></span><span class="meta">${meta}</span></label>`;
            field.innerHTML = `<span class="label">How safe should your files be?</span><div class="choice-list">
                ${option('raid1', 'Mirrored', 'Recommended. Every file is on two disks, so one disk can fail without losing anything.', usable(2))}
                ${picks.length >= 3 ? option('raid1c3', 'Three copies', 'Every file is on three disks, so two disks can fail at the same time.', usable(3)) : ''}
                ${option('single', 'Use all space', 'No copy: if one disk fails, the files on it are lost.', usable(1))}
            </div><small class="choice-hint">Need something else? Skip this step and set up storage yourself in Storage.</small>`;
            field.querySelectorAll('input').forEach((i) => i.addEventListener('change', updateStorageChoice));
        } else if (picks.length === 1) {
            field.innerHTML = '<div class="note">One disk keeps one copy of your files. Add a second disk later and AlvaOS can mirror it.</div>';
        } else {
            field.innerHTML = '';
        }
        $('erase-note').textContent = picks.length
            ? 'Nothing is erased yet. You check everything on the last screen first.'
            : 'Tick at least one disk, or skip this step.';

        const devices = picks.map((p) => {
            const disk = state.disks.find((d) => d.path === p.value) || { path: p.value };
            return { path: p.value, model: diskModel(disk), serial: serialTail(disk), kind: diskKind(disk), bytes: Number(disk.size_bytes) || 0, health: diskHealth(disk) };
        });
        state.plan = picks.length ? { mode: 'new', devices, raid, usable: usableBytes(sizes, { raid1: 2, raid1c3: 3 }[raid] || 1) } : null;
        setButtons({ next: 'Continue', nextEnabled: picks.length > 0, skip: true });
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
        // Back to the disks only while nothing has been done to them.
        setButtons({ next: 'Continue', back: !state.pool, skip: true });
        validateShare();
    }

    function validateShare() {
        const access = document.querySelector('input[name="share-access"]:checked').value;
        $('person-fields').hidden = access !== 'person';
        $('person-password-field').hidden = $('person-same-password').checked;
        const shareOk = SHARE_RE.test($('share-name').value.trim());
        $('share-name-hint').className = shareOk ? '' : 'bad';
        let ok = shareOk;
        if (access === 'person') {
            const user = $('person-name').value.trim().toLowerCase();
            const userOk = USER_RE.test(user) && !RESERVED_USERS.includes(user);
            $('person-name-hint').className = !user || userOk ? '' : 'bad';
            $('person-name-hint').textContent = !user || userOk
                ? 'Your computer asks for it when it opens the folder. It is also how you sign in to the Hub, for files and photos in the browser and on your phone.'
                : (RESERVED_USERS.includes(user) ? 'This name is taken by the system. Use your own name, like alex.' : 'Start with a letter; use lowercase letters, numbers, - and _.');
            $('same-password-hint').textContent = userOk
                ? `You sign in to the folder as ${user}, with the same password as this page. You can change it later.`
                : 'One password to remember. You can change it later.';
            ok = ok && userOk && (state.personCreated === user || $('person-same-password').checked || $('person-password').value.length >= 8);
        }
        $('btn-next').disabled = !ok;
    }

    function collectShare() {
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

        parts.push(`<div class="review-group"><div class="review-head"><h2>This NAS</h2></div>
            <p>${esc(state.hostname || cleanName($('nas-name').value))} <span class="muted">· ${esc((state.timezone || $('tz-select').value || 'UTC').replace(/_/g, ' '))}</span></p></div>`);

        if (state.pool) {
            parts.push(`<div class="review-group"><div class="review-head"><h2>Storage</h2></div><p>Ready: ${esc(state.pool.name)}.</p></div>`);
        } else if (plan && plan.mode === 'new') {
            const [title, text] = RAID_TEXT[plan.raid] || RAID_TEXT.single;
            const safe = plan.raid !== 'single';
            parts.push(`<div class="review-group"><div class="review-head"><h2>Storage</h2>${change('storage', 'Change')}</div>
                <p><strong>${esc(title)}</strong> · ${formatBytes(plan.usable)} usable</p>
                <p class="${safe ? 'review-safe' : 'review-risk'}">${esc(plan.devices.length === 1 ? 'One disk, no copy: if it fails, the files on it are lost.' : text)}</p>
                <ul class="review-disks">${plan.devices.map((d) => `<li><span>${esc(d.model)}</span><small>${esc([d.serial, formatBytes(d.bytes), 'will be erased'].filter(Boolean).join(' · '))}</small></li>`).join('')}</ul></div>`);
        } else if (plan && plan.mode === 'import') {
            parts.push(`<div class="review-group"><div class="review-head"><h2>Storage</h2>${change('storage', 'Change')}</div>
                <p>Keep your files from before: <strong>${esc(plan.importName)}</strong>.</p><p class="muted">Nothing on these disks is erased.</p></div>`);
        } else if (plan && plan.mode === 'existing') {
            parts.push(`<div class="review-group"><div class="review-head"><h2>Storage</h2></div><p>Already set up: <strong>${esc(plan.pool.name)}</strong>. Nothing is changed.</p></div>`);
        }

        if (state.share) {
            parts.push(`<div class="review-group"><div class="review-head"><h2>Shared folder</h2></div><p>Ready: ${esc(state.share.name)}.</p></div>`);
        } else if (choice) {
            const who = choice.guest
                ? 'Everyone on your home network, without a password.'
                : `Only you. You sign in as <strong>${esc(choice.user)}</strong>${choice.samePassword ? ', with the same password as this page' : ', with its own password'}.`;
            parts.push(`<div class="review-group"><div class="review-head"><h2>Shared folder</h2>${change('share', 'Change')}</div>
                <p><strong>${esc(choice.name)}</strong></p><p class="muted">${who}</p>
                <p class="muted">${choice.backup ? 'A restore point every day.' : 'No restore points yet.'}</p></div>`);
        } else {
            parts.push(`<div class="review-group"><div class="review-head"><h2>Shared folder</h2>${change('share', 'Add one')}</div><p class="muted">None for now. You can create one later in Storage.</p></div>`);
        }
        $('review-body').innerHTML = parts.join('');
        $('review-body').querySelectorAll('[data-change]').forEach((b) => b.addEventListener('click', () => go(b.dataset.change)));

        const erase = needsErase();
        $('review-lead').textContent = erase
            ? 'Check that this is right. Nothing has been erased yet.'
            : 'Check that this is right, then finish.';
        $('erase-ack').hidden = !erase;
        $('run-list').hidden = true;
        if (erase) {
            const n = plan.devices.length;
            $('erase-ok-text').textContent = n === 1
                ? 'I understand that everything on this disk will be erased.'
                : `I understand that everything on these ${n} disks will be erased.`;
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

    async function finish() {
        const plan = state.plan;
        const choice = state.shareChoice;
        const tasks = [];
        if (!state.pool && plan) {
            if (plan.mode === 'new') tasks.push({ label: plan.devices.length === 1 ? 'Erasing the disk and setting up storage' : `Erasing ${plan.devices.length} disks and setting up storage`, run: createPool });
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
        const devices = plan.devices.map((d) => d.path);
        const raid = devices.length >= 2 ? plan.raid : 'single';
        const result = await api('/storage/pools', { method: 'POST', json: { name: POOL_NAME, devices, raid_level: raid } });
        state.pool = { id: result.pool_id, name: POOL_NAME, mount_point: result.mount_point || `/mnt/alvaos/${POOL_NAME}`, how: 'created', raid, disks: devices.length };
    }

    async function importPool() {
        const id = state.plan.importId;
        await api('/storage/pools/import', { method: 'POST', json: { pool_id: id } });
        const pools = (await api('/storage/pools').catch(() => ({}))).pools || [];
        const pool = pools.find((p) => p.id === id) || pools.find((p) => p.is_managed && !p.is_system_pool);
        if (!pool) throw new Error('The storage was connected but could not be read yet. Continue in Storage.');
        state.pool = { id: pool.id, name: pool.name, mount_point: pool.mount_point, how: 'imported' };
    }

    async function createShare() {
        const c = state.shareChoice;
        if (!c.guest && state.personCreated !== c.user) {
            await api('/users', { method: 'POST', json: { username: c.user, password: c.password } });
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
        });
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
        return `<div class="address"><span><span class="who">${esc(who)}</span><code>${esc(text)}</code></span><button type="button" class="btn-secondary copy" data-copy="${esc(text)}">Copy</button></div>`;
    }

    async function enterDone() {
        setButtons({ next: 'Open the dashboard' });
        const host = state.hostname || 'your-nas';
        const items = [];
        items.push(state.nameFailed
            ? ['warn', 'Password set', `The name could not be changed yet; it is still ${esc(host)}. <a href="/system.html#network">Try again in Settings</a>.`]
            : ['ok', 'Name and password set', `This NAS is called ${esc(host)}.`]);
        if (state.pool) {
            const how = { created: 'Storage set up', imported: 'Storage from before connected', existing: 'Storage ready' }[state.pool.how];
            const detail = state.pool.how === 'created'
                ? ({
                    raid1: `Mirrored on ${state.pool.disks} disks: one can fail without losing files.`,
                    raid1c3: `Three copies on ${state.pool.disks} disks: two can fail without losing files.`,
                }[state.pool.raid] || `On ${state.pool.disks === 1 ? 'one disk' : `${state.pool.disks} disks`}, without a copy.`)
                : `${state.pool.name}. Your files on it are as they were.`;
            items.push(['ok', how, esc(detail)]);
        } else {
            items.push(['later', 'Storage: later', 'The dashboard reminds you. Open Storage when your disks are connected.']);
        }
        if (state.share) {
            items.push(['ok', `Shared folder ${esc(state.share.name)}`, state.share.guest
                ? 'Everyone on your home network can open it.'
                : esc(`Sign in as ${state.share.person}${state.shareChoice?.samePassword ? ' with the same password as this page' : ' with the folder password'}.`)]);
            if (state.backup) items.push(['ok', 'Daily restore points', 'Kept for a month, then one a week and one a month, back to a year.']);
            else items.push(['later', 'Restore points: later', 'Turn them on in Backup.']);
        } else if (state.pool) {
            items.push(['later', 'Shared folder: later', 'Create one in Storage.']);
        }
        $('done-list').innerHTML = items.map(([kind, title, detail]) => `
            <li><span class="mark${kind === 'ok' ? '' : ` ${kind}`}">${kind === 'ok' ? '✓' : (kind === 'warn' ? '!' : '–')}</span><span><strong>${title}</strong><small>${detail}</small></span></li>`).join('');

        const renderAddresses = () => {
            const web = [addressRow('By name', webAddress(`${host}.local`))];
            if (state.ip && state.ip !== '127.0.0.1') web.push(addressRow('By address, if the name does not work', webAddress(state.ip)));
            let html = `<div class="done-block"><span class="label">Open AlvaOS from other devices at home</span>${web.join('')}<small>Bookmark it. This is where you sign in with the admin password.</small></div>`;
            if (state.share) {
                const share = state.share.name;
                html += `<div class="done-block"><span class="label">Open ${esc(share)} from your computers</span>
                    ${addressRow('Windows: File Explorer, address bar', `\\\\${host}\\${share}`)}
                    ${addressRow('Mac: Finder › Go › Connect to Server', `smb://${host}.local/${share}`)}
                    <small>Phones: in the Files app, connect to a server and use the Mac address.</small></div>`;
            }
            $('done-addresses').innerHTML = html;
            $('done-addresses').querySelectorAll('[data-copy]').forEach((b) => b.addEventListener('click', () => copyText(b.dataset.copy, b)));
        };
        renderAddresses();
        if (!state.ip) {
            const local = window.location.hostname;
            if (/^\d+\.\d+\.\d+\.\d+$/.test(local) && local !== '127.0.0.1') state.ip = local;
            try {
                const net = await api('/system/network');
                if (net && net.ip_address) state.ip = net.ip_address;
            } catch (_e) { /* the name alone is enough */ }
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
                return go('review');
            }
            if (step === 'review') {
                await withBusy(button, 'Working…', finish);
                return go('done');
            }
            if (step === 'done') window.location.href = '/';
        } catch (e) {
            showError(e.message);
            if (step === 'account' && e.status === 409) {
                // Setup was already finished (another browser): go and sign in.
                window.location.href = '/login.html';
            }
            if (step === 'review') {
                // Whatever is still to do can be tried again from here.
                $('erase-ack').hidden = !needsErase();
                updateReviewButton();
            }
        }
        return undefined;
    });

    $('btn-exit').addEventListener('click', () => {
        window.location.href = '/';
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
        } else if (current() === 'share') {
            state.shareChoice = null;
            if (state.plan && state.plan.mode === 'existing') {
                state.pool = { ...state.plan.pool, how: 'existing' };
                go('done');
            } else {
                go('review');
            }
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
    document.querySelectorAll('input[name="share-access"], #person-same-password').forEach((el) => el.addEventListener('change', validateShare));
    document.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' && event.target.tagName === 'INPUT' && event.target.type !== 'checkbox' && event.target.type !== 'radio'
            && !event.target.classList.contains('erase-type') && !$('btn-next').disabled && !$('btn-next').hidden) {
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
