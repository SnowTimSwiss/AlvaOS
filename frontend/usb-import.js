// A plugged-in SD card or USB drive: one quiet line at the top of the page,
// and a dialog that looks for new photos, imports them and says when the card
// can be pulled out (backend/usb_import.py). Loaded on every admin page by
// notifications.js. Nothing is opened or copied without a click.
(function () {
    const API = '/api/v1/usb-import';
    const IDLE_MS = 8000;
    const BUSY_MS = 1000;
    const main = document.getElementById('main-content');
    if (!main) return;

    let data = null;
    let dlg = null;
    let timer = null;
    let shown = '';

    const esc = (v) => escapeHtml(v);
    // Cards are sold in decimal sizes: a "64 GB" card is 64, not 59.6.
    function size(bytes) {
        const units = ['bytes', 'KB', 'MB', 'GB', 'TB'];
        let n = Number(bytes) || 0;
        let i = 0;
        while (n >= 1000 && i < units.length - 1) { n /= 1000; i += 1; }
        return `${n >= 10 || i === 0 ? Math.round(n) : n.toFixed(1)} ${units[i]}`;
    }
    const count = (n, one, many) => `${n} ${n === 1 ? one : many}`;
    const key = (v) => `alvaos_usb_dismissed_${v.id}_${v.size}`;
    const dismissed = (v) => { try { return sessionStorage.getItem(key(v)) === '1'; } catch (_e) { return false; } };
    const running = () => data && ['looking', 'copying'].includes(data.run.phase);

    async function call(path, body) {
        const options = body === undefined ? {} : {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
        };
        const res = await fetch(API + path, options);
        const json = await res.json().catch(() => ({}));
        if (!res.ok) {
            const error = new Error(json.error || 'The NAS did not answer.');
            error.status = res.status;
            throw error;
        }
        return json;
    }

    function schedule() {
        clearTimeout(timer);
        timer = setTimeout(poll, running() ? BUSY_MS : IDLE_MS);
    }

    async function poll() {
        if (document.hidden || !localStorage.getItem('alvaos_token')) { schedule(); return; }
        try {
            data = await call('');
        } catch (error) {
            if (error.status === 403 || error.status === 404) return;   // not the admin, or an older NAS
            schedule();
            return;
        }
        if (!data || !Array.isArray(data.volumes)) return;
        render();
        schedule();
    }

    async function act(path, body) {
        try {
            data = await call(path, body);
            render();
        } catch (error) {
            if (dlg) dlg.$('.usb-error').textContent = error.message;
        }
        schedule();
    }

    // ── The line at the top of the page ──────────────────────────────────

    function renderBanner() {
        let box = document.getElementById('usb-banner');
        const run = data.run;
        const volume = data.volumes.find((v) => !dismissed(v));
        let text = '';
        let buttons = '';
        if (running()) {
            const name = run.volume.kind;
            text = run.phase === 'copying' ? `Importing from the ${name}: ${run.done} of ${run.new}` : `Looking at the ${name}…`;
            buttons = '<button type="button" class="btn-secondary" data-usb="open">Show</button>';
        } else if (volume) {
            const into = data.destination ? data.destination.name : 'a folder';
            text = `${volume.kind} found (${size(volume.size)}). Import new photos into ${into}?`;
            buttons = `<button type="button" class="btn-secondary" data-usb="later">Not now</button>
                <button type="button" class="btn-primary" data-usb="import">Import…</button>`;
        }
        if (!text) { box?.remove(); return; }
        if (!box) {
            box = document.createElement('section');
            box.id = 'usb-banner';
            box.className = 'usb-banner';
            box.setAttribute('aria-live', 'polite');
            main.prepend(box);
        }
        const html = `<span class="usb-banner-text">${esc(text)}</span><span class="usb-banner-actions">${buttons}</span>`;
        if (box.dataset.html === html) return;
        box.dataset.html = html;
        box.innerHTML = html;
        box.querySelector('[data-usb="later"]')?.addEventListener('click', () => {
            try { sessionStorage.setItem(key(volume), '1'); } catch (_e) { /* storage off */ }
            render();
        });
        box.querySelector('[data-usb="import"]')?.addEventListener('click', () => open(volume.id));
        box.querySelector('[data-usb="open"]')?.addEventListener('click', () => open(run.volume.id));
    }

    // ── The dialog ───────────────────────────────────────────────────────

    function open(volumeId) {
        dlg = openDialog({
            title: 'Import photos',
            size: 'narrow',
            body: '<div class="usb-content"></div><p class="usb-error" role="alert"></p>',
            actions: '<span class="usb-actions"></span>',
            // Looking, the choice, the progress and the result take turns in here.
            steps: [{ room: 250, actions: '<span class="usb-actions"><button type="button" class="btn-secondary">Cancel</button><button type="button" class="btn-primary">Import 1000 files</button></span>' }],
            onClose: () => {
                dlg = null;
                shown = '';
                // Closing keeps a running import going; a finished one is put away.
                if (data && ['ready', 'done', 'stopped'].includes(data.run.phase)) act('/cancel', {});
            },
        });
        dlg.volumeId = volumeId;
        const idle = data.run.phase === 'idle' || (data.run.volume && data.run.volume.id !== volumeId && !running());
        if (idle && data.destination) act('/look', { volume: volumeId });
        renderDialog();
    }

    function folderPicker() {
        const current = data.destination?.id || '';
        const options = (current ? '' : '<option value="" selected>Choose a folder…</option>')
            + data.destinations.map((d) => `<option value="${esc(d.id)}"${d.id === current ? ' selected' : ''}>${esc(d.name)}</option>`).join('');
        return `<label class="usb-folder">Copy into<select class="usb-destination">${options}</select></label>
            <p class="usb-hint">Sorted into folders by the month the picture was taken.</p>`;
    }

    function view() {
        const run = data.run;
        const volume = data.volumes.find((v) => v.id === dlg.volumeId);
        const kind = run.volume?.kind || volume?.kind || 'drive';
        const look = '<button type="button" class="btn-primary" data-usb="look">Look for new photos</button>';
        const close = (label) => `<button type="button" class="btn-secondary" data-close>${label}</button>`;
        if (run.phase === 'looking') {
            return {
                body: `<p>Looking for new photos. Nothing on the ${esc(kind)} is changed.</p>
                    <p class="usb-hint">${run.checked ? `Compared ${run.checked} of ${run.found}` : `${count(run.found || 0, 'file', 'files')} found`}</p>`,
                actions: '<button type="button" class="btn-secondary" data-usb="stop">Stop</button>',
            };
        }
        if (run.phase === 'ready') {
            const already = run.already ? `<p class="usb-hint">${count(run.already, 'file is', 'files are')} already on the NAS and will be left out.</p>` : '';
            const unreadable = run.unreadable ? `<p class="usb-hint">${count(run.unreadable, 'file', 'files')} could not be read.</p>` : '';
            const partial = run.checked_all === false ? '<p class="usb-hint">The folder is very large: some files may be copied twice.</p>' : '';
            if (!run.new) {
                return { body: `<p>Everything on the ${esc(kind)} is already on the NAS. You can unplug it.</p>${unreadable}`,
                    actions: close('Done') };
            }
            const room = run.enough_room ? '' : `<p class="usb-warning">Not enough room: ${size(run.free)} free. Choose another folder or make room.</p>`;
            return {
                body: `${folderPicker()}<p><strong>${count(run.new, 'new photo or video', 'new photos and videos')}</strong> (${size(run.bytes)})</p>${already}${unreadable}${partial}${room}`,
                actions: `${close('Cancel')}<button type="button" class="btn-primary" data-usb="start"${run.enough_room ? '' : ' disabled'}>Import ${count(run.new, 'file', 'files')}</button>`,
            };
        }
        if (run.phase === 'copying') {
            const percent = Math.round(100 * run.done_bytes / Math.max(run.bytes, 1));
            return {
                body: `<p>Importing ${run.done} of ${run.new} into ${esc(run.folder)}.</p>
                    <div class="usb-progress" role="progressbar" aria-label="Import" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${percent}"><span style="width:${percent}%"></span></div>
                    <p class="usb-hint">Leave the ${esc(kind)} plugged in. You can close this window.</p>`,
                actions: `<button type="button" class="btn-secondary" data-usb="stop">Stop</button>${close('Close')}`,
            };
        }
        if (run.phase === 'done' || run.phase === 'stopped') {
            const imported = run.done !== undefined ? `<p><strong>${count(run.done, 'file', 'files')} imported</strong> into ${esc(run.folder)}.</p>` : '';
            const failed = run.failed_count ? `<p class="usb-warning">${count(run.failed_count, 'file', 'files')} could not be imported: ${esc(run.failed.join(', '))}${run.failed_count > run.failed.length ? '…' : ''}</p>` : '';
            const why = run.message ? `<p class="usb-warning">${esc(run.message)} What was imported is kept; nothing on the ${esc(kind)} was changed.</p>` : '';
            const unplug = volume ? (run.unplug === false
                ? `<p class="usb-warning">The ${esc(kind)} is still busy. Wait a minute before you unplug it.</p>`
                : `<p>You can unplug the ${esc(kind)} now.</p>`) : '';
            return { body: `${why}${imported}${failed}${unplug}`,
                actions: `${volume && run.phase === 'stopped' ? close('Close') + look : close('Done')}` };
        }
        if (!volume) return { body: '<p>The drive was unplugged.</p>', actions: close('Close') };
        return { body: folderPicker(), actions: `${close('Cancel')}${look}` };
    }

    function renderDialog() {
        if (!dlg || !data) return;
        const next = view();
        const signature = next.body + next.actions;
        if (signature === shown) return;
        shown = signature;
        const focused = dlg.dialog.contains(document.activeElement) ? document.activeElement.dataset.usb : null;
        dlg.$('.usb-content').innerHTML = next.body;
        dlg.$('.usb-actions').innerHTML = next.actions;
        if (focused) dlg.$(`[data-usb="${focused}"]`)?.focus();
        dlg.$('.usb-destination')?.addEventListener('change', (e) => {
            if (e.target.value) act('/destination', { destination: e.target.value });
        });
        dlg.$('[data-usb="look"]')?.addEventListener('click', () => {
            dlg.$('.usb-error').textContent = '';
            if (!data.destination) { dlg.$('.usb-error').textContent = 'Choose a folder first.'; return; }
            act('/look', { volume: dlg.volumeId });
        });
        dlg.$('[data-usb="start"]')?.addEventListener('click', (e) => { e.target.disabled = true; act('/start', {}); });
        dlg.$('[data-usb="stop"]')?.addEventListener('click', () => act('/cancel', {}));
    }

    function render() {
        if (!data) return;
        renderBanner();
        renderDialog();
    }

    poll();
}());
