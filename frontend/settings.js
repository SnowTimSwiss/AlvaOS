// Settings page additions: the address to open AlvaOS, changing the admin
// password, and the logs folded away. The rest of the page is system.js.
(function () {
    const $ = (id) => document.getElementById(id);
    const esc = (v) => window.escapeHtml(v);

    // ── Network: where to open AlvaOS ────────────────────────────────────────

    function openUrl() {
        const port = window.location.port ? `:${window.location.port}` : '';
        return `${window.location.protocol}//${window.alvaosWebHost()}${port}`;
    }

    function renderOpenUrl() {
        const el = $('net-open-url');
        if (el) el.textContent = openUrl().replace(/^https?:\/\//, '');
    }

    const hostEl = $('current-hostname-display');
    if (hostEl) new MutationObserver(renderOpenUrl).observe(hostEl, { childList: true, characterData: true, subtree: true });
    renderOpenUrl();

    $('net-open-copy')?.addEventListener('click', async () => {
        const text = openUrl();
        try {
            await navigator.clipboard.writeText(text);
        } catch (_e) {
            const area = document.createElement('textarea');
            area.value = text;
            document.body.appendChild(area);
            area.select();
            try { document.execCommand('copy'); } catch (_ignored) { /* nothing more to try */ }
            area.remove();
        }
        window.showToast('Address copied', 'success');
    });

    // ── Security: change the admin password ──────────────────────────────────

    function passwordDialog() {
        const dlg = openDialog({
            title: 'Change password',
            form: true,
            bodyClass: 'pw-form',
            steps: [({ $ }) => { $('#pw-code-field').hidden = false; $('#pw-passkeys-field').hidden = false; }],
            body: `
                <label class="pw-field">Current password
                    <input type="password" id="pw-current" autocomplete="current-password" required></label>
                <label class="pw-field">New password
                    <input type="password" id="pw-new" autocomplete="new-password" required>
                    <small id="pw-new-hint">At least 8 characters. A short sentence is easy to remember.</small></label>
                <label class="pw-field">Type the new one again
                    <input type="password" id="pw-repeat" autocomplete="new-password" required>
                    <small id="pw-repeat-hint">&nbsp;</small></label>
                <label class="pw-field" id="pw-code-field" hidden>Code from your authenticator app
                    <input type="text" id="pw-code" inputmode="numeric" autocomplete="one-time-code" maxlength="8"></label>
                <label class="pw-check" id="pw-passkeys-field" hidden><input type="checkbox" id="pw-passkeys"><span></span></label>
                <div class="pw-error" id="pw-error" role="alert"></div>
                <p class="pw-note">Other devices are signed out. This one stays signed in.</p>`,
            actions: `
                <button type="button" class="btn-secondary" data-close>Cancel</button>
                <button type="submit" class="btn-primary" id="pw-save" disabled>Change password</button>`,
        });
        const overlay = dlg.dialog;
        const close = () => dlg.close();

        const current = overlay.querySelector('#pw-current');
        const next = overlay.querySelector('#pw-new');
        const repeat = overlay.querySelector('#pw-repeat');
        const save = overlay.querySelector('#pw-save');
        const error = overlay.querySelector('#pw-error');

        const validate = () => {
            const longEnough = next.value.length >= 8;
            const same = next.value && repeat.value === next.value;
            overlay.querySelector('#pw-new-hint').textContent = !next.value || longEnough
                ? 'At least 8 characters. A short sentence is easy to remember.'
                : `${8 - next.value.length} more character${8 - next.value.length === 1 ? '' : 's'}.`;
            overlay.querySelector('#pw-repeat-hint').innerHTML = repeat.value
                ? (same ? 'Matches.' : 'Not the same yet.')
                : '&nbsp;';
            const codeNeeded = !overlay.querySelector('#pw-code-field').hidden && !overlay.querySelector('#pw-code').value.trim();
            save.disabled = !(current.value && longEnough && same) || codeNeeded;
        };
        // Passkeys keep working after a new password, unless this is ticked.
        fetch(`${API_BASE}/auth/passkeys`).then((r) => r.json()).then((d) => {
            const n = (d.passkeys || []).length;
            if (!n) return;
            const field = overlay.querySelector('#pw-passkeys-field');
            field.querySelector('span').textContent = `Also remove my ${n === 1 ? 'passkey' : `${n} passkeys`} (otherwise ${n === 1 ? 'it keeps' : 'they keep'} working)`;
            field.hidden = false;
        }).catch(() => {});
        const showCode = () => { overlay.querySelector('#pw-code-field').hidden = false; validate(); };
        overlay.querySelector('#pw-code').addEventListener('input', validate);
        // With two-step sign-in the code is asked for right away.
        fetch(`${API_BASE}/auth/2fa/status`).then((r) => r.json()).then((d) => { if (d && d.enabled) showCode(); }).catch(() => {});
        [current, next, repeat].forEach((input) => input.addEventListener('input', validate));

        overlay.querySelector('form').addEventListener('submit', async (event) => {
            event.preventDefault();
            if (save.disabled) return;
            save.disabled = true;
            save.textContent = 'Changing...';
            error.textContent = '';
            try {
                const res = await fetch(`${API_BASE}/auth/password`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ current_password: current.value, new_password: next.value, code: overlay.querySelector('#pw-code').value.trim(), remove_passkeys: overlay.querySelector('#pw-passkeys').checked }),
                });
                const data = await res.json().catch(() => ({}));
                if (!res.ok) throw Object.assign(new Error(data.error || 'The password was not changed.'), { needsCode: !!data.require_2fa });
                close();
                const others = Number(data.signed_out) || 0;
                window.showToast(others
                    ? `Password changed. ${others} other session${others === 1 ? ' was' : 's were'} signed out.`
                    : 'Password changed.', 'success');
                document.dispatchEvent(new CustomEvent('alvaos-sessions-changed'));
                document.dispatchEvent(new CustomEvent('alvaos-passkeys-changed'));
            } catch (e) {
                error.textContent = e.message;
                if (e.needsCode) { showCode(); overlay.querySelector('#pw-code').focus(); }
                save.textContent = 'Change password';
                validate();
                current.focus();
            }
        });
    }

    $('change-password-btn')?.addEventListener('click', passwordDialog);

    // ── Security: passkeys ───────────────────────────────────────────────────

    let passkeys = null;   // what the NAS says: {available, can_add, address, passkeys}
    let problem = '';      // why this browser cannot use one here

    const day = (value) => (value ? new Date(value).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : 'never');
    const canAdd = () => passkeys.can_add && !problem;

    // One sentence: what is needed before a passkey can be added here.
    function whyNot() {
        if (canAdd()) return '';
        if (!passkeys.can_add) {
            return `Needs a device that trusts this NAS, opened as <a href="${esc(passkeys.address)}">${esc(passkeys.address.replace(/\/$/, ''))}</a>.`;
        }
        return problem === 'untrusted' ? 'This device does not trust this NAS yet.' : 'This browser cannot use passkeys.';
    }

    function renderPasskeys() {
        const row = $('passkey-row');
        if (!row) return;
        row.hidden = !passkeys || !passkeys.available;
        if (row.hidden) return;
        const n = passkeys.passkeys.length;
        $('passkey-desc').innerHTML = whyNot() || 'Sign in with Face ID, Windows Hello or your phone.';
        $('passkey-count').textContent = n ? `${n} added` : '';
        $('passkey-manage-btn').hidden = !(n || canAdd());
        $('passkey-manage-btn').textContent = n ? 'Manage' : 'Add passkey';
        $('passkey-https-btn').hidden = canAdd() || problem === 'browser';
    }

    async function loadPasskeys() {
        if (!$('passkey-row')) return;
        try {
            const res = await fetch(`${API_BASE}/auth/passkeys`);
            passkeys = res.ok ? await res.json() : null;
        } catch (_e) {
            passkeys = null;
        }
        problem = passkeys && window.AlvaPasskeys ? await window.AlvaPasskeys.problem() : 'browser';
        renderPasskeys();
    }

    async function call(path, body) {
        const res = await fetch(`${API_BASE}/auth/passkeys${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw Object.assign(new Error(data.error || 'That did not work.'), { needsCode: !!data.require_2fa });
        return data;
    }

    // The list, and in the same dialog the password again to add one or to remove `key`.
    function passkeyDialog() {
        // The list scrolls; the longest step is the password for a new one.
        const field = (label) => `<label class="pw-field">${label}<input type="text"></label>`;
        const dlg = openDialog({ title: 'Passkeys', body: '', actions: ' ', steps: [{
            body: `<form class="pw-form">${field('Name')}${field('Admin password')}${field('Code from your authenticator app')}<div class="pw-error" role="alert"></div></form>`,
            actions: '<button type="button" class="btn-secondary">Cancel</button><button type="button" class="btn-primary">Add passkey</button>',
        }] });
        const actions = dlg.dialog.querySelector('.modal-actions');

        const list = () => {
            dlg.body.innerHTML = `<div class="pk-list">${passkeys.passkeys.map((k) => `
                <div class="pk-item"><span><strong>${esc(k.name)}</strong><small>${k.works
        ? `Added ${esc(day(k.added_at))} · last used ${esc(day(k.last_used_at))}`
        : `No longer works: made for ${esc(k.made_for)}`}</small></span>
                    <button type="button" class="btn-secondary" data-remove="${esc(k.id)}">Remove</button></div>`).join('') || '<p>No passkeys yet.</p>'}</div>
                ${whyNot() ? `<p class="pk-why">${whyNot()}</p>` : ''}`;
            actions.innerHTML = `<button type="button" class="btn-secondary" data-close>Close</button>${canAdd() ? '<button type="button" class="btn-primary" data-add>Add passkey</button>' : ''}`;
            actions.querySelector('[data-add]')?.addEventListener('click', () => confirmStep());
            dlg.body.querySelectorAll('[data-remove]').forEach((b) => b.addEventListener('click', () => confirmStep(passkeys.passkeys.find((k) => k.id === b.dataset.remove))));
            (actions.querySelector('[data-add]') || actions.querySelector('[data-close]')).focus();
        };

        const confirmStep = (key) => {
            dlg.body.innerHTML = `<form class="pw-form" novalidate>
                ${key ? `<p class="pk-why">Remove "${esc(key.name)}"? It can no longer sign in.</p>`
        : '<label class="pw-field">Name<input type="text" id="pk-name" maxlength="60" placeholder="e.g. My laptop" autocomplete="off"></label>'}
                <label class="pw-field">Admin password<input type="password" id="pk-password" autocomplete="current-password" required></label>
                <label class="pw-field" id="pk-code-field" hidden>Code from your authenticator app<input type="text" id="pk-code" inputmode="numeric" autocomplete="one-time-code" maxlength="8"></label>
                <div class="pw-error" role="alert"></div></form>`;
            actions.innerHTML = `<button type="button" class="btn-secondary" data-back>Cancel</button><button type="button" class="btn-primary" data-ok>${key ? 'Remove passkey' : 'Add passkey'}</button>`;
            const form = dlg.body.querySelector('form');
            const error = form.querySelector('.pw-error');
            const ok = actions.querySelector('[data-ok]');
            const showCode = () => { form.querySelector('#pk-code-field').hidden = false; };
            fetch(`${API_BASE}/auth/2fa/status`).then((r) => r.json()).then((d) => { if (d && d.enabled) showCode(); }).catch(() => {});
            actions.querySelector('[data-back]').addEventListener('click', list);
            const submit = async () => {
                if (ok.disabled) return;
                ok.disabled = true;
                error.textContent = '';
                const confirm = { password: form.querySelector('#pk-password').value, code: form.querySelector('#pk-code').value.trim() };
                try {
                    if (key) {
                        await call(`/${encodeURIComponent(key.id)}/remove`, confirm);
                        window.showToast('Passkey removed.', 'success');
                    } else {
                        const { options } = await call('/register/begin', confirm);
                        let credential;
                        try {
                            credential = await window.AlvaPasskeys.create(options);
                        } catch (e) {
                            error.textContent = window.AlvaPasskeys.explain(e);
                            ok.disabled = false;
                            return;
                        }
                        await call('/register/finish', { credential, name: form.querySelector('#pk-name').value });
                        window.showToast('Passkey added.', 'success');
                    }
                    await loadPasskeys();
                    list();
                } catch (e) {
                    error.textContent = e.message;
                    if (e.needsCode) showCode();
                    ok.disabled = false;
                }
            };
            ok.addEventListener('click', submit);
            form.addEventListener('submit', (event) => { event.preventDefault(); submit(); });
            form.addEventListener('keydown', (event) => { if (event.key === 'Enter' && event.target.tagName === 'INPUT') { event.preventDefault(); submit(); } });
            form.querySelector('input').focus();
        };
        list();
    }

    $('passkey-manage-btn')?.addEventListener('click', passkeyDialog);
    // The HTTPS dialog of settings-tls.js.
    $('passkey-https-btn')?.addEventListener('click', () => $('tls-setup-btn')?.click());
    document.addEventListener('alvaos-passkeys-changed', loadPasskeys);
    loadPasskeys();

    // ── Diagnostics: logs on request ─────────────────────────────────────────

    $('logs-details')?.addEventListener('toggle', (event) => {
        if (event.target.open) {
            const viewer = $('log-viewer');
            if (viewer) viewer.scrollTop = viewer.scrollHeight;
        }
    });

})();
