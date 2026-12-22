// Apps › Graphics card: the graphics cards, their driver, and installing what is missing
// (backend/gpu_manager.py). A quiet button in the page head opens it; apps.html#graphics opens it
// straight away. window.alvaosGpu.open() opens it from anywhere on the page.
(function () {
    const $ = (id) => document.getElementById(id);
    const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const STATES = {
        ready: ['on', 'Ready'],
        partial: ['warn', 'Needs video drivers'],
        missing: ['warn', 'Needs a driver'],
        restart: ['warn', 'Needs a restart'],
        unsupported: ['off', 'Not used by apps'],
        unknown: ['off', 'Unknown'],
    };
    let state = null;
    let polling = 0;
    let dlg = null;

    async function api(path, options = {}) {
        const res = await fetch(`${API_BASE}${path}`, {
            ...options,
            headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || 'That did not work.');
        return data;
    }

    const needsAttention = () => Boolean(state && (state.restart_needed
        || (state.job && state.job.error && !state.job.running)
        || needsRepair()
        || state.cards.some((c) => !c.legacy && c.state !== 'unsupported' && c.missing.length && c.vendor !== 'other')));

    // A package setup left half done (an interrupted or refused install): the repair endpoint cleans it up.
    function needsRepair() {
        const job = (state && state.job) || {};
        if (job.running) return false;
        return Boolean(state.needs_repair || state.repair_needed || job.needs_repair
            || /previous package|interrupted|half.installed|dpkg --configure/i.test(job.error || ''));
    }

    function installLabel(card) {
        if (card.vendor === 'nvidia') return card.driver === 'nvidia' ? 'Install what apps need' : 'Install NVIDIA driver';
        return 'Install video drivers';
    }

    function cardHtml(card, job) {
        const [tone, label] = STATES[card.state] || STATES.unknown;
        const busy = job.running && job.vendor === card.vendor;
        // Too old for today's driver (legacy NVIDIA): only its calm sentence, nothing to install.
        const legacy = card.legacy || card.state === 'unsupported';
        const canInstall = !legacy && card.missing.length && !job.running && card.vendor !== 'other';
        const nvidia = card.vendor === 'nvidia';
        const details = [
            card.driver ? `Driver: ${esc(card.driver)}` : 'No driver',
            card.render_node ? esc(card.render_node) : '',
            card.screen ? 'Shows the console' : '',
            card.missing.length ? `Installs ${esc(card.missing.join(', '))}` : '',
        ].filter(Boolean).join(' · ');
        return `
            <div class="gpu-item">
                <div class="gpu-item-head">
                    <strong>${esc(card.vendor_name)} ${esc(card.model)}</strong>
                    <span class="gpu-state" data-tone="${tone}"><span class="gpu-state-dot" aria-hidden="true"></span>${esc(label)}</span>
                </div>
                <p class="gpu-text">${legacy ? 'No driver exists for this card any more. That does not matter for your NAS.' : esc(card.advice)}</p>
                ${nvidia && canInstall && state.secure_boot ? '<p class="gpu-text">Secure Boot is on: after the restart, confirm a key once on the NAS\'s own screen.</p>' : ''}
                ${busy ? `<div class="gpu-busy" role="status"><span>Installing… you can follow it at the top of the page.</span>
                    <div class="gpu-busy-track"><div class="gpu-busy-bar"></div></div></div>` : ''}
                ${canInstall ? `<div class="gpu-item-actions"><button type="button" class="btn-secondary" data-install="${esc(card.vendor)}">${installLabel(card)}</button></div>` : ''}
                ${legacy ? '' : `<details class="gpu-more"><summary>Details</summary><p class="gpu-text">${details}${nvidia && !legacy ? '. Apps in containers also need NVIDIA\'s container toolkit, which AlvaOS sets up in a later version.' : ''}</p></details>`}
            </div>`;
    }

    function bodyHtml() {
        if (!state) return '<p class="gpu-text">Looking for graphics cards…</p>';
        const job = state.job || {};
        if (!state.cards.length) {
            return '<p class="gpu-text">No graphics card was found. Apps still work; converting video is only slower.</p>';
        }
        const repairable = needsRepair();
        return `
            <p class="gpu-intro">Jellyfin, Immich and Ollama use a graphics card to convert video and run AI models faster.</p>
            ${job.running && job.vendor === 'repair' ? `<div class="gpu-busy" role="status"><span>Repairing the package setup…</span><div class="gpu-busy-track"><div class="gpu-busy-bar"></div></div></div>` : ''}
            ${state.restart_needed ? `<div class="gpu-banner" data-tone="warn" role="status"><span>The new driver works after a restart.</span>
                <button type="button" class="btn-secondary" id="gpu-restart">Restart the NAS</button></div>` : ''}
            ${(job.error && !job.running) || repairable ? `<div class="gpu-banner" data-tone="${job.error && !state.cards.some((c) => c.advice === job.error) ? 'bad' : 'warn'}" role="alert"><span>${esc(job.error || 'An earlier driver installation was left half done.')}</span>
                ${repairable ? '<button type="button" class="btn-secondary" id="gpu-repair">Repair</button>' : ''}</div>
                ${job.log ? `<details class="gpu-more"><summary>Installation details</summary><pre class="gpu-log">${esc(job.log)}</pre></details>` : ''}` : ''}
            ${state.cards.map((c) => cardHtml(c, job)).join('')}`;
    }

    function render() {
        const btn = $('gpu-open');
        if (btn) {
            btn.hidden = !(state && (state.cards.length || state.restart_needed)) && location.hash !== '#graphics';
            btn.classList.toggle('needs', needsAttention());
        }
        if (!dlg || dlg.closed) return;
        dlg.body.innerHTML = bodyHtml();
        dlg.title && (dlg.title.textContent = state && state.cards.length > 1 ? 'Graphics cards' : 'Graphics card');
        dlg.$$('[data-install]').forEach((b) => b.addEventListener('click', () => install(b.dataset.install)));
        dlg.$('#gpu-restart')?.addEventListener('click', restart);
        dlg.$('#gpu-repair')?.addEventListener('click', repair);
    }

    async function restart() {
        const ok = await window.showConfirm('Restart the NAS?\nShares and apps are away for a minute or two. This page reconnects by itself.',
            { confirmLabel: 'Restart' });
        if (!ok) return;
        try {
            await api('/system/power', { method: 'POST', body: JSON.stringify({ action: 'reboot' }) });
            if (window.handleConnectionError) window.handleConnectionError();
        } catch (e) { window.showToast?.(e.message, 'error'); }
    }

    async function repair() {
        try {
            const data = await api('/system/gpu/install', { method: 'POST', body: JSON.stringify({ repair: true }) });
            window.showToast?.(data.message, 'info');
            window.alvaosTasks?.refresh();
        } catch (e) { window.showToast?.(e.message, 'error'); }
        load();
    }

    async function install(vendor) {
        const nvidia = vendor === 'nvidia';
        const ok = await window.showConfirm(
            `${nvidia ? 'Install NVIDIA\'s driver?' : 'Install the video drivers?'}\nAlvaOS downloads and installs them. ${nvidia ? 'This takes a few minutes; then the NAS needs a restart.' : 'This takes a minute or two.'}`,
            { confirmLabel: 'Install' });
        if (!ok) return;
        try {
            const data = await api('/system/gpu/install', { method: 'POST', body: JSON.stringify({ vendor }) });
            window.showToast?.(data.message, 'info');
            window.alvaosTasks?.refresh();
        } catch (e) {
            window.showToast?.(e.message, 'error');
        }
        load();
    }

    async function load() {
        clearTimeout(polling);
        try {
            state = await api('/system/gpu');
        } catch (e) {
            state = null;
            if (dlg && !dlg.closed) dlg.body.innerHTML = '<p class="gpu-text">The graphics card could not be checked. Close this and try again in a moment.</p>';
            return;
        }
        render();
        // Follow an installation until it is done, also with the dialog closed (the button shows it).
        if (state.job && state.job.running) polling = setTimeout(load, 4000);
    }

    function open() {
        if (dlg && !dlg.closed) return dlg;
        dlg = window.openDialog({
            title: 'Graphics card',
            className: 'gpu-dialog',
            body: bodyHtml(),
            steps: [{ room: 300 }],
            actions: '<button type="button" class="btn-secondary" data-close>Close</button>',
            onClose: () => {
                if (location.hash === '#graphics') history.replaceState(null, '', location.pathname + location.search);
            },
        });
        dlg.title = dlg.$('.modal-title span');
        render();
        load();
        return dlg;
    }

    window.alvaosGpu = { open, reload: load };

    function fromHash() { if (location.hash === '#graphics') open(); }
    window.addEventListener('hashchange', fromHash);
    $('gpu-open')?.addEventListener('click', open);
    load();
    fromHash();
})();
