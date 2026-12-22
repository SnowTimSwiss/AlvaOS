// Settings › Command line: a shell on the NAS in the browser, as the AlvaOS
// service account, or as administrator (root) after the admin password (and
// the 2FA code) is typed again (backend/admin_terminal.py,
// docs/ADMIN-TERMINAL.md). xterm.js is loaded only when it is opened.
(function () {
    const $ = (id) => document.getElementById(id);
    let term = null;
    let fit = null;
    let socket = null;

    function load(tag, attrs) {
        return new Promise((resolve, reject) => {
            const el = document.createElement(tag);
            Object.assign(el, attrs);
            el.onload = resolve;
            el.onerror = () => reject(new Error('The terminal could not be loaded.'));
            document.head.appendChild(el);
        });
    }

    async function ready() {
        if (window.Terminal && window.FitAddon) return;
        await load('link', { rel: 'stylesheet', href: 'vendor/xterm/xterm.css' });
        await load('script', { src: 'vendor/xterm/xterm.js' });
        await load('script', { src: 'vendor/xterm/addon-fit.js' });
    }

    function status(text, tone) {
        const el = $('term-status');
        el.textContent = text;
        el.className = `term-status ${tone || ''}`;
    }

    function sendSize() {
        if (!term || !socket || socket.readyState !== WebSocket.OPEN) return;
        socket.send(JSON.stringify({ resize: { cols: term.cols, rows: term.rows } }));
    }

    let asRoot = false;

    async function ticket(path, body) {
        const res = await fetch(`${API_BASE}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw Object.assign(new Error(data.error || 'The terminal could not be opened.'), { data });
        return data;
    }

    async function open() {
        if (asRoot) { rootDialog(); return; }
        const btn = $('term-open');
        btn.disabled = true;
        try {
            await ready();
            start(await ticket('/system/terminal'));
        } catch (err) {
            status(err.message, 'bad');
        } finally {
            btn.disabled = false;
        }
    }

    // As administrator: the password (and the code) again, then a root shell.
    function rootDialog() {
        const dlg = openDialog({
            title: 'Terminal as administrator',
            form: true,
            bodyClass: 'pw-form',
            steps: [({ $ }) => { $('#term-root-code-field').hidden = false; }],
            body: `
                <p class="term-root-warn">Every command runs with full rights and can erase anything on this NAS.</p>
                <label class="pw-field">Admin password
                    <input type="password" id="term-root-pw" autocomplete="current-password" required></label>
                <label class="pw-field" id="term-root-code-field" hidden>Code from your authenticator app
                    <input type="text" id="term-root-code" inputmode="numeric" autocomplete="one-time-code" maxlength="8"></label>
                <div class="pw-error" id="term-root-error" role="alert"></div>`,
            actions: `
                <button type="button" class="btn-secondary" data-close>Cancel</button>
                <button type="submit" class="btn-primary" id="term-root-go">Open</button>`,
        });
        dlg.form.addEventListener('submit', async (event) => {
            event.preventDefault();
            const go = dlg.$('#term-root-go');
            const password = dlg.$('#term-root-pw').value;
            const code = dlg.$('#term-root-code').value.trim();
            if (!password) { dlg.$('#term-root-pw').focus(); return; }
            go.disabled = true;
            dlg.$('#term-root-error').textContent = '';
            try {
                await ready();
                const data = await ticket('/system/terminal/admin', { password, code });
                dlg.close();
                asRoot = true;
                start(data);
            } catch (err) {
                if (err.data && err.data.require_2fa) {
                    dlg.$('#term-root-code-field').hidden = false;
                    dlg.$('#term-root-code').focus();
                    if (code) dlg.$('#term-root-error').textContent = err.message;
                } else {
                    dlg.$('#term-root-error').textContent = err.message;
                }
            } finally {
                go.disabled = false;
            }
        });
    }

    function start(data) {
        try {
            asRoot = data.user === 'root';
            $('term-box').hidden = false;
            $('term-box').classList.toggle('term-root', asRoot);
            $('term-start').hidden = true;
            $('term-start-root').hidden = true;
            if (!term) {
                const dark = matchMedia('(prefers-color-scheme: dark)').matches || document.documentElement.dataset.theme === 'dark';
                term = new window.Terminal({
                    cursorBlink: true, fontSize: 14, scrollback: 5000,
                    fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
                    theme: dark ? { background: '#0b1220' } : { background: '#111827' },
                });
                fit = new window.FitAddon.FitAddon();
                term.loadAddon(fit);
                term.open($('term-screen'));
                term.onData((d) => { if (socket && socket.readyState === WebSocket.OPEN) socket.send(new TextEncoder().encode(d)); });
                term.onResize(sendSize);
                window.addEventListener('resize', () => { if (!$('term-box').hidden) fit.fit(); });
            }
            term.reset();
            fit.fit();
            const secure = location.protocol === 'https:';
            socket = new WebSocket(`${secure ? 'wss' : 'ws'}://${location.hostname}:${secure ? data.tls_port : data.port}/?ticket=${encodeURIComponent(data.ticket)}`);
            socket.binaryType = 'arraybuffer';
            socket.onopen = () => {
                status(asRoot ? 'Connected as administrator (root). Careful.' : `Connected as ${data.user || 'alvaos'}`, asRoot ? 'bad' : 'ok');
                sendSize();
                term.focus();
            };
            socket.onmessage = (e) => {
                if (typeof e.data === 'string') {
                    try { const msg = JSON.parse(e.data); if (msg.closed) status(msg.closed, ''); } catch (_e) { /* not for us */ }
                    return;
                }
                term.write(new Uint8Array(e.data));
            };
            socket.onclose = () => {
                if (!$('term-status').textContent.startsWith('Connected')) return;
                status('The terminal closed.', '');
                $('term-again').hidden = false;
            };
            socket.onerror = () => status(secure ? 'The terminal could not be reached. The certificate of this NAS has to be trusted for port 9446 too.' : 'The terminal could not be reached.', 'bad');
            $('term-again').hidden = true;
        } catch (err) {
            status(err.message, 'bad');
        }
    }

    function close() {
        if (socket) socket.close();
        socket = null;
        $('term-box').hidden = true;
        $('term-start').hidden = false;
        $('term-start-root').hidden = false;
        asRoot = false;
        status('', '');
    }

    document.addEventListener('DOMContentLoaded', () => {
        if (!$('term-open')) return;
        $('term-open').addEventListener('click', () => { asRoot = false; open(); });
        $('term-open-root')?.addEventListener('click', rootDialog);
        $('term-again').addEventListener('click', open);
        $('term-close').addEventListener('click', close);
        $('term-clear').addEventListener('click', () => term && term.clear());
        $('term-copy').addEventListener('click', async () => {
            const text = term ? term.getSelection() : '';
            if (!text) { status('Select some text first, then Copy.', ''); return; }
            try { await navigator.clipboard.writeText(text); status('Copied.', 'ok'); } catch (_e) { status('The browser did not allow copying.', 'bad'); }
        });
    });
})();
