// AlvaOS navigation: the brand block (NAS name and status), the mobile menu
// and the account menu. The markup is the same static HTML on every page; this
// only makes it live.
(function () {
    const NAME_KEY = 'alvaos_nas_name';
    const STATUS_POLL_MS = 120000;
    const LEVEL_TEXT = { bad: 'Needs attention', warn: 'Worth a look', info: 'Online', ok: 'Online' };
    const LEVEL_DOT = { bad: 'critical', warn: 'warning', info: 'info', ok: 'online' };
    let ownStatus = true;  // false once a page (the dashboard) reports a richer status
    let knownLevel = null; // nothing is called good until the NAS has said so

    function $(id) { return document.getElementById(id); }

    // ── Brand: NAS name and status ───────────────────────────────────────────

    function setName(name) {
        const clean = String(name || '').trim();
        if (!clean || clean === 'unknown') return;
        const el = $('brand-name');
        if (el) el.textContent = clean;
        try { localStorage.setItem(NAME_KEY, clean); } catch (_e) { /* storage off */ }
    }

    function setStatus(level) {
        knownLevel = LEVEL_TEXT[level] ? level : 'ok';
        paintStatus();
    }

    // A lost connection beats whatever was known before.
    function paintStatus() {
        const connection = window.alvaosConnection?.state();
        let dotClass = 'unknown';
        let label = 'Checking…';
        if (connection === 'offline') label = 'Not connected';
        else if (connection === 'degraded') label = 'Status unknown';
        else if (knownLevel) {
            dotClass = LEVEL_DOT[knownLevel];
            label = LEVEL_TEXT[knownLevel];
        }
        const dot = document.querySelector('#brand-status .status-dot');
        if (dot) dot.className = `status-dot ${dotClass}`;
        const text = $('brand-status-text');
        if (text) text.textContent = label;
    }

    document.addEventListener('alvaos-connection', (event) => {
        paintStatus();
        if (event.detail === 'ok' && knownLevel === null) refreshOwnStatus();
    });

    // Pages with their own, more complete view of the NAS (the dashboard) call
    // this; the brand then stops guessing from alerts on its own.
    window.alvaosBrandStatus = function (level) {
        ownStatus = false;
        setStatus(level === 'setup' ? 'ok' : level);
    };
    window.alvaosBrandName = setName;
    // notifications.js calls this when it learns whether an update is ready.
    window.alvaosBrandRefresh = () => refreshOwnStatus();

    async function refreshOwnStatus() {
        if (!ownStatus || !localStorage.getItem('alvaos_token')) return;
        if (document.getElementById('status-line')) return; // the dashboard reports itself
        try {
            const response = await fetch('/api/v1/alerts');
            if (!response.ok) return;
            const data = await response.json();
            let level = 'ok';
            if (Number(data?.summary?.critical) > 0) level = 'bad';
            else if (Number(data?.summary?.warning) > 0) level = 'warn';
            // An update is news, not a state of the NAS: the number on Updates says it.
            if (ownStatus) setStatus(level);
        } catch (_e) { /* offline: the connection state says so */ }
    }

    async function loadName() {
        let cached = '';
        try { cached = localStorage.getItem(NAME_KEY) || ''; } catch (_e) { /* storage off */ }
        if (cached) {
            setName(cached);
            return;
        }
        // Not known yet in this browser: ask once. The dashboard keeps it fresh.
        if (document.getElementById('status-line') || !localStorage.getItem('alvaos_token')) return;
        try {
            const response = await fetch('/api/v1/system/info');
            if (response.ok) setName((await response.json())?.network?.hostname);
        } catch (_e) { /* keep "AlvaOS" */ }
    }

    // ── Mobile menu ──────────────────────────────────────────────────────────

    function setupDrawer() {
        const button = $('menu-btn');
        const sidebar = $('sidebar');
        const scrim = $('nav-scrim');
        if (!button || !sidebar || !scrim) return;

        const isOpen = () => document.body.classList.contains('nav-open');
        const open = () => {
            document.body.classList.add('nav-open');
            scrim.hidden = false;
            button.setAttribute('aria-expanded', 'true');
            button.setAttribute('aria-label', 'Close menu');
            (sidebar.querySelector('.nav-link.active') || sidebar.querySelector('a'))?.focus();
        };
        const close = (returnFocus) => {
            if (!isOpen()) return;
            document.body.classList.remove('nav-open');
            scrim.hidden = true;
            button.setAttribute('aria-expanded', 'false');
            button.setAttribute('aria-label', 'Open menu');
            if (returnFocus) button.focus();
        };

        button.addEventListener('click', () => (isOpen() ? close(true) : open()));
        scrim.addEventListener('click', () => close(true));
        document.addEventListener('keydown', (event) => {
            if (event.key === 'Escape') close(true);
        });
        // Back to desktop width: never leave the page locked behind the scrim.
        window.matchMedia('(min-width: 981px)').addEventListener('change', (event) => {
            if (event.matches) close(false);
        });
    }

    // ── Account menu ─────────────────────────────────────────────────────────

    function setupAccount() {
        const button = $('account-btn');
        const menu = $('account-menu');
        if (!button || !menu) return;

        const close = (returnFocus) => {
            if (menu.hidden) return;
            menu.hidden = true;
            button.setAttribute('aria-expanded', 'false');
            if (returnFocus) button.focus();
        };
        button.addEventListener('click', (event) => {
            event.stopPropagation();
            if (!menu.hidden) {
                close(false);
                return;
            }
            menu.hidden = false;
            button.setAttribute('aria-expanded', 'true');
            (menu.querySelector('[aria-checked="true"]') || menu.querySelector('[role^="menuitem"]'))?.focus();
        });
        document.addEventListener('click', (event) => {
            if (!menu.contains(event.target)) close(false);
        });
        menu.addEventListener('keydown', (event) => {
            const items = Array.from(menu.querySelectorAll('[role^="menuitem"]'));
            const index = items.indexOf(document.activeElement);
            if (event.key === 'Escape') {
                event.preventDefault();
                close(true);
            } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                event.preventDefault();
                const step = event.key === 'ArrowDown' ? 1 : -1;
                items[(index + step + items.length) % items.length]?.focus();
            } else if (event.key === 'Tab') {
                close(false);
            }
        });
    }

    // ── Appearance (Auto / Light / Dark) ────────────────────────────────────

    function setupTheme() {
        const buttons = Array.from(document.querySelectorAll('[data-theme-choice]'));
        if (!buttons.length || !window.alvaosTheme) return;
        const sync = () => {
            const choice = window.alvaosTheme.get();
            buttons.forEach((b) => b.setAttribute('aria-checked', String(b.dataset.themeChoice === choice)));
        };
        buttons.forEach((b) => b.addEventListener('click', (event) => {
            event.stopPropagation(); // keep the menu open to see the result
            window.alvaosTheme.set(b.dataset.themeChoice);
        }));
        document.addEventListener('alvaos-theme', sync);
        sync();
    }

    // Users has its own page: add its entry after Hub where a page's static
    // sidebar does not have it yet.
    function ensureUsersLink() {
        const nav = document.querySelector('#sidebar nav');
        if (!nav || nav.querySelector('a[href="users.html"]')) return;
        const hub = nav.querySelector('a[href="files.html"]');
        const link = document.createElement('a');
        link.href = 'users.html';
        link.className = 'nav-link';
        link.innerHTML = '<i data-lucide="users" aria-hidden="true"></i> Users';
        nav.insertBefore(link, hub ? hub.nextSibling : null);
        if (window.renderAlvaIcons) window.renderAlvaIcons(nav);
    }

    // Restart and Shut down sit in the account menu of every page, above "Log out".
    function ensurePowerItems() {
        const menu = $('account-menu');
        const logout = menu?.querySelector('[onclick="alvaosLogout()"]');
        if (!logout || !window.alvaosPower || menu.querySelector('[data-power]')) return;
        [['reboot', 'Restart…'], ['shutdown', 'Shut down…']].forEach(([action, label]) => {
            const item = document.createElement('button');
            item.type = 'button';
            item.setAttribute('role', 'menuitem');
            item.dataset.power = action;
            item.textContent = label;
            item.addEventListener('click', () => {
                menu.hidden = true;
                $('account-btn').setAttribute('aria-expanded', 'false');
                $('account-btn').focus();   // where focus returns when the question closes
                window.alvaosPower(action);
            });
            menu.insertBefore(item, logout);
        });
    }

    function start() {
        ensureUsersLink();
        ensurePowerItems();
        setupTheme();
        setupDrawer();
        setupAccount();
        paintStatus();
        loadName();
        refreshOwnStatus();
        setInterval(refreshOwnStatus, STATUS_POLL_MS);
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', start);
    } else {
        start();
    }
})();
