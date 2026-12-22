// Settings › Sign-in & security: HTTPS with this NAS's own certificate authority
// (backend/tls_manager.py). Every device trusts the authority once; then
// https://<nas>:8443 opens without a warning.
(function () {
    const $ = (id) => document.getElementById(id);
    const esc = (v) => window.escapeHtml(v);
    let tls = null;

    // The name other devices use (name.local), not the address this browser happens to use.
    const httpsUrl = () => `https://${window.alvaosWebHost()}:${(tls && tls.ports && tls.ports.web) || 8443}/`;

    function render() {
        const secure = window.location.protocol === 'https:';
        const status = $('tls-status');
        if (!status) return;
        if (!tls) {
            window.setStatus(status, 'off', 'Unknown');
            return;
        }
        if (!tls.ready) {
            window.setStatus(status, 'off', 'Starts after a restart');
            return;
        }
        window.setStatus(status, 'on', tls.https_only ? 'HTTPS only' : secure ? 'In use' : 'Ready');
        $('tls-desc').innerHTML = secure
            ? 'This page is encrypted.'
            : `Ready at <a href="${esc(httpsUrl())}">${esc(httpsUrl())}</a>.`;
    }

    const STEPS = {
        windows: ['Windows', 'Open the file › Install Certificate › Local Machine › "Place all certificates in the following store" › Trusted Root Certification Authorities.'],
        mac: ['Mac', 'Open the file, so it lands in Keychain Access. Double-click "AlvaOS … local authority" › Trust › Always Trust.'],
        ios: ['iPhone or iPad', 'Download it in Safari and allow the profile. Install it under Settings › General › VPN & Device Management, then turn it on under General › About › Certificate Trust Settings.'],
        android: ['Android', 'Settings › Security › More security settings › Encryption & credentials › Install a certificate › CA certificate, then choose the file.'],
        linux: ['Linux or Firefox', 'Firefox: Settings › Privacy & Security › View Certificates › Authorities › Import. Linux: copy the file to /usr/local/share/ca-certificates/ and run update-ca-certificates.'],
    };

    function thisDevice() {
        const ua = navigator.userAgent;
        if (/iPhone|iPad/.test(ua)) return 'ios';
        if (/Android/.test(ua)) return 'android';
        if (/Windows/.test(ua)) return 'windows';
        if (/Macintosh/.test(ua)) return 'mac';
        return 'linux';
    }

    function dialog() {
        const encrypted = window.location.protocol === 'https:';
        const dlg = openDialog({
            title: 'Open this NAS without a warning',
            focus: false,
            // Each device has its own steps.
            steps: Object.values(STEPS).map(([, how]) => ({ $ }) => { $('#tls-how').textContent = how; }),
            actions: `<button type="button" class="btn-secondary" data-close>Close</button>
                <a class="btn-primary tls-download" href="${API_BASE}/system/tls/ca.crt" download>Download certificate</a>`,
            body: `
                <p style="margin-top:0;">Do this once on every device, so it trusts your NAS.</p>
                <label class="pw-field">Which device?
                    <select id="tls-device">${Object.entries(STEPS).map(([id, [label]]) => `<option value="${id}"${id === thisDevice() ? ' selected' : ''}>${esc(label)}</option>`).join('')}</select></label>
                <ol class="tls-steps">
                    <li>Download the certificate (button below).</li>
                    <li id="tls-how"></li>
                    <li>Open <a href="${esc(httpsUrl())}">${esc(httpsUrl())}</a> and bookmark it.</li>
                </ol>
                <details class="set-details modal-details">
                    <summary>Details</summary>
                    <div class="modal-disclosure-panel">
                        <label class="tls-only">
                            <input type="checkbox" id="tls-only" ${tls.https_only ? 'checked' : ''} ${encrypted ? '' : 'disabled'}>
                            <span><strong>Only allow the secure address</strong>
                            <small>${encrypted
        ? 'http:// addresses are sent on to https://. Turn it on once every device you use trusts this NAS.'
        : 'Open this page with https:// first, so you cannot lock yourself out.'}</small></span>
                        </label>
                        <div class="pw-error" id="tls-error" role="alert"></div>
                        <dl class="set-kv">
                            <div><dt>Issued by</dt><dd>${esc(tls.authority || '')}</dd></div>
                            <div><dt>Fingerprint (SHA-256)</dt><dd class="mono-text" style="word-break: break-all;">${esc(tls.fingerprint || '')}</dd></div>
                            <div><dt>Valid for</dt><dd class="mono-text">${esc([...(tls.names || []), ...(tls.addresses || [])].join(', '))}</dd></div>
                            <div><dt>Ports</dt><dd class="mono-text">AlvaOS ${tls.ports.web} · Files ${tls.ports.files} · WebDAV ${tls.ports.dav}</dd></div>
                        </dl>
                    </div>
                </details>`,
        });
        const overlay = dlg.dialog;
        const device = overlay.querySelector('#tls-device');
        const showSteps = () => { overlay.querySelector('#tls-how').textContent = STEPS[device.value][1]; };
        device.addEventListener('change', showSteps);
        showSteps();
        device.focus();
        overlay.querySelector('#tls-only').addEventListener('change', async (event) => {
            const on = event.target.checked;
            overlay.querySelector('#tls-error').textContent = '';
            try {
                const res = await fetch(`${API_BASE}/system/tls`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ https_only: on }),
                });
                const data = await res.json().catch(() => ({}));
                if (!res.ok) throw new Error(data.error || 'That did not work.');
                tls.https_only = data.https_only;
                render();
                window.showToast?.(on ? 'Only HTTPS from now on.' : 'Plain http:// works again.', 'success');
            } catch (e) {
                event.target.checked = !on;
                overlay.querySelector('#tls-error').textContent = e.message;
            }
        });
    }

    async function load() {
        if (!$('tls-status')) return;
        try {
            const res = await fetch(`${API_BASE}/system/tls`);
            tls = res.ok ? await res.json() : null;
        } catch (_e) {
            tls = null;
        }
        render();
    }

    $('tls-setup-btn')?.addEventListener('click', () => {
        if (tls && tls.ready) dialog();
        else window.showToast?.('HTTPS starts with the next restart of AlvaOS.', 'info');
    });
    // The address shown follows the name once it has loaded.
    const hostEl = $('current-hostname-display');
    if (hostEl) new MutationObserver(() => { if (tls) render(); }).observe(hostEl, { childList: true, characterData: true, subtree: true });
    load();
})();
