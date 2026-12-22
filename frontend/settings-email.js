// Settings › Notifications: email for problems and the weekly report.
// The mail server is filled in from the provider; the details are folded away.
(function () {
    const $ = (id) => document.getElementById(id);
    const esc = (v) => window.escapeHtml(v);
    let settings = null;

    const PROVIDERS = [
        ['gmail', 'Gmail', 'Gmail needs an app password, not your normal one.', 'https://myaccount.google.com/apppasswords'],
        ['outlook', 'Outlook / Hotmail', 'Use your Outlook password, or an app password if two-step sign-in is on.', 'https://account.live.com/proofs/AppPassword'],
        ['icloud', 'iCloud Mail', 'iCloud needs an app-specific password.', 'https://account.apple.com/account/manage'],
        ['gmx', 'GMX', 'Turn on "POP3/IMAP access" in the GMX settings first.'],
        ['other', 'Another provider', 'Enter the mail server of your provider under "Mail server".'],
    ];

    async function api(path, options = {}) {
        const res = await fetch(`${API_BASE}${path}`, {
            ...options,
            headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || 'That did not work.');
        return data;
    }

    function render() {
        const email = settings?.email || {};
        const status = $('email-summary-state');
        if (!status) return;
        if (email.enabled && email.configured) window.setStatus(status, email.last_error ? 'warn' : 'on', email.last_error ? 'Last email failed' : 'On');
        else window.setStatus(status, 'off', 'Off');
        $('email-summary').textContent = email.enabled && email.recipient
            ? `Sent to ${email.recipient}.`
            : 'An email to you.';
        $('configure-email-btn').textContent = email.configured ? 'Change' : 'Set up';
        updateWeekly();
    }

    // The weekly report goes out by email and Telegram: with neither set up the switch waits.
    function updateWeekly() {
        const toggle = $('weekly-report-toggle');
        const desc = $('weekly-desc');
        if (!toggle) return;
        const email = settings?.email || {};
        const telegram = (typeof currentAlertSettings !== 'undefined' && currentAlertSettings && currentAlertSettings.telegram) || {};
        const hasEmail = !!(email.enabled && email.configured);
        const hasTelegram = !!(telegram.enabled && telegram.paired);
        const ready = hasEmail || hasTelegram;
        toggle.checked = !!settings?.report?.weekly;
        toggle.disabled = !ready;
        if (!desc) return;
        desc.textContent = 'Every Sunday morning.';
        if (settings && !ready) {
            desc.append(' Set up ');
            for (const [label, id] of [['email', 'configure-email-btn'], ['Telegram', 'configure-telegram-btn']]) {
                const link = document.createElement('button');
                link.type = 'button';
                link.className = 'set-hint-link';
                link.textContent = label;
                link.addEventListener('click', () => $(id)?.click());
                desc.append(link, label === 'email' ? ' or ' : ' first.');
            }
        }
    }
    window.updateWeeklyReport = updateWeekly;

    async function load() {
        try {
            settings = await api('/alerts/email');
        } catch (_e) {
            settings = null;
            window.setStatus($('email-summary-state'), 'off', 'Unavailable');
            return;
        }
        render();
    }

    function dialog() {
        const email = settings?.email || {};
        const dlg = openDialog({
            title: 'Email notifications',
            form: true,
            bodyClass: 'pw-form',
            // The longest hint; "Mail server" scrolls inside when it is open.
            steps: [({ $ }) => {
                $('#mail-hint').textContent = `${PROVIDERS.map((entry) => entry[2]).sort((a, b) => b.length - a.length)[0]} Get an app password`;
                $('#mail-adv').open = false;
            }],
            actions: `
                ${email.enabled ? '<button type="button" class="btn-secondary" id="mail-off">Turn off</button>' : ''}
                <button type="button" class="btn-secondary" id="mail-test">Send test email</button>
                <button type="submit" class="btn-primary" id="mail-save">Save email settings</button>`,
            body: `
                    <label class="pw-field">Send messages to
                        <input type="email" id="mail-to" autocomplete="email" placeholder="you@example.com" value="${esc(email.recipient || '')}"></label>
                    <label class="pw-field">Your email provider
                        <select id="mail-provider">${PROVIDERS.map(([id, label]) => `<option value="${id}"${(email.configured ? email.provider : 'gmail') === id ? ' selected' : ''}>${label}</option>`).join('')}</select>
                        <small id="mail-hint"></small></label>
                    <label class="pw-field">Password for sending
                        <input type="password" id="mail-pass" autocomplete="new-password" placeholder="${email.password_set ? 'Saved. Type to replace it.' : ''}">
                        <small>AlvaOS sends from this account to the address above. It is stored on this NAS only.</small></label>
                    <details class="mail-adv modal-details" id="mail-adv">
                        <summary>Mail server</summary>
                        <div class="pw-form modal-disclosure-panel">
                            <div class="mail-grid">
                                <label class="pw-field">Server<input type="text" id="mail-host" placeholder="smtp.example.com" value="${esc(email.host || '')}"></label>
                                <label class="pw-field">Port<input type="number" id="mail-port" min="1" max="65535" value="${esc(email.port || 587)}"></label>
                            </div>
                            <label class="pw-field">Encryption
                                <select id="mail-security">
                                    <option value="starttls">STARTTLS (usually port 587)</option>
                                    <option value="ssl">SSL/TLS (usually port 465)</option>
                                    <option value="none">None (not recommended)</option>
                                </select></label>
                            <label class="pw-field">Sign in as<input type="text" id="mail-user" autocomplete="username" placeholder="Same as the address above" value="${esc(email.username || '')}"></label>
                            <label class="pw-field">Send from<input type="email" id="mail-from" placeholder="Same as the account" value="${esc(email.sender || '')}"></label>
                        </div>
                    </details>
                    <div class="pw-error" id="mail-error" role="alert"></div>
                    <div class="pw-ok" id="mail-ok" role="status"></div>`,
        });
        const overlay = dlg.dialog;
        const close = () => dlg.close();

        const provider = overlay.querySelector('#mail-provider');
        const adv = overlay.querySelector('#mail-adv');
        const error = overlay.querySelector('#mail-error');
        const ok = overlay.querySelector('#mail-ok');
        overlay.querySelector('#mail-security').value = email.security || 'starttls';

        const syncProvider = () => {
            const entry = PROVIDERS.find(([id]) => id === provider.value) || PROVIDERS[4];
            const hint = overlay.querySelector('#mail-hint');
            hint.textContent = entry[2];
            if (entry[3]) {
                const link = document.createElement('a');
                link.href = entry[3];
                link.target = '_blank';
                link.rel = 'noopener';
                link.textContent = 'Get an app password';
                hint.append(' ', link);
            }
            const preset = (settings?.presets || {})[provider.value] || {};
            if (preset.host) {
                overlay.querySelector('#mail-host').value = preset.host;
                overlay.querySelector('#mail-port').value = preset.port;
                overlay.querySelector('#mail-security').value = preset.security;
            }
            adv.open = provider.value === 'other';
        };
        provider.addEventListener('change', syncProvider);
        syncProvider();

        const collect = (enabled) => ({
            enabled,
            provider: provider.value,
            recipient: overlay.querySelector('#mail-to').value.trim(),
            password: overlay.querySelector('#mail-pass').value,
            host: overlay.querySelector('#mail-host').value.trim(),
            port: Number(overlay.querySelector('#mail-port').value || 587),
            security: overlay.querySelector('#mail-security').value,
            username: overlay.querySelector('#mail-user').value.trim(),
            sender: overlay.querySelector('#mail-from').value.trim(),
        });

        const busy = async (button, label, work) => {
            const before = button.textContent;
            button.disabled = true;
            button.textContent = label;
            error.textContent = '';
            ok.textContent = '';
            try {
                await work();
            } catch (e) {
                error.textContent = e.message;
            } finally {
                button.disabled = false;
                button.textContent = before;
            }
        };

        overlay.querySelector('#mail-test').onclick = (event) => busy(event.target, 'Sending…', async () => {
            const data = await api('/alerts/email/test', { method: 'POST', body: JSON.stringify({ email: collect(true) }) });
            ok.textContent = data.message;
        });
        overlay.querySelector('#mail-off')?.addEventListener('click', (event) => busy(event.target, 'Turning off…', async () => {
            settings = await api('/alerts/email', { method: 'POST', body: JSON.stringify({ email: { enabled: false } }) });
            render();
            close();
            window.showToast('Email notifications are off.', 'success');
        }));
        overlay.querySelector('form').addEventListener('submit', (event) => {
            event.preventDefault();
            busy(overlay.querySelector('#mail-save'), 'Saving…', async () => {
                settings = await api('/alerts/email', { method: 'POST', body: JSON.stringify({ email: collect(true) }) });
                render();
                close();
                window.showToast('Email notifications are on.', 'success');
            });
        });
        overlay.querySelector('#mail-to').focus();
    }

    $('configure-email-btn')?.addEventListener('click', () => {
        if (settings) dialog();
    });
    $('weekly-report-toggle')?.addEventListener('change', async (event) => {
        try {
            settings = await api('/alerts/email', { method: 'POST', body: JSON.stringify({ report: { weekly: event.target.checked } }) });
            window.showToast(event.target.checked ? 'Weekly report is on.' : 'Weekly report is off.', 'success');
        } catch (e) {
            event.target.checked = !event.target.checked;
            window.showToast(e.message, 'error');
        }
        render();
    });

    load();
})();
