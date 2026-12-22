// The "Virtual machines" page: set up once, then make, start and watch
// machines, and open their screen in the browser (noVNC).
// backend/vm_manager.py, vm_ops.py, vm_console.py; docs/VMS.md.
(function () {
    const $ = (id) => document.getElementById(id);
    const esc = window.escapeHtml || ((v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])));
    const svg = (name) => (window.alvaIcon ? window.alvaIcon(name, '', 'aria-hidden="true"') : '');
    const toast = (text, kind) => window.showToast && window.showToast(text, kind || 'success');
    const OS_ICON = { windows11: 'monitor', windows10: 'monitor', linux: 'terminal', other: 'cpu', haos: 'house' };
    const OS_PRESET = { windows11: [4, 8192, 80], windows10: [2, 4096, 64], linux: [2, 2048, 32], other: [1, 1024, 16], haos: [2, 2048, 32] };
    const STATE_TEXT = { running: 'Running', starting: 'Starting…', stopping: 'Shutting down…', failed: 'Stopped with a problem', stopped: 'Off' };
    let state = null;
    let isos = null;
    let dialogs = 0;
    let screen = null;

    async function call(path = '', options = {}) {
        const res = await fetch(`${API_BASE}/vms${path}`, {
            ...options,
            headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || 'That did not work.');
        return data;
    }
    const post = (path, body, method = 'POST') => call(path, { method, body: body === undefined ? undefined : JSON.stringify(body) });

    const gb = (mb) => (mb % 1024 === 0 ? String(mb / 1024) : (mb / 1024).toFixed(1));
    const bytes = (n) => (n === null || n === undefined ? '' : window.alvaosFormatBytes(n));
    const fileSize = (n) => window.alvaosFormatBytes(n);

    // ── The page ───────────────────────────────────────────────────────────
    function render() {
        const actions = $('vm-actions');
        const ok = state.ready;
        // The page's one primary button sits in the page head.
        actions.innerHTML = ok ? '<button type="button" class="btn-primary" id="vm-new">New virtual machine</button>' : '';
        if (actions.firstChild) $('vm-new').onclick = () => newDialog();
        renderSetup();
        renderList();
    }

    function renderSetup() {
        const box = $('vm-setup');
        const st = state;
        if (st.ready) { box.innerHTML = st.problem ? `<div class="vm-note bad">${esc(st.problem)}</div>` : ''; return; }
        const job = st.job || {};
        if (!st.host.supported) {
            box.innerHTML = `<section class="vm-card"><h2>This NAS cannot run virtual machines</h2><p>${esc(st.host.reason)}</p></section>`;
            return;
        }
        if (job.running) {
            box.innerHTML = `<section class="vm-card"><h2>Setting up…</h2><div class="vm-progress"><span class="vm-spin"></span><span>Installing what virtual machines need. This takes a few minutes; you can leave this page.</span></div></section>`;
            return;
        }
        const pools = st.pools || [];
        const missing = st.missing_packages || [];
        box.innerHTML = `
            <section class="vm-card">
                <h2>Set up virtual machines</h2>
                <p>This installs the virtualization software once (a few hundred MB) and makes a shared folder called <strong>VMs</strong> where the disks of your machines live. Only you can see it. It is backed up and limited like any other folder.</p>
                ${job.error ? `<div class="vm-note bad">${esc(job.error)}</div>` : ''}
                ${st.problem ? `<div class="vm-note">${esc(st.problem)}</div>` : ''}
                ${st.store ? `<p>The folder <strong>${esc(st.store)}</strong> is there. Only the software is missing${missing.length ? `: ${esc(missing.join(', '))}` : ''}.</p>` : ''}
                ${pools.length || st.store ? `
                    <div class="vm-row">
                        ${st.store ? '' : `<label>Keep the disks on
                            <select id="vm-pool" aria-label="Pool for the virtual machines">${pools.map((p) => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join('')}</select></label>`}
                        <button type="button" class="btn-primary" id="vm-setup-btn">${job.error ? 'Try again' : 'Set up'}</button>
                    </div>` : '<div class="vm-note">Set up storage first: Storage › Pools.</div>'}
            </section>`;
        const btn = $('vm-setup-btn');
        if (btn) btn.onclick = async () => {
            btn.disabled = true;
            try {
                state = await post('/setup', { pool_id: $('vm-pool') ? $('vm-pool').value : '' });
                if (state.message) toast(state.message);
                render();
            } catch (e) {
                toast(e.message, 'error');
                btn.disabled = false;
            }
        };
    }

    function stateHtml(vm) {
        const dot = { running: '<span class="status-dot online"></span>', starting: '<span class="status-dot warning"></span>',
            stopping: '<span class="status-dot warning"></span>', failed: '<span class="status-dot critical"></span>' }[vm.state] || '<span class="idle"></span>';
        return `<span class="vm-state">${dot}${esc(STATE_TEXT[vm.state] || vm.state)}</span>`;
    }

    function renderList() {
        const list = $('vm-list');
        if (!state.ready) { list.innerHTML = ''; return; }
        if (!state.vms.length) {
            list.innerHTML = `<div class="vm-card vm-empty"><strong>No virtual machines yet</strong>Make one for Windows or Linux, start it and use its screen right here.</div>`;
            return;
        }
        list.innerHTML = state.vms.map((vm) => {
            const busy = vm.state === 'starting' || vm.state === 'stopping';
            const offTip = 'Shut the machine down to change this.';
            const menu = (items) => `<details class="vm-menu"><summary aria-label="More actions" title="More actions">&#8943;</summary><div class="vm-menu-pop">${items}</div></details>`;
            const forceItem = '<button type="button" class="danger" data-act="force">Force off<small>Like pulling the plug: unsaved work is lost.</small></button>';
            const buttons = {
                running: `<button type="button" class="btn-secondary" data-act="screen">Open screen</button>
                    <button type="button" class="btn-secondary" data-act="stop" title="Asks the machine to close itself properly">Shut down</button>
                    ${menu(`<button type="button" data-act="restart">Restart</button>
                        <button type="button" disabled title="${offTip}">Settings<small>${offTip}</small></button>
                        <button type="button" disabled title="${offTip}">Restore points<small>${offTip}</small></button>
                        ${forceItem}`)}`,
                starting: '<button type="button" class="btn-secondary" disabled>Starting…</button>',
                stopping: `<button type="button" class="btn-secondary" disabled>Shutting down…</button>
                    <button type="button" class="btn-danger-quiet" data-act="force" title="Like pulling the plug: unsaved work is lost">Force off</button>`,
            }[vm.state] || (vm.image && vm.image.state !== 'failed'
                ? `<button type="button" class="btn-secondary" disabled>${vm.image.state === 'installing' ? 'Putting in the disk…' : `Downloading ${Number(vm.image.percent) || 0}%`}</button>
                    <button type="button" class="btn-danger-quiet" data-act="delete">Delete</button>`
                : vm.image ? `<button type="button" class="btn-secondary" data-act="fetch">Try again</button>
                    <button type="button" class="btn-danger-quiet" data-act="delete">Delete</button>` : '') || `<button type="button" class="btn-secondary" data-act="start">Start</button>
                    <button type="button" class="btn-secondary" data-act="settings">Settings</button>
                    <button type="button" class="btn-quiet" data-act="snapshots">Restore points</button>
                    <button type="button" class="btn-danger-quiet" data-act="delete">Delete</button>`;
            const meta = [...(String(vm.os_name || '').toLowerCase() === String(vm.name || '').toLowerCase() ? [] : [`${vm.os_name}`]), `${vm.cpus} core${vm.cpus === 1 ? '' : 's'}`, `${gb(vm.memory_mb)} GB memory`,
                `${vm.disk_gb} GB disk${vm.disk_used_bytes !== null ? ` (${bytes(vm.disk_used_bytes)} used)` : ''}`];
            if (vm.autostart) meta.push('starts with the NAS');
            return `
                <article class="vm is-${esc(vm.state)}" data-id="${esc(vm.id)}">
                    <div class="vm-ic">${svg(OS_ICON[vm.os] || 'cpu')}</div>
                    <div>
                        <div class="vm-name">${esc(vm.name)} ${stateHtml(vm)}</div>
                        <div class="vm-meta">${esc(meta.join(' · '))}</div>
                        ${vm.iso_name ? `<div class="vm-meta">Installer attached: ${esc(vm.iso_name)}${vm.state === 'stopped' ? ' <button type="button" class="vm-link" data-act="eject">Eject</button>' : ''}</div>` : ''}
                        ${vm.problem ? `<div class="vm-problem">${esc(vm.problem)}</div>` : ''}
                        ${vm.image && vm.image.state === 'failed' ? `<div class="vm-problem">${esc(vm.image.error || 'The image did not arrive.')}</div>` : ''}
                    </div>
                    <div class="vm-actions" aria-busy="${busy}">${buttons}</div>
                </article>`;
        }).join('');
    }

    $('vm-list').addEventListener('click', async (e) => {
        const btn = e.target.closest('[data-act]');
        if (!btn) return;
        const vm = state.vms.find((v) => v.id === btn.closest('[data-id]').dataset.id);
        const act = btn.dataset.act;
        if (act === 'screen') return openScreen(vm);
        if (act === 'settings') return settingsDialog(vm);
        if (act === 'snapshots') return snapshotsDialog(vm);
        if (act === 'eject') return change(vm, { iso: '' }, 'Installer ejected.');
        if (act === 'delete') {
            return window.confirmModal(`Delete "${vm.name}"?\nThe machine and its whole disk are removed for good. Restore points of the VMs folder may still hold an older copy.`,
                { danger: true, confirmLabel: 'Delete', onConfirm: () => run(() => post(`/${vm.id}`, undefined, 'DELETE')) });
        }
        if (act === 'force') {
            return window.confirmModal(`Force off "${vm.name}"?\nLike pulling the plug: unsaved work in it is lost and its disk may need repairing. Use it only when Shut down does not work.`,
                { danger: true, confirmLabel: 'Force off', onConfirm: () => run(() => post(`/${vm.id}/action`, { action: 'force' })) });
        }
        btn.disabled = true;
        run(() => post(`/${vm.id}/action`, { action: act }));
    });

    // The (…) menu closes on a click anywhere else.
    document.addEventListener('click', (e) => {
        document.querySelectorAll('.vm-menu[open]').forEach((m) => { if (!m.contains(e.target)) m.removeAttribute('open'); });
    });

    async function run(work) {
        try {
            const got = await work();
            state = got;
            if (got.message) toast(got.message);
        } catch (e) {
            toast(e.message, 'error');
        }
        render();
    }
    const change = (vm, values, message) => run(async () => {
        const got = await post(`/${vm.id}`, values);
        got.message = message;
        return got;
    });

    // ── Dialogs ────────────────────────────────────────────────────────────
    function dialog(title, bodyHtml, actionsHtml, steps) {
        dialogs += 1;
        const d = openDialog({ title: esc(title), body: bodyHtml, actions: actionsHtml || ' ', steps,
            className: 'vm-dialog', onClose: () => { dialogs -= 1; } });
        return { el: d.dialog, close: () => d.close() };
    }

    // Restore points: the disks as they were, kept inside the disk files; taken and used while the machine is off.
    async function snapshotsDialog(vm) {
        const d = dialog(`Restore points of "${vm.name}"`, '<p class="vm-meta">Loading…</p>',
            '<button type="button" class="btn-secondary" data-close>Close</button><button type="button" class="btn-primary" data-take>Create a restore point now</button>',
            [{ room: 260 }]);
        const body = d.el.querySelector('.modal-body') || d.el;
        const when = (sec) => new Date(sec * 1000).toLocaleString();
        const paint = (snaps, error) => {
            body.innerHTML = error ? `<p class="vm-meta">${esc(error)}</p>`
                : `<p class="vm-meta">A restore point keeps the machine's disks as they are now; going back to one undoes everything done in the machine since. It is created while the machine is off and uses space on the pool as the machine changes. The UEFI settings and the TPM are not part of it.</p>
                ${snaps.length ? `<ul class="vm-snaps">${snaps.slice().reverse().map((x) => `<li data-at="${Number(x.at) || 0}"><span>${esc(when(x.at))}</span>
                    <span><button type="button" class="btn-secondary btn-quiet" data-apply="${esc(x.name)}">Go back to this</button>
                    <button type="button" class="btn-danger-quiet" data-del="${esc(x.name)}">Delete</button></span></li>`).join('')}</ul>`
        : '<p class="vm-meta">No restore points yet.</p>'}`;
        };
        const act = async (body2, done) => {
            d.el.querySelectorAll('button').forEach((b) => { b.disabled = true; });
            try {
                const got = await post(`/${vm.id}/snapshots`, body2);
                paint(got.snapshots || []);
                toast(got.message || done);
            } catch (e) { toast(e.message, 'error'); }
            d.el.querySelectorAll('button').forEach((b) => { b.disabled = false; });
        };
        d.el.querySelector('[data-take]')?.addEventListener('click', () => act({ action: 'take' }, 'Restore point created.'));
        body.addEventListener('click', (e) => {
            const back = e.target.closest('[data-apply]');
            const del = e.target.closest('[data-del]');
            if (back) {
                window.confirmModal(`Go back to the restore point of ${when(Number(back.closest('li').dataset.at))}?\nEverything done in "${vm.name}" since is lost. Create a restore point first to keep it.`,
                    { danger: true, confirmLabel: 'Go back', onConfirm: () => act({ action: 'apply', name: back.dataset.apply }) });
            } else if (del) {
                act({ action: 'delete', name: del.dataset.del });
            }
        });
        try { paint((await call(`/${vm.id}/snapshots`)).snapshots || []); } catch (e) { paint([], e.message); }
    }

    async function loadIsos() {
        try { isos = (await call('/isos')).isos; } catch (_e) { isos = []; }
        return isos;
    }
    function isoOptions(current) {
        const list = isos || [];
        const known = list.some((i) => i.path === current);
        return `<option value=""${current ? '' : ' selected'}>None</option>`
            + (current && !known ? `<option value="${esc(current)}" selected>${esc(current.split('/').pop())}</option>` : '')
            + list.map((i) => `<option value="${esc(i.path)}"${i.path === current ? ' selected' : ''}>${esc(i.where && i.where !== '.' ? `${i.where}/` : '')}${esc(i.name)} (${fileSize(i.size_bytes)})</option>`).join('');
    }
    const isoHelp = '<small>Put installer files (.iso) in the folder <strong>ISOs</strong> of the VMs shared folder: in the Hub, open Files as administrator, or copy them over the network.</small>';

    function portRow(p = { proto: 'tcp', host: '', guest: '' }) {
        return `<div class="vm-port"><select aria-label="Protocol"><option value="tcp"${p.proto === 'tcp' ? ' selected' : ''}>TCP</option><option value="udp"${p.proto === 'udp' ? ' selected' : ''}>UDP</option></select>
            <input type="number" min="1024" max="65535" placeholder="NAS" value="${esc(p.host)}" aria-label="Port on the NAS"><span>→</span>
            <input type="number" min="1" max="65535" placeholder="Machine" value="${esc(p.guest)}" aria-label="Port in the machine">
            <button type="button" class="btn-secondary btn-quiet" data-del-port aria-label="Remove">&times;</button></div>`;
    }
    function portsHtml(ports) {
        return `<div class="vm-field"><span>Forward ports</span>
            <small>To reach something inside the machine from your network, like Remote Desktop (3389) or SSH (22). The machine itself can always reach the internet.</small>
            <div class="vm-ports" id="vm-ports">${(ports || []).map(portRow).join('')}</div>
            <div><button type="button" class="btn-secondary" id="vm-add-port">Forward a port</button></div></div>`;
    }
    function bindPorts(el) {
        const wrap = el.querySelector('#vm-ports');
        el.querySelector('#vm-add-port').onclick = () => wrap.insertAdjacentHTML('beforeend', portRow());
        wrap.addEventListener('click', (e) => { if (e.target.closest('[data-del-port]')) e.target.closest('.vm-port').remove(); });
    }
    function readPorts(el) {
        // Each row: protocol, port on the NAS, an arrow, port in the machine, remove.
        return [...el.querySelectorAll('.vm-port')].map((row) => ({
            proto: row.children[0].value, host: row.children[1].value, guest: row.children[3].value,
        })).filter((p) => p.host || p.guest);
    }

    async function newDialog() {
        const limits = state.limits;
        const d = dialog('New virtual machine', '<div class="vm-summary">Looking for installers…</div>', '',
            [{ room: 450, actions: '<button type="button" class="btn-secondary">Cancel</button><button type="button" class="btn-primary">Create</button>' }]);
        await loadIsos();
        const types = state.os_types;
        const clamp = (os) => {
            const [c, m, g] = OS_PRESET[os] || OS_PRESET.other;
            return [Math.min(c, limits.cpus), Math.min(m, limits.memory_mb), g];
        };
        let os = 'windows11';
        let [cpus, mem, disk] = clamp(os);
        d.el.querySelector('.modal-body').innerHTML = `
            <label class="vm-field">Name<input id="vm-name" maxlength="60" placeholder="Windows 11, Work Linux, …" autocomplete="off"></label>
            <div class="vm-field"><span>What will run in it?</span>
                <div class="vm-os" role="radiogroup">${types.map((t) => `
                    <label><input type="radio" name="vm-os" value="${esc(t.id)}"${t.id === os ? ' checked' : ''}>${svg(OS_ICON[t.id] || 'cpu')}${esc(t.name)}</label>`).join('')}</div></div>
            <label class="vm-field" id="vm-iso-field">Installer<select id="vm-iso">${isoOptions('')}</select>${isoHelp}</label>
            <p class="vm-meta" id="vm-image-note" hidden>Nothing to install: the NAS downloads Home Assistant OS (about 400 MB) and starts it as it comes. Open it afterwards at the address it shows on its screen, port 8123.</p>
            <div class="vm-summary"><span id="vm-sum"></span></div>
            <details class="vm-more modal-details"><summary>More options</summary>
                <div class="modal-disclosure-panel">
                    <div class="vm-grid" style="margin-top:8px">
                        <label class="vm-field">Processor cores<input type="number" id="vm-cpus" min="1" max="${limits.cpus}"></label>
                        <label class="vm-field">Memory (GB)<input type="number" id="vm-mem" min="0.5" step="0.5" max="${gb(limits.memory_mb)}"></label>
                        <label class="vm-field">Disk (GB)<input type="number" id="vm-disk" min="1"></label>
                    </div>
                    <label class="vm-check" style="margin:12px 0"><input type="checkbox" id="vm-auto"> Start it together with the NAS</label>
                    ${portsHtml([])}
                </div>
            </details>
            <div class="vm-error" id="vm-err" role="alert"></div>`;
        d.el.querySelector('.modal-actions').innerHTML = '<button type="button" class="btn-secondary" data-close>Cancel</button><button type="button" class="btn-primary" id="vm-make">Create</button>';
        const q = (s) => d.el.querySelector(s);
        const paint = () => {
            q('#vm-cpus').value = cpus;
            q('#vm-mem').value = gb(mem);
            q('#vm-disk').value = disk;
            q('#vm-sum').textContent = `${cpus} core${cpus === 1 ? '' : 's'} · ${gb(mem)} GB memory · ${disk} GB disk`;
        };
        const imageOs = () => !!(types.find((t) => t.id === os) || {}).image;
        const paintKind = () => {
            q('#vm-iso-field').hidden = imageOs();
            q('#vm-image-note').hidden = !imageOs();
        };
        paint();
        paintKind();
        d.el.addEventListener('change', (e) => {
            if (e.target.name === 'vm-os') {
                os = e.target.value;
                [cpus, mem, disk] = clamp(os);
                paint();
                paintKind();
            } else if (e.target.id === 'vm-cpus') { cpus = Math.max(1, Number(e.target.value) || 1); paint(); }
            else if (e.target.id === 'vm-mem') { mem = Math.max(256, Math.round((Number(e.target.value) || 1) * 1024)); paint(); }
            else if (e.target.id === 'vm-disk') { disk = Math.max(1, Number(e.target.value) || 1); paint(); }
        });
        bindPorts(d.el);
        q('#vm-name').focus();
        q('#vm-make').onclick = async () => {
            const btn = q('#vm-make');
            btn.disabled = true;
            btn.textContent = 'Creating…';
            q('#vm-err').textContent = '';
            try {
                state = await post('', { name: q('#vm-name').value, os, cpus, memory_mb: mem, disk_gb: disk, iso: imageOs() ? '' : q('#vm-iso').value,
                    autostart: q('#vm-auto').checked, ports: readPorts(d.el) });
                d.close();
                toast(imageOs() ? `"${state.vm.name}" is made. Its disk is being downloaded.` : `"${state.vm.name}" is made. Press Start.`);
                render();
            } catch (e) {
                q('#vm-err').textContent = e.message;
                btn.disabled = false;
                btn.textContent = 'Create';
            }
        };
    }

    // Disks, network and devices (backend vm_ops: data disk, second CD,
    // virtio for Windows, macvtap, USB and VFIO, priority).
    const WINDOWS = new Set(['windows11', 'windows10']);
    function advancedHtml(vm, devices) {
        const chosen = new Set((vm.usb || []).map((u) => `${u.vendor}:${u.product}`));
        const usb = [...(devices.usb || [])];
        for (const u of vm.usb || []) {   // a chosen device that is unplugged now stays listed
            if (!usb.some((x) => x.vendor === u.vendor && x.product === u.product)) usb.push({ ...u, name: `${u.name || `${u.vendor}:${u.product}`} (not plugged in)` });
        }
        const gpus = devices.gpus || [];
        return `
            <div class="vm-grid vm-grid-2">
                <label class="vm-field">Second disk (GB)<input type="number" id="vm-data" min="${vm.data_gb || 0}" value="${vm.data_gb || 0}">
                    <small>0 = none. For data next to the system; it can only grow.</small></label>
                <label class="vm-field">Second CD<select id="vm-iso2">${isoOptions(vm.iso2 || '')}</select>
                    <small>${WINDOWS.has(vm.os) ? 'For Windows: the <a href="https://fedorapeople.org/groups/virt/virtio-win/direct-downloads/stable-virtio/virtio-win.iso" target="_blank" rel="noopener">virtio drivers</a> (put them in ISOs).' : 'Drivers or tools on a CD.'}</small></label>
            </div>
            ${WINDOWS.has(vm.os) ? `<label class="vm-check"><input type="checkbox" id="vm-fast"${vm.fast ? ' checked' : ''}> Fast disks and network (virtio)</label>
                <small class="vm-hint">Only once the virtio drivers are installed in Windows (from the second CD), or Windows does not start.</small>` : ''}
            <div class="vm-field"><span>Network</span>
                <label class="vm-check"><input type="radio" name="vm-net" value="nat"${vm.network !== 'bridge' ? ' checked' : ''}> Through the NAS (forward ports to reach it)</label>
                <label class="vm-check"><input type="radio" name="vm-net" value="bridge"${vm.network === 'bridge' ? ' checked' : ''}> Its own address at home, from the router</label>
                <small>With its own address, devices at home reach it directly; the NAS itself cannot reach it then (a limit of this kind of network).</small></div>
            <div class="vm-field"><span>USB devices</span>
                ${usb.length ? usb.map((u) => `<label class="vm-check"><input type="checkbox" data-usb="${esc(u.vendor)}:${esc(u.product)}" data-name="${esc(u.name)}"${chosen.has(`${u.vendor}:${u.product}`) ? ' checked' : ''}> ${esc(u.name)}</label>`).join('')
                    : `<small>${devices.failed ? 'Could not read the USB devices. Close this and open the settings again to retry.' : 'No USB devices are plugged into the NAS.'}</small>`}
                <small>A device given to the machine is only there for the machine while it runs.</small></div>
            <label class="vm-field">Graphics card<select id="vm-gpu"><option value="">None (a screen in the browser)</option>
                ${gpus.map((g) => `<option value="${esc(g.slot)}"${g.slot === vm.gpu ? ' selected' : ''}${g.why_not && g.slot !== vm.gpu ? ' disabled' : ''}>${esc(g.name)}${g.why_not ? ` — ${esc(g.why_not)}` : ''}</option>`).join('')}</select>
                <small>The whole card goes to the machine while it runs (for games or AI in the machine); apps on the NAS cannot use it meanwhile. ${devices.iommu ? '' : 'IOMMU is off on this NAS: turn on VT-d or AMD-Vi in the BIOS.'}</small></label>
            <label class="vm-field">Priority<select id="vm-prio"><option value="normal"${vm.priority !== 'low' ? ' selected' : ''}>Normal</option>
                <option value="low"${vm.priority === 'low' ? ' selected' : ''}>Low: the NAS's own work comes first</option></select></label>`;
    }
    function readAdvanced(el) {
        const q = (s) => el.querySelector(s);
        return {
            data_gb: Number(q('#vm-data').value) || 0, iso2: q('#vm-iso2').value, fast: Boolean(q('#vm-fast')?.checked),
            network: el.querySelector('input[name="vm-net"]:checked')?.value || 'nat',
            usb: [...el.querySelectorAll('[data-usb]:checked')].map((b) => {
                const [vendor, product] = b.dataset.usb.split(':');
                return { vendor, product, name: b.dataset.name.replace(/ \(not plugged in\)$/, '') };
            }),
            gpu: q('#vm-gpu').value, priority: q('#vm-prio').value,
        };
    }

    async function settingsDialog(vm) {
        const limits = state.limits;
        const d = dialog(`Settings of ${vm.name}`, '<div class="vm-summary">Looking for installers…</div>', '',
            [{ room: 600, actions: '<button type="button" class="btn-secondary">Cancel</button><button type="button" class="btn-primary">Save</button>' }]);
        await loadIsos();
        let devices = { usb: [], gpus: [] };
        try { devices = await call('/devices'); } catch (_e) { devices = { usb: [], gpus: [], failed: true }; }
        d.el.querySelector('.modal-body').innerHTML = `
            <label class="vm-field">Name<input id="vm-name" maxlength="60" value="${esc(vm.name)}" autocomplete="off"></label>
            <label class="vm-field">Installer<select id="vm-iso">${isoOptions(vm.iso)}</select>
                <small>The machine starts from it as long as it is attached and the disk is empty. Eject it after installing.</small>${isoHelp}</label>
            <div class="vm-grid">
                <label class="vm-field">Processor cores<input type="number" id="vm-cpus" min="1" max="${limits.cpus}" value="${vm.cpus}"></label>
                <label class="vm-field">Memory (GB)<input type="number" id="vm-mem" min="0.5" step="0.5" max="${gb(limits.memory_mb)}" value="${gb(vm.memory_mb)}"></label>
                <label class="vm-field">Disk (GB)<input type="number" id="vm-disk" min="${vm.disk_gb}" value="${vm.disk_gb}"></label>
            </div>
            <small class="vm-hint">The disk can only grow. Afterwards, let the system in the machine use the new space (Windows: Disk Management › Extend Volume).</small>
            <label class="vm-check"><input type="checkbox" id="vm-auto"${vm.autostart ? ' checked' : ''}> Start it together with the NAS</label>
            <div id="vm-ports-wrap"${vm.network === 'bridge' ? ' hidden' : ''}>${portsHtml(vm.ports)}</div>
            <details class="vm-more modal-details"${vm.data_gb || vm.iso2 || vm.fast || vm.network === 'bridge' || (vm.usb || []).length || vm.gpu || vm.priority === 'low' ? ' open' : ''}>
                <summary>Disks, network and devices</summary>
                <div class="modal-disclosure-panel">${advancedHtml(vm, devices)}</div>
            </details>
            <div class="vm-error" id="vm-err" role="alert"></div>`;
        d.el.querySelector('.modal-actions').innerHTML = '<button type="button" class="btn-secondary" data-close>Cancel</button><button type="button" class="btn-primary" id="vm-save">Save</button>';
        bindPorts(d.el);
        d.el.addEventListener('change', (e) => {
            if (e.target.name === 'vm-net') d.el.querySelector('#vm-ports-wrap').hidden = e.target.value === 'bridge';
        });
        const q = (s) => d.el.querySelector(s);
        q('#vm-save').onclick = async () => {
            q('#vm-err').textContent = '';
            try {
                state = await post(`/${vm.id}`, { name: q('#vm-name').value, iso: q('#vm-iso').value, cpus: Number(q('#vm-cpus').value),
                    memory_mb: Math.round(Number(q('#vm-mem').value) * 1024), disk_gb: Number(q('#vm-disk').value),
                    autostart: q('#vm-auto').checked, ports: readPorts(d.el), ...readAdvanced(d.el) });
                d.close();
                toast('Saved. It applies the next time the machine starts.');
                render();
            } catch (e) {
                q('#vm-err').textContent = e.message;
            }
        };
    }

    // ── The screen ─────────────────────────────────────────────────────────
    async function openScreen(vm) {
        if (screen) return;
        let ticket;
        try {
            ticket = await post(`/${vm.id}/console`);
        } catch (e) {
            toast(e.message, 'error');
            return;
        }
        const el = document.createElement('div');
        el.className = 'vm-screen';
        el.innerHTML = `
            <div class="vm-screen-bar"><strong>${esc(vm.name)}</strong><span id="vm-screen-state">Connecting…</span>
                <button type="button" id="vm-cad" title="Send Ctrl+Alt+Delete to the machine">Ctrl+Alt+Del</button>
                <button type="button" id="vm-full">Full screen</button>
                <button type="button" id="vm-close">Close</button></div>
            <div class="vm-screen-view" id="vm-view"><div class="vm-screen-msg" id="vm-msg">Connecting…</div></div>`;
        document.body.appendChild(el);
        let rfb = null;
        const close = () => {
            if (rfb) { try { rfb.disconnect(); } catch (_e) { /* gone already */ } }
            el.remove();
            document.removeEventListener('keydown', onKey, true);
            screen = null;
        };
        const onKey = (e) => { if (e.key === 'Escape' && !document.fullscreenElement) { /* the machine gets Escape: only the button closes */ e.stopPropagation(); } };
        document.addEventListener('keydown', onKey, true);
        screen = { close };
        $('vm-close').onclick = close;
        $('vm-full').onclick = () => { if (document.fullscreenElement) document.exitFullscreen(); else el.requestFullscreen().catch(() => {}); };
        const say = (text) => { $('vm-screen-state').textContent = text; };
        try {
            await import('./vendor/novnc/novnc.js');
            const secure = window.location.protocol === 'https:';
            const url = `${secure ? 'wss' : 'ws'}://${window.location.hostname}:${secure ? ticket.tls_port : ticket.port}/?ticket=${encodeURIComponent(ticket.ticket)}`;
            // QEMU's WebSocket speaks the "binary" subprotocol.
            rfb = new window.RFB($('vm-view'), url, { wsProtocols: ['binary'] });
            rfb.scaleViewport = true;
            rfb.resizeSession = false;
            rfb.background = '#000';
            rfb.addEventListener('connect', () => { say('Connected'); $('vm-msg').hidden = true; rfb.focus(); });
            rfb.addEventListener('disconnect', (e) => {
                if (!el.isConnected) return;   // closed by the person
                say('Disconnected');
                $('vm-msg').hidden = false;
                $('vm-msg').textContent = e.detail && e.detail.clean ? 'The virtual machine closed the screen.'
                    : `The screen could not be reached. Is the machine still running?${secure ? ' (An HTTPS page needs the certificate of this NAS trusted for port 9445 too.)' : ''}`;
            });
            $('vm-cad').onclick = () => rfb.sendCtrlAltDel();
        } catch (e) {
            $('vm-msg').textContent = `The screen could not be opened: ${e.message}`;
        }
    }

    // ── Keep the page alive ────────────────────────────────────────────────
    let lastState = '';
    let stale = false;
    async function refresh() {
        try {
            const next = await call();
            const same = JSON.stringify(next) === lastState && !stale;
            stale = false;
            lastState = JSON.stringify(next);
            state = next;
            if (!same) render();   // not again when nothing changed: the page would flicker
        } catch (e) {
            stale = true;
            if (state) {
                $('vm-setup').innerHTML = '<div class="vm-note">The NAS does not answer right now. This is what it said last.</div>';
                return;
            }
            window.renderLoadFailure($('vm-setup'), {
                title: 'Could not load the virtual machines',
                detail: 'The NAS did not answer. Running machines are not affected.',
                details: e instanceof TypeError ? '' : e.message,
                onRetry: refresh,
            });
        }
    }
    refresh();
    setInterval(() => {
        if (document.hidden || dialogs > 0 || screen) return;
        refresh();
    }, 4000);
})();
