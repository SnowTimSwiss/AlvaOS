// AlvaOS Users: the people who use this NAS (share and Hub accounts, separate
// from the admin login). users.html shows one card per person; what they can
// open, their personal folder and their password are changed in dialogs.
// storage.html loads this file too: the share dialogs use usersApi,
// usersApiError and USERNAME_PATTERN to add a person on the spot.
// API_BASE is defined in app.js.

const USERNAME_PATTERN = /^[a-z_][a-z0-9_-]{1,31}$/;

const usersState = { users: [], shares: [], hub: null, pools: [] };

function usersNotify(message, type = 'info') {
    if (window.showToast) {
        window.showToast(message, type);
        return;
    }
    if (type === 'error') console.error(message);
    else console.log(message);
}

function usersEscapeHtml(value) {
    return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

async function usersConfirm(message, options = {}) {
    if (typeof window.showConfirm === 'function') {
        return await window.showConfirm(message, options);
    }
    return false;
}

async function usersReadJson(response) {
    if (!response) return null;
    try {
        return await response.json();
    } catch {
        return null;
    }
}

function usersApiError(response, payload, fallback, forbiddenMessage = 'Only the admin can do this.') {
    const explicit = String(payload?.error || '').trim();
    if (explicit) return explicit;
    if (response?.status === 403) return forbiddenMessage;
    if (response?.status === 404) return 'User not found.';
    return fallback;
}

async function usersApi(path, options = {}) {
    const requestOptions = { ...options };
    const headers = requestOptions.headers ? { ...requestOptions.headers } : {};
    headers.Authorization = localStorage.getItem('alvaos_token') || '';

    if (Object.prototype.hasOwnProperty.call(requestOptions, 'json')) {
        headers['Content-Type'] = 'application/json';
        requestOptions.body = JSON.stringify(requestOptions.json);
        delete requestOptions.json;
    }

    requestOptions.headers = headers;

    let response;
    try {
        response = await fetch(`${API_BASE}${path}`, requestOptions);
    } catch {
        if (options.method && options.method !== 'GET') usersNotify('AlvaOS did not answer. Check that it is on, then try again.', 'error');
        return null;
    }

    if (response.status === 401) {
        window.location.href = '/login.html';
        return null;
    }

    return response;
}

// GET a path; the JSON answer, or null when it did not work.
async function usersGet(path) {
    const response = await usersApi(path);
    return response && response.ok ? await usersReadJson(response) : null;
}

// Send JSON; the answer, or throws with a sentence to show.
async function usersSend(method, path, json, fallback) {
    const response = await usersApi(path, { method, json });
    const result = await usersReadJson(response);
    if (!response) throw new Error('No connection to the NAS.');
    if (!response.ok) throw new Error(usersApiError(response, result, fallback));
    return result || {};
}

function usersIcon(name) {
    return window.alvaIcon ? window.alvaIcon(name, '', 'aria-hidden="true"') : '';
}

function usersGb(bytes) {
    return window.alvaosFormatBytes(bytes);
}

function usersList(items) {
    return items.length <= 1 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

function setUsersContainerMessage(message, className = 'tab-loading') {
    const container = document.getElementById('users-container');
    if (!container) return;
    container.innerHTML = `<p class="${className}">${usersEscapeHtml(message)}</p>`;
}

function setUserRowBusy(row, busy) {
    if (!row) return;
    row.classList.toggle('is-busy', !!busy);
    row.querySelectorAll('button').forEach((el) => {
        el.disabled = !!busy;
    });
}

document.addEventListener('DOMContentLoaded', () => {
    // Only on users.html: storage.html loads this file for its helpers.
    if (!document.getElementById('users-container')) return;
    document.getElementById('create-user-btn')?.addEventListener('click', showCreateUserModal);
    document.addEventListener('click', (event) => {
        document.querySelectorAll('details.more-menu[open]').forEach((menu) => {
            if (!menu.contains(event.target)) menu.open = false;
        });
    });
    loadUsers();
});

// ── Loading ──────────────────────────────────────────────────────────────────

async function loadUsers() {
    const container = document.getElementById('users-container');
    if (!container) return;
    if (!container.querySelector('.user-card')) setUsersContainerMessage('Loading…');

    const [response, shares, hub, pools] = await Promise.all([
        usersApi('/users'), usersGet('/storage/shares'), usersGet('/hub'), usersGet('/storage/pools'),
    ]);
    const data = response ? await usersReadJson(response) : null;

    if (response && response.status === 403) {
        setUsersContainerMessage('Only the admin can see the people.');
        return;
    }
    if (!response || !response.ok || !data) {
        window.renderLoadFailure(container, {
            title: 'Could not load the people',
            detail: 'AlvaOS did not answer. Nobody was changed or removed.',
            onRetry: loadUsers,
        });
        return;
    }

    usersState.users = data.users || [];
    usersState.shares = (shares && shares.shares) || [];
    usersState.hub = hub && Array.isArray(hub.apps) ? hub : null;
    usersState.pools = ((pools && pools.pools) || []).filter((p) => p.is_managed !== false && !p.is_system_pool && p.mount_point && p.mount_point !== '/');
    renderUsers();
}

// ── What a person can open ──────────────────────────────────────────────────

// Shared folders (not anyone's personal one) a person can open: [{share, role}].
function sharesOfUser(username, shares = usersState.shares) {
    return shares
        .filter((share) => share.protocol !== 'nfs' && !share.personal_for
            && ['read', 'write'].includes((share.smb_permissions || {})[username]))
        .map((share) => ({ share, name: share.name, role: share.smb_permissions[username] === 'write' && !share.read_only ? 'edit' : 'read' }))
        .sort((a, b) => a.name.localeCompare(b.name));
}

function personalFolderOf(username) {
    return usersState.shares.find((share) => share.personal_for === username) || null;
}

// Hub apps someone can sign in to (on, not a built-in feature).
function hubAppsList() {
    const hub = usersState.hub;
    if (!hub || hub.enabled === false) return [];
    return hub.apps.filter((app) => app.enabled && !app.feature);
}

function hubAllows(app, username) {
    const byId = Object.fromEntries((usersState.hub?.apps || []).map((a) => [a.id, a]));
    const one = (a) => !!a && a.enabled && (a.people == null || a.people.includes(username));
    return one(app) && (app.needs || []).every((need) => one(byId[need]));
}

// "Opens Documents, Photos and their own folder · Hub": one short line.
function usersAccessLine(username) {
    const names = sharesOfUser(username).map((a) => a.name);
    const items = names.length > 3 ? [`${names.length} shared folders`] : names.slice();
    if (personalFolderOf(username)) items.push('their own folder');
    const hub = hubAppsList().some((app) => hubAllows(app, username));
    if (!items.length) return hub ? 'Only the Hub' : 'Nothing yet';
    return `Opens ${usersList(items)}${hub ? ' · Hub' : ''}`;
}

// How much of their own folder someone has used, and its limit. A click changes it.
function usersSpaceHtml(username) {
    const folder = personalFolderOf(username);
    if (!folder) return '';
    const quota = Number(folder.quota_bytes) || 0;
    const used = folder.used_bytes == null ? null : Number(folder.used_bytes);
    const pct = quota && used != null ? Math.min(100, Math.round((used / quota) * 100)) : null;
    const text = !quota ? 'No space limit'
        : used == null ? `Up to ${usersGb(quota)}` : `${usersGb(used)} of ${usersGb(quota)} used`;
    return `<button type="button" class="user-space" aria-label="${usersEscapeHtml(`${username}'s space: ${text}. Change the limit`)}">
        <span class="user-space-line"><span>${usersEscapeHtml(text)}</span><span class="user-space-change">${quota ? 'Change' : 'Set a limit'}</span></span>
        ${pct === null ? '' : `<span class="ov-bar" aria-hidden="true"><span class="${pct >= 95 ? 'bad' : pct >= 85 ? 'warn' : ''}" style="width:${pct}%"></span></span>`}
    </button>`;
}

// ── Cards ────────────────────────────────────────────────────────────────────

function renderUsers() {
    const container = document.getElementById('users-container');
    if (!container) return;
    const users = usersState.users;

    if (!users.length) {
        container.innerHTML = `
            <div class="users-empty">
                <strong>No people yet</strong>
                <p>Add the people in your home. Each gets a name and password.</p>
                <button type="button" class="btn-primary" onclick="showCreateUserModal()">Add person</button>
            </div>`;
        return;
    }

    container.innerHTML = users.map((user) => {
        const username = String(user?.username || '').trim();
        const name = usersEscapeHtml(username);
        const broken = user.system_exists === false;
        const needsPassword = !broken && user.files_ready === false;
        const line = broken
            ? '<div class="user-line warn">This account is damaged. Remove it and add it again.</div>'
            : needsPassword
                ? '<div class="user-line warn">Set the password once more for the Hub.</div>'
                : `<div class="user-line">${usersEscapeHtml(usersAccessLine(username))}</div>`;
        return `
            <div class="user-card" data-user="${name}">
                <div class="user-top">
                    <span class="avatar" aria-hidden="true">${usersEscapeHtml(username.slice(0, 1))}</span>
                    <div class="user-who">
                        <div class="user-name">${name}</div>
                        ${line}
                    </div>
                </div>
                ${usersSpaceHtml(username)}
                <div class="user-actions">
                    ${needsPassword
                        ? '<button type="button" class="btn-secondary password-btn">Set password</button>'
                        : '<button type="button" class="btn-secondary access-btn">What they can open</button>'}
                    <details class="more-menu">
                        <summary aria-label="More for ${name}" title="More">⋯</summary>
                        <div class="more-menu-list" role="menu">
                            ${needsPassword ? '<button type="button" role="menuitem" class="access-btn">What they can open</button>' : ''}
                            ${!broken && !needsPassword && hubAllowsSomething(username) ? '<button type="button" role="menuitem" class="phone-btn">Connect their phone</button>' : ''}
                            <button type="button" role="menuitem" class="folder-btn">Personal folder</button>
                            ${needsPassword ? '' : '<button type="button" role="menuitem" class="password-btn">Change password</button>'}
                            <button type="button" role="menuitem" class="danger remove-btn">Remove ${name}</button>
                        </div>
                    </details>
                </div>
            </div>`;
    }).join('');

    container.querySelectorAll('.user-card').forEach((row) => {
        const username = row.dataset.user;
        const closeMenu = () => { const menu = row.querySelector('details.more-menu'); if (menu) menu.open = false; };
        const on = (selector, handler) => row.querySelectorAll(selector).forEach((btn) => btn.addEventListener('click', () => { closeMenu(); handler(); }));
        on('.access-btn', () => showAccessDialog(username));
        on('.phone-btn', () => showPhoneDialog(username));
        on('.folder-btn, .user-space', () => showPersonalFolderDialog(username));
        on('.password-btn', () => showPasswordResetModal(username, row));
        on('.remove-btn', () => deleteUser(username, row));
    });
}

// ── What they can open (shared folders and Hub apps) ─────────────────────────

function showAccessDialog(username) {
    const shares = usersState.shares
        .filter((share) => share.protocol !== 'nfs' && !share.personal_for)
        .sort((a, b) => String(a.name).localeCompare(String(b.name)));
    const apps = hubAppsList();
    const roleOf = (share) => {
        const perm = (share.smb_permissions || {})[username];
        if (perm === 'write' && !share.read_only) return 'write';
        return perm === 'read' || perm === 'write' ? 'read' : '';
    };

    const shareRows = shares.map((share) => {
        const label = usersEscapeHtml(share.name);
        if (share.guest_access) {
            return `<div class="access-row"><span>${label}</span><span class="muted">Everyone</span></div>`;
        }
        const role = roleOf(share);
        return `
            <div class="access-row">
                <span id="acc-${usersEscapeHtml(share.id)}">${label}</span>
                <select data-share="${usersEscapeHtml(share.id)}" aria-labelledby="acc-${usersEscapeHtml(share.id)}">
                    <option value="" ${role === '' ? 'selected' : ''}>No access</option>
                    <option value="read" ${role === 'read' ? 'selected' : ''}>Can read</option>
                    ${share.read_only ? '' : `<option value="write" ${role === 'write' ? 'selected' : ''}>Can edit</option>`}
                </select>
            </div>`;
    }).join('') || '<p class="muted" style="margin: 0;">No shared folders yet.</p>';

    const appRows = apps.map((app) => `
        <div class="access-row">
            <label><span>${usersEscapeHtml(app.name)}</span>
                <input type="checkbox" data-app="${usersEscapeHtml(app.id)}" ${hubAllows(app, username) ? 'checked' : ''}></label>
        </div>`).join('');

    const dlg = openDialog({
        title: `What ${usersEscapeHtml(username)} can open`,
        form: true,
        body: `
            <section class="access-group">
                <h3>Shared folders</h3>
                ${shareRows}
            </section>
            ${apps.length ? `
            <section class="access-group">
                <h3>Hub</h3>
                ${appRows}
            </section>` : ''}
            <div class="user-modal-error" id="access-error" role="alert"></div>`,
        actions: `
            <button type="button" class="btn-secondary" data-close>Cancel</button>
            <button type="submit" class="btn-primary" id="access-save">Save</button>`,
    });

    // An app that needs another (Photos needs Files) follows it.
    const syncNeeds = () => {
        apps.forEach((app) => {
            const box = dlg.$(`input[data-app="${app.id}"]`);
            const missing = (app.needs || []).some((need) => {
                const other = dlg.$(`input[data-app="${need}"]`);
                return other && !other.checked;
            });
            if (box) {
                box.disabled = missing;
                if (missing) box.checked = false;
            }
        });
    };
    dlg.$$('input[data-app]').forEach((box) => box.addEventListener('change', syncNeeds));
    syncNeeds();

    dlg.form.addEventListener('submit', async (event) => {
        event.preventDefault();
        const error = dlg.$('#access-error');
        const save = dlg.$('#access-save');
        error.textContent = '';
        save.disabled = true;
        save.textContent = 'Saving…';
        try {
            await saveAccess(username, shares, apps, dlg, roleOf);
            dlg.close();
            usersNotify(`Saved what ${username} can open.`, 'success');
            loadUsers();
        } catch (problem) {
            error.textContent = problem.message;
            save.disabled = false;
            save.textContent = 'Save';
            loadUsers();
        }
    });
}

async function saveAccess(username, shares, apps, dlg, roleOf) {
    for (const select of dlg.$$('select[data-share]')) {
        const share = shares.find((s) => String(s.id) === select.dataset.share);
        if (!share || select.value === roleOf(share)) continue;
        const perms = { ...(share.smb_permissions || {}) };
        if (select.value) perms[username] = select.value;
        else delete perms[username];
        if (!share.guest_access && !Object.values(perms).some((r) => r === 'read' || r === 'write')) {
            throw new Error(`${share.name} needs at least one person. Give someone else access to it first.`);
        }
        await usersSend('PUT', '/storage/shares/permissions',
            { share_id: share.id, smb_permissions: perms, guest_access: !!share.guest_access },
            `Access to ${share.name} was not changed.`);
    }

    const everyone = (usersState.hub?.people || usersState.users.map((u) => u.username)).slice();
    const changes = {};
    apps.forEach((app) => {
        const box = dlg.$(`input[data-app="${app.id}"]`);
        if (!box || box.checked === hubAllows(app, username)) return;
        const current = app.people == null ? everyone.slice() : app.people.slice();
        const next = box.checked ? [...new Set([...current, username])] : current.filter((p) => p !== username);
        if (!next.length) throw new Error(`Someone has to keep ${app.name}. Turn it off on the Hub page instead.`);
        changes[app.id] = { people: everyone.every((p) => next.includes(p)) ? null : next.sort() };
    });
    if (Object.keys(changes).length) {
        await usersSend('POST', '/hub', { apps: changes }, 'The Hub was not changed.');
    }
}

// ── Personal folder ──────────────────────────────────────────────────────────

const PERSONAL_LIMITS = [['', 'No limit'], ['10', '10 GB'], ['50', '50 GB'], ['100', '100 GB'], ['200', '200 GB'], ['500', '500 GB'], ['1000', '1 TB'], ['other', 'Other…']];

function limitOptions(currentGb) {
    const known = PERSONAL_LIMITS.some(([v]) => v === String(currentGb || ''));
    const value = currentGb && !known ? 'other' : String(currentGb || '');
    return PERSONAL_LIMITS.map(([v, l]) => `<option value="${v}" ${v === value ? 'selected' : ''}>${l}</option>`).join('');
}

function bindLimit(dlg) {
    const select = dlg.$('#personal-limit');
    const other = dlg.$('#personal-other-field');
    select?.addEventListener('change', () => { other.hidden = select.value !== 'other'; });
    return () => {
        const raw = select.value === 'other' ? dlg.$('#personal-other').value : select.value;
        return raw ? Number(raw) : null;
    };
}

function limitFieldsHtml(currentGb) {
    const known = PERSONAL_LIMITS.some(([v]) => v === String(currentGb || ''));
    return `
        <label class="personal-field">Space limit
            <select id="personal-limit" class="user-modal-input">${limitOptions(currentGb)}</select></label>
        <label class="personal-field" id="personal-other-field" ${currentGb && !known ? '' : 'hidden'}>Limit in GB
            <input type="number" id="personal-other" class="user-modal-input" min="1" step="1" value="${currentGb && !known ? usersEscapeHtml(currentGb) : ''}" placeholder="e.g. 200"></label>`;
}

function showPersonalFolderDialog(username) {
    const folder = personalFolderOf(username);
    const name = usersEscapeHtml(username);
    if (!folder) {
        const hub = usersState.hub;
        const canMake = hub && (hub.needs_personal_folder || []).includes(username) && usersState.pools.length;
        const dlg = openDialog({
            title: 'Personal folder',
            size: 'narrow',
            form: !!canMake,
            steps: canMake ? [({ $ }) => { $('#personal-other-field').hidden = false; }] : [],
            body: canMake ? `
                <p class="user-modal-text">${name} has no personal folder yet. The Hub keeps their own photos and calendars there.</p>
                <label class="personal-field">Pool
                    <select id="personal-pool" class="user-modal-input">${usersState.pools.map((p) => `<option value="${usersEscapeHtml(p.id)}">${usersEscapeHtml(p.name || p.id)}</option>`).join('')}</select></label>
                ${limitFieldsHtml('')}
                <div class="user-modal-error" id="personal-error" role="alert"></div>`
                : `<p class="user-modal-text" style="margin: 0;">${name} has no personal folder. One is made when you add a user, or when a Hub app needs it.</p>`,
            actions: canMake
                ? '<button type="button" class="btn-secondary" data-close>Cancel</button><button type="submit" class="btn-primary" id="personal-save">Make folder</button>'
                : '<button type="button" class="btn-secondary" data-close>Close</button>',
        });
        if (!canMake) return;
        const readLimit = bindLimit(dlg);
        dlg.form.addEventListener('submit', async (event) => {
            event.preventDefault();
            const limit = readLimit();
            if (limit !== null && !(limit >= 1)) {
                dlg.$('#personal-error').textContent = 'Enter the space limit in GB, at least 1.';
                return;
            }
            try {
                await usersSend('POST', '/hub', { personal_folders: { pool_id: dlg.$('#personal-pool').value, limit_gb: limit } }, 'The folder was not made.');
                dlg.close();
                usersNotify(`${username} has a personal folder now.`, 'success');
                loadUsers();
            } catch (problem) {
                dlg.$('#personal-error').textContent = problem.message;
            }
        });
        return;
    }

    const quota = Number(folder.quota_bytes) || 0;
    const used = folder.used_bytes != null ? Number(folder.used_bytes) : null;
    const pct = quota && used != null ? Math.min(100, Math.round((used / quota) * 100)) : 0;
    const currentGb = quota ? Math.round(quota / 1e9) : '';
    const dlg = openDialog({
        title: 'Personal folder',
        size: 'narrow',
        form: true,
        steps: [({ $ }) => { $('#personal-other-field').hidden = false; }],
        body: `
            <p class="user-modal-text">Only ${name} can open this folder.</p>
            ${quota && used != null ? `<div class="folder-usage">${usersEscapeHtml(usersGb(used))} of ${usersEscapeHtml(usersGb(quota))} used</div>
                <div class="folder-bar"><span style="width: ${pct}%"></span></div>` : ''}
            ${limitFieldsHtml(currentGb)}
            <div class="user-modal-error" id="personal-error" role="alert"></div>`,
        actions: `
            <button type="button" class="btn-secondary" data-close>Cancel</button>
            <button type="submit" class="btn-primary" id="personal-save">Save</button>`,
    });
    const readLimit = bindLimit(dlg);
    dlg.form.addEventListener('submit', async (event) => {
        event.preventDefault();
        const limit = readLimit();
        if (limit !== null && !(limit >= 1)) {
            dlg.$('#personal-error').textContent = 'Enter the space limit in GB, at least 1.';
            return;
        }
        try {
            await usersSend('PUT', '/storage/shares/quota', { share_id: folder.id, limit_gb: limit }, 'The limit was not changed.');
            dlg.close();
            usersNotify(limit ? `${username} can now keep up to ${limit} GB.` : `${username}'s folder has no limit now.`, 'success');
            loadUsers();
        } catch (problem) {
            dlg.$('#personal-error').textContent = problem.message;
        }
    });
}

// ── Add a person ─────────────────────────────────────────────────────────────

async function showCreateUserModal() {
    let pools = usersState.pools;
    if (!pools.length) {
        const data = await usersGet('/storage/pools');
        pools = ((data && data.pools) || []).filter((p) => p.is_managed !== false && !p.is_system_pool && p.mount_point && p.mount_point !== '/');
    }
    if (!usersState.shares.length) {
        const data = await usersGet('/storage/shares');
        usersState.shares = (data && data.shares) || [];
    }
    if (!usersState.hub) {
        const hub = await usersGet('/hub');
        usersState.hub = hub && Array.isArray(hub.apps) ? hub : null;
    }
    const shares = usersState.shares
        .filter((share) => share.protocol !== 'nfs' && !share.personal_for && !share.guest_access)
        .sort((a, b) => String(a.name).localeCompare(String(b.name)));
    const hubApps = hubAppsList();

    const dlg = openDialog({
        title: 'Add person',
        form: true,
        // The last step shows how they get in, with its QR code.
        steps: [hubStepView('name')],
        body: `
            <div class="modal-row">
                <label class="personal-field">Name
                    <input type="text" id="create-user-name-input" class="user-modal-input" placeholder="e.g. alex" autocomplete="off" autocapitalize="none" spellcheck="false" />
                    <span id="create-user-name-error" class="user-modal-error" role="alert"></span></label>
                <label class="personal-field">Password
                    <input type="password" id="create-user-pass-input" class="user-modal-input" placeholder="At least 8 characters" autocomplete="new-password" />
                    <span id="create-user-pass-error" class="user-modal-error" role="alert"></span></label>
            </div>
            ${shares.length ? `
            <section class="access-group">
                <h3>Which folders can they open?</h3>
                ${shares.map((share) => `
                <div class="access-row"><label><span>${usersEscapeHtml(share.name)}</span>
                    <input type="checkbox" data-share-new="${usersEscapeHtml(share.id)}"></label></div>`).join('')}
            </section>` : ''}
            ${hubApps.length ? `
            <label class="personal-toggle"><input type="checkbox" id="hub-on" checked> They can sign in to the Hub</label>` : ''}
            ${pools.length ? `
            <label class="personal-toggle"><input type="checkbox" id="personal-on" checked> Give them a folder of their own</label>
            <details class="personal-opts" id="personal-opts">
                <summary>Folder settings</summary>
                <div class="modal-row">
                    ${pools.length > 1 ? `<label class="personal-field">Where<select id="personal-pool" class="user-modal-input">${pools.map((p) => `<option value="${usersEscapeHtml(p.id)}">${usersEscapeHtml(p.name || p.id)}</option>`).join('')}</select></label>` : ''}
                    ${limitFieldsHtml('')}
                </div>
            </details>
            <div id="personal-error" class="user-modal-error" role="alert"></div>` : ''}`,
        actions: `
            <button type="button" class="btn-secondary" data-close>Cancel</button>
            <button type="submit" id="confirm-create-btn" class="btn-primary">Add person</button>`,
    });
    const nameInput = dlg.$('#create-user-name-input');
    const passInput = dlg.$('#create-user-pass-input');
    const confirmBtn = dlg.$('#confirm-create-btn');
    const personalOn = dlg.$('#personal-on');
    const readLimit = pools.length ? bindLimit(dlg) : () => null;
    personalOn?.addEventListener('change', () => { dlg.$('#personal-opts').hidden = !personalOn.checked; });
    nameInput?.focus();

    dlg.form.addEventListener('submit', async (event) => {
        event.preventDefault();
        const username = String(nameInput.value || '').trim();
        const password = String(passInput.value || '');
        const setError = (id, text) => { const el = dlg.$(id); if (el) el.textContent = text || ''; };
        setError('#create-user-name-error', '');
        setError('#create-user-pass-error', '');
        setError('#personal-error', '');

        if (!username) return setError('#create-user-name-error', 'Enter a name.');
        if (!USERNAME_PATTERN.test(username)) return setError('#create-user-name-error', 'Lowercase letters and numbers, starting with a letter.');
        if (password.length < 8) return setError('#create-user-pass-error', 'Use at least 8 characters.');
        let personal = null;
        if (personalOn && personalOn.checked) {
            const limit = readLimit();
            if (limit !== null && !(limit >= 1)) return setError('#personal-error', 'Enter the space limit in GB, at least 1.');
            personal = { pool_id: dlg.$('#personal-pool')?.value || pools[0].id, limit_gb: limit };
        }
        const folderIds = dlg.$$('input[data-share-new]:checked').map((box) => box.dataset.shareNew);
        const hubOn = dlg.$('#hub-on') ? dlg.$('#hub-on').checked : null;

        confirmBtn.disabled = true;
        confirmBtn.textContent = 'Adding…';
        const created = await createUser(username, password, personal, { folderIds, hubOn });
        confirmBtn.disabled = false;
        confirmBtn.textContent = 'Add person';
        if (created) {
            if (hubOn !== false && hubAllowsSomething(username)) showHubStep(dlg, username);
            else {
                dlg.close();
                usersNotify(`${username} was added.`, 'success');
            }
        }
        return undefined;
    });
}

async function createUser(username, password, personal = null, access = null) {
    const response = await usersApi('/users', {
        method: 'POST',
        json: personal ? { username, password, personal_folder: personal } : { username, password }
    });
    const result = await usersReadJson(response);

    if (!response) return false;
    if (!response.ok) {
        usersNotify(usersApiError(response, result, 'The person could not be added.', 'Only the admin can add people.'), 'error');
        return false;
    }

    if (result?.warning) usersNotify(result.warning, 'warning');
    if (access) {
        try {
            await applyNewPersonAccess(username, access);
        } catch (problem) {
            usersNotify(`${username} was added, but ${problem.message} Use “What they can open” to finish.`, 'warning');
        }
    }
    await loadUsers();
    return true;
}

// The folders ticked and the Hub choice of the "Add person" dialog.
async function applyNewPersonAccess(username, { folderIds = [], hubOn = null }) {
    const [sharesData, hub] = await Promise.all([usersGet('/storage/shares'), usersGet('/hub')]);
    const shares = (sharesData && sharesData.shares) || [];
    for (const id of folderIds) {
        const share = shares.find((s) => String(s.id) === String(id));
        if (!share) continue;
        const perms = { ...(share.smb_permissions || {}), [username]: share.read_only ? 'read' : 'write' };
        await usersSend('PUT', '/storage/shares/permissions',
            { share_id: share.id, smb_permissions: perms, guest_access: !!share.guest_access },
            `access to ${share.name} was not set.`);
    }
    if (hubOn === null || !hub || !Array.isArray(hub.apps)) return;
    const everyone = (hub.people || []).slice();
    if (!everyone.includes(username)) everyone.push(username);
    const changes = {};
    hub.apps.filter((app) => app.enabled && !app.feature).forEach((app) => {
        const current = app.people == null ? everyone.slice() : app.people.slice();
        if (hubOn === current.includes(username)) return;
        const next = hubOn ? [...current, username] : current.filter((p) => p !== username);
        if (!next.length) return;
        changes[app.id] = { people: everyone.every((p) => next.includes(p)) ? null : next.sort() };
    });
    if (Object.keys(changes).length) await usersSend('POST', '/hub', { apps: changes }, 'the Hub choice was not saved.');
}

// ── Last step: how they get in ───────────────────────────────────────────────

function hubAllowsSomething(username) {
    return hubAppsList().some((app) => hubAllows(app, username));
}

// The same address the Hub page shows (hub-admin.js).
function hubAddress() {
    const hub = usersState.hub;
    const port = window.location.protocol === 'https:' ? (hub.https_port || 9443) : hub.port;
    const host = window.alvaosWebHost ? window.alvaosWebHost() : window.location.hostname;
    return `${window.location.protocol}//${host}:${port}/`;
}

// The clipboard API is not offered over plain http.
async function usersCopy(text, field) {
    try {
        await navigator.clipboard.writeText(text);
        return true;
    } catch {
        field.select();
        try { return document.execCommand('copy'); } catch { return false; }
    }
}

// Stands in for the last step while the dialog is sized: text, address and QR code.
function hubStepView(username) {
    return {
        body: `<p class="user-modal-text">${usersEscapeHtml(username)} points their phone camera at this code, then signs in as <strong>${usersEscapeHtml(username)}</strong> with the password you chose.</p>
            <div class="hub-qr" style="height:200px"></div>
            <div class="hub-address"><input type="text" class="user-modal-input" readonly aria-label="Hub address"><button type="button" class="btn-secondary">Copy</button></div>`,
        actions: '<button type="button" class="btn-primary">Done</button>',
    };
}

// The last step of "Add person", and "Connect their phone" later (added = false).
async function showHubStep(dlg, username, added = true) {
    const url = hubAddress();
    const name = usersEscapeHtml(username);
    const signIn = `signs in as <strong>${name}</strong> with ${added ? 'the password you chose' : 'their password'}.`;
    if (added) dlg.dialog.querySelector('.modal-title span').textContent = `${username} was added`;
    dlg.body.innerHTML = `
        <p class="user-modal-text" id="hub-how">On their phone or computer, ${name} opens this address and ${signIn}</p>
        <div class="hub-address">
            <input type="text" id="hub-address" class="user-modal-input" readonly value="${usersEscapeHtml(url)}" aria-label="Hub address">
            <button type="button" class="btn-secondary" id="hub-copy">Copy</button>
        </div>`;
    dlg.dialog.querySelector('.modal-actions').innerHTML = '<button type="button" class="btn-primary" data-close>Done</button>';
    const button = dlg.$('#hub-copy');
    button.addEventListener('click', async () => {
        button.textContent = await usersCopy(url, dlg.$('#hub-address')) ? 'Copied' : 'Select and copy';
    });
    dlg.$('.modal-actions .btn-primary').focus();

    // Without a code the dialog stays as it is.
    const code = await usersGet('/hub/qr').catch(() => null);
    const how = dlg.$('#hub-how');
    if (!code || !code.qr || !how) return;
    how.innerHTML = `${name} points their phone camera at this code, then ${signIn}`;
    how.insertAdjacentHTML('afterend', `<img class="hub-qr" src="${usersEscapeHtml(code.qr)}" width="200" height="200" alt="QR code with the Hub address">`);
}

function showPhoneDialog(username) {
    const dlg = openDialog({ title: 'Connect their phone', size: 'narrow', body: '', actions: ' ', steps: [hubStepView(username)] });
    showHubStep(dlg, username, false);
}

// ── Remove ───────────────────────────────────────────────────────────────────

async function deleteUser(username, row) {
    const own = personalFolderOf(username);
    const files = own
        ? `Their folder “${own.name}” and all files stay on the NAS. Delete that folder under Storage if you no longer need it.`
        : 'Files in the shared folders stay.';
    const ok = await usersConfirm(`Remove ${username}?\n\n${username} can no longer sign in or open any folders. ${files}`,
        { confirmLabel: `Remove ${username}`, danger: true });
    if (!ok) return;

    setUserRowBusy(row, true);
    const response = await usersApi('/users', { method: 'DELETE', json: { username } });
    const result = await usersReadJson(response);
    setUserRowBusy(row, false);

    if (!response) return;
    if (!response.ok) {
        usersNotify(usersApiError(response, result, 'The person could not be removed.', 'Only the admin can remove people.'), 'error');
        return;
    }

    usersNotify(result?.message || `${username} was removed.`, 'success');
    await loadUsers();
}

// ── Password ─────────────────────────────────────────────────────────────────

function showPasswordResetModal(username, row) {
    const dlg = openDialog({
        title: `New password for ${usersEscapeHtml(username)}`,
        size: 'narrow',
        form: true,
        body: `
            <label class="personal-field">New password
                <input type="password" id="reset-pass-input" class="user-modal-input" placeholder="At least 8 characters" autocomplete="new-password" /></label>
            <div id="reset-pass-error" class="user-modal-error" role="alert"></div>`,
        actions: `
            <button type="button" class="btn-secondary" data-close>Cancel</button>
            <button type="submit" id="confirm-reset-btn" class="btn-primary">Change password</button>`,
    });
    const passwordInput = dlg.$('#reset-pass-input');
    const passError = dlg.$('#reset-pass-error');
    const confirmBtn = dlg.$('#confirm-reset-btn');
    passwordInput?.focus();

    dlg.form.addEventListener('submit', async (event) => {
        event.preventDefault();
        const newPassword = String(passwordInput.value || '');
        if (newPassword.length < 8) {
            passError.textContent = 'Use at least 8 characters.';
            return;
        }
        passError.textContent = '';
        confirmBtn.disabled = true;
        confirmBtn.textContent = 'Saving…';
        const updated = await updateUserPassword(username, newPassword, row);
        confirmBtn.disabled = false;
        confirmBtn.textContent = 'Change password';
        if (updated) dlg.close();
    });
}

async function updateUserPassword(username, password, row) {
    setUserRowBusy(row, true);
    const response = await usersApi(`/users/${encodeURIComponent(username)}`, {
        method: 'PATCH',
        json: { password }
    });
    const result = await usersReadJson(response);
    setUserRowBusy(row, false);

    if (!response) return false;
    if (!response.ok) {
        usersNotify(usersApiError(response, result, 'The password was not changed.', 'Only the admin can change passwords.'), 'error');
        return false;
    }

    usersNotify(`Password for ${username} changed.`, 'success');
    loadUsers();
    return true;
}
