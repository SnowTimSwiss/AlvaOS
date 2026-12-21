// Settings page additions: the address to open AlvaOS, changing the admin
// password, and the logs folded away. The rest of the page is system.js.
(function () {
    const $ = (id) => document.getElementById(id);
    const esc = (v) => window.escapeHtml(v);

    // ── Network: where to open AlvaOS ────────────────────────────────────────

    function openUrl() {
        const name = ($('current-hostname-display')?.textContent || '').trim();
        const port = window.location.port ? `:${window.location.port}` : '';
        const host = name && name !== '-' ? `${name}.local` : window.location.hostname;
        return `${window.location.protocol}//${host}${port}`;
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
                    body: JSON.stringify({ current_password: current.value, new_password: next.value, code: overlay.querySelector('#pw-code').value.trim() }),
                });
                const data = await res.json().catch(() => ({}));
                if (!res.ok) throw Object.assign(new Error(data.error || 'The password was not changed.'), { needsCode: !!data.require_2fa });
                close();
                const others = Number(data.signed_out) || 0;
                window.showToast(others
                    ? `Password changed. ${others} other session${others === 1 ? ' was' : 's were'} signed out.`
                    : 'Password changed.', 'success');
                document.dispatchEvent(new CustomEvent('alvaos-sessions-changed'));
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

    // ── Diagnostics: logs on request ─────────────────────────────────────────

    $('logs-details')?.addEventListener('toggle', (event) => {
        if (event.target.open) {
            const viewer = $('log-viewer');
            if (viewer) viewer.scrollTop = viewer.scrollHeight;
        }
    });

})();
