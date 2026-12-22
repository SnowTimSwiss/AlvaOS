// Modern Notification System for AlvaOS

function escapeHtml(value) {
    return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

const toastContainer = document.createElement('div');
toastContainer.className = 'toast-container';
document.body.appendChild(toastContainer);

function getToastIconName(type) {
    if (type === 'success') return 'circle-check-big';
    if (type === 'error') return 'circle-x';
    if (type === 'warning') return 'triangle-alert';
    return 'info';
}

function severityBucket(severity) {
    const s = String(severity || 'info').toLowerCase();
    if (s === 'critical' || s === 'error') return 'danger';
    if (s === 'warning') return 'warning';
    if (s === 'success') return 'success';
    return 'info';
}

function severityIconName(severity) {
    const bucket = severityBucket(severity);
    if (bucket === 'danger') return 'circle-x';
    if (bucket === 'warning') return 'triangle-alert';
    if (bucket === 'success') return 'circle-check-big';
    return 'info';
}

window.showToast = function (message, type = 'info', options = {}) {
    if (typeof options !== 'object' || options === null) options = {};
    // The NAS is off: nothing after that is news.
    if (window.alvaosPoweredOff) return null;
    // One toast per failure. While requests do not get through, every error is
    // the same failure.
    const problem = type === 'warning' || type === 'error';
    const connection = window.alvaosConnection?.state();
    const key = problem && (connection === 'offline' || connection === 'degraded') ? 'connection' : `${type}:${message}`;
    const same = [...toastContainer.children].find((el) => el.dataset.key === key);
    if (same && problem) return same;
    const toast = document.createElement('div');
    const sticky = options.sticky === true || type === 'warning' || type === 'error';
    const link = options.link || null;
    toast.className = `toast ${type}${sticky ? ' sticky' : ''}`;
    toast.dataset.key = key;

    const iconHtml = window.alvaIcon
        ? window.alvaIcon(getToastIconName(type), 'toast-type-icon', 'aria-hidden="true"')
        : '';

    // Messages carry names and server text, so they are text unless the caller
    // opts in with { html: true } and escapes its own inputs.
    const asHtml = options.html === true;
    toast.innerHTML = `
        <div class="toast-body"${link ? ' style="cursor:pointer;"' : ''}>
            <span class="toast-type-icon-wrap">${iconHtml}</span>
            <span class="toast-message"></span>
        </div>
        <button class="toast-close" aria-label="Close notification">
            ${window.alvaIcon ? window.alvaIcon('x', '', 'aria-hidden="true"') : 'x'}
        </button>
    `;

    const messageEl = toast.querySelector('.toast-message');
    if (asHtml) messageEl.innerHTML = message;
    else messageEl.textContent = message;

    toastContainer.appendChild(toast);
    if (window.renderAlvaIcons) window.renderAlvaIcons(toast);

    const closeToast = () => {
        toast.style.animation = 'fadeOut 0.3s ease-out forwards';
        setTimeout(() => toast.remove(), 300);
    };

    toast.querySelector('.toast-close').addEventListener('click', (event) => {
        event.stopPropagation();
        closeToast();
    });

    if (link) {
        toast.querySelector('.toast-body').addEventListener('click', () => {
            window.location.href = link;
        });
    }

    if (!sticky) {
        setTimeout(closeToast, 5000);
    }

    // Success and info toasts are feedback on what the user just did; only
    // problems are worth keeping in the notification list.
    const worthKeeping = type === 'warning' || type === 'error' || options.record === true;
    if (window.notificationCenter && options.record !== false && worthKeeping) {
        window.notificationCenter.pushLocal({
            severity: type,
            title: options.title || (String(type).charAt(0).toUpperCase() + String(type).slice(1)),
            message: asHtml && typeof message === 'string' ? message.replace(/<[^>]+>/g, '') : String(message),
            link,
        });
    }

    return toast;
};

window.attachModalDismiss = function (overlay, closeFn) {
    overlay.addEventListener('click', (event) => {
        if (event.target === overlay) closeFn();
    });
    overlay.addEventListener('keydown', (event) => {
        if (event.key === 'Escape') {
            event.preventDefault();
            closeFn();
        }
    });
};

// One dialog for every page: the frame, the title with its close button, a body
// that scrolls on its own while the title and buttons stay in view, focus kept
// inside, Escape and a click beside it to close, focus back where it was.
//
//   const dlg = openDialog({ title: 'Change the password', body: '<label>…', actions: '<button …>' });
//   dlg.$('#field').focus(); dlg.close();
//
// body and actions are HTML: escape what comes from outside. Options:
//   size: 'wide' | 'narrow'   danger: true   form: true (body and actions in a <form>)
//   bodyClass, className      dismissable: false (no Escape or click beside it)
//   onClose(value)            called once, with what close(value) got
//   steps: [step…] | () => [step…]   what the dialog can show later, so that it is tall
//                             enough from the start. A step is { title, body, actions } or a
//                             { room: pixels } for a list loaded later, or a function that
//                             changes the copy it gets ({ dialog, body, $, $$ }).
// Buttons with data-close close the dialog.
let dialogCount = 0;
const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), summary, [tabindex]:not([tabindex="-1"])';

// A dialog takes the height of its largest step when it opens and keeps it: going
// through steps, tabs or loaded lists never moves the frame. The steps are tried on
// an invisible copy that is gone again before anything is painted; only a turned or
// resized window measures again. What does not fit scrolls in the middle part.
function stepHeight(dlg, step) {
    const overlay = dlg.overlay.cloneNode(true);
    overlay.style.visibility = 'hidden';
    overlay.inert = true;
    const dialog = overlay.firstElementChild;
    dialog.style.height = '';
    // The copy must not take over radio buttons, the focus, or load anything.
    overlay.querySelectorAll('input[type="radio"]').forEach((el) => el.removeAttribute('name'));
    overlay.querySelectorAll('[autofocus]').forEach((el) => el.removeAttribute('autofocus'));
    overlay.querySelectorAll('iframe, video, audio').forEach((el) => el.removeAttribute('src'));
    if (typeof step === 'function') {
        step({
            dialog,
            body: dialog.querySelector('.modal-body'),
            title: dialog.querySelector('.modal-title span'),
            $: (selector) => dialog.querySelector(selector),
            $$: (selector) => [...dialog.querySelectorAll(selector)],
        });
    } else if (step) {
        if (step.title !== undefined) dialog.querySelector('.modal-title span').textContent = step.title;
        if (step.body !== undefined) dialog.querySelector('.modal-body').innerHTML = step.body;
        // `room`: just the space a list or report will need, in pixels.
        if (step.room) {
            const room = document.createElement('div');
            room.style.cssText = `height:${step.room}px;flex-shrink:0`;
            dialog.querySelector('.modal-body').replaceChildren(room);
        }
        if (step.actions !== undefined) {
            let actions = dialog.querySelector('.modal-actions');
            if (!actions) {
                actions = document.createElement('div');
                actions.className = 'modal-actions';
                (dialog.querySelector('.modal-form') || dialog).appendChild(actions);
            }
            actions.innerHTML = step.actions;
            actions.hidden = !step.actions;
        }
    }
    document.body.appendChild(overlay);
    if (step && window.renderAlvaIcons) window.renderAlvaIcons(overlay);
    const height = dialog.offsetHeight;   // the opening zoom does not count
    overlay.remove();
    return height;
}

function fixHeight(dlg, steps) {
    let size = '';
    const measure = () => {
        if (dlg.closed) return;
        dlg.dialog.style.height = '';
        let height = stepHeight(dlg);
        const list = (typeof steps === 'function' ? steps() : steps) || [];
        list.forEach((step) => { height = Math.max(height, stepHeight(dlg, step)); });
        dlg.dialog.style.height = `${height}px`;   // the style sheet caps it at the window
    };
    const onResize = () => {
        const now = `${window.innerWidth}x${window.innerHeight}`;
        // A phone keyboard shrinks the height only: that is not a new window.
        if (now === size || (window.matchMedia('(max-width: 760px)').matches && now.split('x')[0] === size.split('x')[0])) return;
        size = now;
        measure();
    };
    // Before the first paint, after the caller has filled the dialog.
    requestAnimationFrame(() => {
        size = `${window.innerWidth}x${window.innerHeight}`;
        measure();
    });
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
}

window.openDialog = function (options = {}) {
    const id = `dlg-${++dialogCount}`;
    const opener = document.activeElement;
    const overlay = document.createElement('div');
    overlay.className = 'modal-overlay';
    const classes = ['modal-content', options.size ? `modal-${options.size}` : '', options.danger ? 'modal-danger' : '',
        options.className || ''].filter(Boolean).join(' ');
    const bodyClass = ['modal-body', options.bodyClass || ''].filter(Boolean).join(' ');
    const actions = options.actions ? `<div class="modal-actions">${options.actions}</div>` : '';
    const inner = `<div class="${bodyClass}">${options.body || ''}</div>${actions}`;
    overlay.innerHTML = `
        <div class="${classes}" role="dialog" aria-modal="true" aria-labelledby="${id}-title">
            <div class="modal-title"><span id="${id}-title">${options.title || ''}</span>
                <button type="button" class="modal-close-x" aria-label="Close">&times;</button></div>
            ${options.form ? `<form class="modal-form" novalidate>${inner}</form>` : inner}
        </div>`;
    const dialog = overlay.firstElementChild;
    document.body.appendChild(overlay);
    document.documentElement.classList.add('modal-open');

    let closed = false;
    let stopSizing = null;
    const dlg = {
        overlay,
        dialog,
        body: dialog.querySelector('.modal-body'),
        form: dialog.querySelector('form.modal-form'),
        $: (selector) => dialog.querySelector(selector),
        $$: (selector) => [...dialog.querySelectorAll(selector)],
        get closed() { return closed; },
        close(value) {
            if (closed) return;
            closed = true;
            stopSizing?.();
            overlay.remove();
            if (!document.querySelector('.modal-overlay')) document.documentElement.classList.remove('modal-open');
            if (opener && typeof opener.focus === 'function' && document.contains(opener)) opener.focus();
            if (options.onClose) options.onClose(value);
        },
    };
    const dismiss = () => { if (options.dismissable !== false) dlg.close(); };
    dialog.querySelector('.modal-close-x').addEventListener('click', () => dlg.close());
    dialog.addEventListener('click', (event) => {
        if (event.target.closest('[data-close]')) dlg.close();
    });
    overlay.addEventListener('mousedown', (event) => { overlay.downOnBackdrop = event.target === overlay; });
    overlay.addEventListener('click', (event) => {
        // A drag that starts in a field and ends beside the dialog is not a click beside it.
        if (event.target === overlay && overlay.downOnBackdrop !== false) dismiss();
    });
    overlay.addEventListener('keydown', (event) => {
        if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            dismiss();
        } else if (event.key === 'Tab') {
            const items = [...dialog.querySelectorAll(FOCUSABLE)].filter((el) => el.offsetParent !== null || el === document.activeElement);
            if (!items.length) return;
            const first = items[0], last = items[items.length - 1];
            if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
            else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
        }
    });
    if (window.renderAlvaIcons) window.renderAlvaIcons(dialog);
    stopSizing = fixHeight(dlg, options.steps);
    const start = dialog.querySelector('[autofocus]')
        || dialog.querySelector('.modal-body input:not([type="hidden"]):not([type="radio"]):not([type="checkbox"]):not([disabled]), .modal-body select, .modal-body textarea')
        || dialog.querySelector('.modal-body input[type="radio"]:checked, .modal-body input[type="checkbox"]')
        || dialog.querySelector('.modal-actions .btn-primary:not([disabled])')
        || dialog.querySelector('.modal-actions button:not([disabled])')
        || dialog.querySelector('.modal-close-x');
    // After other scripts had their turn: the password eye moves its input once.
    if (options.focus !== false) setTimeout(() => {
        if (!dialog.contains(document.activeElement)) start?.focus();
        // Nothing in it could take the focus (hidden inputs): the dialog itself, so Escape and Tab stay inside.
        if (!dialog.contains(document.activeElement)) { dialog.tabIndex = -1; dialog.focus(); }
    }, 0);
    return dlg;
};

// A flow in steps in one dialog: a choice first, then the page for what was chosen.
//
//   openFlow({ title: 'Pair a buddy', start: 'choose', screens: {
//       choose: ({ go }) => ({ body: '<button data-go="make">…</button>', mount(dlg) { … } }),
//       make: ({ go, close, data }) => ({ title: 'Send a code', body: '…', actions: '<button class="btn-primary" data-act="x">' }) } })
//
// A screen gets { go(id, data), close(value), data, dlg } and returns { title, body, actions, mount(dlg) }.
// `measure` lists what to size the dialog for: a screen id, [id, data] (the screen function is
// called, not mounted) or a ready { title, body, actions } for what a screen loads later.
// Elements with data-go="id" move on, with data-back go to where they came from; a back link is added
// to every screen but the first.
window.openFlow = function (options = {}) {
    const history = [];
    const footer = (actions, back) => `${back ? '<button type="button" class="btn-secondary btn-quiet" data-back>Back</button>' : ''}<span class="flow-spacer"></span>${actions || ''}`;
    const sizes = () => (typeof options.measure === 'function' ? options.measure() : options.measure || []).map((entry) => {
        const [id, data] = Array.isArray(entry) ? entry : [entry];
        const view = typeof id === 'string' ? options.screens[id]({ go() {}, back() {}, close() {}, data, dlg }) : id;
        const back = view.back ?? id !== options.start;
        return { title: view.title || options.title || '', body: view.body || '', actions: back || view.actions ? footer(view.actions, back) : '' };
    });
    const dlg = window.openDialog({ title: options.title || '', body: '', actions: ' ', size: options.size || 'narrow',
        className: 'flow', onClose: options.onClose, steps: sizes });
    const actionsEl = dlg.dialog.querySelector('.modal-actions');
    const titleEl = dlg.dialog.querySelector('.modal-title span');
    let current = null;
    const api = {
        dlg,
        close: (value) => dlg.close(value),
        go: (id, data) => { if (current) history.push(current); show(id, data); },
        back: () => { const last = history.pop(); if (last) show(last.id, last.data); },
    };
    // The footer's buttons; also for a screen that only knows them after loading.
    function setActions(actions) {
        actionsEl.innerHTML = footer(actions, history.length > 0);
        actionsEl.hidden = !(history.length || actions);
        if (window.renderAlvaIcons) window.renderAlvaIcons(dlg.dialog);
        actionsEl.querySelector('[data-back]')?.addEventListener('click', api.back);
    }
    api.actions = setActions;
    function show(id, data) {
        current = { id, data };
        const screen = options.screens[id]({ ...api, data });
        titleEl.textContent = screen.title || options.title || '';
        dlg.body.innerHTML = screen.body || '';
        setActions(screen.actions);
        dlg.body.querySelectorAll('[data-go]').forEach((el) => el.addEventListener('click', () => api.go(el.dataset.go)));
        if (screen.mount) screen.mount(dlg);
        const first = dlg.body.querySelector('[autofocus], textarea, input:not([type=hidden]), select');
        if (first) first.focus();
    }
    show(options.start, undefined);
    return { ...api, show: (id, data) => show(id, data) };
};

window.confirmModal = function (message, optionsOrOnConfirm, onCancel) {
    const options = (optionsOrOnConfirm && typeof optionsOrOnConfirm === 'object') ? optionsOrOnConfirm : {};
    const onConfirm = (typeof optionsOrOnConfirm === 'function') ? optionsOrOnConfirm : options.onConfirm;

    let title = 'Confirmation';
    let body = escapeHtml(message);
    if (message.includes('\n')) {
        const parts = message.split('\n');
        title = parts[0];
        body = parts.slice(1).map((part) => escapeHtml(part)).join('<br>');
    }

    const isDanger = options.danger === true
        || message.toLowerCase().includes('delete')
        || message.toLowerCase().includes('erase')
        || message.toLowerCase().includes('wipe')
        || message.toLowerCase().includes('rollback')
        || message.toLowerCase().includes('restore');
    // Risky confirmations start on Cancel, so that Enter never does the harm.
    const focusCancel = options.focusCancel ?? (isDanger || /^(shut down|restart|turn on ssh|turn off)/i.test(message));
    const requireText = String(options.requireText || '').trim();
    const requireCheckbox = String(options.requireCheckbox || '').trim();
    const confirmLabel = options.confirmLabel || 'Confirm';
    const cancelLabel = options.cancelLabel || 'Cancel';
    const details = Array.isArray(options.details) ? options.details.filter(Boolean) : [];
    const warning = options.warning || '';

    return new Promise((resolve) => {
        let confirmed = false;
        const dlg = openDialog({
            title: escapeHtml(title),
            danger: isDanger,
            body: `
                <div>${body}</div>
                ${details.length ? `
                    <dl class="modal-detail-list">
                        ${details.map((item) => `
                            <div>
                                <dt>${escapeHtml(item.label || '')}</dt>
                                <dd>${escapeHtml(item.value || '-')}</dd>
                            </div>
                        `).join('')}
                    </dl>
                ` : ''}
                ${warning ? `<div class="modal-warning">${escapeHtml(warning)}</div>` : ''}
                ${requireText ? `
                    <label class="modal-confirm-label" for="modal-confirm-input">
                        Type <strong>${escapeHtml(requireText)}</strong> to continue
                    </label>
                    <input id="modal-confirm-input" class="modal-confirm-input" autocomplete="off" spellcheck="false">
                ` : ''}
                ${requireCheckbox ? `
                    <label class="modal-confirm-label modal-check">
                        <input type="checkbox" id="modal-confirm-checkbox">
                        <span>${escapeHtml(requireCheckbox)}</span>
                    </label>
                ` : ''}`,
            actions: `
                <button type="button" id="modal-cancel" class="btn-secondary">${escapeHtml(cancelLabel)}</button>
                <button type="button" id="modal-confirm" class="btn-primary${isDanger ? ' btn-danger' : ''}">${escapeHtml(confirmLabel)}</button>`,
            onClose: () => {
                if (!confirmed && onCancel) onCancel();
                resolve(confirmed);
            },
        });
        const confirmBtn = dlg.$('#modal-confirm');
        const input = dlg.$('#modal-confirm-input');
        const checkboxEl = dlg.$('#modal-confirm-checkbox');
        const valid = () => (!requireText || String(input?.value || '').trim() === requireText)
            && (!requireCheckbox || !!checkboxEl?.checked);
        const sync = () => { confirmBtn.disabled = !valid(); };
        input?.addEventListener('input', sync);
        input?.addEventListener('keydown', (event) => {
            if (event.key === 'Enter' && valid()) {
                event.preventDefault();
                confirmBtn.click();
            }
        });
        checkboxEl?.addEventListener('change', sync);
        sync();
        if (!input && !checkboxEl) (focusCancel ? dlg.$('#modal-cancel') : confirmBtn).focus();
        dlg.$('#modal-cancel').onclick = () => dlg.close();
        confirmBtn.onclick = () => {
            if (!valid()) {
                input?.focus();
                return;
            }
            confirmed = true;
            if (onConfirm) onConfirm();
            dlg.close();
        };
    });
};

window.showConfirm = window.confirmModal;

window.promptModal = function (message, options = {}) {
    let title = options.title || 'Input Required';
    let body = String(message || '');
    if (!options.title && body.includes('\n')) {
        const parts = body.split('\n');
        title = parts[0] || title;
        body = parts.slice(1).join('\n');
    }
    body = body.split('\n').map((line) => escapeHtml(line)).join('<br>');

    const inputType = options.type || 'text';
    const confirmLabel = options.confirmLabel || 'Continue';
    const cancelLabel = options.cancelLabel || 'Cancel';
    const fieldLabel = options.label || '';
    const required = options.required !== false;

    return new Promise((resolve) => {
        let result = null;
        const dlg = openDialog({
            title: escapeHtml(title),
            form: true,
            body: `
                ${body}
                ${fieldLabel ? `<label class="modal-confirm-label" for="modal-prompt-input">${escapeHtml(fieldLabel)}</label>` : ''}
                <input id="modal-prompt-input" class="modal-prompt-input" type="${escapeHtml(inputType)}"
                    value="${escapeHtml(options.value || '')}" placeholder="${escapeHtml(options.placeholder || '')}"
                    ${fieldLabel ? '' : `aria-label="${escapeHtml(title)}"`}>`,
            actions: `
                <button type="button" id="modal-prompt-cancel" class="btn-secondary" data-close>${escapeHtml(cancelLabel)}</button>
                <button type="submit" id="modal-prompt-confirm" class="btn-primary">${escapeHtml(confirmLabel)}</button>`,
            onClose: () => resolve(result),
        });
        const input = dlg.$('#modal-prompt-input');
        const confirmBtn = dlg.$('#modal-prompt-confirm');
        const sync = () => { confirmBtn.disabled = required && !String(input.value || '').trim(); };
        input.select();
        input.addEventListener('input', sync);
        sync();
        dlg.form.addEventListener('submit', (event) => {
            event.preventDefault();
            const value = String(input.value || '');
            if (required && !value.trim()) {
                input.focus();
                return;
            }
            result = value;
            dlg.close();
        });
    });
};

window.showPrompt = window.promptModal;

const UPDATE_CACHE_KEYS = {
    lastCheck: 'alvaos_update_last_check',
    available: 'alvaos_update_available',
    version: 'alvaos_update_version'
};

function setUpdateBadge(show) {
    const badge = document.getElementById('updates-nav-badge');
    if (badge) badge.style.display = show ? 'inline-flex' : 'none';
}

function renderDashboardUpdatesCard(available, versionLabel) {
    if (window.alvaosDashboardUpdates) window.alvaosDashboardUpdates(!!available, available ? versionLabel : '');
}

function applyUpdateIndicators({ available, version, checkedAt } = {}) {
    if (typeof checkedAt === 'number') {
        localStorage.setItem(UPDATE_CACHE_KEYS.lastCheck, String(checkedAt));
    }
    if (typeof available === 'boolean') {
        localStorage.setItem(UPDATE_CACHE_KEYS.available, String(available));
    }
    if (typeof version === 'string') {
        localStorage.setItem(UPDATE_CACHE_KEYS.version, version);
    }

    const storedAvailable = (typeof available === 'boolean')
        ? available
        : (localStorage.getItem(UPDATE_CACHE_KEYS.available) === 'true');
    const storedVersion = (typeof version === 'string')
        ? version
        : (localStorage.getItem(UPDATE_CACHE_KEYS.version) || '');

    // No banner: the number on Updates, the bell and the dashboard card say it.
    renderDashboardUpdatesCard(storedAvailable, storedAvailable ? storedVersion : '');
    setUpdateBadge(storedAvailable);
}

window.setUpdateIndicators = function (state) {
    applyUpdateIndicators(state);
    if (window.alvaosBrandRefresh) window.alvaosBrandRefresh();
};

function triggerUpdateCheck() {
    if (window.__updateCheckRunning) return;
    window.__updateCheckRunning = true;
    const path = window.location.pathname;
    if (path.includes('login.html') || path.includes('setup.html')) return;
    const token = localStorage.getItem('alvaos_token');
    if (!token) return;

    const CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;

    const lastCheck = Number(localStorage.getItem(UPDATE_CACHE_KEYS.lastCheck) || 0);
    const cachedAvailable = localStorage.getItem(UPDATE_CACHE_KEYS.available) === 'true';
    const cachedVersion = localStorage.getItem(UPDATE_CACHE_KEYS.version) || '';

    const shouldReuseCache = Date.now() - lastCheck < CHECK_INTERVAL_MS;
    if (shouldReuseCache) {
        window.setUpdateIndicators({ available: cachedAvailable, version: cachedVersion });
        if (cachedAvailable) return;
    }

    fetch('/api/v1/updates/settings', {
        headers: { Authorization: token }
    })
        .then(res => res.ok ? res.json() : null)
        .then(settings => {
            if (!settings || !settings.auto_check) return null;
            const channel = settings.channel || 'stable';
            return fetch(`/api/v1/updates/alvaos/check?channel=${encodeURIComponent(channel)}`, {
                headers: { Authorization: token }
            });
        })
        .then(res => res ? res.json() : null)
        .then(data => {
            if (!data || data.error) return;
            window.setUpdateIndicators({
                available: !!data.update_available,
                version: data.latest_version || '',
                checkedAt: Date.now()
            });
        })
        .catch(() => { });
}

window.triggerUpdateCheck = triggerUpdateCheck;
triggerUpdateCheck();

// ── Notification Center (bell icon, feed, A1-A3) ───────────────────────────────

const NOTIF_LOCAL_KEY = 'alvaos_local_notifications';
const NOTIF_LOCAL_MAX = 50;
const NOTIF_POLL_MS = 60 * 1000;
// Same rule as the backend: read entries go after a week, the rest after a month.
const NOTIF_READ_TTL_MS = 7 * 24 * 3600 * 1000;
const NOTIF_MAX_AGE_MS = 30 * 24 * 3600 * 1000;
const NOTIF_EARLIER_SHOWN = 10;

function notExpired(entry) {
    const age = Date.now() - new Date(entry?.ts).getTime();
    if (!Number.isFinite(age)) return true;
    if (age > NOTIF_MAX_AGE_MS) return false;
    if ((entry.read || entry.dismissed) && age > NOTIF_READ_TTL_MS) return false;
    return true;
}

function getAuthToken() {
    return localStorage.getItem('alvaos_token');
}

function loadLocalNotifications() {
    try {
        const raw = localStorage.getItem(NOTIF_LOCAL_KEY);
        const list = raw ? JSON.parse(raw) : [];
        // Entries from before this rule were every toast, success included.
        return Array.isArray(list)
            ? list.filter((n) => n && notExpired(n) && n.severity !== 'success' && n.severity !== 'info')
            : [];
    } catch (e) {
        return [];
    }
}

function saveLocalNotifications(list) {
    try {
        localStorage.setItem(NOTIF_LOCAL_KEY, JSON.stringify(list.slice(0, NOTIF_LOCAL_MAX)));
    } catch (e) { /* storage unavailable */ }
}

function pushLocalNotification({ severity, title, message, link } = {}) {
    const list = loadLocalNotifications();
    list.unshift({
        id: `local-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        ts: new Date().toISOString(),
        severity: severity || 'info',
        title: title || '',
        message: message || '',
        source: 'ui',
        read: false,
        dismissed: false,
        dismissible: true,
        link: link || null,
        local: true,
    });
    saveLocalNotifications(list);
    renderNotificationCenter();
}

function markLocalRead(id) {
    const list = loadLocalNotifications();
    const entry = list.find((n) => n.id === id);
    if (entry) {
        entry.read = true;
        saveLocalNotifications(list);
    }
}

function markLocalDismissed(id) {
    const list = loadLocalNotifications();
    const entry = list.find((n) => n.id === id);
    if (entry) {
        entry.read = true;
        entry.dismissed = true;
        saveLocalNotifications(list);
    }
}

function markAllLocalRead() {
    const list = loadLocalNotifications();
    list.forEach((n) => { n.read = true; });
    saveLocalNotifications(list);
}

let serverNotifications = [];
let notifPanelEl = null;
let notifBadgeEl = null;

function timeAgo(iso) {
    const then = new Date(iso).getTime();
    if (Number.isNaN(then)) return '';
    const diffSec = Math.max(0, Math.floor((Date.now() - then) / 1000));
    if (diffSec < 60) return 'just now';
    const diffMin = Math.floor(diffSec / 60);
    if (diffMin < 60) return `${diffMin}m ago`;
    const diffHour = Math.floor(diffMin / 60);
    if (diffHour < 24) return `${diffHour}h ago`;
    const diffDay = Math.floor(diffHour / 24);
    return `${diffDay}d ago`;
}

function mergedNotificationFeed() {
    const local = loadLocalNotifications().filter((n) => !n.dismissed);
    const server = serverNotifications.filter((n) => !n.dismissed);
    return [...local, ...server].sort((a, b) => new Date(b.ts) - new Date(a.ts));
}

// The list was already changed locally; reload it so it shows what the server has.
function notifSyncFailed() {
    window.showToast('Could not save that change to the notification. Reloading the list.', 'error', { record: false });
    fetchServerNotifications();
}

function notifMarkRead(id, isLocal) {
    if (isLocal) {
        markLocalRead(id);
        renderNotificationCenter();
        return;
    }
    const token = getAuthToken();
    if (token) {
        fetch(`/api/v1/notifications/${encodeURIComponent(id)}/read`, {
            method: 'POST',
            headers: { Authorization: token }
        }).then((res) => { if (!res.ok) throw new Error('rejected'); }).catch(notifSyncFailed);
    }
    const entry = serverNotifications.find((n) => n.id === id);
    if (entry) entry.read = true;
    renderNotificationCenter();
}

function notifDismiss(id, isLocal) {
    if (isLocal) {
        markLocalDismissed(id);
        renderNotificationCenter();
        return;
    }
    const token = getAuthToken();
    if (token) {
        fetch(`/api/v1/notifications/${encodeURIComponent(id)}/dismiss`, {
            method: 'POST',
            headers: { Authorization: token }
        }).then((res) => { if (!res.ok) throw new Error('rejected'); }).catch(notifSyncFailed);
    }
    serverNotifications = serverNotifications.filter((n) => n.id !== id);
    renderNotificationCenter();
}

function notifMarkAllRead() {
    markAllLocalRead();
    const token = getAuthToken();
    if (token) {
        fetch('/api/v1/notifications/read-all', {
            method: 'POST',
            headers: { Authorization: token }
        }).then((res) => { if (!res.ok) throw new Error('rejected'); }).catch(notifSyncFailed);
    }
    serverNotifications.forEach((n) => { n.read = true; });
    renderNotificationCenter();
}

function fetchServerNotifications() {
    const token = getAuthToken();
    if (!token) return;
    fetch('/api/v1/notifications', { headers: { Authorization: token } })
        .then((res) => (res.ok ? res.json() : null))
        .then((data) => {
            if (!data) return;
            serverNotifications = Array.isArray(data.notifications) ? data.notifications : [];
            renderNotificationCenter();
        })
        .catch(() => { });
}

function notifItemHtml(n) {
    const bucket = severityBucket(n.severity);
    const isLocal = !!n.local;
    const link = n.link || '';
    return `
        <div class="notif-item severity-${bucket}${n.read ? '' : ' unread'}${link ? ' clickable' : ''}" data-id="${escapeHtml(n.id)}" data-local="${isLocal ? '1' : '0'}" data-link="${escapeHtml(link)}">
            <span class="notif-item-icon">${window.alvaIcon ? window.alvaIcon(severityIconName(n.severity), '', 'aria-hidden="true"') : ''}</span>
            <div class="notif-item-body">
                <div class="notif-item-title">${escapeHtml(n.title)}</div>
                ${n.message ? `<div class="notif-item-message">${escapeHtml(n.message)}</div>` : ''}
                <div class="notif-item-time">${timeAgo(n.ts)}</div>
            </div>
            ${n.dismissible !== false ? `<button type="button" class="notif-item-dismiss" aria-label="Dismiss" data-dismiss="${escapeHtml(n.id)}" data-local="${isLocal ? '1' : '0'}">${window.alvaIcon ? window.alvaIcon('x', '', 'aria-hidden="true"') : '&times;'}</button>` : ''}
        </div>`;
}

function renderNotificationCenter() {
    if (!notifBadgeEl || !notifPanelEl) return;
    const feed = mergedNotificationFeed().filter(notExpired);
    const unread = feed.filter((n) => !n.read);
    const count = unread.length;
    notifBadgeEl.textContent = count > 9 ? '9+' : String(count);
    notifBadgeEl.style.display = count > 0 ? 'inline-flex' : 'none';
    // The badge is only red when something unread needs action.
    notifBadgeEl.classList.toggle('calm', !unread.some((n) => severityBucket(n.severity) === 'danger'));
    const bell = notifPanelEl.parentElement?.querySelector('#notif-bell');
    if (bell) bell.setAttribute('aria-label', count ? `Notifications, ${count} new` : 'Notifications');

    const markAll = notifPanelEl.querySelector('#notif-mark-all');
    if (markAll) markAll.style.display = count > 0 ? '' : 'none';

    const listEl = notifPanelEl.querySelector('#notif-panel-list');
    if (!listEl) return;

    if (feed.length === 0) {
        listEl.innerHTML = `<div class="notif-empty">Nothing here. When something needs you, it shows up here and on the dashboard.</div>`;
        return;
    }

    const earlier = feed.filter((n) => n.read);
    const earlierShown = earlier.slice(0, NOTIF_EARLIER_SHOWN);
    listEl.innerHTML = [
        unread.length ? `<div class="notif-group-label">New</div>${unread.map(notifItemHtml).join('')}` : '',
        earlierShown.length ? `<div class="notif-group-label">Earlier</div>${earlierShown.map(notifItemHtml).join('')}` : '',
        earlier.length > earlierShown.length ? `<div class="notif-more">Older ones are cleared automatically.</div>` : '',
    ].join('');

    if (window.renderAlvaIcons) window.renderAlvaIcons(listEl);

    listEl.querySelectorAll('.notif-item-dismiss').forEach((btn) => {
        btn.addEventListener('click', (event) => {
            event.stopPropagation();
            notifDismiss(btn.dataset.dismiss, btn.dataset.local === '1');
        });
    });

    listEl.querySelectorAll('.notif-item.clickable').forEach((item) => {
        item.addEventListener('click', () => {
            notifMarkRead(item.dataset.id, item.dataset.local === '1');
            const link = item.dataset.link;
            if (link) window.location.href = link;
        });
    });

    listEl.querySelectorAll('.notif-item:not(.clickable)').forEach((item) => {
        item.addEventListener('click', () => {
            notifMarkRead(item.dataset.id, item.dataset.local === '1');
        });
    });
}

function injectNotificationCenter() {
    const path = window.location.pathname;
    if (path.includes('login.html') || path.includes('setup.html')) return;
    if (!getAuthToken()) return;
    const actions = document.querySelector('.topbar .topbar-actions');
    if (!actions || document.getElementById('notif-bell')) return;

    const wrap = document.createElement('div');
    wrap.className = 'notif-bell-wrap';
    wrap.innerHTML = `
        <button type="button" id="notif-bell" class="notif-bell-btn" aria-label="Notifications">
            ${window.alvaIcon ? window.alvaIcon('bell', 'notif-bell-icon', 'aria-hidden="true"') : ''}
            <span id="notif-bell-badge" class="notif-bell-badge" style="display:none;">0</span>
        </button>
        <div id="notif-panel" class="notif-panel" style="display:none;">
            <div class="notif-panel-header">
                <span>Notifications</span>
                <button type="button" id="notif-mark-all" class="notif-mark-all">Mark all read</button>
            </div>
            <div id="notif-panel-list" class="notif-panel-list"></div>
        </div>
    `;
    actions.prepend(wrap);

    const notifBellEl = wrap.querySelector('#notif-bell');
    notifPanelEl = wrap.querySelector('#notif-panel');
    notifBadgeEl = wrap.querySelector('#notif-bell-badge');

    notifBellEl.addEventListener('click', (event) => {
        event.stopPropagation();
        const isOpen = notifPanelEl.style.display !== 'none';
        notifPanelEl.style.display = isOpen ? 'none' : 'block';
        if (!isOpen) renderNotificationCenter();
    });
    document.addEventListener('click', (event) => {
        if (notifPanelEl && notifPanelEl.style.display !== 'none' && !wrap.contains(event.target)) {
            notifPanelEl.style.display = 'none';
        }
    });
    document.addEventListener('keydown', (event) => {
        if (event.key === 'Escape' && notifPanelEl) notifPanelEl.style.display = 'none';
    });
    wrap.querySelector('#notif-mark-all').addEventListener('click', (event) => {
        event.stopPropagation();
        notifMarkAllRead();
    });

    if (window.renderAlvaIcons) window.renderAlvaIcons(wrap);
    renderNotificationCenter();
}

window.notificationCenter = {
    refresh: fetchServerNotifications,
    pushLocal: pushLocalNotification,
};

function initNotificationCenter() {
    injectNotificationCenter();
    fetchServerNotifications();
    setInterval(fetchServerNotifications, NOTIF_POLL_MS);
}

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initNotificationCenter);
} else {
    initNotificationCenter();
}

// Right after signing in: when and from where the previous sign-in was, and
// wrong passwords tried since (auth_manager.record_signin). Shown once.
(function showLastSignin() {
    let info = null;
    try {
        info = JSON.parse(sessionStorage.getItem('alvaos_last_signin') || 'null');
        sessionStorage.removeItem('alvaos_last_signin');
    } catch (_e) {
        return;
    }
    if (!info) return;
    const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const when = (iso) => {
        const d = new Date(iso);
        return Number.isNaN(d.getTime()) ? '' : d.toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
    };
    const show = () => {
        if (typeof window.showToast !== 'function') return;
        const prev = info.previous;
        const parts = [];
        if (prev) parts.push(`Last sign-in: ${esc(when(prev.at))}, ${esc(prev.device || 'unknown device')}${prev.ip ? ` from ${esc(prev.ip)}` : ''}.`);
        if (info.failed > 0) {
            parts.push(`<strong>${Number(info.failed)} wrong password${info.failed === 1 ? '' : 's'}</strong> since then${(info.failed_from || []).length ? ` (from ${info.failed_from.map(esc).join(', ')})` : ''}. If that was not you, change the password.`);
        }
        if (!parts.length) return;
        window.showToast(parts.join(' '), info.failed > 0 ? 'warning' : 'info',
            info.failed > 0 ? { html: true, link: 'system.html#security' } : { html: true });
    };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => setTimeout(show, 600));
    else setTimeout(show, 600);
})();

// ── Running tasks (next to the bell, like the jobs list in TrueNAS) ────────────
//
// GET /api/v1/jobs (backend/jobs.py): driver installs, app installs and updates,
// AlvaOS updates, data checks. The button only shows while something runs or a
// finished task has not been seen yet; a task that ends while a page is open
// (or ended a moment ago) says so in a toast.
(function runningTasks() {
    const path = window.location.pathname;
    if (path.includes('login.html') || path.includes('setup.html')) return;

    const FAST_MS = 2000;
    const SLOW_MS = 30000;
    const SEEN_KEY = 'alvaos_jobs_seen';
    const TOLD_KEY = 'alvaos_jobs_told';
    const FRESH_MS = 3 * 60 * 1000;     // a task that ended this recently is still news
    // Pages that start a task: look again right away instead of in 30 s.
    const STARTS_TASK = /\/api\/v1\/(system\/gpu\/install|apps\/|updates\/(alvaos|debian|offline|rollback)|storage\/pools\/[^/]+\/scrub)/;

    let tasks = [];
    let wrap = null;
    let timer = null;
    let firstLoad = true;

    const icon = (name, cls = '') => (window.alvaIcon ? window.alvaIcon(name, cls, 'aria-hidden="true"') : '');
    const readIds = (key) => {
        try { return new Set(JSON.parse(localStorage.getItem(key) || '[]')); } catch (e) { return new Set(); }
    };
    const writeIds = (key, ids) => {
        try { localStorage.setItem(key, JSON.stringify([...ids].slice(-100))); } catch (e) { /* no storage */ }
    };
    const safeLink = (link) => (/^[a-z0-9-]+\.html(#[\w=-]*)?$/i.test(link || '') ? link : '');

    function taskHtml(t) {
        const link = safeLink(t.link);
        const tag = link ? 'a' : 'div';
        const href = link ? ` href="${escapeHtml(link)}"` : '';
        let status;
        if (t.state === 'running') {
            const known = typeof t.progress === 'number';
            const pct = known ? Math.round(t.progress) : null;
            status = `
                <div class="task-line">
                    <span class="task-step">${escapeHtml(t.step || 'Working on it')}</span>
                    ${known ? `<span class="task-pct">${pct} %</span>` : ''}
                </div>
                <div class="task-bar${known ? '' : ' indeterminate'}" role="progressbar" aria-label="${escapeHtml(t.title)}"
                    aria-valuemin="0" aria-valuemax="100"${known ? ` aria-valuenow="${pct}"` : ''}>
                    <span style="${known ? `width:${pct}%` : ''}"></span>
                </div>`;
        } else if (t.state === 'failed') {
            status = `<div class="task-result">${escapeHtml(t.error || 'It did not finish.')}</div>`;
        } else {
            status = `<div class="task-result">${escapeHtml(t.done_text || `Done ${timeAgo(t.finished_at)}.`)}</div>`;
        }
        const mark = t.state === 'running' ? icon('loader-circle', 'task-spin')
            : icon(t.state === 'failed' ? 'circle-x' : 'circle-check');
        return `
            <${tag} class="task-item task-${escapeHtml(t.state)}"${href}>
                <span class="task-mark">${mark}</span>
                <div class="task-body">
                    <div class="task-title">${escapeHtml(t.title)}</div>
                    ${status}
                </div>
            </${tag}>`;
    }

    function render() {
        if (!wrap) return;
        const running = tasks.filter((t) => t.state === 'running');
        const seen = readIds(SEEN_KEY);
        const unseen = tasks.filter((t) => t.state !== 'running' && !seen.has(t.id));
        const panel = wrap.querySelector('.tasks-panel');
        const open = !panel.hidden;
        wrap.hidden = !running.length && !unseen.length && !open;

        const btn = wrap.querySelector('.tasks-btn');
        const failed = unseen.some((t) => t.state === 'failed');
        btn.classList.toggle('busy', running.length > 0);
        btn.classList.toggle('failed', !running.length && failed);
        btn.innerHTML = running.length
            ? `${icon('loader-circle', 'tasks-icon task-spin')}<span class="tasks-count">${running.length}</span>`
            : icon(failed ? 'circle-x' : 'circle-check', 'tasks-icon');
        btn.setAttribute('aria-label', running.length
            ? `${running.length} task${running.length === 1 ? '' : 's'} running`
            : 'Finished tasks');
        btn.title = running.length === 1 ? running[0].title : (running.length ? `${running.length} tasks running` : 'Tasks');

        const list = wrap.querySelector('.tasks-list');
        list.innerHTML = tasks.length
            ? tasks.map(taskHtml).join('')
            : '<div class="notif-empty">Nothing is running.</div>';
        if (open) markSeen();
    }

    function markSeen() {
        const seen = readIds(SEEN_KEY);
        tasks.forEach((t) => { if (t.state !== 'running') seen.add(t.id); });
        writeIds(SEEN_KEY, seen);
    }

    function announce() {
        const told = readIds(TOLD_KEY);
        tasks.forEach((t) => {
            if (t.state === 'running' || told.has(t.id)) return;
            told.add(t.id);     // older ones were marked as told on the first load
            const link = safeLink(t.link) || null;
            if (t.state === 'failed') {
                window.showToast(`${t.title} did not finish. ${t.error || ''}`.trim(), 'error', { title: t.title, link });
            } else {
                window.showToast(t.done_text || `${t.title}: done.`, 'success', { link });
            }
        });
        writeIds(TOLD_KEY, told);
    }

    function poll() {
        clearTimeout(timer);
        const token = getAuthToken();
        if (!token) return;
        fetch('/api/v1/jobs', { headers: { Authorization: token } })
            .then((res) => (res.ok ? res.json() : null))
            .then((data) => {
                if (!data || !Array.isArray(data.jobs)) return;
                tasks = data.jobs;
                // A task that ended a moment ago is news on the page opened next, older ones are not.
                if (firstLoad) {
                    const told = readIds(TOLD_KEY);
                    tasks.forEach((t) => {
                        const age = Date.now() - new Date(t.finished_at).getTime();
                        if (t.state !== 'running' && !(age < FRESH_MS)) told.add(t.id);
                    });
                    writeIds(TOLD_KEY, told);
                }
                firstLoad = false;
                announce();
                render();
            })
            .catch(() => { })
            .finally(() => {
                const busy = tasks.some((t) => t.state === 'running');
                timer = setTimeout(poll, busy && !document.hidden ? FAST_MS : SLOW_MS);
            });
    }

    function soon(ms) {
        clearTimeout(timer);
        timer = setTimeout(poll, ms);
    }

    function inject() {
        if (!getAuthToken()) return;
        const actions = document.querySelector('.topbar .topbar-actions');
        if (!actions || document.getElementById('tasks-btn')) return;
        wrap = document.createElement('div');
        wrap.className = 'tasks-wrap';
        wrap.hidden = true;
        wrap.innerHTML = `
            <button type="button" id="tasks-btn" class="tasks-btn" aria-haspopup="true" aria-expanded="false"></button>
            <div class="tasks-panel notif-panel" role="region" aria-label="Running tasks" hidden>
                <div class="notif-panel-header"><span>Tasks</span></div>
                <div class="tasks-list notif-panel-list"></div>
            </div>`;
        const bell = actions.querySelector('.notif-bell-wrap');
        if (bell) bell.before(wrap); else actions.prepend(wrap);
        const btn = wrap.querySelector('.tasks-btn');
        const panel = wrap.querySelector('.tasks-panel');
        const setOpen = (open) => {
            panel.hidden = !open;
            btn.setAttribute('aria-expanded', String(open));
            if (open) {
                const other = document.getElementById('notif-panel');
                if (other) other.style.display = 'none';
                markSeen();
            }
            render();
        };
        btn.addEventListener('click', (event) => {
            event.stopPropagation();
            setOpen(panel.hidden);
        });
        document.getElementById('notif-bell')?.addEventListener('click', () => { if (!panel.hidden) setOpen(false); });
        document.addEventListener('click', (event) => {
            if (!panel.hidden && !wrap.contains(event.target)) setOpen(false);
        });
        document.addEventListener('keydown', (event) => {
            if (event.key === 'Escape' && !panel.hidden) { setOpen(false); btn.focus(); }
        });
        render();
    }

    // Starting a task anywhere: look right away, and again when the request is answered.
    const originalFetch = window.fetch.bind(window);
    window.fetch = function (input, init) {
        const url = typeof input === 'string' ? input : (input && input.url) || '';
        const method = String((init && init.method) || (input && input.method) || 'GET').toUpperCase();
        const promise = originalFetch(input, init);
        if (method !== 'GET' && STARTS_TASK.test(url)) {
            soon(1200);
            promise.then(() => soon(300), () => { });
        }
        return promise;
    };

    window.alvaosTasks = { refresh: () => soon(0) };

    const start = () => {
        inject();
        poll();
        document.addEventListener('visibilitychange', () => { if (!document.hidden) soon(0); });
    };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
    else start();
})();

// SD cards and USB drives to import photos from: its own file, on every page.
if (document.getElementById('main-content') && !window.alvaosUsbImport) {
    window.alvaosUsbImport = true;
    const usbScript = document.createElement('script');
    usbScript.src = 'usb-import.js';
    usbScript.async = false;
    document.body.appendChild(usbScript);
}
