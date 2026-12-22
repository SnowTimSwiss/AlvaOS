// AlvaOS Hub, with Files as its first app: the shared folders as an app. Sign in with your share
// password; everything you do runs as you on the NAS, so you see and change
// exactly what you may over the network.
(function () {
    'use strict';

    // ── Icons (Lucide, ISC) ────────────────────────────────────────────────
    const P = {
        folder: '<path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/>',
        'folder-fill': '<path fill="currentColor" stroke="none" d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/>',
        file: '<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/>',
        doc: '<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/><path d="M10 9H8"/><path d="M16 13H8"/><path d="M16 17H8"/>',
        pdf: '<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/><path d="M9 15h6"/><path d="M9 11h6"/>',
        image: '<rect width="18" height="18" x="3" y="3" rx="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21"/>',
        video: '<rect width="18" height="18" x="3" y="3" rx="2"/><path d="m10 8 6 4-6 4Z"/>',
        audio: '<path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/>',
        archive: '<rect width="20" height="5" x="2" y="3" rx="1"/><path d="M4 8v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8"/><path d="M10 12h4"/>',
        trash: '<path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/>',
        menu: '<path d="M4 6h16M4 12h16M4 18h16"/>',
        left: '<path d="m15 18-6-6 6-6"/>',
        right: '<path d="m9 18 6-6-6-6"/>',
        search: '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>',
        grid: '<rect width="7" height="7" x="3" y="3" rx="1"/><rect width="7" height="7" x="14" y="3" rx="1"/><rect width="7" height="7" x="14" y="14" rx="1"/><rect width="7" height="7" x="3" y="14" rx="1"/>',
        check: '<path d="M20 6 9 17l-5-5"/>',
        list: '<path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"/>',
        apps: '<rect width="7" height="7" x="3" y="3" rx="1.5"/><rect width="7" height="7" x="14" y="3" rx="1.5"/><rect width="7" height="7" x="3" y="14" rx="1.5"/><path d="M17.5 14v7M14 17.5h7"/>',
        sort: '<path d="m21 16-4 4-4-4"/><path d="M17 20V4"/><path d="m3 8 4-4 4 4"/><path d="M7 4v16"/>',
        check: '<path d="M20 6 9 17l-5-5"/>',
        plus: '<path d="M5 12h14M12 5v14"/>',
        upload: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="m17 8-5-5-5 5"/><path d="M12 3v12"/>',
        users: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75"/>',
        'user-plus': '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M19 8v6M22 11h-6"/>',
        'folder-up': '<path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/><path d="M12 10v6M9 13l3-3 3 3"/>',
        'folder-plus': '<path d="M12 10v6M9 13h6"/><path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/>',
        x: '<path d="M18 6 6 18M6 6l12 12"/>',
        download: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="m7 10 5 5 5-5"/><path d="M12 15V3"/>',
        pen: '<path d="M21.17 6.81a1 1 0 0 0-3.99-3.99L3.84 16.17a2 2 0 0 0-.5.83l-1.32 4.35a.5.5 0 0 0 .62.62l4.35-1.32a2 2 0 0 0 .83-.5z"/>',
        more: '<circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/><circle cx="5" cy="12" r="1"/>',
        open: '<path d="M15 3h6v6M10 14 21 3M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>',
        lock: '<rect width="18" height="11" x="3" y="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/>',
        settings: '<path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"/><circle cx="12" cy="12" r="3"/>',
        up: '<path d="m18 15-6-6-6 6"/>',
        down: '<path d="m6 9 6 6 6-6"/>',
        sliders: '<path d="M4 21v-7"/><path d="M4 10V3"/><path d="M12 21v-9"/><path d="M12 8V3"/><path d="M20 21v-5"/><path d="M20 12V3"/><path d="M2 14h4"/><path d="M10 8h4"/><path d="M18 16h4"/>',
        info: '<circle cx="12" cy="12" r="10"/><path d="M12 16v-4"/><path d="M12 8h.01"/>',
        undo: '<path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/>',
        link: '<path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/>',
        copy: '<rect width="14" height="14" x="8" y="8" rx="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/>',
        pin: '<path d="M12 17v5"/><path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z"/>',
        star: '<path d="M12 2l3.1 6.3 6.9 1-5 4.9 1.2 6.8L12 17.8 5.8 21l1.2-6.8-5-4.9 6.9-1z"/>',
        contact: '<path d="M16 2v2M7 22v-2a2 2 0 0 1 2-2h6a2 2 0 0 1 2 2v2M8 2v2"/><circle cx="12" cy="11" r="3"/><rect width="18" height="18" x="3" y="4" rx="2"/>',
        clock: '<circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/>',
        heart: '<path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z"/>',
        'heart-fill': '<path fill="currentColor" d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z"/>',
        phone: '<rect width="14" height="20" x="5" y="2" rx="2"/><path d="M12 18h.01"/>',
        'cloud-upload': '<path d="M12 13v8"/><path d="M4 14.899A7 7 0 1 1 15.71 8h1.79a4.5 4.5 0 0 1 2.5 8.242"/><path d="m8 17 4-4 4 4"/>',
        refresh: '<path d="M3 12a9 9 0 0 1 15-6.7L21 8"/><path d="M21 3v5h-5"/><path d="M21 12a9 9 0 0 1-15 6.7L3 16"/><path d="M3 21v-5h5"/>',
        monitor: '<rect width="20" height="14" x="2" y="3" rx="2"/><path d="M8 21h8M12 17v4"/>',
        calendar: '<path d="M8 2v4M16 2v4"/><rect width="18" height="18" x="3" y="4" rx="2"/><path d="M3 10h18"/>',
        'message-circle': '<path d="M7.9 20A9 9 0 1 0 4 16.1L2 22Z"/>',
    };
    const icon = (name) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${P[name] || P.file}</svg>`;
    const paintIcons = (root) => (root || document).querySelectorAll('[data-icon]').forEach((el) => { if (!el.firstChild) el.innerHTML = icon(el.dataset.icon); });

    const $ = (id) => document.getElementById(id);
    const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

    // Videos: what the browser plays itself, and the rest (the Hub can make a copy that plays, see showVideo).
    const VIDEO = /\.(mp4|m4v|mov|mkv|webm|3gp|3g2|avi|wmv|mpe?g|ogv|flv|ts|mts|m2ts)$/i;
    const NATIVE_VIDEO = /\.(mp4|m4v|mov|webm|mkv|ogv|3gp)$/i;
    const PREVIEW_IMAGE = /\.(heic|heif|tiff?)$/i;       // shown through /api/preview (a JPEG made by the NAS)
    const KINDS = [
        ['image', /\.(jpe?g|png|gif|webp|avif|bmp|heic|heif|tiff?)$/i], ['video', VIDEO],
        ['audio', /\.(mp3|ogg|wav|flac|m4a|aac|opus)$/i], ['pdf', /\.pdf$/i],
        ['doc', /\.(txt|md|log|csv|json|xml|ya?ml|ini|conf|cfg|docx?|odt|xlsx?|ods|pptx?|odp|rtf)$/i],
        ['archive', /\.(zip|tar|gz|tgz|7z|rar|bz2|xz)$/i],
    ];
    const kindOf = (e) => (e.type === 'folder' ? 'folder' : (KINDS.find(([, re]) => re.test(e.name)) || ['file'])[0]);
    const THUMB = /\.(jpe?g|png|gif|webp|bmp|avif|heic|heif|tiff?|mp4|m4v|mov|mkv|webm|3gp|3g2|avi|wmv|mpe?g|ogv|flv|ts|mts|m2ts)$/i;
    const VIEW = { image: /\.(jpe?g|png|gif|webp|avif|bmp|heic|heif|tiff?)$/i, video: VIDEO, audio: /\.(mp3|ogg|wav|flac|m4a|opus)$/i, text: /\.(txt|md|log|csv|json|xml|ya?ml|ini|conf|cfg)$/i };

    function bytes(n) {
        n = Number(n) || 0;
        if (n < 1024) return `${n} B`;
        const u = ['KB', 'MB', 'GB', 'TB']; let v = n / 1024; let i = 0;
        while (v >= 1024 && i < u.length - 1) { v /= 1024; i += 1; }
        return `${v >= 100 ? Math.round(v) : v.toFixed(1)} ${u[i]}`;
    }
    function when(iso) {
        const d = new Date(iso);
        if (Number.isNaN(d.getTime())) return '';
        const today = new Date();
        if (d.toDateString() === today.toDateString()) return `Today ${d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
        return d.toLocaleDateString([], { day: 'numeric', month: 'short', year: d.getFullYear() === today.getFullYear() ? undefined : 'numeric' });
    }

    function whenExact(iso) {
        const d = new Date(iso);
        if (Number.isNaN(d.getTime())) return '';
        return `${when(iso).replace(/^Today .*/, 'Today')}, ${d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
    }

    // ── Talking to the NAS ─────────────────────────────────────────────────
    async function api(path, options = {}) {
        const opts = { credentials: 'same-origin', ...options, headers: { ...(options.headers || {}) } };
        if (opts.method && opts.method !== 'GET') opts.headers['X-AlvaOS-Files'] = '1';
        if (opts.json !== undefined) {
            opts.headers['Content-Type'] = 'application/json';
            opts.body = JSON.stringify(opts.json);
            delete opts.json;
        }
        let res;
        try {
            res = await fetch(`/api/${path}`, opts);
        } catch (_e) {
            throw offlineError();
        }
        const data = await res.json().catch(() => ({}));
        if ([502, 503, 504].includes(res.status) && !data.error) throw offlineError();
        if (res.status === 401 && data.signed_out) { showSignin(); const out = new Error('Please sign in.'); out.data = data; throw out; }
        if (!res.ok) { const err = new Error(data.error || 'That did not work.'); err.data = data; throw err; }
        return data;
    }

    const OFFLINE = "Can't reach your NAS.";
    function offlineError() {
        const err = new Error(OFFLINE);
        err.offline = true;
        return err;
    }
    // A full screen for it, with "Try again": no sign-in form, the person may well be signed in.
    function showOffline(retry) {
        $('app').hidden = true;
        $('signin').hidden = true;
        $('offline').hidden = false;
        $('offline-retry').onclick = () => { $('offline').hidden = true; retry(); };
        $('offline-retry').focus();
    }
    // The same inside the list, when the NAS goes away while the Hub is open.
    function offlineInList(retry) {
        $('items').innerHTML = `<div class="empty">${icon('info')}<strong>Can't reach your NAS</strong>Check that it is switched on and that you are on the right network.<br><button type="button" class="btn primary" id="list-retry">Try again</button></div>`;
        $('list-retry').onclick = retry;
    }

    // `action` ({label, run}) adds a button, e.g. "Undo"; such a toast stays longer.
    function toast(text, kind, action) {
        const el = document.createElement('div');
        el.className = `toast ${kind || ''}`;
        el.textContent = text;
        if (action) {
            const b = document.createElement('button');
            b.type = 'button';
            b.textContent = action.label;
            b.onclick = () => { el.remove(); action.run(); };
            el.appendChild(b);
        }
        $('toasts').appendChild(el);
        setTimeout(() => el.remove(), action ? 10000 : kind ? 6000 : 3500);
    }

    // ── State ──────────────────────────────────────────────────────────────
    let me = null;
    let share = '';
    let autoShare = false;   // Files opened by itself on a folder, not the one the person asked for
    let path = '';
    let entries = [];
    let shown = [];
    let selected = new Set();
    let anchor = -1;
    let view = 'grid';
    try { view = localStorage.getItem('alvaos_files_view') || 'grid'; } catch (_e) { /* storage off */ }
    // How a folder is sorted: name, modified, size or type; folders stay first.
    let sortBy = 'name:asc';
    try { sortBy = localStorage.getItem('alvaos_files_sort') || 'name:asc'; } catch (_e) { /* storage off */ }
    let loadId = 0;
    let found = null;       // search results below the folder, or null
    let foundInfo = { q: '', complete: true };
    let searchAll = false;   // false: this folder and below; true: every shared folder
    let searchInside = false; // the words in documents (text, Office, PDF) instead of names
    let searchId = 0;
    // Results come from many folders: they are opened or shown in their
    // folder, changes happen there.
    const access = () => (found ? 'read' : (me?.shares || []).find((s) => s.name === share)?.access || 'read');

    // ── Sign in ────────────────────────────────────────────────────────────
    let reportedOut = false;
    function showSignin(message) {
        // In the AlvaOS app a ended session means: the app's own connect screen, not the Hub's sign-in.
        if (/AlvaOSApp\//.test(navigator.userAgent) && window.AlvaApp && typeof window.AlvaApp.signedOut === 'function') {
            if (!reportedOut) { reportedOut = true; window.AlvaApp.signedOut(); }
            return;
        }
        $('app').hidden = true;
        $('signin').hidden = false;
        if (message) $('signin-error').textContent = message;
        $('in-user').focus();
        offerPasskey();
    }

    // A passkey on the sign-in screen, only where one can work (passkey-client.js).
    let stopOffer = null;
    let offering = false;
    async function offerPasskey() {
        if (!window.AlvaPasskeys || stopOffer || offering || window.ALVA_DEMO) return;
        offering = true;
        const stop = await window.AlvaPasskeys.setupSignIn({
            statusUrl: '/api/passkey/status',
            beginUrl: '/api/passkey/login/begin',
            finishUrl: '/api/passkey/login/finish',
            headers: { 'X-AlvaOS-Files': '1' },
            button: $('passkey-btn'),
            onSuccess: () => { stopPasskeyOffer(); $('signin-error').textContent = ''; start(true); },
            onError: (message) => { $('signin-error').textContent = message; },
        });
        offering = false;
        if ($('signin').hidden) stop();
        else stopOffer = stop;
    }
    function stopPasskeyOffer() {
        if (stopOffer) stopOffer();
        stopOffer = null;
    }

    $('signin-form').addEventListener('submit', async (e) => {
        e.preventDefault();
        const btn = $('signin-btn');
        btn.disabled = true;
        $('signin-error').textContent = '';
        try {
            await api('login', { method: 'POST', json: { username: $('in-user').value.trim(), password: $('in-pass').value, code: $('in-code').value.trim() } });
            stopPasskeyOffer();
            $('in-pass').value = '';
            $('in-code').value = '';
            await start(true);
        } catch (err) {
            if (err.data?.needs_code) {
                $('field-code').hidden = false;
                $('signin-sub').textContent = 'One more step: the code from your authenticator app.';
                if (err.data.error) $('signin-error').textContent = err.data.error;
                $('in-code').focus();
            } else {
                $('signin-error').textContent = err.message;
            }
        } finally {
            btn.disabled = false;
        }
    });

    async function signOut() {
        await api('logout', { method: 'POST' }).catch(() => {});
        me = null;
        leaveView();
        window.dispatchEvent(new Event('hub-signout'));   // the other apps forget what they showed
        showSignin();
    }
    $('signout').addEventListener('click', signOut);

    // ── Passkeys of the signed-in person ───────────────────────────────────
    let showPasskeyLink = false;
    function paintPasskeyLinks() {
        document.querySelectorAll('[data-passkeys]').forEach((el) => { el.hidden = !showPasskeyLink; });
    }
    async function checkPasskeys() {
        showPasskeyLink = false;
        try {
            const info = await api('passkeys');
            const problem = window.AlvaPasskeys ? await window.AlvaPasskeys.problem() : 'browser';
            showPasskeyLink = info.available && ((info.can_add && !problem) || info.passkeys.length > 0);
        } catch (_e) { /* not there: no link */ }
        paintPasskeyLinks();
    }
    document.addEventListener('click', (e) => { if (e.target.closest('[data-passkeys]')) { closeSide(); showPasskeys(); } });

    async function showPasskeys() {
        const wrap = $('dialog');
        const close = () => { wrap.hidden = true; wrap.innerHTML = ''; wrap.onclick = null; };
        wrap.onclick = (e) => { if (e.target === wrap) close(); };
        let info;
        try {
            info = await api('passkeys');
        } catch (err) { toast(err.message, 'error'); return; }
        const problem = window.AlvaPasskeys ? await window.AlvaPasskeys.problem() : 'browser';
        const day = (value) => (value ? new Date(value).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : 'never');
        const why = !info.can_add
            ? `To add one, open the Hub as <a href="${esc(info.address)}">${esc(info.address)}</a> on a device that trusts your NAS.`
            : problem === 'untrusted' ? 'This device does not trust your NAS yet, so it cannot add a passkey.'
                : problem ? 'This browser cannot use passkeys.' : '';

        const list = () => {
            wrap.innerHTML = `<div class="dialog passkeys" role="dialog" aria-modal="true" aria-labelledby="pk-title"><h2 id="pk-title">Passkeys</h2>
                <p>Sign in with Face ID, Windows Hello or your phone instead of typing your password.</p>
                ${info.passkeys.map((k) => `<div class="pk-row"><div><strong>${esc(k.name)}</strong><small>${k.works
        ? `Added ${esc(day(k.added_at))} · last used ${esc(day(k.last_used_at))}`
        : 'No longer works: made for another name or password'}</small></div>
                    <button type="button" class="btn ghost danger" data-remove="${esc(k.id)}">Remove</button></div>`).join('') || (why ? '' : '<p>You have none yet.</p>')}
                ${why ? `<p>${why}</p>` : ''}
                <div class="actions"><button type="button" class="btn" data-cancel>Close</button>${why ? '' : '<button type="button" class="btn primary" data-add>Add passkey</button>'}</div></div>`;
            wrap.querySelector('[data-cancel]').onclick = close;
            const add = wrap.querySelector('[data-add]');
            if (add) add.onclick = () => confirmStep();
            wrap.querySelectorAll('[data-remove]').forEach((b) => { b.onclick = () => confirmStep(info.passkeys.find((k) => k.id === b.dataset.remove)); });
            wrap.querySelector('.actions button:last-child').focus();
            // The add form, with a line about a wrong password, is the tallest step.
            if (!why) window.hubDialog.hold(wrap.firstElementChild, [(copy) => {
                copy.innerHTML = `<h2>Add a passkey</h2>
                    <label class="field">Name<input></label><label class="field">Your password<input type="password"></label>
                    ${info.needs_code ? '<label class="field">Code from your authenticator app<input></label>' : ''}
                    <div class="notice">That password is not right.</div>
                    <div class="actions"><button type="button" class="btn">Cancel</button></div>`;
            }]);
        };

        // The password again, for adding one (`key` unset) and for removing `key`.
        const confirmStep = (key) => {
            const held = wrap.firstElementChild.style.minHeight;
            wrap.innerHTML = `<form class="dialog passkeys held" novalidate style="min-height:${held}"><h2>${key ? `Remove "${esc(key.name)}"?` : 'Add a passkey'}</h2>
                ${key ? '' : '<label class="field">Name<input id="pk-name" maxlength="60" placeholder="e.g. My phone" autocomplete="off"></label>'}
                <label class="field">Your password<input id="pk-password" type="password" autocomplete="current-password" required></label>
                ${info.needs_code ? '<label class="field">Code from your authenticator app<input id="pk-code" inputmode="numeric" autocomplete="one-time-code" maxlength="6"></label>' : ''}
                <div class="notice" role="alert"></div>
                <div class="actions"><button type="button" class="btn" data-back>Cancel</button><button type="submit" class="btn primary${key ? ' danger-fill' : ''}">${key ? 'Remove passkey' : 'Add passkey'}</button></div></form>`;
            const form = wrap.querySelector('form');
            const notice = form.querySelector('.notice');
            form.querySelector('[data-back]').onclick = list;
            form.querySelector('input').focus();
            form.onsubmit = async (e) => {
                e.preventDefault();
                const submit = form.querySelector('[type=submit]');
                submit.disabled = true;
                notice.textContent = '';
                const confirm = { password: form.querySelector('#pk-password').value, code: form.querySelector('#pk-code')?.value.trim() || '' };
                try {
                    if (key) {
                        await api(`passkeys/${encodeURIComponent(key.id)}/remove`, { method: 'POST', json: confirm });
                        toast('Passkey removed.');
                    } else {
                        const { options } = await api('passkeys/register/begin', { method: 'POST', json: confirm });
                        let credential;
                        try {
                            credential = await window.AlvaPasskeys.create(options);
                        } catch (error) {
                            notice.textContent = window.AlvaPasskeys.explain(error);
                            submit.disabled = false;
                            return;
                        }
                        await api('passkeys/register/finish', { method: 'POST', json: { credential, name: form.querySelector('#pk-name').value } });
                        toast('Passkey added.');
                    }
                    info = await api('passkeys');
                    await checkPasskeys();
                    list();
                } catch (err) {
                    notice.textContent = err.message;
                    submit.disabled = false;
                }
            };
        };
        wrap.hidden = false;
        list();
    }

    // ── Navigation and history ─────────────────────────────────────────────
    function hashFor(s, p) {
        const q = new URLSearchParams();
        if (s) q.set('share', s);
        if (p) q.set('path', p);
        return `#${q}`;
    }
    // Where Files opens when nothing is asked for: the person's own folder, else one they can
    // change, else the first. (The first in the list is often a folder someone shared, and the
    // person may not even be able to look into it.)
    function firstShare() {
        const own = (me.user || '').toLowerCase();
        const mine = me.shares.filter((x) => !x.from);
        return mine.find((x) => x.name.toLowerCase() === own)
            || mine.find((x) => x.access === 'write')
            || me.shares.find((x) => x.access === 'write')
            || me.shares[0];
    }
    function go(s, p, push = true) {
        if (push) autoShare = false;
        markSeen(s);
        leaveView();
        current = 'files';
        share = s;
        path = p || '';
        searchId++;       // a Photos or search load still on its way belongs to what was left
        found = null;
        $('search').value = '';
        $('main').querySelector('.bar').classList.remove('find');
        leavePhotos();
        selected = new Set();
        anchor = -1;
        if (push && location.hash !== hashFor(share, path)) history.pushState(null, '', hashFor(share, path));
        closeSide();
        renderSide();
        load();
    }
    window.addEventListener('popstate', () => {
        const q = new URLSearchParams(location.hash.slice(1));
        const s = q.get('share');
        if (VIEWS[q.get('app')] && hubApps.some((a) => a.id === q.get('app'))) openApp(q.get('app'), false);
        else if (s && me?.shares.some((x) => x.name === s)) go(s, q.get('path') || '', false);
    });
    $('back-btn').addEventListener('click', () => history.back());
    $('fwd-btn').addEventListener('click', () => history.forward());
    const up = () => { if (path) go(share, path.split('/').slice(0, -1).join('/')); };

    // In the AlvaOS app there is no side bar: the shared folders are chips above the files.
    function renderChips() {
        const chips = $('share-chips');
        const list = me?.shares || [];
        const show = IN_APP && (list.length > 1 || readPins().length) && current === 'files' && !found && !inTrash;
        chips.hidden = !show;
        if (!show) return;
        const pins = readPins();
        chips.innerHTML = list.map((s) => `<button type="button" data-chip="${esc(s.name)}" aria-pressed="${s.name === share && !path}">${esc(s.name)}</button>`).join('')
            + pins.map((x) => `<button type="button" class="pinchip" data-chip="${esc(x.share)}" data-chip-path="${esc(x.path)}" aria-pressed="${x.share === share && x.path === path}">${icon('pin').replace('<svg', '<svg width="13" height="13"')}${esc(x.name)}</button>`).join('');
        chips.querySelectorAll('[data-chip]').forEach((b) => b.addEventListener('click', () => go(b.dataset.chip, b.dataset.chipPath || '')));
    }

    // Folders others shared with this person: the ones not opened yet are marked "New".
    // The first time ever, all count as seen (nothing is new to someone who just came).
    const seenKey = () => `alvaos_files_seen_${me?.user || ''}`;
    function seenShares() {
        let seen = null;
        try { seen = JSON.parse(localStorage.getItem(seenKey()) || 'null'); } catch (_e) { /* off */ }
        if (!Array.isArray(seen)) {
            seen = (me?.shares || []).filter((s) => s.from).map((s) => `${s.from}/${s.name}`);
            try { localStorage.setItem(seenKey(), JSON.stringify(seen)); } catch (_e) { /* off */ }
        }
        return seen;
    }
    function markSeen(name) {
        const s = (me?.shares || []).find((x) => x.name === name && x.from);
        if (!s) return;
        const seen = seenShares();
        const id = `${s.from}/${s.name}`;
        if (!seen.includes(id)) { try { localStorage.setItem(seenKey(), JSON.stringify([...seen, id])); } catch (_e) { /* off */ } }
    }

    function renderSide() {
        const seen = seenShares();
        const shareRow = (s) => `
            <button type="button" class="side-item${s.name === share && !(found && foundInfo.list) ? ' active' : ''}" data-share="${esc(s.name)}"${s.from ? ` title="Shared with you by ${esc(s.from)}"` : ''}>
                <span class="ic">${icon(s.from ? 'users' : 'folder-fill')}</span><span>${esc(s.name)}</span>
                ${s.from && !seen.includes(`${s.from}/${s.name}`) ? `<span class="ro new-badge">New</span>` : ''}
                ${s.access === 'read' ? `<span class="ro" title="You can look, not change">${icon('lock').replace('<svg', '<svg width="13" height="13"')}</span>` : ''}
            </button>`;
        const mine = (me?.shares || []).filter((s) => !s.from);
        const theirs = (me?.shares || []).filter((s) => s.from);
        const pins = readPins();
        const pinRow = (x) => `
            <div class="side-pin${x.share === share && x.path === path && !found ? ' active' : ''}">
                <button type="button" class="side-item" data-pin-share="${esc(x.share)}" data-pin-path="${esc(x.path)}" title="${esc(x.share + (x.path ? '/' + x.path : ''))}">
                    <span class="ic">${icon('pin')}</span><span>${esc(x.name)}</span></button>
                <button type="button" class="unpin" data-unpin="${esc(pinId(x))}" aria-label="Unpin ${esc(x.name)}" title="Unpin">${icon('x').replace('<svg', '<svg width="14" height="14"')}</button>
            </div>`;
        $('share-list').innerHTML = (pins.length ? `<div class="side-head2">Pinned</div>${pins.map(pinRow).join('')}<div class="side-head2">Folders</div>` : '')
            + mine.map(shareRow).join('')
            + (theirs.length ? `<div class="side-head2">Shared with me</div>${theirs.map(shareRow).join('')}` : '');
        const parts = path ? path.split('/') : [];
        $('recent-nav').classList.toggle('active', foundInfo.list === 'recent' && !!found);
        $('starred-nav').classList.toggle('active', foundInfo.list === 'starred' && !!found);
        if (found && foundInfo.list) {
            $('crumbs').innerHTML = `<span class="crumb">${foundInfo.list === 'recent' ? 'Recent' : 'Starred'}</span>`;
            $('new-btn').hidden = true;
            return showSpace();
        }
        $('crumbs').innerHTML = [`<button type="button" class="crumb" data-path="">${esc(share)}</button>`,
            ...parts.map((p, i) => `<span class="sep">›</span><button type="button" class="crumb" data-path="${esc(parts.slice(0, i + 1).join('/'))}">${esc(p)}</button>`)].join('');
        const canWrite = access() === 'write';
        $('new-btn').hidden = !canWrite;
        $('back-btn').disabled = false;
        showSpace();
    }

    // "42 of 100 GB": the space limit of the open folder, when it has one.
    let spaceFor = '';
    let spaceAt = 0;
    async function showSpace() {
        const box = $('space');
        const info = (me?.shares || []).find((s) => s.name === share);
        if (!info || !info.limited) { box.hidden = true; spaceFor = ''; return; }
        if (spaceFor === share && !box.hidden && Date.now() - spaceAt < 60000) return;
        spaceFor = share;
        spaceAt = Date.now();
        try {
            const data = await api(`space?share=${encodeURIComponent(share)}`);
            if (spaceFor !== share || !data.limit_bytes || data.used_bytes === null || data.used_bytes === undefined) {
                box.hidden = true;
                return;
            }
            const part = Math.min(1, data.used_bytes / data.limit_bytes);
            box.className = `space${part >= 0.99 ? ' full' : part >= 0.9 ? ' warn' : ''}`;
            box.innerHTML = `<div><strong>${esc(share)}</strong>: ${esc(bytes(data.used_bytes))} of ${esc(bytes(data.limit_bytes))} used</div>
                <div class="space-bar" role="progressbar" aria-label="Space used in ${esc(share)}" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round(part * 100)}"><span style="width:${(part * 100).toFixed(1)}%"></span></div>`;
            box.hidden = false;
        } catch (_e) {
            box.hidden = true;
        }
    }
    $('recent-nav').addEventListener('click', () => showList('recent'));
    $('starred-nav').addEventListener('click', () => showList('starred'));
    $('share-list').addEventListener('click', (e) => {
        const un = e.target.closest('[data-unpin]');
        if (un) {
            const x = readPins().find((p) => pinId(p) === un.dataset.unpin);
            if (x) togglePin(x.share, x.path, x.name);
            return;
        }
        const pin = e.target.closest('[data-pin-share]');
        if (pin) { go(pin.dataset.pinShare, pin.dataset.pinPath || ''); return; }
        const b = e.target.closest('[data-share]');
        if (b) go(b.dataset.share, '');
    });
    $('crumbs').addEventListener('click', (e) => { const b = e.target.closest('[data-path]'); if (b) go(share, b.dataset.path); });

    const openSide = () => { $('side').classList.add('open'); $('scrim').hidden = false; };
    function closeSide() { $('side').classList.remove('open'); $('scrim').hidden = true; }
    $('menu-btn').addEventListener('click', openSide);
    $('scrim').addEventListener('click', closeSide);

    // ── Listing ────────────────────────────────────────────────────────────
    async function load() {
        const id = ++loadId;
        $('items').className = `items ${view}`;
        $('items').innerHTML = '<div class="empty">Loading…</div>';
        $('status').textContent = '';
        try {
            const data = await api(`list?share=${encodeURIComponent(share)}&path=${encodeURIComponent(path)}`);
            if (id !== loadId) return;
            entries = (data.entries || []).filter((e) => !e.name.startsWith('.') && (e.type === 'file' || e.type === 'folder'));
            render();
        } catch (err) {
            if (id !== loadId) return;
            entries = [];
            if (err.offline) { offlineInList(load); return; }
            // Opened by itself and not allowed: try another folder of the person before showing the error.
            if (autoShare && !path) {
                autoShare = false;
                const other = me.shares.find((x) => x.name !== share && !x.from) || me.shares.find((x) => x.name !== share);
                if (other) { go(other.name, '', false); return; }
            }
            $('items').innerHTML = `<div class="empty">${icon('lock')}<strong>Cannot open this folder</strong>${esc(err.message)}</div>`;
        }
    }

    const byName = (a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
    const extOf = (e) => (e.type === 'folder' || !e.name.includes('.') ? '' : e.name.split('.').pop().toLowerCase());
    function compare(a, b) {
        const [key, dir] = sortBy.split(':');
        const sign = dir === 'desc' ? -1 : 1;
        const folders = (a.type === 'folder' ? 0 : 1) - (b.type === 'folder' ? 0 : 1);
        if (folders) return folders;
        let d = 0;
        if (key === 'modified') d = String(a.modified_at || '').localeCompare(String(b.modified_at || ''));
        else if (key === 'size') d = (Number(a.size_bytes) || 0) - (Number(b.size_bytes) || 0);
        else if (key === 'type') d = extOf(a).localeCompare(extOf(b)) || kindOf(a).localeCompare(kindOf(b));
        else d = byName(a, b);
        return sign * d || byName(a, b);
    }
    function setSort(value) {
        sortBy = value;
        try { localStorage.setItem('alvaos_files_sort', value); } catch (_e) { /* off */ }
        render();
    }
    const SORT_HEADS = { name: ['name:asc', 'name:desc'], size: ['size:desc', 'size:asc'], modified: ['modified:desc', 'modified:asc'] };
    function headCell(key, label, extra = '') {
        const [key0, dir] = sortBy.split(':');
        const on = key0 === key;
        const next = on && sortBy === SORT_HEADS[key][0] ? SORT_HEADS[key][1] : SORT_HEADS[key][0];
        return `<button type="button" class="hsort${on ? ' on' : ''}" data-sort="${next}"${extra} aria-label="Sort by ${label.toLowerCase()}">${label}${on ? `<span aria-hidden="true">${dir === 'desc' ? ' ↓' : ' ↑'}</span>` : ''}</button>`;
    }

    // Search results can be narrowed by kind and by when they changed (in the browser, on what was found).
    const KIND_FILTERS = [['', 'Everything'], ['folder', 'Folders'], ['image', 'Pictures'], ['video', 'Videos'], ['audio', 'Audio'], ['pdf', 'PDF'], ['doc', 'Documents'], ['archive', 'Archives']];
    const AGE_FILTERS = [['', 'Any time'], ['1', 'Today'], ['7', 'Past week'], ['30', 'Past month'], ['365', 'Past year']];
    const SIZE_FILTERS = [['', 'Any size'], ['1', 'Over 1 MB'], ['100', 'Over 100 MB'], ['1024', 'Over 1 GB']];
    let searchFilter = { kind: '', age: '', size: '' };
    const activeFilters = () => Object.values(searchFilter).filter(Boolean).length;
    const isSearch = () => !!found && !foundInfo.photos && !foundInfo.list;
    function passesFilter(e) {
        if (searchFilter.kind && kindOf(e) !== searchFilter.kind) return false;
        if (searchFilter.size && !(e.type === 'file' && (Number(e.size_bytes) || 0) > Number(searchFilter.size) * 1048576)) return false;
        if (searchFilter.age) {
            const t = new Date(e.modified_at).getTime();
            const start = new Date(); start.setHours(0, 0, 0, 0);
            if (!(t >= start.getTime() - (Number(searchFilter.age) - 1) * 86400000)) return false;
        }
        return true;
    }

    // The time slider of Photos, as in Immich: a strip at the right edge as tall as the view. The
    // years are written on it where they begin, the months are dots, a short bar is where you are.
    // Move the mouse over it and the date under the pointer shows; press and drag (or tap) to jump.
    // It is only there when there is something to scroll.
    let scrub = null;
    function removeScrubber() {
        if (scrub) { scrub.cleanup(); scrub.el.remove(); scrub = null; }
    }
    function buildScrubber() {
        const content = $('content');
        const heads = [...$('items').querySelectorAll('.month')];
        if (heads.length < 2) return;
        const el = document.createElement('div');
        el.className = 'scrub';
        el.setAttribute('aria-hidden', 'true');
        el.innerHTML = '<div class="scrub-track"><div class="scrub-marks"></div><div class="scrub-here"></div><div class="scrub-tip"></div></div>';
        $('main').appendChild(el);
        const track = el.querySelector('.scrub-track');
        const marks = el.querySelector('.scrub-marks');
        const here = el.querySelector('.scrub-here');
        const tip = el.querySelector('.scrub-tip');
        let months = [];
        let dragging = false;
        const range = () => Math.max(1, content.scrollHeight - content.clientHeight);
        const monthAt = (top) => { let found = months[0]; for (const m of months) { if (m.y <= top + 4) found = m; else break; } return found; };
        const showTip = (frac, label) => {
            tip.textContent = label;
            tip.style.top = `${frac * 100}%`;
            el.classList.add('tip');
        };
        function layout() {
            const r = content.getBoundingClientRect();
            const m = $('main').getBoundingClientRect();
            el.style.top = `${r.top - m.top}px`;
            el.style.height = `${r.height}px`;
            el.hidden = content.scrollHeight <= content.clientHeight + 24;     // nothing to scroll: no slider
            const base = r.top - content.scrollTop;
            months = heads.map((h) => ({ label: h.textContent, y: h.getBoundingClientRect().top - base }));
            const h = track.clientHeight || 1;
            const reach = range();
            let lastYear = '';
            let lastLabelAt = -99;
            let lastDotAt = -99;
            marks.innerHTML = months.filter((x) => x.y <= reach + 4).map((x) => {
                const at = Math.min(1, x.y / reach) * h;
                const year = (x.label.match(/\d{4}$/) || [''])[0];
                const newYear = year !== lastYear;
                lastYear = year;
                let out = '';
                if (newYear && at - lastLabelAt >= 20) { out = `<span class="scrub-year" style="top:${at}px">${year}</span>`; lastLabelAt = at; lastDotAt = at; }
                else if (at - lastDotAt >= 7) { out = `<span class="scrub-dot" style="top:${at}px"></span>`; lastDotAt = at; }
                return out;
            }).join('');
            follow();
        }
        function follow() {
            const f = Math.max(0, Math.min(1, content.scrollTop / range()));
            here.style.top = `${f * 100}%`;
            if (dragging || el.classList.contains('hover')) return;
            const cur = monthAt(content.scrollTop);
            if (cur && el.classList.contains('seen')) showTip(f, cur.label);
        }
        const fracOf = (clientY) => {
            const r = track.getBoundingClientRect();
            return Math.max(0, Math.min(1, (clientY - r.top) / Math.max(1, r.height)));
        };
        const jump = (clientY) => {
            const f = fracOf(clientY);
            content.scrollTop = f * range();
            const cur = monthAt(content.scrollTop);
            here.style.top = `${f * 100}%`;
            if (cur) showTip(f, cur.label);
        };
        el.addEventListener('pointerdown', (e) => { dragging = true; el.classList.add('drag'); el.setPointerCapture(e.pointerId); jump(e.clientY); e.preventDefault(); });
        el.addEventListener('pointermove', (e) => {
            if (dragging) { jump(e.clientY); return; }
            if (e.pointerType === 'touch') return;
            el.classList.add('hover');
            const f = fracOf(e.clientY);
            const at = monthAt(f * range());
            if (at) showTip(f, at.label);
        });
        const end = () => { dragging = false; el.classList.remove('drag'); if (!el.classList.contains('hover')) el.classList.remove('tip'); };
        el.addEventListener('pointerup', end);
        el.addEventListener('pointercancel', end);
        el.addEventListener('pointerleave', () => { el.classList.remove('hover'); if (!dragging && !el.classList.contains('seen')) el.classList.remove('tip'); });
        const onScroll = () => {
            if (!dragging) {
                el.classList.add('seen');
                clearTimeout(el.hide);
                el.hide = setTimeout(() => { el.classList.remove('seen'); if (!el.classList.contains('hover') && !dragging) el.classList.remove('tip'); }, 1200);
            }
            follow();
        };
        content.addEventListener('scroll', onScroll, { passive: true });
        window.addEventListener('resize', layout);
        const watch = typeof ResizeObserver === 'function' ? new ResizeObserver(layout) : null;
        if (watch) watch.observe($('items'));
        scrub = { el, cleanup: () => { content.removeEventListener('scroll', onScroll); window.removeEventListener('resize', layout); if (watch) watch.disconnect(); clearTimeout(el.hide); } };
        layout();
    }

    // Thumbnails are loaded only near the screen and a few at a time: what is looked at comes first,
    // and the NAS keeps room for everything else.
    const THUMBS_AT_ONCE = 4;
    const thumbWaiting = new Set();
    let thumbBusy = 0;
    const thumbWatch = 'IntersectionObserver' in window ? new IntersectionObserver((found) => {
        found.forEach((x) => { if (x.isIntersecting) thumbWaiting.add(x.target); else thumbWaiting.delete(x.target); });
        pumpThumbs();
    }, { rootMargin: '500px 0px' }) : null;
    function loadThumb(img) {
        thumbBusy += 1;
        let done = false;
        const finish = () => { if (done) return; done = true; thumbBusy -= 1; pumpThumbs(); };
        img.addEventListener('load', finish, { once: true });
        img.addEventListener('error', finish, { once: true });
        img.src = img.dataset.thumb;
        setTimeout(finish, 30000);      // a picture that never answers must not hold up the others
    }
    function pumpThumbs() {
        for (const img of thumbWaiting) {
            if (thumbBusy >= THUMBS_AT_ONCE) return;
            thumbWaiting.delete(img);
            if (!img.isConnected || img.src) continue;
            thumbWatch.unobserve(img);
            loadThumb(img);
        }
    }
    function watchThumbs(root) {
        thumbWaiting.clear();
        if (thumbWatch) thumbWatch.disconnect();
        root.querySelectorAll('img[data-thumb]').forEach((img) => {
            if (thumbWatch) thumbWatch.observe(img); else img.src = img.dataset.thumb;
        });
    }

    function render() {
        removeScrubber();
        renderChips();
        if (inTrash) { paintTrash(); return; }
        const q = found ? '' : $('search').value.trim().toLowerCase();
        shown = found ? found.slice() : entries.filter((e) => !q || e.name.toLowerCase().includes(q));
        if (found && isSearch()) shown = shown.filter(passesFilter);
        if (!found) shown.sort(compare);
        const items = $('items');
        items.className = `items ${view}`;
        paintNewButton();
        $('view-grid').setAttribute('aria-pressed', view === 'grid');
        $('view-list').setAttribute('aria-pressed', view === 'list');
        if (found && !shown.length && foundInfo.photos && foundInfo.view.type === 'fav') {
            items.innerHTML = `<div class="empty">${icon('heart')}<strong>No favourites yet</strong>Tap the heart when you look at a picture, or select pictures and choose Favourite.</div>`;
        } else if (found && !shown.length && foundInfo.photos && foundInfo.view.type === 'album') {
            items.innerHTML = `<div class="empty">${icon('image')}<strong>This album is empty</strong>Select pictures in All and choose Add to album.</div>`;
        } else if (found && !shown.length && foundInfo.list) {
            items.innerHTML = foundInfo.list === 'recent'
                ? `<div class="empty">${icon('clock')}<strong>Nothing opened yet</strong>Files you open show up here.</div>`
                : `<div class="empty">${icon('star')}<strong>Nothing starred yet</strong>${coarse.matches ? 'Tap ⋯ on' : 'Right-click'} a file or folder and choose Star.</div>`;
        } else if (found && !shown.length && foundInfo.photos) {
            const own = (foundInfo.sources || []).find((src) => src.own);
            items.innerHTML = `<div class="empty">${icon('image')}<strong>No photos or videos yet</strong>${own
                ? `${own.writable === false ? 'Put' : `Upload with +, or put`} pictures into "${esc([own.share, own.path].filter(Boolean).join(' › '))}" and they show up here, newest first.`
                : 'You have no folder for photos yet. Ask whoever runs this NAS for a personal folder or a photo library.'}</div>`;
        } else if (found && !shown.length) {
            items.innerHTML = `<div class="empty">${icon('search')}<strong>Nothing found</strong>${found.length ? 'Nothing found matches these filters. Try another kind or time.' : `No name here or in a folder below contains "${esc(foundInfo.q)}".`}</div>`;
        } else if (found && foundInfo.photos) {
            // The Photos view: a timeline by month, only pictures, no names.
            let month = '';
            items.className = 'items grid photos';
            items.innerHTML = shown.map((e, i) => {
                const d = new Date(shotAt(e));
                const label = Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString([], { month: 'long', year: 'numeric' });
                const head = label !== month ? `<div class="month">${esc(label)}</div>` : '';
                month = label;
                const k = kindOf(e);
                const thumb = THUMB.test(e.name)
                    ? `<img decoding="async" alt="${esc(e.name)}" data-thumb="${thumbSrc(e)}" data-fallback="${k}">`
                    : `<span class="pvideo">${icon(k)}</span>`;
                const heart = favs.has(refOf(e)) ? `<span class="heart">${icon('heart-fill')}</span>` : '';
                return `${head}<div class="ptile${k === 'video' ? ' vid' : ''}" data-i="${i}" title="${esc(rel(e))}">${thumb}${heart}</div>`;
            }).join('');
            buildScrubber();
        } else if (!shown.length) {
            items.innerHTML = q
                ? `<div class="empty">${icon('search')}<strong>Nothing found</strong>No name in this folder contains "${esc(q)}".</div>`
                : `<div class="empty">${icon('folder')}<strong>This folder is empty</strong>${access() === 'write' ? (coarse.matches ? 'Tap + to add files.' : 'Drop files or folders here, or use New.') : ''}</div>`;
        } else if (view === 'grid') {
            items.innerHTML = shown.map((e, i) => {
                const k = kindOf(e);
                const thumb = THUMB.test(e.name)
                    ? `<div class="thumb${k === 'video' ? ' vid' : ''}"><img decoding="async" alt="" data-thumb="${thumbSrc(e)}" data-fallback="${k}"></div>`
                    : `<div class="thumb icon kind-${k}">${icon(k === 'folder' ? 'folder-fill' : k)}</div>`;
                return `<div class="tile" data-i="${i}" title="${esc(found ? (e.snippet ? `${rel(e)}\n${e.snippet}` : rel(e)) : e.name)}" draggable="${access() === 'write'}">${thumb}<div class="name">${esc(e.name)}</div>${found ? `<div class="where">${esc(searchAll ? where(e) : where(e).split(' › ').pop())}</div>` : ''}
                    <button type="button" class="more" data-more="${i}" aria-label="More for ${esc(e.name)}">${icon('more')}</button></div>`;
            }).join('');
        } else {
            const heads = found ? '<span>Name</span><span style="text-align:right">Size</span><span>Modified</span>'
                : `${headCell('name', 'Name')}${headCell('size', 'Size', ' style="justify-content:flex-end"')}${headCell('modified', 'Modified')}`;
            items.innerHTML = `<div class="head"><span></span>${heads}<span></span></div>` + shown.map((e, i) => {
                const k = kindOf(e);
                const lead = THUMB.test(e.name)
                    ? `<img class="rthumb" alt="" data-thumb="${thumbSrc(e)}" data-fallback="${k}">`
                    : `<span class="ricon kind-${k}">${icon(k === 'folder' ? 'folder-fill' : k)}</span>`;
                const size = e.type === 'folder' ? '' : bytes(e.size_bytes);
                return `<div class="row" data-i="${i}" draggable="${access() === 'write'}">${lead}<div class="rtext"><div class="rname">${esc(e.name)}</div>${found ? `<div class="rsub rwhere" style="display:block">${esc(where(e))}</div>${e.snippet ? `<div class="rsub rsnippet">${esc(e.snippet)}</div>` : ''}` : `<div class="rsub">${esc([size, when(e.modified_at)].filter(Boolean).join(' · '))}</div>`}</div>
                    <span class="rsize">${esc(size)}</span><span class="rdate">${esc(when(e.modified_at))}</span>
                    <button type="button" class="more" data-more="${i}" aria-label="More for ${esc(e.name)}">${icon('more')}</button></div>`;
            }).join('');
        }
        items.querySelectorAll('img[data-fallback]').forEach((img) => img.addEventListener('error', () => {
            const k = img.dataset.fallback;
            if (img.parentElement?.classList.contains('ptile')) {
                const box = document.createElement('span');
                box.className = 'pvideo';
                box.innerHTML = icon(k);
                img.replaceWith(box);
                return;
            }
            const box = document.createElement(img.classList.contains('rthumb') ? 'span' : 'div');
            box.className = img.classList.contains('rthumb') ? `ricon kind-${k}` : `thumb icon kind-${k}`;
            box.innerHTML = icon(k);
            (img.classList.contains('rthumb') ? img : img.parentElement).replaceWith(box);
        }, { once: true }));
        watchThumbs(items);
        if (found) {
            const head = document.createElement('div');
            head.className = 'results-head';
            const here = path ? path.split('/').pop() : share;
            const v = foundInfo.photos ? foundInfo.view : null;
            const albumNow = currentAlbum();
            const phoneNow = v?.type === 'phone' ? foundInfo.albums[v.i] : null;
            const sharedNow = v?.type === 'shared' ? (foundInfo.shared || []).find((a) => a.id === v.id) : null;
            const what = !v ? '' : v.type === 'day' ? `${found.length} from this day in earlier years`
                : v.type === 'fav' ? `${found.length} favourite${found.length === 1 ? '' : 's'}`
                : albumNow ? `${found.length} picture${found.length === 1 ? '' : 's'} in "${esc(albumNow.name)}"`
                    : phoneNow ? `${found.length} from ${esc(phoneNow.phone)} · ${esc(phoneNow.name)}`
                    : sharedNow ? `${found.length} picture${found.length === 1 ? '' : 's'} in "${esc(sharedNow.name)}", shared by ${esc(sharedNow.owner)}`
                        : `${found.length}${foundInfo.complete ? '' : '+'} photos and videos, newest first`;
            head.innerHTML = foundInfo.list
                ? `${icon(foundInfo.list === 'recent' ? 'clock' : 'star').replace('<svg', '<svg width="16" height="16"')}<span>${foundInfo.list === 'recent' ? 'Recently opened' : 'Starred'} · ${found.length} ${found.length === 1 ? 'item' : 'items'}</span>`
                : foundInfo.photos
                ? `${icon(v.type === 'fav' ? 'heart' : 'image').replace('<svg', '<svg width="16" height="16"')}<span>${what}</span><span class="space inline" data-hub-space hidden></span>
                <span class="head-actions">${albumNow && foundInfo.lib.writable ? `<button type="button" class="link" id="album-household">${albumNow.household ? 'Stop sharing' : 'Share with everyone here'}</button><button type="button" class="link" id="album-rename">Rename</button><button type="button" class="link" id="album-delete">Delete album</button>` : ''}
                <button type="button" class="btn${foundInfo.selecting ? ' primary' : ''}" id="photos-select" aria-pressed="${!!foundInfo.selecting}">${foundInfo.selecting ? 'Cancel' : 'Select'}</button></span>`
                : `${icon('search').replace('<svg', '<svg width="16" height="16"')}<span>${found.length}${foundInfo.complete ? '' : '+'} found for "${esc(foundInfo.q)}"${foundInfo.complete ? '' : ' · type more to narrow it down'}</span>
                <span class="scope" role="group" aria-label="Where to search"><button type="button" data-scope="here" aria-pressed="${!searchAll}">In ${esc(here)}</button><button type="button" data-scope="all" aria-pressed="${searchAll}">All shared folders</button></span>
                <span class="scope" role="group" aria-label="What to search"><button type="button" data-inside="0" aria-pressed="${!searchInside}">Names</button><button type="button" data-inside="1" aria-pressed="${searchInside}" title="Text, Word, Excel, PowerPoint, OpenDocument and PDF files">Inside documents</button></span>
                <button type="button" class="btn" id="filter-btn" aria-expanded="${!!foundInfo.filtersOpen}">Filter${activeFilters() ? ` (${activeFilters()})` : ''}</button>
                <button type="button" class="link" id="results-close">Back to the folder</button>`;
            items.prepend(head);
            if (foundInfo.photos) {
                const strip = document.createElement('div');
                strip.className = 'chips albums';
                strip.setAttribute('role', 'group');
                strip.setAttribute('aria-label', 'Albums');
                const here = new Set(foundInfo.all.map(refOf));
                const on = (type, id) => foundInfo.view.type === type && (id === undefined || foundInfo.view[id[0]] === id[1]);
                const chip = (key, pressed, label, small, extra = '') => `<button type="button" data-v="${esc(key)}" aria-pressed="${pressed}"${extra}>${label}<small>${esc(small)}</small></button>`;
                strip.innerHTML = chip('all', on('all'), 'All', `${foundInfo.all.length}${foundInfo.complete ? '' : '+'} items`)
                    + (onThisDay(foundInfo.all).length ? chip('day', on('day'), `${icon('clock').replace('<svg', '<svg width="13" height="13"')} On this day`, `${onThisDay(foundInfo.all).length} from before`) : '')
                    + chip('fav', on('fav'), `${icon('heart').replace('<svg', '<svg width="13" height="13"')} Favourites`, `${[...favs].filter((r) => here.has(r)).length} pictures`)
                    + foundInfo.lib.albums.map((a) => chip(`album:${a.id}`, on('album', ['id', a.id]), esc(a.name), `${a.items.filter((r) => here.has(r)).length} pictures`)).join('')
                    + (foundInfo.shared || []).map((a) => chip(`shared:${a.id}`, on('shared', ['id', a.id]), `${icon('users').replace('<svg', '<svg width="13" height="13"')} ${esc(a.name)}`, `from ${a.owner}`, ` title="${esc(`Shared by ${a.owner}`)}"`)).join('')
                    + foundInfo.albums.map((a, i) => chip(`phone:${i}`, on('phone', ['i', i]), esc(a.name), a.phone, ` title="${esc(`${a.phone} › ${a.name}`)}"`)).join('')
                    + (foundInfo.lib.writable ? `<button type="button" class="chip-new" data-v="new">${icon('plus').replace('<svg', '<svg width="14" height="14"')}New album</button>` : '');
                head.after(strip);
                strip.querySelectorAll('[data-v]').forEach((b) => b.addEventListener('click', () => {
                    const [type, arg] = b.dataset.v.split(':');
                    if (type === 'new') newAlbum([]);
                    else if (type === 'album' || type === 'shared') setPhotoView({ type, id: arg });
                    else if (type === 'phone') setPhotoView({ type, i: Number(arg) });
                    else setPhotoView({ type });
                }));
            }
            if (foundInfo.photos && window.AlvaApp) head.after(appBackupBanner());
            if (isSearch() && foundInfo.filtersOpen) {
                const present = new Set(found.map(kindOf));
                const strip = document.createElement('div');
                strip.className = 'chips filters';
                strip.setAttribute('role', 'group');
                strip.setAttribute('aria-label', 'Narrow the results');
                strip.innerHTML = KIND_FILTERS.filter(([k]) => !k || present.has(k) || searchFilter.kind === k)
                    .map(([k, l]) => `<button type="button" data-fk="${k}" aria-pressed="${searchFilter.kind === k}">${l}</button>`).join('')
                    + '<span class="chip-gap"></span>'
                    + AGE_FILTERS.map(([k, l]) => `<button type="button" data-fa="${k}" aria-pressed="${searchFilter.age === k}">${l}</button>`).join('')
                    + '<span class="chip-gap"></span>'
                    + SIZE_FILTERS.map(([k, l]) => `<button type="button" data-fs="${k}" aria-pressed="${searchFilter.size === k}">${l}</button>`).join('');
                head.after(strip);
                strip.addEventListener('click', (ev) => {
                    const b = ev.target.closest('button');
                    if (!b) return;
                    if (b.dataset.fk !== undefined) searchFilter.kind = b.dataset.fk;
                    if (b.dataset.fa !== undefined) searchFilter.age = b.dataset.fa;
                    if (b.dataset.fs !== undefined) searchFilter.size = b.dataset.fs;
                    selected = new Set();
                    render();
                });
            }
            head.querySelector('#filter-btn')?.addEventListener('click', () => { foundInfo.filtersOpen = !foundInfo.filtersOpen; render(); $('filter-btn')?.focus(); });
            head.querySelector('#results-close')?.addEventListener('click', clearSearch);
            head.querySelector('#photos-select')?.addEventListener('click', () => { foundInfo.selecting = !foundInfo.selecting; if (!foundInfo.selecting) selected = new Set(); render(); });
            head.querySelector('#album-rename')?.addEventListener('click', renameAlbum);
            head.querySelector('#album-household')?.addEventListener('click', shareAlbum);
            head.querySelector('#album-delete')?.addEventListener('click', deleteAlbum);
            head.querySelectorAll('[data-scope]').forEach((b) => b.addEventListener('click', () => {
                searchAll = b.dataset.scope === 'all';
                deepSearch();
            }));
            head.querySelectorAll('[data-inside]').forEach((b) => b.addEventListener('click', () => {
                searchInside = b.dataset.inside === '1';
                deepSearch();
            }));
        }
        paintSelection();
    }

    // The main button: "New" in a folder, "Upload" in Photos (into the person's own photos).
    function paintNewButton() {
        const photos = !!(found && foundInfo.photos);
        const own = photos && (foundInfo.sources || []).some((src) => src.own && src.writable !== false);
        $('new-btn').hidden = photos ? !own : access() !== 'write';
        $('new-btn').querySelector('span:last-child').textContent = photos ? 'Upload' : 'New';
        $('new-btn').setAttribute('aria-label', photos ? 'Upload pictures and videos' : 'New');
    }

    const shotAt = (e) => String(e.taken_at || e.modified_at || '').slice(0, 19);
    const rel = (e) => (e.folder !== undefined ? (e.folder ? `${e.folder}/${e.name}` : e.name) : (path ? `${path}/${e.name}` : e.name));
    const sh = (e) => e.share || share;
    // What is selected: the name in a folder; in results (search, Photos) the whole path, as names repeat there.
    const keyOf = (e) => (found ? refOf(e) : e.name);
    const where = (e) => [sh(e), ...(e.folder ? e.folder.split('/') : [])].join(' › ');
    // A picture of an album someone shared with the household comes through that album (hub_albums).
    const thumbSrc = (e, large) => (e.shared
        ? `/api/photos/shared/${encodeURIComponent(e.shared)}/thumb?${new URLSearchParams({ ref: refOf(e), ...(large ? { large: '1' } : {}) })}`
        : `/api/thumb?share=${encodeURIComponent(sh(e))}&path=${encodeURIComponent(rel(e))}&v=${encodeURIComponent(e.modified_at || '')}`);

    function paintSelection() {
        $('items').querySelectorAll('[data-i]').forEach((el) => el.classList.toggle('selected', !!shown[Number(el.dataset.i)] && selected.has(keyOf(shown[Number(el.dataset.i)]))));
        const n = selected.size;
        $('selbar').hidden = n === 0;
        // With something chosen the X of the bar ends it; a second button would only repeat it.
        const choose = $('photos-select');
        if (choose) choose.hidden = n > 0;
        // Exactly over the top bar, whatever its height on this screen.
        if (n) $('selbar').style.height = `${document.querySelector('#main > .bar').offsetHeight}px`;
        const files = shown.filter((e) => e.type === 'file');
        const folders = shown.length - files.length;
        if (n) {
            const sel = shown.filter((e) => selected.has(keyOf(e)));
            const size = sel.filter((e) => e.type === 'file').reduce((s, e) => s + (e.size_bytes || 0), 0);
            $('sel-count').innerHTML = `${n} selected${size ? `<span class="hide-phone"> · ${esc(bytes(size))}</span>` : ''}`;
            const others = !!(found && foundInfo.photos && foundInfo.view?.type === 'shared');   // someone else's album
            const canWrite = access() === 'write' && !others;
            const photos = !!(found && foundInfo.photos);
            const mine = photos && foundInfo.lib?.writable && !others;
            const canDelete = canWrite || (photos && !others && sel.length > 0 && sel.every((e) => mayChange(sh(e))));
            $('sel-rename').hidden = photos || !canWrite || (n > 1 && !!found);
            $('sel-delete').hidden = !canDelete;
            $('sel-fav').hidden = !mine;
            $('sel-album').hidden = !mine;
            $('sel-unalbum').hidden = !(mine && foundInfo.view.type === 'album');
            if (mine) $('sel-fav').lastElementChild.textContent = sel.every((x) => favs.has(refOf(x))) ? 'Remove heart' : 'Favourite';
            $('sel-download').hidden = false;
        }
        if (found) { $('status').textContent = foundInfo.photos ? 'Photos · click one to look through them' : 'Search results · open one, or "Show in folder" to change it'; return; }
        $('status').textContent = [folders ? `${folders} folder${folders === 1 ? '' : 's'}` : '',
            files.length ? `${files.length} file${files.length === 1 ? '' : 's'} (${bytes(files.reduce((s, e) => s + (e.size_bytes || 0), 0))})` : '',
            access() === 'read' ? 'You can look at this folder, not change it' : ''].filter(Boolean).join(' · ');
    }

    // ── Selecting and opening ──────────────────────────────────────────────
    function select(i, e) {
        const name = keyOf(shown[i]);
        if (e && (e.ctrlKey || e.metaKey)) {
            if (selected.has(name)) selected.delete(name); else selected.add(name);
            anchor = i;
        } else if (e && e.shiftKey && anchor >= 0) {
            const [a, b] = [Math.min(anchor, i), Math.max(anchor, i)];
            selected = new Set(shown.slice(a, b + 1).map(keyOf));
        } else {
            selected = new Set([name]);
            anchor = i;
        }
        paintSelection();
    }

    const coarse = window.matchMedia('(pointer: coarse)');
    $('items').addEventListener('click', (e) => {
        const more = e.target.closest('[data-more]');
        if (more) {
            e.stopPropagation();
            const i = Number(more.dataset.more);
            if (!selected.has(keyOf(shown[i]))) select(i);
            const r = more.getBoundingClientRect();
            showContext(r.left, r.bottom + 4);
            return;
        }
        const item = e.target.closest('[data-i]');
        if (item && item.classList.contains('ptile') && Date.now() - holdDone < 400) return;
        if (!item) return;                   // empty space: see the click on #content below
        const i = Number(item.dataset.i);
        // Touch: a tap opens, like on a phone. Mouse: click selects, double-click opens.
        // In Photos a click opens the picture, like in any photo app.
        const photos = !!(found && foundInfo.photos);
        if (photos && (foundInfo.selecting || selected.size)) select(i, { ctrlKey: true });          // choosing pictures: a tap toggles
        else if ((photos && !(e.ctrlKey || e.metaKey || e.shiftKey)) || (coarse.matches && !selected.size)) open(shown[i]);
        else select(i, e);
    });
    // By touch: holding a picture starts choosing; dragging on from it chooses all the way to
    // the picture under the finger, scrolling along at the top and bottom edge.
    let held = null;            // { from, x, y, on, timer, base, scroller }
    let holdDone = 0;           // when the last hold ended: its click and menu are not wanted
    const endHold = () => {
        if (!held) return;
        clearTimeout(held.timer);
        clearInterval(held.scroller);
        if (held.on) holdDone = Date.now();
        held = null;
    };
    const tileAt = (x, y) => document.elementFromPoint(x, y)?.closest?.('#items .ptile[data-i]');
    function sweepTo(i) {
        const [a, b] = [Math.min(held.from, i), Math.max(held.from, i)];
        selected = new Set(held.base);
        shown.slice(a, b + 1).forEach((e) => selected.add(keyOf(e)));
        paintSelection();
    }
    $('items').addEventListener('touchstart', (e) => {
        endHold();
        const tile = e.touches.length === 1 && found && foundInfo.photos ? e.target.closest('.ptile[data-i]') : null;
        if (!tile) return;
        const p = e.touches[0];
        const mine = { from: Number(tile.dataset.i), x: p.clientX, y: p.clientY, on: false, base: new Set(selected), speed: 0 };
        held = mine;
        mine.timer = setTimeout(() => {
            if (held !== mine) return;
            mine.on = true;
            foundInfo.selecting = true;
            const button = $('photos-select');
            if (button) { button.textContent = 'Cancel'; button.classList.add('primary'); button.setAttribute('aria-pressed', 'true'); }
            try { navigator.vibrate?.(15); } catch (_e) { /* none */ }
            sweepTo(mine.from);
        }, 350);
    }, { passive: true });
    $('items').addEventListener('touchmove', (e) => {
        if (!held) return;
        const p = e.touches[0];
        if (!held.on) {
            if (Math.hypot(p.clientX - held.x, p.clientY - held.y) > 8) endHold();      // scrolling
            return;
        }
        if (e.cancelable) e.preventDefault();
        held.x = p.clientX;
        held.y = p.clientY;
        const tile = tileAt(held.x, held.y);
        if (tile) sweepTo(Number(tile.dataset.i));
        const box = $('content').getBoundingClientRect();
        const speed = held.y > box.bottom - 70 ? 12 : held.y < box.top + 70 ? -12 : 0;
        if (speed !== held.speed) {
            held.speed = speed;
            clearInterval(held.scroller);
            const mine = held;
            if (speed) {
                held.scroller = setInterval(() => {
                    $('content').scrollTop += speed;
                    const under = tileAt(mine.x, mine.y);
                    if (under && held === mine) sweepTo(Number(under.dataset.i));
                }, 16);
            }
        }
    }, { passive: false });
    $('items').addEventListener('touchend', endHold);
    $('items').addEventListener('touchcancel', endHold);
    $('items').addEventListener('dblclick', (e) => {
        const item = e.target.closest('[data-i]');
        if (item) open(shown[Number(item.dataset.i)]);
    });
    // The whole field answers, also the empty space below and beside the files.
    $('content').addEventListener('contextmenu', (e) => {
        e.preventDefault();
        if ((held || Date.now() - holdDone < 400) && e.target.closest('.ptile')) return;     // holding chooses
        const item = e.target.closest('[data-i]');
        if (item) {
            const i = Number(item.dataset.i);
            if (!selected.has(keyOf(shown[i]))) select(i);
        } else {
            selected = new Set();
            paintSelection();
        }
        showContext(e.clientX, e.clientY);
    });

    // A click beside the files (also below them) selects nothing, like on a desktop.
    let swept = false;                       // a rectangle was just drawn: its click is not "beside"
    $('content').addEventListener('click', (e) => {
        if (swept) { swept = false; return; }
        if (e.target.closest('[data-i], button, a, input, select, textarea, .menu')) return;
        if (!selected.size || e.ctrlKey || e.metaKey || e.shiftKey) return;
        selected = new Set();
        paintSelection();
    });

    // Drawing a rectangle with the mouse from empty space selects what it touches
    // (with Ctrl or Shift it adds to what was selected), as in Windows Explorer or Finder.
    $('content').addEventListener('pointerdown', (e) => {
        if (e.pointerType !== 'mouse' || e.button !== 0) return;
        if (e.target.closest('[data-i], button, a, input, select, textarea, .menu, .albums, .results-head')) return;
        const content = $('content');
        const box = content.getBoundingClientRect();
        if (e.clientX > box.left + content.clientWidth) return;     // on the scrollbar
        const keep = e.ctrlKey || e.metaKey || e.shiftKey ? new Set(selected) : new Set();
        const start = { x: e.clientX - box.left + content.scrollLeft, y: e.clientY - box.top + content.scrollTop };
        let last = { x: e.clientX, y: e.clientY };
        let band = null;
        let scroller = 0;
        const update = () => {
            const b = content.getBoundingClientRect();
            const x = last.x - b.left + content.scrollLeft;
            const y = last.y - b.top + content.scrollTop;
            if (!band) {
                if (Math.abs(x - start.x) < 4 && Math.abs(y - start.y) < 4) return;
                band = document.createElement('div');
                band.className = 'band';
                content.appendChild(band);
                document.body.classList.add('sweeping');
            }
            const r = { left: Math.min(x, start.x), top: Math.min(y, start.y), right: Math.max(x, start.x), bottom: Math.max(y, start.y) };
            Object.assign(band.style, { left: `${r.left}px`, top: `${r.top}px`, width: `${r.right - r.left}px`, height: `${r.bottom - r.top}px` });
            const next = new Set(keep);
            content.querySelectorAll('[data-i]').forEach((el) => {
                const t = el.getBoundingClientRect();
                const tl = t.left - b.left + content.scrollLeft;
                const tt = t.top - b.top + content.scrollTop;
                if (tl < r.right && tl + t.width > r.left && tt < r.bottom && tt + t.height > r.top) {
                    const entry = shown[Number(el.dataset.i)];
                    if (entry) next.add(keyOf(entry));
                }
            });
            selected = next;
            paintSelection();
        };
        // Near the top or bottom edge the folder scrolls on, so a rectangle can reach further.
        const edge = () => {
            const b = content.getBoundingClientRect();
            const step = last.y < b.top + 30 ? -14 : last.y > b.bottom - 30 ? 14 : 0;
            if (step && band) { content.scrollTop += step; update(); }
            scroller = requestAnimationFrame(edge);
        };
        const move = (ev) => { last = { x: ev.clientX, y: ev.clientY }; update(); };
        const up = () => {
            window.removeEventListener('pointermove', move);
            window.removeEventListener('pointerup', up);
            window.removeEventListener('pointercancel', up);
            cancelAnimationFrame(scroller);
            if (band) {
                band.remove();
                document.body.classList.remove('sweeping');
                swept = true;
                setTimeout(() => { swept = false; }, 0);   // only the click that ends this drag
                anchor = -1;
            }
        };
        window.addEventListener('pointermove', move);
        window.addEventListener('pointerup', up);
        window.addEventListener('pointercancel', up);
        scroller = requestAnimationFrame(edge);
        e.preventDefault();                  // no text selection while drawing
    });

    const mayChange = (name) => (me?.shares || []).find((s) => s.name === name)?.access === 'write';
    function selectedEntries() { return shown.filter((e) => selected.has(keyOf(e))); }


    // ── Recent, starred and pinned: kept on the NAS (every device shows the same),
    // with a copy in this browser for when the NAS cannot be asked ─────────────
    const listKey = (name) => `alvaos_files_${name}_${me?.user || ''}`;
    function localList(name) {
        try { const v = JSON.parse(localStorage.getItem(listKey(name)) || '[]'); return Array.isArray(v) ? v : []; } catch (_e) { return []; }
    }
    function readList(name) {
        const kept = me?.lists?.[name];
        return Array.isArray(kept) ? kept : localList(name);
    }
    const listSaves = {};
    function writeList(name, items) {
        try { localStorage.setItem(listKey(name), JSON.stringify(items)); } catch (_e) { /* off */ }
        if (!me?.lists) return;
        me.lists[name] = items;
        clearTimeout(listSaves[name]);
        listSaves[name] = setTimeout(() => {
            api(`lists/${name}`, { method: 'PUT', json: { items } }).catch((err) => toast(err.message, 'error'));
        }, 400);
    }
    // Lists from before they were kept on the NAS go up once, from the first browser that has them.
    async function adoptLocalLists() {
        if (!me?.lists) return;
        const done = listKey('adopted');
        try { if (localStorage.getItem(done)) return; } catch (_e) { return; }
        try {
            for (const name of ['recent', 'starred', 'pins']) {
                const local = localList(name);
                if ((me.lists[name] || []).length || !local.length) continue;
                me.lists[name] = (await api(`lists/${name}`, { method: 'PUT', json: { items: local } })).items;
            }
            localStorage.setItem(done, '1');      // only once they are on the NAS; else next time again
            renderSide();
        } catch (_e) { /* the NAS could not take them now: tried again on the next start */ }
    }
    const itemId = (e) => `${sh(e)}/${rel(e)}`;
    const slim = (e) => ({ name: e.name, type: e.type, share: sh(e), folder: rel(e).includes('/') ? rel(e).split('/').slice(0, -1).join('/') : '',
        size_bytes: e.size_bytes, modified_at: e.modified_at });
    function rememberRecent(e) {
        if (!me || e.type !== 'file') return;
        const id = itemId(e);
        writeList('recent', [slim(e), ...readList('recent').filter((x) => itemId(x) !== id)].slice(0, 40));
    }
    const isStarred = (e) => readList('starred').some((x) => itemId(x) === itemId(e));
    function toggleStar(list) {
        const all = readList('starred');
        const every = list.every(isStarred);
        const ids = new Set(list.map(itemId));
        const rest = all.filter((x) => !ids.has(itemId(x)));
        writeList('starred', every ? rest : [...list.map(slim), ...rest].slice(0, 200));
        toast(every ? 'Removed from Starred.' : list.length === 1 ? `"${list[0].name}" is in Starred now.` : `${list.length} items are in Starred now.`);
        if (found && foundInfo.list === 'starred') showList('starred');
    }
    // Pinned folders: shortcuts in the side bar, kept like Starred.
    const pinId = (x) => `${x.share}/${x.path || ''}`;
    const readPins = () => readList('pins').filter((x) => (me?.shares || []).some((s) => s.name === x.share));
    const isPinned = (shareName, folder) => readPins().some((x) => pinId(x) === `${shareName}/${folder || ''}`);
    function togglePin(shareName, folder, name) {
        const all = readList('pins');
        const id = `${shareName}/${folder || ''}`;
        const was = all.some((x) => pinId(x) === id);
        writeList('pins', was ? all.filter((x) => pinId(x) !== id) : [...all, { share: shareName, path: folder || '', name }].slice(0, 30));
        toast(was ? `"${name}" is not pinned any more.` : `"${name}" is pinned to the side bar.`);
        renderSide();
    }
    function showList(kind) {
        leaveView();
        current = 'files';
        leavePhotos();
        $('search').value = '';
        selected = new Set();
        anchor = -1;
        share = '';
        path = '';
        found = readList(kind);
        foundInfo = { q: '', complete: true, list: kind };
        closeSide();
        renderSide();
        render();
    }

    async function open(entry) {
        if (!entry) return;
        rememberRecent(entry);
        if (entry.type === 'folder') { go(sh(entry), rel(entry)); return; }
        if (inOffice(entry, true)) { openEditor(entry); return; }
        if (/\.pdf$/i.test(entry.name)) {
            const w = window.open('', '_blank');
            try { const url = await link(entry, true); if (w) w.location.href = url; else location.href = url; } catch (err) { if (w) w.close(); toast(err.message, 'error'); }
            return;
        }
        const kind = Object.keys(VIEW).find((k) => VIEW[k].test(entry.name));
        if (kind && !(kind === 'text' && entry.size_bytes > 2 * 1024 * 1024)) { showViewer(entry, kind); return; }
        download([entry]);
    }

    async function link(entry, inline) {
        if (entry.shared) return (await api(`photos/shared/${encodeURIComponent(entry.shared)}/link`, { method: 'POST', json: { ref: refOf(entry), inline: !!inline } })).url;
        return (await api('link', { method: 'POST', json: { share: sh(entry), path: rel(entry), inline: !!inline } })).url;
    }

    function zipDownload(folderPath, inShare = share) {
        const a = document.createElement('a');
        a.href = `/api/zip?${new URLSearchParams({ share: inShare, path: folderPath })}`;
        a.download = '';
        document.body.appendChild(a);
        a.click();
        a.remove();
        toast('The ZIP is made while it downloads; big folders take a while.');
    }

    // Several things of one folder as one ZIP: the ZIP is made while it downloads.
    async function zipChosen(list) {
        try {
            const url = (await api('zip-link', { method: 'POST', json: { share, path, names: list.map((e) => e.name) } })).url;
            const a = document.createElement('a');
            a.href = url;
            a.download = '';
            document.body.appendChild(a);
            a.click();
            a.remove();
            toast('The ZIP is made while it downloads; big folders take a while.');
        } catch (err) {
            toast(err.message, 'error');
        }
    }

    async function unpack(entry) {
        toast(`Unpacking ${entry.name}…`);
        try {
            const got = await api('unzip', { method: 'POST', json: { share, path, name: entry.name } });
            toast(`Unpacked into "${got.folder}": ${got.files} ${got.files === 1 ? 'file' : 'files'}.`);
            await load();
        } catch (err) {
            toast(err.message, 'error');
        }
    }

    async function sizeOf(entry) {
        toast('Measuring…');
        try {
            const got = await api(`size?${new URLSearchParams({ share: sh(entry), path: entry.folder !== undefined ? entry.folder : path, name: entry.name })}`);
            const parts = [`${got.files} ${got.files === 1 ? 'file' : 'files'}`];
            if (got.folders) parts.push(`${got.folders} ${got.folders === 1 ? 'folder' : 'folders'}`);
            toast(`${entry.name}: ${bytes(got.size)} in ${parts.join(' and ')}${got.complete ? '' : ' so far (it is big: this is not all of it yet)'}.`);
        } catch (err) {
            toast(err.message, 'error');
        }
    }

    async function download(list) {
        for (const entry of list.filter((e) => e.type === 'folder')) zipDownload(rel(entry), sh(entry));
        for (const entry of list.filter((e) => e.type === 'file')) {
            try {
                const a = document.createElement('a');
                a.href = await link(entry, false);
                a.download = entry.name;
                document.body.appendChild(a);
                a.click();
                a.remove();
            } catch (err) {
                toast(err.message, 'error');
            }
        }
    }

    // ── Office: documents, spreadsheets and presentations in the editor (hub_office.py) ──────
    // The editor is the Document Server of the NAS, reached on the Hub's proxy port (app port + 20000): the same
    // address at home, away from home and in the AlvaOS apps. It is plain http, so not from a Hub page on https.
    const OFFICE_OPEN = /\.(docx?|odt|rtf|xlsx?|ods|pptx?|odp)$/i;      // what a click opens there (text, csv and pdf have their own viewers)
    const officeOn = () => !!(me && me.office && me.office.on && me.office.ready);
    function inOffice(entry, byClick) {
        if (!officeOn() || entry.type !== 'file') return false;
        const ext = (entry.name.split('.').pop() || '').toLowerCase();
        return byClick ? OFFICE_OPEN.test(entry.name) : ext in (me.office.formats || {});
    }

    function loadEditorScript(port) {
        const src = `http://${location.hostname}:${port}/web-apps/apps/api/documents/api.js`;
        return new Promise((resolve, reject) => {
            if (window.DocsAPI) { resolve(); return; }
            const el = document.createElement('script');
            el.src = src;
            el.onload = () => resolve();
            el.onerror = () => reject(new Error('The editor does not answer. Is Office turned on, and is it still starting?'));
            document.head.appendChild(el);
        });
    }

    let editor = null;
    async function openEditor(entry) {
        if (location.protocol === 'https:') { toast('The editor opens on a Hub page with http:// (the editor itself is not on https).', 'error'); return; }
        try {
            const got = await api('office/config', { method: 'POST', json: { share: sh(entry), path: rel(entry), phone: matchMedia('(max-width: 760px)').matches } });
            await loadEditorScript(got.editor_port);
            const wrap = document.createElement('div');
            wrap.className = 'office';
            wrap.innerHTML = `<div class="office-bar"><strong>${esc(entry.name)}</strong><span class="office-note">${got.edit ? 'Saved by itself' : 'You can only look at this one'}</span><span class="office-spacer"></span>
                <button type="button" class="btn primary" data-close>${icon('x')}Close</button></div><div class="office-host"><div id="office-host"></div></div>`;
            document.body.appendChild(wrap);
            const close = () => { try { editor && editor.destroyEditor(); } catch (_e) { /* gone already */ } editor = null; wrap.remove(); load(); };
            wrap.querySelector('[data-close]').onclick = close;
            editor = new window.DocsAPI.DocEditor('office-host', { ...got.config, events: {
                onRequestClose: close,
                onError: (e) => toast(`The editor says: ${e && e.data && e.data.errorDescription ? e.data.errorDescription : 'something went wrong'}.`, 'error'),
            } });
        } catch (err) {
            toast(err.message, 'error');
        }
    }

    async function newOfficeDocument(kind) {
        try {
            const got = await api('office/new', { method: 'POST', json: { share, path, kind } });
            await load();
            const entry = shown.find((e) => e.name === got.name);
            toast(`"${got.name}" is made.`);
            if (entry) openEditor(entry);
        } catch (err) {
            toast(err.message, 'error');
        }
    }

    // ── Context menu ───────────────────────────────────────────────────────
    function showContext(x, y) {
        const menu = $('ctx');
        const sel = selectedEntries();
        const canWrite = access() === 'write';
        const one = sel.length === 1 ? sel[0] : null;
        const rows = [];
        if (one) rows.push(`<button type="button" data-ctx="open">${icon(one.type === 'folder' ? 'folder' : 'open')}Open</button>`);
        if (one && found) rows.push(`<button type="button" data-ctx="reveal">${icon('folder')}Show in folder</button>`);
        if (one && one.type === 'file' && inOffice(one, false)) rows.push(`<button type="button" data-ctx="office">${icon('doc')}Open in Office</button>`);
        if (sel.some((e) => e.type === 'file')) rows.push(`<button type="button" data-ctx="download">${icon('download')}Download</button>`);
        if (one && one.type === 'folder') rows.push(`<button type="button" data-ctx="zip">${icon('archive')}Download as ZIP</button>`);
        if (sel.length > 1 && !found) rows.push(`<button type="button" data-ctx="zip-chosen">${icon('archive')}Download all as one ZIP</button>`);
        if (canWrite && one && one.type === 'file' && /\.zip$/i.test(one.name) && !found) rows.push(`<button type="button" data-ctx="unzip">${icon('archive')}Unpack here</button>`);
        if (one && one.type === 'folder') rows.push(`<button type="button" data-ctx="size">${icon('info')}How big is it?</button>`);
        if (!sel.length && !found) rows.push(`<button type="button" data-ctx="zip-here">${icon('archive')}Download this folder as ZIP</button>`);
        if (canWrite && one) rows.push(`<button type="button" data-ctx="rename">${icon('pen')}Rename</button>`);
        if (canWrite && sel.length > 1 && !found) rows.push(`<button type="button" data-ctx="rename">${icon('pen')}Rename ${sel.length} items…</button>`);
        if (one && one.type === 'folder' && !shareOf(sh(one))?.from) rows.push(`<button type="button" data-ctx="people">${icon('user-plus')}Share with people…</button>`);
        if (one && !shareOf(sh(one))?.from) rows.push(`<button type="button" data-ctx="share">${icon('link')}Share link…</button>`);
        if (one && one.type === 'folder' && !found) rows.push(`<button type="button" data-ctx="pin">${icon('pin')}${isPinned(sh(one), rel(one)) ? 'Unpin from side bar' : 'Pin to side bar'}</button>`);
        else if (!sel.length && !found && path) rows.push(`<button type="button" data-ctx="pin-here">${icon('pin')}${isPinned(share, path) ? 'Unpin this folder' : 'Pin this folder to the side bar'}</button>`);
        if (sel.length) rows.push(`<button type="button" data-ctx="star">${icon('star')}${sel.every(isStarred) ? 'Remove from Starred' : 'Star'}</button>`);
        if (one && one.type === 'file') rows.push(`<button type="button" data-ctx="versions">${icon('clock')}Previous versions…</button>`);
        if (canWrite && sel.length) rows.push(`<button type="button" data-ctx="move">${icon('folder')}Move to…</button>`, `<button type="button" data-ctx="copy">${icon('copy')}Copy to…</button>`);
        if (canWrite && sel.length) rows.push('<hr>', `<button type="button" class="danger" data-ctx="delete">${icon('trash')}Delete</button>`);
        if (!sel.length && canWrite) rows.push(`<button type="button" data-ctx="upload">${icon('upload')}Upload files</button>`, `<button type="button" data-ctx="upload-folder">${icon('folder-up')}Upload a folder</button>`, `<button type="button" data-ctx="folder">${icon('folder-plus')}New folder</button>`);
        if (!rows.length) return;
        // Someone else's shared album: look and download only.
        const keep = sel.some((e) => e.shared) ? rows.filter((r) => /data-ctx="(open|download)"/.test(r)) : rows;
        menu.innerHTML = keep.join('');
        menu.hidden = false;
        const w = menu.offsetWidth;
        const h = menu.offsetHeight;
        menu.style.left = `${Math.max(8, Math.min(x, innerWidth - w - 8))}px`;
        menu.style.top = `${Math.max(8, Math.min(y, innerHeight - h - 8))}px`;
        menu.querySelector('button')?.focus();
    }
    const hideMenus = () => {
        $('ctx').hidden = true;
        $('new-menu').hidden = true;
        $('sort-menu').hidden = true;
        $('more-menu').hidden = true;
        $('more-btn').setAttribute('aria-expanded', 'false');
        $('sort-btn').setAttribute('aria-expanded', 'false');
        if ($('store-menu')) {
            $('store-menu').hidden = true;
            $('rail-store').setAttribute('aria-expanded', 'false');
        }
    };
    document.addEventListener('click', (e) => { if (!e.target.closest('.menu') && !e.target.closest('#new-btn') && !e.target.closest('#sort-btn') && !e.target.closest('#more-btn')) hideMenus(); });
    $('ctx').addEventListener('click', (e) => {
        const b = e.target.closest('[data-ctx]');
        if (!b) return;
        hideMenus();
        action(b.dataset.ctx);
    });

    function action(name) {
        const sel = selectedEntries();
        if (name === 'open') open(sel[0]);
        if (name === 'office' && sel.length === 1) openEditor(sel[0]);
        if (name.startsWith('new-office-')) newOfficeDocument(name.slice(11));
        if (name === 'reveal' && sel.length === 1) reveal(sel[0]);
        if (name === 'download') download(sel);
        if (name === 'zip' && sel.length === 1) zipDownload(rel(sel[0]), sh(sel[0]));
        if (name === 'zip-here') zipDownload(path);
        if (name === 'zip-chosen' && sel.length > 1) zipChosen(sel);
        if (name === 'unzip' && sel.length === 1) unpack(sel[0]);
        if (name === 'size' && sel.length === 1) sizeOf(sel[0]);
        if (name === 'rename' && sel.length === 1) rename(sel[0]);
        if (name === 'rename' && sel.length > 1 && !found) renameMany(sel);
        if (name === 'delete' && sel.length) remove(sel);
        if (name === 'move' && sel.length) moveDialog(sel);
        if (name === 'copy' && sel.length) moveDialog(sel, true);
        if (name === 'share' && sel.length === 1) shareDialog(sel[0]);
        if (name === 'versions' && sel.length === 1) versionsDialog(sel[0]);
        if (name === 'upload') $('file-input').click();
        if (name === 'upload-folder') $('folder-input').click();
        if (name === 'people' && sel.length === 1) peopleDialog(sel[0]);
        if (name === 'folder') newFolder();
        if (name === 'star' && sel.length) toggleStar(sel);
        if (name === 'pin' && sel.length === 1) togglePin(sh(sel[0]), rel(sel[0]), sel[0].name);
        if (name === 'pin-here') togglePin(share, path, path.split('/').pop());
    }

    $('new-btn').addEventListener('click', () => {
        if (found && foundInfo.photos) { $('photo-input').click(); return; }
        const menu = $('new-menu');
        menu.querySelectorAll('[data-office-new]').forEach((b) => b.remove());
        menu.querySelector('hr.office-sep')?.remove();
        if (officeOn() && access() === 'write') {
            const kinds = (me.office.new || { docx: 'Document', xlsx: 'Spreadsheet', pptx: 'Presentation' });
            menu.insertAdjacentHTML('beforeend', `<hr class="office-sep">${Object.entries(kinds).map(([k, n]) =>
                `<button type="button" role="menuitem" data-new="new-office-${esc(k)}" data-office-new>${icon('doc')}${esc(n)}</button>`).join('')}`);
        }
        menu.hidden = !menu.hidden;
    });
    $('new-menu').addEventListener('click', (e) => {
        const b = e.target.closest('[data-new]');
        if (!b) return;
        hideMenus();
        action(b.dataset.new);
    });
    $('sel-clear').addEventListener('click', () => {
        selected = new Set();
        if (found && foundInfo.selecting) { foundInfo.selecting = false; render(); return; }
        paintSelection();
    });
    $('sel-download').addEventListener('click', () => action('download'));
    $('sel-rename').addEventListener('click', () => action('rename'));
    $('sel-delete').addEventListener('click', () => action('delete'));
    // "⋯" (in the app only): the view, and what the side bar has elsewhere.
    $('more-btn').addEventListener('click', () => {
        const menu = $('more-menu');
        const opening = menu.hidden;
        hideMenus();
        if (!opening) return;
        menu.innerHTML = `<button type="button" role="menuitem" data-more="view">${icon(view === 'grid' ? 'list' : 'grid')}${view === 'grid' ? 'Show as a list' : 'Show as a grid'}</button><hr>
            <button type="button" role="menuitem" data-more="links">${icon('link')}Shared links</button>
            <button type="button" role="menuitem" data-more="trash">${icon('trash')}Trash</button>
            <button type="button" role="menuitem" data-more="devices">${icon('phone')}Devices</button>
            <button type="button" role="menuitem" data-more="customize">${icon('sliders')}Customize the bar</button>`;
        menu.hidden = false;
        $('more-btn').setAttribute('aria-expanded', 'true');
    });
    $('more-menu').addEventListener('click', (e) => {
        const b = e.target.closest('[data-more]');
        if (!b) return;
        hideMenus();
        if (b.dataset.more === 'view') setView(view === 'grid' ? 'list' : 'grid');
        else openTool(b.dataset.more);
    });
    $('sort-btn').addEventListener('click', () => {
        const menu = $('sort-menu');
        const opening = menu.hidden;
        hideMenus();
        if (!opening) return;
        menu.querySelectorAll('[data-sort]').forEach((b) => {
            const on = b.dataset.sort === sortBy;
            b.setAttribute('aria-checked', on);
            b.innerHTML = `<span class="mark">${on ? icon('check') : ''}</span>${b.textContent}`;
        });
        menu.hidden = false;
        $('sort-btn').setAttribute('aria-expanded', 'true');
        (menu.querySelector('[aria-checked="true"]') || menu.querySelector('button')).focus();
    });
    $('sort-menu').addEventListener('click', (e) => {
        const b = e.target.closest('[data-sort]');
        if (!b) return;
        hideMenus();
        setSort(b.dataset.sort);
        $('sort-btn').focus();
    });
    $('items').addEventListener('click', (e) => {
        const b = e.target.closest('.hsort');
        if (b) setSort(b.dataset.sort);
    });
    $('view-grid').addEventListener('click', () => setView('grid'));
    $('view-list').addEventListener('click', () => setView('list'));
    function setView(v) { view = v; try { localStorage.setItem('alvaos_files_view', v); } catch (_e) { /* off */ } render(); }
    // Typing filters this folder at once; a moment later (or on Enter) the
    // folders below are searched too.
    let searchTimer = 0;
    async function deepSearch() {
        clearTimeout(searchTimer);
        const q = $('search').value.trim();
        if (q.length < 2) return;
        const id = ++searchId;
        $('status').textContent = 'Searching…';
        try {
            const where = searchAll ? { everywhere: '1', q } : { share, path, q };
            const data = await api(`search?${new URLSearchParams(searchInside ? { ...where, inside: '1' } : where)}`);
            if (id !== searchId || $('search').value.trim() !== q) return;
            found = (data.results || []).filter((e) => !e.name.startsWith('.'));
            foundInfo = { q, complete: !!data.complete };
            searchFilter = { kind: '', age: '', size: '' };
            selected = new Set();
            anchor = -1;
            render();
        } catch (err) {
            if (id === searchId) $('status').textContent = err.message;
        }
    }
    function clearSearch() {
        $('search').value = '';
        found = null;
        leavePhotos();
        searchId++;
        $('main').querySelector('.bar').classList.remove('find');
        selected = new Set();
        render();
    }
    function reveal(entry) {
        const folder = entry.folder || '';
        go(sh(entry), folder);
        const name = entry.name;
        const wait = setInterval(() => {
            const i = shown.findIndex((x) => x.name === name);
            if (i < 0) return;
            clearInterval(wait);
            select(i);
            $('items').querySelector(`[data-i="${i}"]`)?.scrollIntoView({ block: 'nearest' });
        }, 100);
        setTimeout(() => clearInterval(wait), 5000);
    }
    $('search').addEventListener('input', () => {
        if (inTrash) { paintTrash(); return; }
        if (found) { found = null; selected = new Set(); leavePhotos(); }
        searchId++;
        render();
        clearTimeout(searchTimer);
        if ($('search').value.trim().length >= 2) searchTimer = setTimeout(deepSearch, 500);
    });
    $('search').addEventListener('keydown', (e) => {
        if (e.key === 'Enter') { e.preventDefault(); deepSearch(); }
        if (e.key === 'Escape') { e.preventDefault(); clearSearch(); $('search').blur(); }
    });
    $('search-btn').addEventListener('click', () => {
        $('main').querySelector('.bar').classList.add('find');
        $('search').focus();
    });
    $('search').addEventListener('blur', () => {
        if (!$('search').value) $('main').querySelector('.bar').classList.remove('find');
    });

    // ── Dialogs ────────────────────────────────────────────────────────────
    function ask({ title, text, value, okLabel, danger }) {
        return new Promise((resolve) => {
            const wrap = $('dialog');
            const hasInput = value !== undefined;
            wrap.innerHTML = `<form class="dialog" novalidate><h2>${esc(title)}</h2>${text ? `<p>${esc(text)}</p>` : ''}
                ${hasInput ? `<input id="dlg-input" value="${esc(value)}" autocomplete="off" spellcheck="false">` : ''}
                <div class="actions"><button type="button" class="btn" data-cancel>Cancel</button><button type="submit" class="btn primary${danger ? ' danger-fill' : ''}">${esc(okLabel)}</button></div></form>`;
            wrap.hidden = false;
            const input = wrap.querySelector('#dlg-input');
            const done = (v) => { wrap.hidden = true; wrap.innerHTML = ''; resolve(v); };
            wrap.querySelector('[data-cancel]').onclick = () => done(null);
            wrap.onclick = (e) => { if (e.target === wrap) done(null); };
            wrap.querySelector('form').onsubmit = (e) => { e.preventDefault(); done(hasInput ? input.value.trim() : true); };
            if (input) {
                input.focus();
                const dot = value.lastIndexOf('.');
                input.setSelectionRange(0, dot > 0 ? dot : value.length);
            } else {
                wrap.querySelector(danger ? '[data-cancel]' : '[type=submit]').focus();
            }
        });
    }

    async function rename(entry) {
        const name = await ask({ title: 'Rename', value: entry.name, okLabel: 'Rename' });
        if (!name || name === entry.name) return;
        try {
            await api('rename', { method: 'POST', json: { share, path, old: entry.name, new: name } });
            selected = new Set([name]);
            load();
        } catch (err) { toast(err.message, 'error'); }
    }

    // Many at once: replace text in the names, or one name with a number for each.
    function newNames(list, how) {
        const split = (n, isFile) => { const dot = isFile ? n.lastIndexOf('.') : -1; return dot > 0 ? [n.slice(0, dot), n.slice(dot)] : [n, '']; };
        if (how.mode === 'number') {
            const width = String(how.start + list.length - 1).length;
            return list.map((e, i) => {
                const [, ext] = split(e.name, e.type === 'file');
                const num = String(how.start + i).padStart(how.pad ? width : 1, '0');
                return `${how.base}${how.base ? ' ' : ''}${num}${ext}`;
            });
        }
        if (!how.find) return list.map((e) => e.name);
        return list.map((e) => {
            const [stem, ext] = split(e.name, e.type === 'file');
            return stem.split(how.find).join(how.replace) + ext;
        });
    }

    function renameMany(list) {
        const wrap = $('dialog');
        const ordered = [...list].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
        wrap.innerHTML = `<form class="dialog wide tall" novalidate><h2>Rename ${ordered.length} items</h2>
            <label class="field">How<select id="rn-mode" class="sel"><option value="replace">Replace text in the names</option>
                <option value="number">One name with a number for each</option></select></label>
            <div id="rn-replace"><label class="field">Find<input id="rn-find" autocomplete="off" spellcheck="false"></label>
                <label class="field">Replace with<input id="rn-with" autocomplete="off" spellcheck="false" placeholder="Leave empty to remove the text"></label></div>
            <div id="rn-number" hidden><label class="field">Name<input id="rn-base" autocomplete="off" spellcheck="false" value="${esc(path.split('/').pop() || share)}"></label>
                <label class="field">First number<input id="rn-start" type="number" min="0" value="1"></label>
                <label class="check"><input type="checkbox" id="rn-pad" checked> Same length (01, 02, … 10)</label></div>
            <p class="muted">File endings (.jpg, .pdf) stay as they are. Sorted by name.</p>
            <div class="trash-list" id="rn-preview"></div>
            <div class="notice" id="rn-error"></div>
            <div class="actions"><button type="button" class="btn" data-cancel>Cancel</button><button type="submit" class="btn primary">Rename</button></div></form>`;
        wrap.hidden = false;
        const close = () => { wrap.hidden = true; wrap.innerHTML = ''; };
        wrap.querySelector('[data-cancel]').onclick = close;
        const how = () => ({ mode: $('rn-mode').value, find: $('rn-find').value, replace: $('rn-with').value,
            base: $('rn-base').value.trim(), start: Math.max(0, Number($('rn-start').value) || 0), pad: $('rn-pad').checked });
        const others = new Set(shown.map((e) => e.name).filter((n) => !ordered.some((e) => e.name === n)));
        let names = [];
        const paint = () => {
            $('rn-replace').hidden = $('rn-mode').value !== 'replace';
            $('rn-number').hidden = $('rn-mode').value !== 'number';
            names = newNames(ordered, how());
            const count = {};
            names.forEach((n) => { count[n] = (count[n] || 0) + 1; });
            const problem = (n) => (!n.trim() || n.includes('/') ? 'not a name' : count[n] > 1 ? 'twice' : others.has(n) ? 'already there' : '');
            $('rn-preview').innerHTML = ordered.slice(0, 200).map((e, i) => {
                const why = problem(names[i]);
                return `<div class="trash-row"><div><small>${esc(e.name)}</small><strong${why ? ' class="bad"' : ''}>${esc(names[i])}${why ? ` · ${why}` : ''}</strong></div></div>`;
            }).join('') + (ordered.length > 200 ? `<div class="muted">and ${ordered.length - 200} more</div>` : '');
            const bad = names.find((n) => problem(n));
            $('rn-error').textContent = bad !== undefined ? 'Some new names cannot be used; see the list.' : '';
            wrap.querySelector('[type=submit]').disabled = bad !== undefined || names.every((n, i) => n === ordered[i].name);
        };
        wrap.querySelectorAll('input, select').forEach((el) => el.addEventListener('input', paint));
        wrap.querySelector('form').onsubmit = async (e) => {
            e.preventDefault();
            const pairs = ordered.map((x, i) => [x.name, names[i]]).filter(([a, b]) => a !== b);
            wrap.querySelector('[type=submit]').disabled = true;
            try {
                const res = await api('rename-many', { method: 'POST', json: { share, path, names: pairs } });
                close();
                toast(res.failed?.length ? `Some items were not renamed: ${res.failed[0]}` : `Renamed ${res.renamed.length} items.`, res.failed?.length ? 'error' : '');
                selected = new Set(res.renamed);
                load();
            } catch (err) {
                $('rn-error').textContent = err.message;
                wrap.querySelector('[type=submit]').disabled = false;
            }
        };
        paint();
        $('rn-find').focus();
    }

    async function shareAlbum() {
        const album = currentAlbum();
        if (!album) return;
        const on = !album.household;
        if (on && !await ask({ title: `Share "${album.name}" with everyone here?`, text: 'Everyone who uses Photos on this NAS sees this album under its name and can look at and download its pictures. They cannot change it. New pictures you add are shared too.', okLabel: 'Share' })) return;
        try {
            await api(`photos/albums/${encodeURIComponent(album.id)}`, { method: 'PATCH', json: { household: on } });
            album.household = on;
            toast(on ? `"${album.name}" is shared with everyone here.` : `"${album.name}" is only yours again.`);
            render();
        } catch (err) { toast(err.message, 'error'); }
    }

    async function newFolder() {
        const name = await ask({ title: 'New folder', value: 'New folder', okLabel: 'Create' });
        if (!name) return;
        try {
            await api('mkdir', { method: 'POST', json: { share, path, name } });
            selected = new Set([name]);
            load();
        } catch (err) { toast(err.message, 'error'); }
    }

    async function remove(picked) {
        const list = [...new Map(picked.map((e) => [keyOf(e), e])).values()];
        const what = list.length === 1 ? `"${list[0].name}"` : `${list.length} items`;
        // In Photos, pictures of a library are everyone's: say so before.
        const inLibrary = !!(found && foundInfo.photos)
            && list.some((e) => (foundInfo.sources || []).some((src) => !src.own && src.share === sh(e)));
        const them = list.length === 1 ? 'it' : 'them';
        const text = `${inLibrary ? `Everyone who uses this folder loses ${them}. ` : ''}Deleted items go to the trash and can be put back for 30 days.`;
        if (!await ask({ title: `Delete ${what}?`, text, okLabel: 'Delete', danger: true })) return;
        // One request per folder (results, as in Photos, come from several), 500 names at most each.
        const folders = new Map();
        for (const e of list) {
            const at = { share: sh(e), path: found ? (e.folder || '') : path };
            const key = `${at.share}/${at.path}`;
            if (!folders.has(key)) folders.set(key, { ...at, names: [] });
            folders.get(key).names.push(e.name);
        }
        const trashed = [];
        let moved = 0;
        let problem = '';
        for (const folder of folders.values()) {
            for (let i = 0; i < folder.names.length; i += 500) {
                const names = folder.names.slice(i, i + 500);
                try {
                    const res = await api('delete', { method: 'POST', json: { share: folder.share, path: folder.path, names } });
                    const gone = res.moved || names;
                    moved += gone.length;
                    (res.trashed || []).forEach((id, n) => trashed.push({ share: folder.share, id, folder: folder.path, name: gone[n] }));
                    if (res.failed?.length) problem = res.failed[0];
                } catch (err) { problem = err.message; }
            }
        }
        const undo = trashed.length ? { label: 'Undo', run: () => undoDelete(trashed) } : null;
        if (problem) toast(`Some items were not deleted: ${problem}`, 'error', undo);
        else if (moved) toast(`${what} moved to the trash.`, '', undo);
        selected = new Set();
        refresh();
    }

    async function undoDelete(trashed) {
        let back = 0;
        const elsewhere = [];   // came back under another name or in another place: say so
        for (const item of trashed) {
            try {
                const got = await api('trash/restore', { method: 'POST', json: { share: item.share, id: item.id } });
                back += 1;
                if ((got.name && got.name !== item.name) || (got.folder !== undefined && got.folder !== item.folder)) {
                    elsewhere.push([item.share, ...String(got.folder || '').split('/').filter(Boolean), got.name].join(' › '));
                }
            } catch (_e) { /* counted below */ }
        }
        if (back < trashed.length) toast(`${trashed.length - back} could not be put back. Look in the trash.`, 'error');
        else if (elsewhere.length) toast(`Put back as ${elsewhere[0]}${elsewhere.length > 1 ? ` and ${elsewhere.length - 1} more` : ''}, because the old name or folder was not free.`, 'note');
        else toast(back === 1 ? 'It is back where it was.' : `${back} items are back where they were.`);
        refresh();
    }

    // What is on screen, read again. Someone who went to another app meanwhile stays there.
    function refresh() {
        if ($('app').classList.contains('in-view')) return;
        if (inTrash) showTrash(inTrash);
        else if (found && foundInfo.photos) showPhotos();
        else if (found && isSearch()) deepSearch();
        else if (!found) load();
    }

    // ── Share links ────────────────────────────────────────────────────────
    // Share links use the Hub's internet address when it has one (Cloudflare Tunnel).
    const fullUrl = (u) => `${me?.public_url || location.origin}${u}`;
    async function copy(text) {
        try {
            await navigator.clipboard.writeText(text);   // only on https or localhost
            toast('Link copied.');
            return;
        } catch (_e) { /* plain http on the home network: copy the old way */ }
        const area = document.createElement('textarea');
        area.value = text;
        area.setAttribute('readonly', '');
        area.style.position = 'fixed';
        area.style.opacity = '0';
        document.body.appendChild(area);
        area.select();
        let ok = false;
        try { ok = document.execCommand('copy'); } catch (_e) { ok = false; }
        area.remove();
        if (ok) toast('Link copied.'); else window.prompt('Copy the link:', text);
    }

    function shareDialog(entry) {
        const wrap = $('dialog');
        const canDrop = entry.type === 'folder' && (me?.shares || []).find((x) => x.name === sh(entry))?.access === 'write';
        wrap.innerHTML = `<form class="dialog" novalidate><h2>Share "${esc(entry.name)}"</h2>
            ${canDrop ? `<label class="field">People with the link can<select id="ln-mode" class="sel">
                <option value="view">Look at and download what is in it</option>
                <option value="upload">Only upload files into it (drop box)</option></select></label>
                <label class="field" id="ln-max-field" hidden>They may upload<select id="ln-max" class="sel">
                <option value="0">As much as the folder has room for</option><option value="1">Up to 1 GB in all</option>
                <option value="5" selected>Up to 5 GB in all</option><option value="20">Up to 20 GB in all</option><option value="100">Up to 100 GB in all</option></select></label>` : ''}
            <p id="ln-what">Anyone with the link can ${entry.type === 'folder' ? 'look at and download what is in this folder' : 'look at and download this file'}. They cannot change anything.</p>
            <label class="field" id="ln-dl-field">It can be downloaded<select id="ln-dl" class="sel">
                <option value="0" selected>As often as people like</option><option value="1">Once</option><option value="5">5 times</option>
                <option value="10">10 times</option><option value="50">50 times</option></select></label>
            <label class="field">Works for<select id="ln-days" class="sel">
                <option value="1">1 day</option><option value="7" selected>7 days</option><option value="30">30 days</option>
                <option value="90">90 days</option><option value="0">Until I remove it</option></select></label>
            <label class="field">Password (optional)<input id="ln-pass" type="text" autocomplete="off" placeholder="Leave empty for no password"></label>
            <div class="notice" id="ln-error"></div>
            <div class="actions"><button type="button" class="btn" data-cancel>Cancel</button><button type="submit" class="btn primary">Create link</button></div></form>`;
        wrap.hidden = false;
        const close = () => { wrap.hidden = true; wrap.innerHTML = ''; };
        wrap.querySelector('[data-cancel]').onclick = close;
        const DROP_TEXT = 'Anyone with the link can add files to this folder. They cannot see, open or change what is in it; files with the same name are kept side by side.';
        $('ln-mode')?.addEventListener('change', () => {
            $('ln-max-field').hidden = $('ln-mode').value !== 'upload';
            $('ln-dl-field').hidden = $('ln-mode').value === 'upload';
            $('ln-what').textContent = $('ln-mode').value === 'upload' ? DROP_TEXT
                : 'Anyone with the link can look at and download what is in this folder. They cannot change anything.';
        });
        window.hubDialog.hold(wrap.firstElementChild, canDrop ? [(copy) => {
            copy.querySelector('#ln-max-field').hidden = false;
            copy.querySelector('#ln-dl-field').hidden = true;
            copy.querySelector('#ln-what').textContent = DROP_TEXT;
        }] : []);
        wrap.querySelector('form').onsubmit = async (e) => {
            e.preventDefault();
            try {
                const link = await api('links', { method: 'POST', json: { share: sh(entry), path: rel(entry), kind: entry.type, mode: $('ln-mode')?.value || 'view', max_gb: Number($('ln-max')?.value || 0), max_downloads: Number($('ln-dl').value), days: Number($('ln-days').value), password: $('ln-pass').value } });
                const url = fullUrl(link.url);
                const held = wrap.firstElementChild.offsetHeight;
                wrap.innerHTML = `<div class="dialog held" style="min-height:${held}px"><h2>Link ready</h2>
                    <p>${link.expires_at ? `Works until ${esc(when(link.expires_at))}` : 'Works until you remove it'}${link.has_password ? ', with a password' : ''}${link.max_downloads ? `, ${link.max_downloads === 1 ? 'for one download' : `for ${link.max_downloads} downloads`}` : ''}. You find it again under Shared links.</p>
                    <div class="linkbox"><input readonly value="${esc(url)}" id="ln-url"><button type="button" class="btn primary" id="ln-copy">${icon('copy')}Copy</button></div>
                    <div class="actions"><button type="button" class="btn" data-done>Done</button></div></div>`;
                $('ln-url').select();
                $('ln-copy').onclick = () => copy(url);
                wrap.querySelector('[data-done]').onclick = close;
            } catch (err) {
                $('ln-error').textContent = err.message;
            }
        };
        $('ln-days').focus();
    }

    const shareOf = (name) => (me?.shares || []).find((x) => x.name === name);

    // Share a folder with people on this NAS (backend files_server._granted):
    // they see it in Files as "<folder> (from <me>)", to look at or to change too.
    async function peopleDialog(entry) {
        const wrap = $('dialog');
        const close = () => { wrap.hidden = true; wrap.innerHTML = ''; };
        let people = [];
        let grant = null;
        try {
            people = (await api('people')).people || [];
            grant = ((await api(`grants?${new URLSearchParams({ share: sh(entry), path: rel(entry) })}`)).grants || [])[0] || null;
        } catch (err) { toast(err.message, 'error'); return; }
        const canWrite = shareOf(sh(entry))?.access === 'write';
        const chosen = new Set(grant ? grant.to : []);
        wrap.innerHTML = `<form class="dialog" novalidate><h2>Share "${esc(entry.name)}" with people</h2>
            <p>They find it in Files as “${esc(entry.name)} (from ${esc(me?.user || '')})”. Only here and in WebDAV, not on their network drives.</p>
            ${people.length ? `<div class="people-list">${people.map((p) => `<label class="person"><input type="checkbox" value="${esc(p)}"${chosen.has(p) ? ' checked' : ''}><span class="avatar">${esc(p.slice(0, 1).toUpperCase())}</span><span>${esc(p)}</span></label>`).join('')}</div>`
                : '<p class="muted">There is nobody else on this NAS yet.</p>'}
            <label class="field">They may<select id="pp-access" class="sel">
                <option value="read">Look at and download</option>
                ${canWrite ? `<option value="write"${grant?.access === 'write' ? ' selected' : ''}>Also add, change and delete</option>` : ''}</select></label>
            <div class="notice" id="pp-error"></div>
            <div class="actions">${grant ? '<button type="button" class="btn ghost danger" data-stop>Stop sharing</button><span class="grow"></span>' : ''}<button type="button" class="btn" data-cancel>Cancel</button><button type="submit" class="btn primary"${people.length ? '' : ' disabled'}>Save</button></div></form>`;
        wrap.hidden = false;
        wrap.querySelector('[data-cancel]').onclick = close;
        const save = async (to) => {
            try {
                await api('grants', { method: 'POST', json: { share: sh(entry), path: rel(entry), to, access: $('pp-access').value } });
                close();
                toast(to.length ? `"${entry.name}" is shared with ${to.join(', ')}.` : `"${entry.name}" is not shared any more.`);
            } catch (err) { $('pp-error').textContent = err.message; }
        };
        const stop = wrap.querySelector('[data-stop]');
        if (stop) stop.onclick = () => save([]);
        wrap.querySelector('form').onsubmit = (e) => {
            e.preventDefault();
            save(Array.from(wrap.querySelectorAll('.person input:checked')).map((b) => b.value));
        };
        wrap.querySelector('.person input, select')?.focus();
    }

    // Older states of one file, from the restore points (Backup page).
    async function versionsDialog(entry) {
        const wrap = $('dialog');
        const filePath = rel(entry);
        const inShare = sh(entry);
        const canWrite = (me?.shares || []).find((x) => x.name === inShare)?.access === 'write';
        const close = () => { wrap.hidden = true; wrap.innerHTML = ''; };
        wrap.innerHTML = `<div class="dialog wide tall"><h2>Previous versions of "${esc(entry.name)}"</h2><p>Looking in the restore points…</p></div>`;
        wrap.hidden = false;
        let versions = [];
        let error = '';
        try { versions = (await api(`versions?${new URLSearchParams({ share: inShare, path: filePath })}`)).versions || []; } catch (err) { error = err.message; }
        if (wrap.hidden) return;
        wrap.innerHTML = `<div class="dialog wide tall"><h2>Previous versions of "${esc(entry.name)}"</h2>
            <p>${versions.length ? `Saved by the restore points.${canWrite ? ' "Restore" puts the old version next to this file, with the date in its name; nothing is overwritten.' : ''}` : ''}</p>
            <div class="trash-list">${error ? esc(error) : versions.length ? versions.map((v) => `<div class="trash-row"><div><strong>${icon('clock')} Changed ${esc(whenExact(v.modified_at))}</strong>
                <small>${esc(bytes(v.size_bytes))} · in the restore point of ${esc(when(v.created_at))}</small></div>
                <div style="display:flex;gap:6px"><button type="button" class="btn" data-open="${esc(v.id)}">${icon('open')}<span class="hide-phone">Open</span></button>${canWrite ? `<button type="button" class="btn" data-restore="${esc(v.id)}">Restore</button>` : ''}</div></div>`).join('')
                : '<div class="empty" style="padding:30px 0">No older version of this file. Restore points keep the state of a shared folder; turn them on under Backup in AlvaOS.</div>'}</div>
            <div class="notice" id="ver-error"></div>
            <div class="actions"><button type="button" class="btn primary" data-close>Done</button></div></div>`;
        wrap.querySelector('[data-close]').onclick = close;
        wrap.querySelectorAll('[data-open]').forEach((b) => b.addEventListener('click', async () => {
            const w = window.open('', '_blank');
            try {
                const link = await api('versions/link', { method: 'POST', json: { share: inShare, path: filePath, id: b.dataset.open, inline: true } });
                if (w) w.location.href = link.url; else location.href = link.url;
            } catch (err) {
                if (w) w.close();
                $('ver-error').textContent = err.message;
            }
        }));
        wrap.querySelectorAll('[data-restore]').forEach((b) => b.addEventListener('click', async () => {
            b.disabled = true;
            try {
                const done = await api('versions/restore', { method: 'POST', json: { share: inShare, path: filePath, id: b.dataset.restore } });
                close();
                toast(`Restored as "${done.name}".`);
                if (!found) load();
            } catch (err) {
                b.disabled = false;
                $('ver-error').textContent = err.message;
            }
        }));
    }

    // WebDAV (files_dav.py, port 8091): the same folders in Finder, Windows
    // Explorer or a file app on a computer. It sits in the Devices dialog.
    function davBlock() {
        const secure = location.protocol === 'https:';
        const url = secure ? `https://${location.hostname}:9444/` : `http://${location.hostname}:8091/`;
        const html = `<details class="dav" id="dav-block"><summary>${icon('monitor')} Computer: open your folders</summary>
            <p>Your shared folders also open in the file manager of a computer or phone, with the same name and password as here (WebDAV).${me?.role === 'admin' ? ' The admin account cannot be used there; sign in as one of the people from Storage › Users.' : ''}</p>
            <div class="linkbox"><input readonly value="${esc(url)}" id="dav-url"><button type="button" class="btn primary" id="dav-copy">${icon('copy')}Copy</button></div>
            <div class="howto">
                <p><strong>Mac:</strong> Finder › Go › Connect to Server, paste the address.</p>
                <p><strong>Linux:</strong> Files › Other Locations, enter <code>${secure ? `davs://${esc(location.hostname)}:9444/` : `dav://${esc(location.hostname)}:8091/`}</code>.</p>
                <p><strong>Windows:</strong> This PC › Map network drive › "Connect to a Web site…", paste the address. ${secure ? 'This works once the NAS certificate is trusted (Settings › Sign-in & security in AlvaOS).' : `Windows only signs in to WebDAV over HTTPS: open Files with https:// first. The shared folders (\\\\${esc(location.hostname)}) also work.`}</p>
                <p><strong>Phone:</strong> a file app with WebDAV, like Documents (iPhone) or Solid Explorer (Android).</p>
            </div></details>`;
        return { html, wire: (root) => { const c = root.querySelector('#dav-copy'); if (c) c.onclick = () => copy(url); } };
    }

    // Devices: connect the AlvaOS app on a phone with a QR code (or a code to
    // type), open the folders on a computer, and see, rename and sign out what is connected.
    const APP_DOWNLOAD = 'https://github.com/SnowTimSwiss/AlvaOS/releases/latest/download/alvaos-android.apk';
    const DESKTOP_DOWNLOAD = 'https://github.com/SnowTimSwiss/AlvaOS/releases/latest';
    const COMPUTERS = { windows: 'Windows', linux: 'Linux', macos: 'macOS' };
    // Inside the AlvaOS app the Hub leaves to the app what is the app's: signing
    // out this phone (the app's Settings) and offering the app itself.
    const IN_APP = /AlvaOSApp\//.test(navigator.userAgent);
    if (IN_APP) document.documentElement.classList.add('in-app');
    let pendingTool = '';
    function openTool(t) {
        if (t === 'trash') showTrash((me?.shares || []).some((s) => s.name === share) ? share : me?.shares?.[0]?.name);
        else if (t === 'links') $('links-nav').click();
        else if (t === 'devices') $('devices-nav').click();
        else if (t === 'customize') customizeRail();
    }
    function ago(iso) {
        const t = new Date(iso).getTime();
        if (Number.isNaN(t)) return '';
        const m = Math.round((Date.now() - t) / 60000);
        if (m < 2) return 'just now';
        if (m < 60) return `${m} minutes ago`;
        if (m < 48 * 60) return `${Math.round(m / 60)} hours ago`;
        return `${Math.round(m / 1440)} days ago`;
    }
    $('devices-nav').addEventListener('click', () => { closeSide(); showDevices(); });
    async function showDevices(withCode) {
        const wrap = $('dialog');
        let pairing = withCode || null;
        let timer = 0;
        let known = null;
        const close = () => { clearInterval(timer); wrap.hidden = true; wrap.innerHTML = ''; wrap.onclick = null; };
        const paint = async () => {
            let list = [];
            let error = '';
            try { list = (await api('devices')).devices || []; } catch (err) { error = err.message; }
            if (!wrap.querySelector('.devices') && !wrap.hidden && wrap.innerHTML) return;   // another dialog opened
            // A phone that just connected with the QR code: say so, and put the code away.
            if (pairing && known && list.some((d) => !known.has(d.id))) {
                const fresh = list.find((d) => !known.has(d.id));
                toast(`${fresh.name} is connected.`);
                pairing = null;
            }
            known = new Set(list.map((d) => d.id));
            const left = pairing ? Math.max(0, Math.round((pairing.until - Date.now()) / 1000)) : 0;
            if (pairing && !left) pairing = null;
            const dav = davBlock();
            const davOpen = wrap.querySelector('#dav-block')?.open;
            const scrolled = wrap.querySelector('.devices')?.scrollTop || 0;
            wrap.innerHTML = `<div class="dialog wide tall devices"><h2>Devices</h2>
                ${pairing && pairing.computer ? `<div class="pair pc">
                    <div class="pair-steps">
                        <p><strong>1.</strong> Install AlvaOS on the computer (<a href="${DESKTOP_DOWNLOAD}" target="_blank" rel="noopener">Windows, Linux, macOS</a>).</p>
                        <p><strong>2.</strong> Open it, choose <strong>Paste a link</strong> and paste this link:</p>
                        <div class="pair-link"><input type="text" readonly value="${esc(pairing.link)}" aria-label="Link to connect a computer"><button type="button" class="btn" id="pair-copy">${icon('copy')}Copy</button></div>
                        <p class="pair-code">Or type the code <strong>${esc(pairing.code)}</strong> in the app${pairing.addresses.length ? `, with the address <code>${esc(pairing.addresses[0])}</code>` : ''}.</p>
                        <p class="muted">Works once, for <span data-left>${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}</span> more minutes.${pairing.away ? ' Away from home the computer connects through AlvaOS Link.' : ' At home only: the admin can turn on AlvaOS Link in Settings.'}</p>
                    </div></div>`
                : pairing ? `<div class="pair">
                    <div class="qr">${pairing.qr ? `<img alt="QR code to connect a phone" src="${pairing.qr}">` : ''}</div>
                    <div class="pair-steps">
                        <p><strong>1.</strong> Install the AlvaOS app on the phone (<a href="${APP_DOWNLOAD}" target="_blank" rel="noopener">Android</a>).</p>
                        <p><strong>2.</strong> Open it and tap <strong>Scan QR code</strong>.</p>
                        <p><strong>3.</strong> Point the phone at this code. That's it: no password needed.</p>
                        <p class="pair-code">Or type the code <strong>${esc(pairing.code)}</strong> in the app${pairing.addresses.length ? `, with the address <code>${esc(pairing.addresses[0])}</code>` : ''}.</p>
                        <p class="muted">Works once, for <span data-left>${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}</span> more minutes.${pairing.away ? ' Away from home the app connects through AlvaOS Link.' : ' At home only: the admin can turn on AlvaOS Link in Settings.'}</p>
                    </div></div>`
                : `<p>Connect a phone or a computer with the AlvaOS app: it uses every Hub app you have and stays signed in, at home and away (AlvaOS Link). A phone backs up its photos; a computer reaches the NAS from anywhere, also in its browser, and can show Files as a drive. No password to type.</p>
                    <div class="actions" style="justify-content:flex-start;margin:0 0 14px"><button type="button" class="btn primary" id="pair-btn">${icon('plus')}Connect a phone</button>
                    <button type="button" class="btn" id="pair-pc">${icon('monitor')}Connect a computer</button>
                    ${IN_APP ? '' : `<a class="btn" href="${APP_DOWNLOAD}" target="_blank" rel="noopener">${icon('download')}Get the Android app</a>`}</div>`}
                <div class="trash-list">${error ? esc(error) : list.length ? list.map((d) => `<div class="trash-row device">
                    <div class="dev-ic">${icon(COMPUTERS[d.platform] ? 'monitor' : 'phone')}</div>
                    <div><strong>${esc(d.name)}${d.this ? ' <span class="badge">This device</span>' : ''}${me?.role === 'admin' && d.user !== me.user ? ` <span class="badge">${esc(d.user)}</span>` : ''}</strong>
                    <small>${esc([d.model && d.model !== d.name ? d.model : '', d.platform === 'android' ? 'Android' : COMPUTERS[d.platform] || d.platform, d.app_version ? `app ${d.app_version}` : ''].filter(Boolean).join(' · '))}</small>
                    <small>Last used ${esc(ago(d.last_seen))} · connected ${esc(when(d.created_at))}</small>
                    ${d.backup ? `<small>${icon('image')} Backs up ${esc(d.backup.albums.join(', ') || 'nothing yet')} · ${d.backup.count} pictures${d.backup.last_sync ? ` · ${esc(ago(d.backup.last_sync))}` : ''}</small>` : ''}</div>
                    <div class="dev-actions"><button type="button" class="btn" data-rename="${esc(d.id)}" title="Rename">${icon('pen')}</button>
                    <button type="button" class="btn danger" data-remove="${esc(d.id)}">Sign out</button></div></div>`).join('')
                : '<div class="empty" style="padding:24px 0">No phone or computer is connected yet.</div>'}</div>
                ${dav.html}
                <div class="actions">${pairing ? '<button type="button" class="btn" id="pair-new">New code</button>' : ''}<button type="button" class="btn primary" data-close>Done</button></div></div>`;
            wrap.hidden = false;
            paintIcons(wrap);
            dav.wire(wrap);
            if (davOpen) wrap.querySelector('#dav-block').open = true;
            wrap.querySelector('.devices').scrollTop = scrolled;
            wrap.querySelector('[data-close]').onclick = close;
            wrap.onclick = (e) => { if (e.target === wrap) close(); };
            const start = async (computer) => {
                try {
                    const r = await api('devices/pair-code', { method: 'POST', json: { origin: location.origin } });
                    pairing = { ...r, until: Date.now() + r.expires_in * 1000, computer: !!computer };
                } catch (err) { toast(err.message, 'error'); }
                paint();
            };
            const pairBtn = wrap.querySelector('#pair-btn');
            if (pairBtn) pairBtn.onclick = () => start(false);
            const pcBtn = wrap.querySelector('#pair-pc');
            if (pcBtn) pcBtn.onclick = () => start(true);
            const again = wrap.querySelector('#pair-new');
            if (again) again.onclick = () => start(pairing && pairing.computer);
            const copy = wrap.querySelector('#pair-copy');
            if (copy) copy.onclick = async () => {
                const field = wrap.querySelector('.pair-link input');
                try { await navigator.clipboard.writeText(field.value); } catch (_e) { field.select(); document.execCommand('copy'); }
                toast('Link copied. Paste it in the AlvaOS app on the computer.');
            };
            wrap.querySelectorAll('[data-rename]').forEach((b) => { b.onclick = async () => {
                const d = list.find((x) => x.id === b.dataset.rename);
                clearInterval(timer);
                const name = await ask({ title: 'Rename the device', value: d.name, okLabel: 'Rename' });
                if (name) {
                    try { await api(`devices/${encodeURIComponent(d.id)}`, { method: 'PATCH', json: { name } }); } catch (err) { toast(err.message, 'error'); }
                }
                showDevices(pairing);
            }; });
            wrap.querySelectorAll('[data-remove]').forEach((b) => { b.onclick = async () => {
                const d = list.find((x) => x.id === b.dataset.remove);
                clearInterval(timer);
                const yes = await ask({ title: `Sign out ${d.name}?`, text: d.this ? 'This is the device you are using: it is signed out at once.'
                    : 'The app on it stops backing up and must be connected again to be used. Pictures it backed up stay on the NAS.', okLabel: 'Sign out', danger: true });
                if (yes) {
                    try { await api(`devices/${encodeURIComponent(d.id)}`, { method: 'DELETE' }); toast(`${d.name} is signed out.`); } catch (err) { toast(err.message, 'error'); }
                }
                showDevices(pairing);
            }; });
        };
        await paint();
        // While a code is shown: the countdown, and a phone that connects shows up by itself.
        // Only the numbers change while the code is on the screen: the dialog (and the QR code) is not drawn again.
        let beat = 0;
        timer = setInterval(async () => {
            if (!wrap.querySelector('.devices')) { clearInterval(timer); return; }
            if (!pairing) return;
            const left = Math.max(0, Math.round((pairing.until - Date.now()) / 1000));
            if (!left) { pairing = null; paint(); return; }
            const label = wrap.querySelector('[data-left]');
            if (label) label.textContent = `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`;
            beat += 1;
            if (beat % 3) return;
            let list;
            try { list = (await api('devices')).devices || []; } catch (_e) { return; }
            if (known && (list.length !== known.size || list.some((d) => !known.has(d.id)))) paint();   // a phone connected
        }, 1000);
    }

    // Photos, a Hub app of its own (opened from the app bar): every picture
    // and video of the open shared folder, newest first.
    function leavePhotos() {
        if (current === 'photos') current = 'files';
        markRail();
    }
    async function showPhotos() {
        leaveView();
        current = 'photos';
        renderChips();
        closeSide();
        $('search').value = '';
        const id = ++searchId;
        markRail();
        $('crumbs').innerHTML = '<span class="crumb">Photos</span>';
        $('new-btn').hidden = true;
        $('items').innerHTML = '<div class="empty">Looking for photos…</div>';
        document.querySelectorAll('.side-item').forEach((b) => b.classList.remove('active'));
        try {
            // Own photos and the photo libraries (chosen on the admin's Hub page), together.
            const { sources } = await api('photos/sources');
            const library = api('photos/library').catch(() => null);        // albums and hearts (not for a read-only place)
            const sharedAlbums = api('photos/shared').catch(() => ({ albums: [] }));   // the others' albums for the household
            const [parts, phones] = await Promise.all([
                Promise.all(sources.map((src) => api(`media?${new URLSearchParams({ share: src.share, path: src.path })}`)
                    .catch(() => ({ results: [], complete: true })))),   // e.g. a Photos folder not made yet
                api('photos/phones').catch(() => ({ phones: [] })),
            ]);
            if (id !== searchId) return;
            // The date the photo was taken (from the photo itself) where known, else the file's.
            const all = parts.flatMap((p) => p.results || [])
                .sort((a, b) => shotAt(b).localeCompare(shotAt(a)));
            // The albums the phones back up (Photos/<phone>/<album>), each one to open on its own.
            const albums = (phones.phones || []).flatMap((ph) => (ph.albums || []).map((name) => ({
                name, phone: ph.name, share: phones.share,
                folder: [phones.folder, ph.folder, name].filter(Boolean).join('/'),
            })));
            found = all;
            const lib = libraryOf(await library);
            foundInfo = { q: '', complete: parts.every((p) => p.complete), photos: true, sources, all, albums, lib, view: { type: 'all' }, selecting: false,
                shared: (await sharedAlbums).albums || [] };
            favs = new Set(lib.favourites);
            selected = new Set();
            render();
        } catch (err) {
            if (id !== searchId) return;
            if (err.offline) offlineInList(showPhotos);
            else toast(err.message, 'error');
        }
    }

    // The photo backup of this phone, as a card on top of Photos (only in the AlvaOS app).
    function appBackupBanner() {
        let b = {};
        try { b = JSON.parse(window.AlvaApp.backup()); } catch (_e) { /* no answer */ }
        const el = document.createElement('div');
        el.className = 'appbackup';
        let head = 'Back up this phone\'s photos';
        let sub = 'Pictures and videos go to your NAS by themselves.';
        let bar = '';
        if (b.on && b.running) {
            head = b.total ? `Backing up ${b.done} of ${b.total}` : 'Looking for new pictures…';
            sub = 'Photos from this phone';
            bar = `<div class="up-bar"><span style="width:${b.total ? Math.round((100 * b.done) / b.total) : 0}%"></span></div>`;
        } else if (b.on) {
            head = `${b.count} picture${b.count === 1 ? '' : 's'} backed up`;
            sub = b.last ? `Last backup ${ago(new Date(b.last).toISOString())}` : 'Starting soon';
        }
        el.innerHTML = `<span class="ab-ic">${icon('cloud-upload')}</span><div class="ab-text"><strong>${esc(head)}</strong><small>${esc(sub)}</small>${bar}</div>
            <button type="button" class="btn ${b.on ? '' : 'primary'}">${b.on ? 'Open' : 'Set up'}</button>`;
        el.querySelector('button').onclick = () => window.AlvaApp.openBackup();
        el.onclick = (e) => { if (e.target.closest('button')) return; window.AlvaApp.openBackup(); };
        return el;
    }
    setInterval(() => {
        const old = document.querySelector('.appbackup');
        if (!old || !window.AlvaApp || document.hidden) return;
        const fresh = appBackupBanner();
        if (fresh.innerHTML !== old.innerHTML) old.replaceWith(fresh);
    }, 4000);

    // ── Photos: favourites and albums of the person (docs/PHOTOS.md) ──────
    // A picture is named "<shared folder>/<path>"; an album is a list of those, no copies.
    let favs = new Set();
    const refOf = (e) => `${sh(e)}/${rel(e)}`;
    const libraryOf = (answer) => ({ albums: answer?.albums || [], favourites: answer?.favourites || [], writable: !!answer?.writable });

    // The pictures of the chosen view: all, hearts, an album of the person, or a folder of a phone.
    // "On this day": pictures taken on this date in earlier years.
    function onThisDay(list) {
        const now = new Date();
        const today = `${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
        return list.filter((e) => shotAt(e).slice(5, 10) === today && Number(shotAt(e).slice(0, 4)) < now.getFullYear());
    }
    function photoList() {
        const v = foundInfo.view;
        const all = foundInfo.all;
        if (v.type === 'day') return onThisDay(all);
        if (v.type === 'fav') return all.filter((e) => favs.has(refOf(e)));
        if (v.type === 'album') {
            const album = foundInfo.lib.albums.find((a) => a.id === v.id);
            const set = new Set(album?.items || []);
            return all.filter((e) => set.has(refOf(e)));
        }
        if (v.type === 'shared') {
            const album = (foundInfo.shared || []).find((a) => a.id === v.id);
            return (album?.items || []).map((ref) => {
                const [shareName, ...parts] = ref.split('/');
                return { name: parts[parts.length - 1], type: 'file', share: shareName, folder: parts.slice(0, -1).join('/'), shared: album.id };
            });
        }
        if (v.type === 'phone') {
            const a = foundInfo.albums[v.i];
            return a ? all.filter((e) => sh(e) === a.share && (e.folder === a.folder || (e.folder || '').startsWith(`${a.folder}/`))) : all;
        }
        return all;
    }
    function setPhotoView(v) {
        foundInfo.view = v;
        found = photoList();
        selected = new Set();
        render();
    }
    function currentAlbum() {
        const v = foundInfo?.view;
        return v?.type === 'album' ? foundInfo.lib.albums.find((a) => a.id === v.id) : null;
    }
    async function reloadLibrary() {
        const answer = await api('photos/library').catch(() => null);
        foundInfo.lib = libraryOf(answer);
        favs = new Set(foundInfo.lib.favourites);
        found = photoList();
    }
    // Hearts: on for the pictures, or off if they all have one already.
    async function toggleFav(entries) {
        const refs = entries.map(refOf);
        const off = refs.every((r) => favs.has(r));
        try {
            await api('photos/favourites', { method: 'PATCH', json: off ? { remove: refs } : { add: refs } });
            await reloadLibrary();
            toast(off ? `${refs.length === 1 ? 'The picture is' : `${refs.length} pictures are`} no longer a favourite.` : `Added to your favourites.`);
        } catch (err) { toast(err.message, 'error'); }
        selected = new Set();
        render();
        if (!$('viewer').hidden) paintViewerFav();
    }
    function paintViewerFav() {
        const b = $('viewer-fav');
        const entry = shown[viewing];
        b.hidden = !(found && foundInfo.photos && foundInfo.lib?.writable && entry);
        if (b.hidden) return;
        const on = favs.has(refOf(entry));
        b.innerHTML = icon(on ? 'heart-fill' : 'heart');
        b.setAttribute('aria-pressed', on);
        b.title = on ? 'Remove from favourites' : 'Add to favourites';
    }
    $('viewer-fav').addEventListener('click', () => { const e = shown[viewing]; if (e) toggleFav([e]); });

    async function newAlbum(entries) {
        const name = await ask({ title: 'New album', text: entries.length ? `With ${entries.length} picture${entries.length === 1 ? '' : 's'}.` : '', value: '', okLabel: 'Create' });
        if (!name) return;
        try {
            const r = await api('photos/albums', { method: 'POST', json: { name, items: entries.map(refOf) } });
            await reloadLibrary();
            toast(`Album "${r.album.name}" made.`);
            foundInfo.selecting = false;
            setPhotoView({ type: 'album', id: r.album.id });
        } catch (err) { toast(err.message, 'error'); }
    }
    function addToAlbum(entries) {
        const refs = entries.map(refOf);
        const wrap = $('dialog');
        const close = () => { wrap.hidden = true; wrap.innerHTML = ''; };
        wrap.innerHTML = `<div class="dialog"><h2>Add to album</h2>
            <div class="trash-list">${foundInfo.lib.albums.length ? foundInfo.lib.albums.map((a) => `<button type="button" class="pick-row" data-album="${esc(a.id)}"><span class="pick-ic">${icon('image')}</span><span><strong>${esc(a.name)}</strong><small>${a.items.length} picture${a.items.length === 1 ? '' : 's'}</small></span></button>`).join('')
                : '<div class="empty" style="padding:18px 0">No albums yet.</div>'}</div>
            <div class="actions"><button type="button" class="btn" data-cancel>Cancel</button><button type="button" class="btn primary" data-newalbum>${icon('plus')}New album</button></div></div>`;
        wrap.hidden = false;
        wrap.onclick = (e) => { if (e.target === wrap) close(); };
        wrap.querySelector('[data-cancel]').onclick = close;
        wrap.querySelector('[data-newalbum]').onclick = () => { close(); newAlbum(entries); };
        wrap.querySelectorAll('[data-album]').forEach((b) => { b.onclick = async () => {
            const album = foundInfo.lib.albums.find((a) => a.id === b.dataset.album);
            close();
            try {
                await api(`photos/albums/${encodeURIComponent(album.id)}`, { method: 'PATCH', json: { add: refs } });
                await reloadLibrary();
                toast(`Added to "${album.name}".`);
            } catch (err) { toast(err.message, 'error'); }
            selected = new Set();
            foundInfo.selecting = false;
            render();
        }; });
    }
    async function removeFromAlbum(entries) {
        const album = currentAlbum();
        if (!album) return;
        try {
            await api(`photos/albums/${encodeURIComponent(album.id)}`, { method: 'PATCH', json: { remove: entries.map(refOf) } });
            await reloadLibrary();
            toast(`Removed from "${album.name}". The pictures stay where they are.`);
        } catch (err) { toast(err.message, 'error'); }
        selected = new Set();
        render();
    }
    async function renameAlbum() {
        const album = currentAlbum();
        if (!album) return;
        const name = await ask({ title: 'Rename the album', value: album.name, okLabel: 'Rename' });
        if (!name) return;
        try { await api(`photos/albums/${encodeURIComponent(album.id)}`, { method: 'PATCH', json: { name } }); await reloadLibrary(); } catch (err) { toast(err.message, 'error'); }
        render();
    }
    async function deleteAlbum() {
        const album = currentAlbum();
        if (!album) return;
        const yes = await ask({ title: `Delete the album "${album.name}"?`, text: 'Only the album goes. The pictures stay where they are.', okLabel: 'Delete album', danger: true });
        if (!yes) return;
        try { await api(`photos/albums/${encodeURIComponent(album.id)}`, { method: 'DELETE' }); await reloadLibrary(); } catch (err) { toast(err.message, 'error'); }
        setPhotoView({ type: 'all' });
    }
    $('sel-fav').addEventListener('click', () => toggleFav(selectedEntries()));
    $('sel-album').addEventListener('click', () => addToAlbum(selectedEntries()));
    $('sel-unalbum').addEventListener('click', () => removeFromAlbum(selectedEntries()));

    function showNewUploads(n) {
        const badge = $('links-badge');
        badge.hidden = !n;
        badge.textContent = n ? `${n} new` : '';
        badge.title = n ? 'Files that people put into your upload links' : '';
    }

    function linkUse(l) {
        const opened = l.opens ? `opened ${l.opens === 1 ? 'once' : `${l.opens} times`}${l.last_opened ? `, last ${ago(l.last_opened)}` : ''}` : 'not opened yet';
        const dl = l.max_downloads ? `${l.downloads || 0} of ${l.max_downloads} downloads` : l.downloads ? `${l.downloads} download${l.downloads === 1 ? '' : 's'}` : '';
        return [opened, dl].filter(Boolean).join(' · ');
    }

    // ── Activity: who added, changed, deleted or shared what (backend hub_activity) ──
    const DID = { upload: 'added', folder: 'made the folder', rename: 'renamed', move: 'moved', copy: 'copied',
        delete: 'deleted', restore: 'got back from the trash', link: 'made a link to', unlink: 'ended the link to',
        share: 'shared', unshare: 'stopped sharing', drop: 'added' };
    function activityRow(e) {
        const who = e.user ? (e.user === me?.user ? 'You' : e.user) : 'Someone with a link';
        const shown = e.names.slice(0, 3).map((n, i) => (e.new?.[i] ? `"${n}" → "${e.new[i]}"` : `"${n}"`)).join(', ');
        const more = e.count > 3 ? ` and ${e.count - 3} more` : '';
        const where = [e.share, ...(e.path ? e.path.split('/') : [])].join(' › ');
        const to = e.to ? ` to ${[e.to.share, ...(e.to.path ? e.to.path.split('/') : [])].join(' › ')}` : e.action === 'drop' ? ' through an upload link' : '';
        return `<div class="trash-row"><div><strong>${esc(who)} ${esc(DID[e.action] || e.action)} ${esc(e.action === 'share' ? `"${e.names[0]}" with ${(e.new || []).join(', ')}` : shown + more)}${esc(to)}</strong>
            <small>${esc(where)} · ${esc(ago(e.at))}</small></div>
            <div><button type="button" class="btn" data-go="${esc(JSON.stringify([e.share, e.path]))}">${icon('folder')}<span class="hide-phone">Open</span></button></div></div>`;
    }
    $('activity-nav').addEventListener('click', async () => {
        closeSide();
        const wrap = $('dialog');
        wrap.hidden = false;
        wrap.innerHTML = '<div class="dialog wide tall"><p>Loading…</p></div>';
        let events = [];
        let error = '';
        try { events = (await api('activity')).events || []; } catch (err) { error = err.message; }
        wrap.innerHTML = `<div class="dialog wide tall"><h2>Activity</h2><p>What was added, changed, deleted or shared lately in the folders you can open, here and from computers connected as a drive. Changes over the Windows network drive are not in it.</p>
            <div class="trash-list">${error ? esc(error) : events.length ? events.map(activityRow).join('') : '<div class="empty" style="padding:30px 0">Nothing happened yet.</div>'}</div>
            <div class="actions"><button type="button" class="btn primary" data-close>Done</button></div></div>`;
        const close = () => { wrap.hidden = true; wrap.innerHTML = ''; };
        wrap.querySelector('[data-close]').onclick = close;
        wrap.onclick = (e) => { if (e.target === wrap) close(); };
        wrap.querySelectorAll('[data-go]').forEach((b) => { b.onclick = () => { const [s2, p2] = JSON.parse(b.dataset.go); close(); go(s2, p2); }; });
    });

    $('links-nav').addEventListener('click', async () => {
        closeSide();
        const wrap = $('dialog');
        wrap.hidden = false;
        const paint = async () => {
            let links = [];
            let error = '';
            try { links = (await api('links')).links || []; } catch (err) { error = err.message; }
            wrap.innerHTML = `<div class="dialog wide tall"><h2>Shared links</h2><p>Links you made. Anyone with a link can open what it points to until it expires or you remove it.</p>
                <div class="trash-list">${error ? esc(error) : links.length ? links.map((l) => `<div class="trash-row"><div><strong>${icon(l.kind === 'folder' ? 'folder' : 'file')} ${esc(l.name)}</strong>
                <small>${l.new_files ? `<strong>${l.new_files} new ${l.new_files === 1 ? 'file' : 'files'}</strong> · ` : ''}${l.mode === 'upload' ? `Upload only${l.max_bytes ? ` (${bytes(l.received || 0)} of ${bytes(l.max_bytes)})` : l.received ? ` (${bytes(l.received)} received)` : ''} · ` : ''}${esc([l.share, ...l.path.split('/').slice(0, -1)].join(' › '))} · ${l.expires_at ? `until ${esc(when(l.expires_at))}` : 'no end date'}${l.has_password ? ' · password' : ''}${l.mode !== 'upload' ? ` · ${linkUse(l)}` : ''}${me?.role === 'admin' && l.owner !== me.user ? ` · by ${esc(l.owner)}` : ''}</small></div>
                <div style="display:flex;gap:6px"><button type="button" class="btn" data-copy="${esc(l.url)}">${icon('copy')}<span class="hide-phone">Copy</span></button><button type="button" class="btn danger" data-del="${esc(l.id)}">Remove</button></div></div>`).join('') : `<div class="empty" style="padding:30px 0">No shared links yet. ${coarse.matches ? 'Tap ⋯ on' : 'Right-click'} a file or folder and choose "Share link".</div>`}</div>
                <div class="actions">${links.some((l) => l.owner === me?.user) ? '<button type="button" class="btn danger" data-end-all>End all my links</button>' : ''}<button type="button" class="btn primary" data-close>Done</button></div></div>`;
            wrap.querySelector('[data-close]').onclick = () => { wrap.hidden = true; wrap.innerHTML = ''; };
            const endAll = wrap.querySelector('[data-end-all]');
            if (endAll) endAll.onclick = async () => {
                const n = links.filter((l) => l.owner === me?.user).length;
                if (!await ask({ title: 'End all your links?', text: `${n === 1 ? 'Your link stops' : `All ${n} of your links stop`} working at once, upload links too. Nothing in your files changes.`, okLabel: 'End all', danger: true })) { wrap.hidden = false; paint(); return; }
                wrap.hidden = false;
                try { const res = await api('links/end-all', { method: 'POST' }); toast(res.removed === 1 ? 'Your link does not work any more.' : `${res.removed} links do not work any more.`); } catch (err) { toast(err.message, 'error'); }
                paint();
            };
            if (links.some((l) => l.new_files)) { api('links/seen', { method: 'POST' }).then(() => showNewUploads(0), () => {}); }
            wrap.querySelectorAll('[data-copy]').forEach((b) => { b.onclick = () => copy(fullUrl(b.dataset.copy)); });
            wrap.querySelectorAll('[data-del]').forEach((b) => { b.onclick = async () => {
                b.disabled = true;
                try { await api(`links/${encodeURIComponent(b.dataset.del)}/delete`, { method: 'POST' }); toast('Link removed. It does not work any more.'); } catch (err) { toast(err.message, 'error'); }
                paint();
            }; });
        };
        wrap.innerHTML = '<div class="dialog wide tall"><p>Loading…</p></div>';
        paint();
    });

    // ── Moving ─────────────────────────────────────────────────────────────
    async function moveTo(list, to, copying) {
        if (to === path && !copying) return;
        try {
            if (copying) toast(list.length === 1 ? `Copying "${list[0].name}"…` : `Copying ${list.length} items…`);
            const res = await api(copying ? 'copy' : 'move', { method: 'POST', json: { share, path, names: list.map((e) => e.name), to } });
            const where = [share, ...(to ? to.split('/') : [])].join(' › ');
            const verb = copying ? 'Copied' : 'Moved';
            toast(res.failed?.length ? res.failed[0] : `${verb} ${res.moved.length === 1 ? `"${res.moved[0]}"` : `${res.moved.length} items`} to ${where}.`, res.failed?.length ? 'error' : '');
            selected = new Set();
            load();
        } catch (err) { toast(err.message, 'error'); }
    }

    function moveDialog(list, copying) {
        const wrap = $('dialog');
        const moving = new Set(list.map((e) => rel(e)));
        let at = path;
        const paint = async () => {
            let folders = [];
            let error = '';
            try {
                folders = ((await api(`list?share=${encodeURIComponent(share)}&path=${encodeURIComponent(at)}`)).entries || [])
                    .filter((e) => e.type === 'folder' && !e.name.startsWith('.'));
            } catch (err) { error = err.message; }
            const parts = at ? at.split('/') : [];
            const crumbs = [`<button type="button" class="crumb" data-to="">${esc(share)}</button>`,
                ...parts.map((p, i) => `<span class="sep">›</span><button type="button" class="crumb" data-to="${esc(parts.slice(0, i + 1).join('/'))}">${esc(p)}</button>`)].join('');
            const what = list.length === 1 ? `"${list[0].name}"` : `${list.length} items`;
            wrap.innerHTML = `<div class="dialog wide tall"><h2>${copying ? 'Copy' : 'Move'} ${esc(what)}</h2>
                <div class="crumbs" style="margin-bottom:8px">${crumbs}</div>
                <div class="trash-list">${error ? esc(error) : folders.length ? folders.map((f) => {
                    const target = at ? `${at}/${f.name}` : f.name;
                    const blocked = moving.has(target);
                    return `<button type="button" class="side-item" data-into="${esc(target)}"${blocked ? ' disabled style="opacity:.45"' : ''}><span class="ic">${icon('folder-fill')}</span><span>${esc(f.name)}</span></button>`;
                }).join('') : '<div class="empty" style="padding:24px 0">No folders here.</div>'}</div>
                <div class="actions"><button type="button" class="btn" data-cancel>Cancel</button>
                <button type="button" class="btn primary" data-here${at === path && !copying ? ' disabled' : ''}>${copying ? 'Copy here' : 'Move here'}</button></div></div>`;
            wrap.querySelectorAll('[data-to]').forEach((b) => { b.onclick = () => { at = b.dataset.to; paint(); }; });
            wrap.querySelectorAll('[data-into]').forEach((b) => { b.onclick = () => { at = b.dataset.into; paint(); }; });
            wrap.querySelector('[data-cancel]').onclick = () => { wrap.hidden = true; wrap.innerHTML = ''; };
            wrap.querySelector('[data-here]').onclick = () => { wrap.hidden = true; wrap.innerHTML = ''; moveTo(list, at, copying); };
        };
        wrap.hidden = false;
        wrap.innerHTML = '<div class="dialog wide tall"><p>Loading…</p></div>';
        paint();
    }

    // Drag items onto a folder (or a folder in the path bar) to move them there.
    const DRAG = 'application/x-alvaos-files';
    let dragging = [];
    $('items').addEventListener('dragstart', (e) => {
        const item = e.target.closest('[data-i]');
        if (!item || access() !== 'write') return;
        const entry = shown[Number(item.dataset.i)];
        if (!selected.has(entry.name)) { selected = new Set([entry.name]); paintSelection(); }
        dragging = selectedEntries();
        e.dataTransfer.setData(DRAG, dragging.map((x) => x.name).join('\n'));
        e.dataTransfer.effectAllowed = 'move';
    });
    $('items').addEventListener('dragend', () => { dragging = []; document.querySelectorAll('.drop-target').forEach((x) => x.classList.remove('drop-target')); });
    function dropTarget(e) {
        if (!Array.from(e.dataTransfer?.types || []).includes(DRAG)) return null;
        const folder = e.target.closest('[data-i]');
        if (folder) {
            const entry = shown[Number(folder.dataset.i)];
            if (entry.type !== 'folder' || dragging.some((d) => d.name === entry.name)) return null;
            return { el: folder, to: rel(entry) };
        }
        const crumb = e.target.closest('.crumb[data-path]');
        if (crumb && crumb.dataset.path !== path) return { el: crumb, to: crumb.dataset.path };
        return null;
    }
    ['items', 'crumbs'].forEach((id) => {
        $(id).addEventListener('dragover', (e) => {
            const t = dropTarget(e);
            document.querySelectorAll('.drop-target').forEach((x) => { if (!t || x !== t.el) x.classList.remove('drop-target'); });
            if (!t) return;
            e.preventDefault();
            e.dataTransfer.dropEffect = 'move';
            t.el.classList.add('drop-target');
        });
        $(id).addEventListener('drop', (e) => {
            const t = dropTarget(e);
            if (!t) return;
            e.preventDefault();
            e.stopPropagation();
            t.el.classList.remove('drop-target');
            const list = dragging.length ? dragging : selectedEntries();
            dragging = [];
            moveTo(list, t.to);
        });
    });

    // ── Trash ──────────────────────────────────────────────────────────────
    // The trash of a shared folder, shown like a folder (in the main area):
    // what was deleted, where from and when, and "Put back".
    let inTrash = null;          // the shared folder whose trash is shown
    let trashItems = [];
    $('trash-nav').addEventListener('click', () => showTrash(share));
    async function showTrash(forShare) {
        leaveView();
        leavePhotos();
        closeSide();
        searchId++;
        found = null;
        selected = new Set();
        inTrash = forShare;
        renderChips();
        $('search').value = '';
        document.querySelectorAll('.side-item').forEach((b) => b.classList.toggle('active', b.id === 'trash-nav'));
        $('new-btn').hidden = true;
        $('crumbs').innerHTML = '<span class="crumb">Trash</span>';
        $('items').className = 'items list trash';
        $('items').innerHTML = '<div class="empty">Looking in the trash…</div>';
        paintSelection();
        let items = [];
        try { items = (await api(`trash?share=${encodeURIComponent(forShare)}`)).items || []; } catch (err) { toast(err.message, 'error'); }
        if (inTrash !== forShare) return;
        trashItems = items;
        paintTrash();
    }
    function paintTrash() {
        const forShare = inTrash;
        const q = $('search').value.trim().toLowerCase();
        const list = trashItems.filter((it) => !q || String(it.name).toLowerCase().includes(q));
        const own = (me?.shares || []).filter((s) => !s.from);
        const canWrite = (me?.shares || []).find((s) => s.name === forShare)?.access === 'write';
        const items = $('items');
        items.className = 'items list trash';
        items.innerHTML = `<div class="results-head trash-head">${icon('trash').replace('<svg', '<svg width="16" height="16"')}<span>Trash of</span>
            ${own.length > 1 ? `<span class="scope" role="group" aria-label="Which shared folder">${own.map((s) => `<button type="button" data-trash-share="${esc(s.name)}" aria-pressed="${s.name === forShare}">${esc(s.name)}</button>`).join('')}</span>` : `<strong>${esc(forShare)}</strong>`}
            ${me?.role === 'admin' && trashItems.length ? '<button type="button" class="btn danger" data-empty>Empty trash</button>' : ''}</div>`
            + (list.length ? list.map((it) => {
                const k = kindOf(it);
                const size = it.type === 'file' ? bytes(it.size_bytes) : '';
                const from = [forShare, ...(it.folder ? it.folder.split('/') : [])].join(' › ');
                return `<div class="row"><span class="ricon kind-${k}">${icon(k === 'folder' ? 'folder-fill' : k)}</span>
                    <div class="rtext"><div class="rname">${esc(it.name)}</div><div class="rsub">From ${esc(from)}${it.from_network ? ' · deleted from a computer' : ''}<span class="only-phone">&nbsp;·&nbsp;${esc(when(it.deleted_at))}</span></div></div>
                    <span class="rsize">${esc(size)}</span><span class="rdate">${esc(when(it.deleted_at))}</span>
                    ${canWrite ? `<button type="button" class="btn" data-restore="${esc(it.id)}">${icon('undo')}<span class="hide-phone">Put back</span></button>` : '<span></span>'}</div>`;
            }).join('')
            : `<div class="empty">${icon('trash')}<strong>${q ? 'Nothing found' : 'The trash is empty'}</strong>${q ? `Nothing in the trash is called "${esc(q)}".` : 'Deleted files and folders stay here for 30 days, also what was deleted from a computer over the network.'}</div>`);
        paintIcons(items);
        items.querySelectorAll('[data-trash-share]').forEach((b) => { b.onclick = () => showTrash(b.dataset.trashShare); });
        items.querySelectorAll('[data-restore]').forEach((b) => { b.onclick = async () => {
            b.disabled = true;
            try { const r = await api('trash/restore', { method: 'POST', json: { share: forShare, id: b.dataset.restore } }); toast(`"${r.name}" is back where it was.`); } catch (err) { toast(err.message, 'error'); }
            showTrash(forShare);
        }; });
        const empty = items.querySelector('[data-empty]');
        if (empty) empty.onclick = async () => {
            const yes = await ask({ title: `Empty the trash of ${forShare}?`, text: 'Everything in it is gone for good. This cannot be undone.', okLabel: 'Empty trash', danger: true });
            if (!yes) return;
            try { await api('trash/empty', { method: 'POST', json: { share: forShare } }); } catch (err) { toast(err.message, 'error'); }
            showTrash(forShare);
        };
        $('status').textContent = trashItems.length ? `${trashItems.length} item${trashItems.length === 1 ? '' : 's'} in the trash · kept for 30 days` : '';
    }

    // ── Upload ─────────────────────────────────────────────────────────────
    const uploads = [];
    function paintUploads() {
        const live = uploads.filter((u) => !u.hideAt || u.hideAt > Date.now());
        $('uploads').hidden = !live.length;
        $('uploads').innerHTML = live.map((u) => `<div class="up-row ${u.state}"><div class="up-name"><span>${esc(u.name)}</span><span>${esc(u.label)}</span>${u.state === 'failed' ? `<button type="button" class="up-close" data-up="${uploads.indexOf(u)}" aria-label="Close">×</button>` : ''}</div><div class="up-bar"><span style="width:${u.pct}%"></span></div></div>`).join('');
        $('uploads').querySelectorAll('[data-up]').forEach((b) => { b.onclick = () => { uploads[Number(b.dataset.up)].hideAt = 1; paintUploads(); }; });
    }
    // Big files go in pieces. When the connection drops, the NAS says how much
    // it has, and the upload continues from there.
    const PIECE = 16 * 1024 * 1024;
    const q = (t, name, extra) => new URLSearchParams({ share: t.share, path: t.path, name, ...(extra || {}) });

    function sendPiece(t, file, offset, onProgress) {
        return new Promise((resolve, reject) => {
            const blob = file.slice(offset, Math.min(file.size, offset + PIECE));
            const xhr = new XMLHttpRequest();
            xhr.open('POST', `/api/upload/piece?${q(t, file.name, { offset: String(offset) })}`);
            xhr.setRequestHeader('X-AlvaOS-Files', '1');
            xhr.setRequestHeader('Content-Type', 'application/octet-stream');
            xhr.upload.onprogress = (e) => { if (e.lengthComputable) onProgress(offset + e.loaded); };
            xhr.onload = () => {
                let data = {};
                try { data = JSON.parse(xhr.responseText || '{}'); } catch (_e) { /* not JSON */ }
                if (xhr.status >= 200 && xhr.status < 300) resolve(Number(data.size));
                else { const err = new Error(data.error || 'Did not upload'); err.retry = xhr.status >= 500 || xhr.status === 0; reject(err); }
            };
            xhr.onerror = () => { const err = new Error('Connection lost'); err.retry = true; reject(err); };
            xhr.send(blob);
        });
    }

    // One upload. With `group` (a whole folder) it updates the folder's one
    // row instead of adding its own.
    async function uploadOne(file, t, group) {
        const u = group || { name: file.name, pct: 0, state: '', label: 'Waiting…' };
        if (!group) uploads.push(u);
        paintUploads();
        const finish = (state, label) => {
            if (group) {
                group.done += 1;
                if (state !== 'done') group.failed += 1;
                return state === 'done';
            }
            Object.assign(u, { state, label, pct: 100, hideAt: state === 'done' ? Date.now() + 4000 : 0 });
            paintUploads();
            if (state === 'done') setTimeout(paintUploads, 4100);
            return state === 'done';
        };
        const progress = (sent) => {
            const pct = file.size ? Math.min(100, Math.round((sent / file.size) * 100)) : 100;
            if (group) {
                group.pct = Math.round(((group.done + pct / 100) / group.total) * 100);
                group.label = `${group.done + 1} of ${group.total} · ${pct}%`;
            } else {
                u.pct = pct;
                u.label = `${pct}%`;
            }
            paintUploads();
        };
        try {
            // A leftover from an earlier, unrelated attempt must not be continued.
            await api('upload/abort', { method: 'POST', json: { share: t.share, path: t.path, name: file.name } });
            let offset = 0;
            let tries = 0;
            let first = true;   // an empty file is one empty piece
            while (first || offset < file.size) {
                try {
                    offset = await sendPiece(t, file, offset, progress);
                    first = false;
                    tries = 0;
                } catch (err) {
                    if (!err.retry || tries >= 6) throw err;
                    tries += 1;
                    u.label = `Connection lost, trying again (${tries})…`;
                    paintUploads();
                    await new Promise((r) => setTimeout(r, Math.min(30000, 1500 * 2 ** tries)));
                    offset = Number((await api(`upload/status?${q(t, file.name)}`)).size) || 0;
                    first = false;
                }
            }
            await api('upload/finish', { method: 'POST', json: { share: t.share, path: t.path, name: file.name, size: file.size, modified: file.lastModified } });
            return finish('done', 'Done');
        } catch (err) {
            api('upload/abort', { method: 'POST', json: { share: t.share, path: t.path, name: file.name } }).catch(() => {});
            return finish('failed', err.message || 'Did not upload');
        }
    }

    // Photos: pictures and videos from this device into the own photos folder "Uploads".
    $('photo-input').addEventListener('change', async (e) => {
        const files = [...e.target.files];
        e.target.value = '';
        const own = (foundInfo.sources || []).find((src) => src.own);
        if (!files.length || !own) return;
        const t = { share: own.share, path: join(own.path, 'Uploads') };
        try {
            await api('mkdir', { method: 'POST', json: { share: t.share, path: own.path, name: 'Uploads' } });
        } catch (err) {
            if (!/already there/.test(err.message)) { toast(err.message, 'error'); return; }
        }
        let ok = 0;
        for (const f of files) if (await uploadOne(f, t)) ok += 1;
        if (ok) { toast(`${ok} ${ok === 1 ? 'file' : 'files'} added to your photos.`); if (current === 'photos') showPhotos(); }
    });

    async function uploadFiles(files) {
        if (!files.length) return;
        if (access() !== 'write') { toast(`You can only look at "${share}".`, 'error'); return; }
        const t = { share, path };
        let ok = 0;
        for (const f of files) if (await uploadOne(f, t)) ok += 1;
        if (ok && t.share === share && t.path === path) load();
    }

    // Whole folders: dropped (the browser reads their tree) or chosen with
    // "Upload a folder". The folders are made first, then the files go one
    // after the other like any upload, with one row per folder.
    const JUNK = new Set(['.DS_Store', 'Thumbs.db', 'desktop.ini']);
    const join = (...parts) => parts.filter(Boolean).join('/');

    async function readTree(entry, prefix, out) {
        if (entry.isFile) {
            if (!JUNK.has(entry.name)) out.files.push({ file: await new Promise((res, rej) => entry.file(res, rej)), dir: prefix });
            return;
        }
        if (!entry.isDirectory) return;
        const dir = join(prefix, entry.name);
        out.dirs.add(dir);
        const reader = entry.createReader();
        for (;;) {   // readEntries answers in batches until it is empty
            const batch = await new Promise((res, rej) => reader.readEntries(res, rej));
            if (!batch.length) break;
            for (const child of batch) await readTree(child, dir, out);
        }
    }

    async function makeDirs(t, dirs) {
        for (const dir of [...dirs].sort((a, b) => a.split('/').length - b.split('/').length)) {
            const parts = dir.split('/');
            try {
                await api('mkdir', { method: 'POST', json: { share: t.share, path: join(t.path, ...parts.slice(0, -1)), name: parts[parts.length - 1] } });
            } catch (err) {
                if (!/already there/.test(err.message)) throw new Error(`${dir}: ${err.message}`);
            }
        }
    }

    async function uploadTree(tree) {
        if (access() !== 'write') { toast(`You can only look at "${share}".`, 'error'); return; }
        const t = { share, path };
        const tops = new Set([...tree.dirs].map((d) => d.split('/')[0]));
        const group = { name: tops.size === 1 ? [...tops][0] : `${tops.size} folders`, pct: 0, state: '',
            label: 'Making the folders…', done: 0, failed: 0, total: tree.files.length };
        uploads.push(group);
        paintUploads();
        try {
            await makeDirs(t, tree.dirs);
            for (const { file, dir } of tree.files) await uploadOne(file, { share: t.share, path: join(t.path, dir) }, group);
            Object.assign(group, group.failed
                ? { state: 'failed', label: `${group.failed} of ${group.total} files did not upload` }
                : { state: 'done', label: `${group.total} file${group.total === 1 ? '' : 's'} · Done` });
        } catch (err) {
            Object.assign(group, { state: 'failed', label: err.message });
        }
        Object.assign(group, { pct: 100, hideAt: group.state === 'done' ? Date.now() + 5000 : 0 });
        paintUploads();
        if (group.state === 'done') setTimeout(paintUploads, 5100);
        if (t.share === share && t.path === path) load();
    }

    $('file-input').addEventListener('change', (e) => { uploadFiles(Array.from(e.target.files || [])); e.target.value = ''; });
    $('folder-input').addEventListener('change', (e) => {
        const tree = { files: [], dirs: new Set() };
        for (const file of Array.from(e.target.files || [])) {
            const parts = (file.webkitRelativePath || file.name).split('/');
            const dir = parts.slice(0, -1).join('/');
            for (let i = 1; i < parts.length; i += 1) tree.dirs.add(parts.slice(0, i).join('/'));
            if (!JUNK.has(file.name)) tree.files.push({ file, dir });
        }
        e.target.value = '';
        if (tree.files.length || tree.dirs.size) uploadTree(tree);
    });
    let depth = 0;
    const content = $('content');
    const hasFiles = (e) => Array.from(e.dataTransfer?.types || []).includes('Files');
    content.addEventListener('dragenter', (e) => {
        if (!hasFiles(e) || access() !== 'write') return;
        e.preventDefault();
        depth += 1;
        $('drop-text').textContent = `Drop to upload to ${[share, ...(path ? path.split('/') : [])].join(' › ')}`;
        $('drop').hidden = false;
    });
    content.addEventListener('dragover', (e) => { if (hasFiles(e)) e.preventDefault(); });
    content.addEventListener('dragleave', () => { depth = Math.max(0, depth - 1); if (!depth) $('drop').hidden = true; });
    content.addEventListener('drop', async (e) => {
        if (!hasFiles(e)) return;
        e.preventDefault();
        depth = 0;
        $('drop').hidden = true;
        // Folders only show up as entries; read them before the drop is gone.
        const entries = Array.from(e.dataTransfer.items || []).map((i) => (i.webkitGetAsEntry ? i.webkitGetAsEntry() : null));
        if (!entries.some((x) => x && x.isDirectory)) { uploadFiles(Array.from(e.dataTransfer.files || [])); return; }
        const tree = { files: [], dirs: new Set() };
        try {
            for (const entry of entries) if (entry) await readTree(entry, '', tree);
        } catch (err) { toast(`The folder could not be read: ${err.message}`, 'error'); return; }
        uploadTree(tree);
    });

    // ── Viewer ─────────────────────────────────────────────────────────────
    let viewing = -1;
    const viewable = (e) => e.type === 'file' && ['image', 'video', 'audio'].some((k) => VIEW[k].test(e.name));
    async function showViewer(entry, kind) {
        viewing = shown.indexOf(entry);
        $('viewer-title').textContent = entry.name;
        $('viewer-body').innerHTML = '<div>Loading…</div>';
        $('viewer').hidden = false;
        $('viewer-prev').hidden = neighbour(-1) < 0;
        $('viewer-next').hidden = neighbour(1) < 0;
        $('viewer-download').onclick = () => download([entry]);
        $('viewer-edit').hidden = true;
        $('viewer-save').hidden = true;
        paintViewerFav();
        editing = null;
        window.hubZoom?.reset();
        if (kind === 'image' && showPicture(entry)) return;
        try {
            const url = await link(entry, true);
            if (shown[viewing] !== entry) return;
            if (entry.shared && kind === 'video') $('viewer-body').innerHTML = `<video src="${esc(url)}" controls autoplay playsinline preload="metadata"></video>`;
            else if (kind === 'image') { $('viewer-body').innerHTML = `<img class="vimg" src="${esc(url)}" alt="${esc(entry.name)}">`; window.hubZoom?.attach($('viewer-body').querySelector('img')); }
            else if (kind === 'video') showVideo(entry, url);
            else if (kind === 'audio') $('viewer-body').innerHTML = `<audio src="${esc(url)}" controls autoplay></audio>`;
            else {
                const text = await (await fetch(url)).text();
                const pre = document.createElement('pre');
                pre.textContent = text;
                $('viewer-body').replaceChildren(pre);
                // Plain text can be changed here (up to 1 MB); the old one goes to the trash.
                $('viewer-edit').hidden = !(access() === 'write' && !found && entry.size_bytes <= 1024 * 1024);
                $('viewer-edit').onclick = () => editText(entry, text);
            }
        } catch (err) {
            $('viewer-body').textContent = err.message;
        }
    }
    // A photo: the NAS's screen-size copy (a few hundred KB instead of many MB). The small thumbnail
    // the grid already has stands in until it is there. The original is fetched when someone zooms in.
    const SMALL_PICTURE = 400 * 1024;
    const previewSrc = (e) => (e.shared ? thumbSrc(e, true)
        : `/api/preview?${new URLSearchParams({ share: sh(e), path: rel(e), v: e.modified_at || '' })}`);
    const needsPreview = (e) => !/\.gif$/i.test(e.name) && (PREVIEW_IMAGE.test(e.name) || (Number(e.size_bytes) || 0) > SMALL_PICTURE || !e.size_bytes);
    function showPicture(entry) {
        if (!needsPreview(entry)) { preloadNear(); return false; }
        const body = $('viewer-body');
        body.innerHTML = `<img class="vimg fill" src="${esc(thumbSrc(entry))}" alt="${esc(entry.name)}">`;
        const img = body.querySelector('img');
        const stale = () => !img.isConnected || shown[viewing] !== entry;
        const full = new Image();
        full.onload = () => {
            if (stale()) return;
            img.src = full.src;
            img.dataset.state = 'preview';
            const original = PREVIEW_IMAGE.test(entry.name) ? null : () => link(entry, true);
            window.hubZoom?.attach(img, original);
            preloadNear();
        };
        full.onerror = async () => {
            if (stale()) return;
            if (!PREVIEW_IMAGE.test(entry.name)) {          // no copy to be had: the file itself
                try { img.src = await link(entry, true); window.hubZoom?.attach(img); return; } catch (_e) { /* the note below */ }
            }
            body.innerHTML = `<div class="viewer-note"><strong>This picture cannot be shown here</strong><span>${me?.features?.heif === false ? 'This NAS cannot open HEIC pictures yet. ' : ''}Download it to open it on your device.</span><button type="button" class="btn primary" id="viewer-note-dl">${icon('download')}Download</button></div>`;
            $('viewer-note-dl').onclick = () => download([entry]);
        };
        full.src = previewSrc(entry);
        return true;
    }
    // The pictures before and after are fetched ahead, so swiping shows them at once.
    function preloadNear() {
        [1, -1].forEach((d) => {
            const i = neighbour(d);
            const e = i >= 0 ? shown[i] : null;
            if (e && VIEW.image.test(e.name) && needsPreview(e)) new Image().src = previewSrc(e);
        });
    }

    // A video: played from the NAS as it is when the browser knows the format; if not (an AVI,
    // HEVC from an iPhone, …) the NAS makes a copy that plays everywhere, once, when asked.
    async function showVideo(entry, url) {
        const body = $('viewer-body');
        const stale = () => shown[viewing] !== entry || $('viewer').hidden;
        const q = new URLSearchParams({ share: sh(entry), path: rel(entry), v: entry.modified_at || '' });
        const play = (src, onError) => {
            body.innerHTML = `<video src="${esc(src)}" controls autoplay playsinline preload="metadata"></video>`;
            if (onError) body.querySelector('video').addEventListener('error', onError, { once: true });
        };
        const note = (head, text, buttons = '') => {
            body.innerHTML = `<div class="viewer-note"><strong>${esc(head)}</strong><span>${esc(text)}</span><div class="viewer-note-actions">${buttons}</div></div>`;
            paintIcons(body);
        };
        const downloadBtn = `<button type="button" class="btn" data-note="download">${icon('download')}Download</button>`;
        const wire = (convert) => {
            body.querySelector('[data-note=download]')?.addEventListener('click', () => download([entry]));
            body.querySelector('[data-note=convert]')?.addEventListener('click', convert);
        };
        const watch = async () => {
            for (;;) {
                if (stale()) return;
                let st;
                try { st = await api(`video?${q}`); } catch (err) { note('The video could not be converted', err.message, downloadBtn); wire(); return; }
                if (st.state === 'ready') { play(st.url); return; }
                if (st.state === 'failed') { note('The video could not be converted', st.error || 'Something went wrong.', downloadBtn); wire(); return; }
                note(st.state === 'queued' ? 'Waiting to convert this video…' : `Converting this video… ${st.percent}%`,
                    'It plays here as soon as it is ready. You can close this and come back: the NAS keeps going.');
                await new Promise((r) => setTimeout(r, 1500));
            }
        };
        const needConvert = async () => {
            if (stale()) return;
            let st;
            try { st = await api(`video?${q}`); } catch (err) { note('This video cannot be played here', err.message, downloadBtn); wire(); return; }
            if (st.state === 'ready') { play(st.url); return; }
            if (st.state === 'queued' || st.state === 'working') { watch(); return; }
            if (!st.ffmpeg) {
                note('This video cannot be played in the browser', 'Its format needs a converter that is not installed on this NAS (ffmpeg). Download it to play it on your device.', downloadBtn);
                wire();
                return;
            }
            note('This video cannot be played in the browser as it is', 'The NAS can make a copy that plays here. It takes a while, once; the original stays as it is.',
                `<button type="button" class="btn primary" data-note="convert">${icon('refresh')}Make a copy that plays here</button>${downloadBtn}`);
            wire(async () => {
                try { await api('video/convert', { method: 'POST', json: { share: sh(entry), path: rel(entry), v: entry.modified_at || '' } }); } catch (err) { toast(err.message, 'error'); return; }
                watch();
            });
        };
        if (NATIVE_VIDEO.test(entry.name)) play(url, needConvert);
        else needConvert();
    }

    function neighbour(step) {
        for (let i = viewing + step; i >= 0 && i < shown.length; i += step) if (viewable(shown[i])) return i;
        return -1;
    }
    function step(d) { const i = neighbour(d); if (i >= 0) showViewer(shown[i], Object.keys(VIEW).find((k) => VIEW[k].test(shown[i].name))); }
    let editing = null;   // {entry, text} while a text file is being changed
    function editText(entry, text) {
        const area = document.createElement('textarea');
        area.value = text;
        area.spellcheck = false;
        area.setAttribute('aria-label', `Text of ${entry.name}`);
        $('viewer-body').replaceChildren(area);
        $('viewer-edit').hidden = true;
        $('viewer-save').hidden = false;
        $('viewer-prev').hidden = true;
        $('viewer-next').hidden = true;
        editing = { entry, text };
        area.focus();
    }
    async function saveText() {
        if (!editing) return;
        const { entry } = editing;
        const value = $('viewer-body').querySelector('textarea').value;
        const t = { share, path };
        const file = new File([value], entry.name, { type: 'text/plain' });
        $('viewer-save').disabled = true;
        try {
            await api('upload/abort', { method: 'POST', json: { share: t.share, path: t.path, name: file.name } });
            await sendPiece(t, file, 0, () => {});
            await api('upload/finish', { method: 'POST', json: { share: t.share, path: t.path, name: file.name, size: file.size, replace: true } });
            editing = null;
            toast(`Saved "${entry.name}". The old one is in the trash.`);
            closeViewer();
            load();
        } catch (err) {
            api('upload/abort', { method: 'POST', json: { share: t.share, path: t.path, name: file.name } }).catch(() => {});
            toast(err.message, 'error');
        } finally {
            $('viewer-save').disabled = false;
        }
    }
    $('viewer-save').addEventListener('click', saveText);
    function closeViewer() {
        if (editing && $('viewer-body').querySelector('textarea')?.value !== editing.text
            && !window.confirm('Close without saving your changes?')) return;
        editing = null;
        $('viewer').hidden = true; $('viewer-body').innerHTML = ''; viewing = -1;
        window.hubZoom?.reset();
    }
    $('viewer-close').addEventListener('click', closeViewer);
    $('viewer-prev').addEventListener('click', () => step(-1));
    $('viewer-next').addEventListener('click', () => step(1));

    // ── Keyboard ───────────────────────────────────────────────────────────
    document.addEventListener('keydown', (e) => {
        if (!$('viewer').hidden) {
            if (editing && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); saveText(); return; }
            if (e.key === 'Escape') closeViewer();
            if (editing) return;   // arrows move the cursor in the text
            if (e.key === 'ArrowLeft') step(-1);
            if (e.key === 'ArrowRight') step(1);
            return;
        }
        if (!$('dialog').hidden || $('app').hidden || VIEWS[current]) return;
        if (e.target.closest('input, textarea')) { if (e.key === 'Escape') e.target.blur(); return; }
        const sel = selectedEntries();
        if (e.key === 'Escape' && found && !selected.size) clearSearch();
        else if (e.key === 'Escape') { hideMenus(); selected = new Set(); paintSelection(); }
        else if (e.key === 'Enter' && sel.length === 1) open(sel[0]);
        else if ((e.key === 'Delete' || (e.key === 'Backspace' && e.metaKey)) && sel.length && access() === 'write') remove(sel);
        else if (e.key === 'F2' && sel.length === 1 && access() === 'write') { e.preventDefault(); rename(sel[0]); }
        else if (e.key === 'Backspace' || (e.altKey && e.key === 'ArrowUp')) { e.preventDefault(); if (found) clearSearch(); else up(); }
        else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') { e.preventDefault(); selected = new Set(shown.map(keyOf)); paintSelection(); }
        else if (['ArrowRight', 'ArrowLeft', 'ArrowDown', 'ArrowUp'].includes(e.key) && shown.length) {
            e.preventDefault();
            const cols = view === 'grid' ? Math.max(1, Math.round($('items').clientWidth / ($('items').firstElementChild?.offsetWidth || 150))) : 1;
            const delta = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: cols, ArrowUp: -cols }[e.key];
            const next = Math.max(0, Math.min(shown.length - 1, (anchor < 0 ? -delta : anchor) + delta));
            select(next, e.shiftKey ? { shiftKey: true } : null);
            if (!e.shiftKey) anchor = next;
            $('items').querySelector(`[data-i="${next}"]`)?.scrollIntoView({ block: 'nearest' });
        }
    });

    // ── The Hub's app bar ──────────────────────────────────────────────────
    // Which apps this person sees comes from the server (hub_apps.py); the
    // admin turns them on and off. With one app the bar stays hidden.
    let hubApps = [];
    // Everything the person may open from the bar: the Hub's own apps and the App Store apps shown to them.
    function railItems() {
        hubApps = ((me.hub && me.hub.apps) || []).filter((a) => !a.feature);
        const store = (me.hub && me.hub.store) || [];
        return [...hubApps.map((a) => ({ id: a.id, name: a.name, icon: a.icon, kind: 'app' })),
            ...store.map((a) => ({ id: `store:${a.id}`, name: a.name, kind: 'store', tile: a }))];
    }
    // What is in the side bar and what is under "More": the person's own choice (kept on the NAS), else the
    // Hub's own apps in the bar and the App Store apps under "More".
    function railLayout() {
        const items = railItems();
        const byId = Object.fromEntries(items.map((i) => [i.id, i]));
        const bar = me.prefs && Array.isArray(me.prefs.bar) ? me.prefs.bar.filter((id) => byId[id]) : null;
        let pinned = bar && bar.length ? bar : items.filter((i) => i.kind === 'app').map((i) => i.id);
        if (!pinned.length && items.length) pinned = [items[0].id];
        return { pinned: pinned.map((id) => byId[id]), more: items.filter((i) => !pinned.includes(i.id)), all: items };
    }
    const railButton = (i) => i.kind === 'app'
        ? `<button type="button" class="rail-app" data-app="${esc(i.id)}">${icon(i.icon)}<span>${esc(i.name)}</span></button>`
        : `<button type="button" class="rail-app" data-store="${esc(i.tile.id)}" title="${esc(i.name)}"><span class="rail-letter" aria-hidden="true">${esc(i.name.charAt(0).toUpperCase())}</span><span>${esc(i.name)}</span></button>`;
    function renderRail() {
        hubApps = ((me.hub && me.hub.apps) || []).filter((a) => !a.feature);
        const rail = $('rail');
        const { pinned, more, all } = railLayout();
        if (all.length < 2) {
            rail.hidden = true;
            $('app').classList.remove('with-rail');
            return;
        }
        rail.innerHTML = `<img class="rail-logo" src="hub.svg" alt="" title="${esc((me.hub && me.hub.name) || 'AlvaOS Hub')}">`
            + pinned.map(railButton).join('')
            + (more.length ? `<span class="rail-gap" aria-hidden="true"></span><button type="button" class="rail-app" id="rail-store" aria-haspopup="menu" aria-expanded="false">${icon('apps')}<span>More</span></button>
                <div class="menu store-menu" id="store-menu" hidden role="menu" aria-label="More apps">${more.map((i) => i.kind === 'app'
        ? `<button type="button" role="menuitem" data-more-app="${esc(i.id)}"><span class="store-letter" aria-hidden="true">${icon(i.icon)}</span><span class="store-name">${esc(i.name)}</span></button>`
        : `<button type="button" role="menuitem" data-more-store="${esc(i.tile.id)}"><span class="store-letter" aria-hidden="true">${esc(i.name.charAt(0).toUpperCase())}</span><span class="store-name">${esc(i.name)}<small>${i.tile.embed_port ? 'Opens in this window' : 'Opens in a new tab'}</small></span></button>`).join('')}</div>` : '')
            + `<button type="button" class="rail-app rail-custom" id="rail-custom" title="Choose what is in the side bar">${icon('sliders')}<span>Customize</span></button>`;
        rail.hidden = false;
        $('app').classList.add('with-rail');
        rail.querySelectorAll('[data-app]').forEach((b) => b.addEventListener('click', () => openApp(b.dataset.app)));
        rail.querySelectorAll('[data-store]').forEach((b) => b.addEventListener('click', () => openStoreApp(b.dataset.store)));
        $('rail-custom').addEventListener('click', customizeRail);
        const storeBtn = $('rail-store');
        if (storeBtn) {
            const menu = $('store-menu');
            menu.querySelectorAll('[data-more-app]').forEach((b) => b.addEventListener('click', () => { hideMenus(); openApp(b.dataset.moreApp); }));
            menu.querySelectorAll('[data-more-store]').forEach((b) => b.addEventListener('click', () => { hideMenus(); openStoreApp(b.dataset.moreStore); }));
            storeBtn.addEventListener('click', (e) => {
                e.stopPropagation();
                const opening = menu.hidden;
                hideMenus();
                menu.hidden = !opening;
                storeBtn.setAttribute('aria-expanded', String(opening));
                // Beside the button in the rail on the left; above the bar on a phone (CSS).
                const box = storeBtn.getBoundingClientRect();
                const side = getComputedStyle(rail).flexDirection === 'column';
                menu.style.left = side ? `${box.right + 8}px` : '';
                menu.style.top = side ? `${Math.max(8, Math.min(box.top, innerHeight - menu.offsetHeight - 8))}px` : '';
                menu.style.bottom = side ? 'auto' : '';
                if (opening) menu.querySelector('button')?.focus();
            });
        }
        markRail();
    }

    // The window of an App Store app: the app on the proxy port of the NAS (embed_proxy.py) in a frame, so the
    // app opens inside the Hub, also in the AlvaOS apps. Apps the admin did not set up for the window, and a
    // Hub on https (the browser shows no plain http page inside it), open in a new tab.
    const embedUrl = (a) => `http://${location.hostname}:${a.embed_port}${a.path || '/'}`;
    function openStoreApp(id) {
        const tile = ((me.hub && me.hub.store) || []).find((a) => a.id === id);
        if (!tile) return;
        if (!tile.embed_port || location.protocol === 'https:') {
            if (tile.embed_port) toast(`${tile.name} opens in a new tab: this page is on https, and the app is not.`);
            window.open(storeUrl(tile), '_blank', 'noopener');
            return;
        }
        inTrash = null;
        closeSide();
        leaveView();
        current = `store:${tile.id}`;
        const view = $('appwin-view');
        view.hidden = false;
        view.innerHTML = `<div class="appwin-bar"><strong>${esc(tile.name)}</strong><span class="appwin-spacer"></span>
            <button type="button" class="btn" data-reload title="Load it again">${icon('refresh')}<span class="hide-phone">Reload</span></button>
            <a class="btn" href="${esc(embedUrl(tile))}" target="_blank" rel="noopener" title="If the app does not show here">${icon('open')}<span class="hide-phone">New tab</span></a></div>
            <iframe class="appwin-frame" title="${esc(tile.name)}" src="${esc(embedUrl(tile))}" allow="fullscreen; autoplay; clipboard-read; clipboard-write; picture-in-picture"></iframe>`;
        $('app').classList.add('in-view');
        view.querySelector('[data-reload]').addEventListener('click', () => { view.querySelector('iframe').src = embedUrl(tile); });
        markRail();
    }

    // What is in the side bar and in which order: per person, kept on the NAS (so the phone has it too).
    function customizeRail() {
        const { pinned, more } = railLayout();
        let order = [...pinned, ...more].map((i) => ({ id: i.id, name: i.name, kind: i.kind, icon: i.icon, on: pinned.includes(i) }));
        const wrap = $('dialog');
        const paint = () => {
            wrap.innerHTML = `<div class="dialog wide"><h2>${IN_APP ? 'Your bar' : 'Your side bar'}</h2>
                <p>${IN_APP ? 'Choose which apps come first in the bar, and in which order.' : 'Choose what is in the side bar and in which order. The rest is under "More".'} This is only for you.</p>
                <ul class="rail-edit">${order.map((o, n) => `<li class="${o.on ? 'on' : ''}">
                    <span class="re-ic">${o.kind === 'app' ? icon(o.icon) : esc(o.name.charAt(0).toUpperCase())}</span>
                    <span class="re-name">${esc(o.name)}${o.kind === 'store' ? '<small>App</small>' : ''}</span>
                    <button type="button" class="icon-btn" data-up="${n}" aria-label="Move ${esc(o.name)} up"${n === 0 ? ' disabled' : ''}>${icon('up')}</button>
                    <button type="button" class="icon-btn" data-down="${n}" aria-label="Move ${esc(o.name)} down"${n === order.length - 1 ? ' disabled' : ''}>${icon('down')}</button>
                    <label class="re-switch" title="In the side bar"><input type="checkbox" data-on="${n}"${o.on ? ' checked' : ''} aria-label="${esc(o.name)} in the side bar"><span class="re-slider"></span></label></li>`).join('')}</ul>
                <div class="notice" id="re-error"></div>
                <div class="actions"><button type="button" class="btn ghost" id="re-reset">Back to the default</button><span class="grow"></span>
                    <button type="button" class="btn" data-cancel>Cancel</button><button type="button" class="btn primary" id="re-save">Save</button></div></div>`;
            wrap.hidden = false;
            wrap.querySelector('[data-cancel]').onclick = close;
            wrap.querySelectorAll('[data-up]').forEach((b) => { b.onclick = () => { const n = Number(b.dataset.up); [order[n - 1], order[n]] = [order[n], order[n - 1]]; paint(); }; });
            wrap.querySelectorAll('[data-down]').forEach((b) => { b.onclick = () => { const n = Number(b.dataset.down); [order[n + 1], order[n]] = [order[n], order[n + 1]]; paint(); }; });
            wrap.querySelectorAll('[data-on]').forEach((b) => { b.onchange = () => { order[Number(b.dataset.on)].on = b.checked; paint(); }; });
            $('re-save').onclick = () => save({ bar: order.filter((o) => o.on).map((o) => o.id) });
            $('re-reset').onclick = () => save({ bar: null });
        };
        const close = () => { wrap.hidden = true; wrap.innerHTML = ''; wrap.onclick = null; };
        const save = async (body) => {
            try {
                const got = await api('prefs', { method: 'POST', json: body });
                me.prefs = { bar: got.bar };
                close();
                renderRail();
                toast(got.bar ? 'Your side bar is saved.' : 'Back to the default side bar.');
            } catch (err) {
                $('re-error').textContent = err.message;
                $('re-error').classList.add('show');
            }
        };
        wrap.onclick = (e) => { if (e.target === wrap) close(); };
        paint();
    }
    // Apps from the App Store live on ports of their own, always plain http
    // (they bring no certificate of this NAS).
    const storeUrl = (a) => `http://${location.hostname}:${a.port}${a.path || '/'}`;
    function markRail() {
        // Photos has no folders to show: no side bar there (later maybe people).
        $('app').classList.toggle('no-side', current === 'photos');
        $('rail').querySelectorAll('[data-app], [data-store]').forEach((b) => {
            if ((b.dataset.app || `store:${b.dataset.store}`) === current) b.setAttribute('aria-current', 'page');
            else b.removeAttribute('aria-current');
        });
        $('rail-store')?.toggleAttribute('data-current', current.startsWith('store:') && !$('rail').querySelector('[aria-current]'));
    }

    // Calendar and Chat are views of their own (calendar.js, chat.js): they
    // take the place of the Files sidebar and list and draw themselves.
    const VIEWS = { calendar: 'calendar-view', contacts: 'contacts-view', chat: 'chat-view', media: 'media-view' };
    let current = 'files';
    function leaveView() {
        inTrash = null;
        $('trash-nav').classList.remove('active');
        Object.values(VIEWS).forEach((id) => { $(id).hidden = true; });
        const win = $('appwin-view');
        win.hidden = true;
        win.innerHTML = '';          // the frame goes: a video stops playing
        $('app').classList.remove('in-view');
    }
    function openApp(id, push = true) {
        inTrash = null;
        if (id === 'photos') { showPhotos(); return; }
        // "Files" in the app bar always lands on the person's own folder (the home), not where they left off.
        if (!VIEWS[id]) { go(push && me?.shares?.length ? firstShare().name : share, push ? '' : path, push); return; }
        closeSide();
        searchId++;
        Object.entries(VIEWS).forEach(([k, el]) => { $(el).hidden = k !== id; });
        $('app').classList.add('in-view');
        current = id;
        markRail();
        const hash = `#app=${id}`;
        if (push && location.hash !== hash) history.pushState(null, '', hash);
        const app = (window.HubApps || {})[id];
        if (app) app.show($(VIEWS[id]));
    }
    // What the other apps use from here.
    // "You use 42 of 100 GB" in the other apps' sidebars too: the person's own limited folder.
    let ownSpace = null;
    let ownSpaceAt = 0;
    async function fillSpace(box) {
        const info = (me?.shares || []).find((x) => x.limited && !x.from) || (me?.shares || []).find((x) => x.limited);
        if (!info) return;
        try {
            if (!ownSpace || Date.now() - ownSpaceAt > 60000) {
                ownSpace = await api(`space?share=${encodeURIComponent(info.name)}`);
                ownSpaceAt = Date.now();
            }
            if (!ownSpace.limit_bytes || ownSpace.used_bytes === null || ownSpace.used_bytes === undefined) return;
            const part = Math.min(1, ownSpace.used_bytes / ownSpace.limit_bytes);
            box.classList.add('space');
            box.classList.toggle('full', part >= 0.99);
            box.classList.toggle('warn', part >= 0.9 && part < 0.99);
            box.innerHTML = `<div>You use <strong>${esc(bytes(ownSpace.used_bytes))}</strong> of ${esc(bytes(ownSpace.limit_bytes))}</div>
                <div class="space-bar" role="progressbar" aria-label="Space used" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round(part * 100)}"><span style="width:${(part * 100).toFixed(1)}%"></span></div>`;
            box.hidden = false;
        } catch (_e) { /* no number is better than a wrong one */ }
    }
    new MutationObserver((list) => list.forEach((m) => m.addedNodes.forEach((n) => {
        if (n.nodeType !== 1) return;
        (n.matches && n.matches('[data-hub-space]') ? [n] : [...n.querySelectorAll('[data-hub-space]')]).forEach(fillSpace);
    }))).observe(document.body, { childList: true, subtree: true });

    window.Hub = {
        api, toast, esc, icon,
        addIcons: (paths) => Object.assign(P, paths),
        me: () => me,
        // The NAS's admin pages (port 8080, or 8443 with https), for the person who looks after it. Not in
        // the demo and not in the AlvaOS apps (they only reach the Hub).
        adminUrl: (page) => (me?.role === 'admin' && !IN_APP && !window.ALVA_DEMO
            ? `${location.protocol}//${location.hostname}:${location.protocol === 'https:' ? 8443 : 8080}/${page}` : ''),
        signOut,
        // The AlvaOS app has the app bar itself (its tabs) and switches with this.
        open: (id) => { if (started) openApp(id); else pendingApp = id; },
        // One of the Files tools ("trash", "links", "devices"), asked by the app's Settings.
        tool: (t) => { if (started) openTool(t); else pendingTool = t; },
        // The person and "Sign out", at the foot of each app's sidebar.
        foot: () => `<div class="space" data-hub-space hidden></div><div class="side-foot"><div class="me"><span class="avatar">${esc((me?.user || '?').slice(0, 1).toUpperCase())}</span><span>${esc(me?.user || '')}</span></div><button type="button" class="link" data-passkeys${showPasskeyLink ? '' : ' hidden'}>Passkeys</button><button type="button" class="link" data-signout>Sign out</button></div>`,
    };
    document.addEventListener('click', (e) => { if (e.target.closest('[data-signout]')) signOut(); });

    // ── Start ──────────────────────────────────────────────────────────────
    let started = false;
    let pendingApp = '';      // asked by the AlvaOS app before the Hub had started
    async function start(afterSignin = false) {
        // Opened by the AlvaOS app on a computer: a code that works once signs this browser in.
        const handoff = new URLSearchParams(location.search).get('handoff');
        if (handoff) {
            history.replaceState(null, '', location.pathname + location.hash);
            try { await api('handoff', { method: 'POST', json: { code: handoff } }); } catch (err) { toast(err.message, 'error'); }
        }
        try {
            me = await api('me');
        } catch (err) {
            // Not signed in yet is normal on opening the page; anything else, or a sign-in that was
            // just accepted and is not kept, is told to the person.
            if (!afterSignin && err.data?.signed_out) { showSignin(); return; }
            if (err.offline) { showOffline(() => start(afterSignin)); return; }
            const text = err.data?.app_off
                ? 'The Hub is turned off for you on this NAS. Ask the person who looks after it to turn it on.'
                : err.data?.signed_out
                    ? 'You were signed in, but this browser did not keep the sign-in. Allow cookies for this address and try again.'
                    : `The Hub could not open: ${err.message}`;
            showSignin(text);
            return;
        }
        $('signin').hidden = true;
        $('app').hidden = false;
        $('me-name').textContent = me.user;
        stopPasskeyOffer();
        checkPasskeys();
        adoptLocalLists();
        showNewUploads(me.new_uploads || 0);
        $('me-avatar').textContent = (me.user || '?').slice(0, 1).toUpperCase();
        $('nas-name').textContent = me.nas_name || '';
        document.title = me.nas_name ? `AlvaOS Hub · ${me.nas_name}` : 'AlvaOS Hub';
        renderRail();
        const q = new URLSearchParams(location.hash.slice(1));
        const has = (id) => hubApps.some((a) => a.id === id);
        // The app in the address (#app=calendar), else the first in the bar.
        started = true;
        const asked = pendingApp || q.get('app');
        if (asked === 'photos' && has('photos')) { showPhotos(); return; }
        const wantedApp = VIEWS[asked] && has(asked) ? asked
            : !q.get('share') && asked !== 'files' && VIEWS[(hubApps[0] || {}).id] ? hubApps[0].id : '';
        if (wantedApp) {
            openApp(wantedApp, false);
            return;
        }
        leaveView();
        if (!has('files')) {
            $('crumbs').innerHTML = '';
            $('share-list').innerHTML = '';
            ['links-nav', 'trash-nav', 'new-btn'].forEach((id) => { $(id).hidden = true; });   // Devices stays
            $('items').innerHTML = `<div class="empty">${icon('grid')}<strong>No apps for you yet</strong>Ask whoever runs this NAS to turn on an app for you in the Hub.</div>`;
            return;
        }
        if (!me.shares.length) {
            $('crumbs').innerHTML = '';
            $('items').innerHTML = `<div class="empty">${icon('folder')}<strong>No shared folders for you yet</strong>Ask whoever runs this NAS to give you access to a shared folder.</div>`;
            $('new-btn').hidden = true;
            return;
        }
        const wanted = me.shares.find((s) => s.name === q.get('share'));
        autoShare = !wanted;
        go(wanted ? wanted.name : firstShare().name, wanted ? q.get('path') || '' : '', false);
        history.replaceState(null, '', hashFor(share, path));
        if (pendingTool) { const t = pendingTool; pendingTool = ''; openTool(t); }
    }

    // Installable as an app where the browser allows it (HTTPS or localhost).
    if ('serviceWorker' in navigator && window.isSecureContext) {
        navigator.serviceWorker.register('/sw.js').catch(() => { /* fine without */ });
    }

    paintIcons();
    // Start once every script of the page has run (Calendar, Contacts and Chat add themselves after this
    // file): with a quick answer from the NAS the Hub would otherwise open an app that is not there yet.
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => start());
    else start();
})();
