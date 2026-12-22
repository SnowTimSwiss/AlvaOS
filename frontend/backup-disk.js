// Backup › Your files › Settings › USB backup disk: a second copy of the restore
// points on a USB disk (backend/backup_copy.py). The disk is a pool made in
// Storage; here it is chosen, copied to and safely removed, in a dialog. The
// page itself shows one line about it (backup.js reads window.backupDisk).
(function () {
    const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    let state = null;
    let polling = 0;
    let newDisks = [];
    let dlg = null;

    async function api(path, options = {}) {
        const res = await backupApi(path, options);
        const data = res ? await backupReadJson(res) : null;
        if (!res || !res.ok) throw new Error(backupPlain(data && data.error, 'That did not work.'));
        return data;
    }

    function when(iso) {
        return iso ? backupFormatDate(iso) : '';
    }

    // An empty disk (usually a USB disk just plugged in) can become the backup
    // disk in one step: a pool of its own, then chosen here.
    async function findNewDisks() {
        try {
            const data = await api('/storage/disks');
            newDisks = (data.disks || []).filter((d) => d.usage && d.usage.can_add_to_pool);
        } catch (_e) {
            newDisks = [];
        }
    }

    function diskName(d) {
        return d.model && d.model !== 'Unknown' ? d.model : (d.is_removable ? 'USB disk' : 'Disk');
    }

    function diskLabel(d) {
        const size = d.size_bytes ? window.alvaosFormatBytes(d.size_bytes) : '';
        return [diskName(d), size].filter(Boolean).join(' \u00b7 ');
    }

    // One short line for the page and the settings dialog.
    function summary() {
        if (!state) return { on: false, text: 'Checking\u2026' };
        if (!state.enabled) return { on: false, text: 'Not set up' };
        let text;
        if (state.running) text = 'Copying\u2026';
        else if (state.ejected) text = 'Safe to unplug';
        else if (state.connected) text = state.last_error ? 'Last copy failed' : 'Up to date';
        else if (state.stale) text = 'Not connected for a week';
        else text = state.last_copy_at ? `Not connected \u00b7 last copy ${backupWhen(state.last_copy_at)}` : 'Not connected yet';
        const tone = state.last_error && !state.running ? 'bad' : (state.stale && !state.connected ? 'warn' : '');
        return { on: true, text, tone, name: state.pool_name };
    }

    async function useNewDisk(path) {
        const disk = newDisks.find((d) => d.path === path);
        if (!disk) return;
        const ok = await window.showConfirm('Erase this disk?\nEverything on it is erased. It then keeps a copy of your restore points.',
            {
                danger: true,
                confirmLabel: 'Erase and use disk',
                requireText: 'ERASE',
                details: [
                    { label: 'Disk', value: diskName(disk) },
                    { label: 'Size', value: disk.size_bytes ? window.alvaosFormatBytes(disk.size_bytes) : '-' },
                ],
            });
        if (!ok) return;
        const taken = new Set((state.choices || []).map((c) => String(c.name)));
        let name = 'backup';
        for (let n = 2; taken.has(name); n += 1) name = `backup-${n}`;
        const button = dlg && dlg.$('#copy-new');
        if (button) { button.disabled = true; button.textContent = 'Setting up the disk\u2026'; }
        await act(async () => {
            const pool = await api('/storage/pools', { method: 'POST', json: { name, devices: [path], raid_level: 'single' } });
            await api('/backup/copy', { method: 'POST', json: { pool_id: pool.pool_id } });
            await api('/backup/copy/run', { method: 'POST', json: {} });
            watch();
        }, 'The disk is your backup disk now. The first copy has started.');
    }

    function bodyHtml() {
        if (!state) return '<div class="flow-loading">Loading&hellip;</div>';
        if (!state.enabled) {
            const usable = (state.choices || []).filter((c) => c.usable);
            const parts = ['<p class="flow-lead">Keep a second copy on a USB disk. Plug it in now and then; AlvaOS copies what is new.</p>'];
            if (usable.length) {
                parts.push(`
                    <div class="bk-field">
                        <label class="setting-label" for="copy-pool">Use a disk you already have</label>
                        <div class="bk-line">
                            <select id="copy-pool" class="select-input">
                                ${usable.map((c) => `<option value="${esc(c.id)}">${esc(c.name)}${c.connected ? '' : ' (not connected)'}</option>`).join('')}
                            </select>
                            <button type="button" class="btn-secondary" id="copy-on">Use this disk</button>
                        </div>
                        <p class="bk-hint">What is on it stays.</p>
                    </div>`);
            }
            if (newDisks.length) {
                parts.push(`
                    <div class="bk-field">
                        <label class="setting-label" for="copy-disk">${usable.length ? 'Or use an empty disk' : 'Use this disk'}</label>
                        <div class="bk-line">
                            <select id="copy-disk" class="select-input">
                                ${newDisks.map((d) => `<option value="${esc(d.path)}">${esc(diskLabel(d))}</option>`).join('')}
                            </select>
                            <button type="button" class="btn-secondary" id="copy-new">Erase and use&hellip;</button>
                        </div>
                        <p class="bk-hint">It is erased first.</p>
                    </div>`);
            }
            if (!usable.length && !newDisks.length) {
                parts.push(`
                    <div class="bk-row">
                        <div class="bk-row-text"><strong>Connect a USB disk</strong><span>Then look again.</span></div>
                        <button type="button" class="btn-secondary" id="copy-look">Look again</button>
                    </div>`);
            }
            return parts.join('');
        }
        const s = summary();
        return `
            <dl class="bk-facts">
                <dt>Disk</dt><dd>${esc(state.pool_name)}</dd>
                <dt>State</dt><dd>${esc(s.text)}</dd>
                <dt>Last copy</dt><dd>${state.last_copy_at ? esc(when(state.last_copy_at)) : 'Not yet'}</dd>
            </dl>
            ${state.last_error && !state.running ? `<div class="bk-problem" style="margin:0 0 12px"><p><strong>The last copy did not work.</strong> ${esc(backupPlain(state.last_error, ''))}${backupProblem(state.last_error)?.kind === 'disk' ? '' : ' Your files on this NAS are not changed.'}</p>${problemDetails(state.last_error)}</div>` : ''}
            <div class="bk-line">
                ${state.connected && !state.running ? '<button type="button" class="btn-secondary" id="copy-run">Copy now</button>' : ''}
                ${state.mounted && !state.running ? '<button type="button" class="btn-secondary" id="copy-eject">Safely remove</button>' : ''}
            </div>`;
    }

    function actionsHtml() {
        const off = state && state.enabled ? '<button type="button" class="bk-danger-link" id="copy-off">Stop using it</button>' : '';
        return `${off}<button type="button" class="btn-secondary" data-close>Close</button>`;
    }

    function renderDialog() {
        if (!dlg || dlg.closed) return;
        const hadFocus = dlg.dialog.contains(document.activeElement);
        dlg.body.innerHTML = bodyHtml();
        dlg.$('.modal-actions').innerHTML = actionsHtml();
        if (hadFocus || !dlg.dialog.contains(document.activeElement)) (dlg.$('.modal-body select, .modal-body button, .modal-actions button') || dlg.$('.modal-close-x')).focus();
        dlg.$('#copy-new')?.addEventListener('click', () => useNewDisk(dlg.$('#copy-disk').value));
        dlg.$('#copy-look')?.addEventListener('click', () => load());
        dlg.$('#copy-on')?.addEventListener('click', () => act(() => api('/backup/copy', { method: 'POST', json: { pool_id: dlg.$('#copy-pool').value } }), 'The backup disk is set. Copying starts when it is connected.'));
        dlg.$('#copy-run')?.addEventListener('click', () => act(async () => { await api('/backup/copy/run', { method: 'POST', json: {} }); watch(); }, 'Copying to the backup disk.'));
        dlg.$('#copy-eject')?.addEventListener('click', () => act(async () => { const r = await api('/backup/copy/eject', { method: 'POST', json: {} }); backupNotify(r.message || 'Safe to unplug', 'success'); }, ''));
        dlg.$('#copy-off')?.addEventListener('click', async () => {
            const ok = await window.showConfirm('Stop using this disk?\nIts copies stay on it.', { confirmLabel: 'Stop using it' });
            if (ok) act(() => api('/backup/copy', { method: 'POST', json: { enabled: false } }), 'The backup disk is no longer used.');
        });
    }

    function open() {
        if (dlg && !dlg.closed) return;
        dlg = openDialog({
            title: 'USB backup disk', className: 'bk-settings', body: bodyHtml(), actions: actionsHtml(),
            // What is shown depends on the disk; this is room for the longest view.
            steps: [{ room: 260, actions: '<button type="button" class="bk-danger-link">Stop using it</button><button type="button" class="btn-secondary">Close</button>' }],
            onClose: () => { dlg = null; },
        });
        renderDialog();
        load();
    }

    async function act(work, message) {
        try {
            await work();
            if (message) backupNotify(message, 'success');
        } catch (e) {
            backupNotify(e.message, 'error');
        }
        load();
    }

    // After "Copy now": look again a few times until the copy is done.
    function watch() {
        clearInterval(polling);
        polling = 0;
        let rounds = 0;
        polling = setInterval(async () => {
            rounds += 1;
            await load();
            if (!state || !state.running || rounds > 720) { clearInterval(polling); polling = 0; }
        }, 5000);
    }

    async function load() {
        try {
            state = await api('/backup/copy');
            if (!state.enabled) await findNewDisks();
        } catch (e) {
            state = null;
        }
        renderDialog();
        if (window.onBackupDiskChange) window.onBackupDiskChange();
        if (state && state.running && !polling) watch();   // a copy started by itself or in another tab
    }

    window.backupDisk = { load, open, summary, get state() { return state; } };

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', load);
    else load();
})();
