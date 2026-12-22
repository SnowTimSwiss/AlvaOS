// AlvaOS Storage Management Logic
// API_BASE is defined in app.js

// Users have their own page now; old links (storage.html#users) go there.
if (location.hash === '#users') location.replace('users.html');

const IGNORED_DETECTED_POOLS_KEY = 'alvaos_ignored_detected_pools';
let storageDisksCache = [];

function showNotification(message, type = 'info') {
    if (window.showToast) {
        window.showToast(message, type);
    } else {
        console.log(`[${type}] ${message}`);
    }
}

function showError(message) {
    showNotification(message, 'error');
}

function showSuccess(message) {
    showNotification(message, 'success');
}

// Sizes everywhere come from app.js: decimal, like the label on the disk's box.
function sizeText(bytes) {
    const text = window.alvaosFormatBytes(bytes);
    return text === '-' ? '' : text;
}

function plural(count, one, many) {
    return `${count} ${count === 1 ? one : (many || `${one}s`)}`;
}

function diskByPath(path) {
    return storageDisksCache.find((d) => d.path === path || d.name === String(path || '').replace(/^\/dev\//, '')) || null;
}

// "Disk 1", "Disk 2" ...: the disks you can use for pools, in the order the
// system lists them. The system disk is called what it is.
function diskNumber(disk) {
    if (!disk || (disk.usage && disk.usage.role === 'system')) return 0;
    const usable = storageDisksCache.filter((d) => !(d.usage && d.usage.role === 'system'));
    const index = usable.findIndex((d) => d.name === disk.name);
    return index < 0 ? 0 : index + 1;
}

// "WDC WD40EFPX" instead of "WDC WD40EFPX-68C6CN0": drop the part after the dash.
function diskModel(disk) {
    const model = disk.model && disk.model !== 'Unknown' ? String(disk.model).split('-')[0].trim() : '';
    return model || (disk.is_removable ? 'USB disk' : 'Disk');
}

function diskSerialTail(disk) {
    const serial = disk.serial && disk.serial !== 'N/A' ? String(disk.serial) : '';
    return serial ? `…${serial.slice(-6)}` : '';
}

function diskDetailsForConfirm(diskName) {
    const disk = storageDisksCache.find((item) => item.name === diskName || item.path === `/dev/${diskName}`) || {};
    return [
        { label: 'Disk', value: diskTitle(disk) },
        { label: 'Serial', value: disk.serial || 'Unknown' },
        { label: 'Device', value: disk.path || `/dev/${diskName}` }
    ];
}

// Opens one pool's page (used by "Open <pool>" on the Disks tab).
function openPoolFromDisks(poolId) {
    if (typeof openPool === 'function' && poolId) openPool(poolId);
    else showStorageTab('pools');
}

// A "⋯" menu of the rare actions of a card. items: [{label, onclick, danger}]
function moreMenu(items, label = 'More actions') {
    return `
        <details class="more-menu" onclick="event.stopPropagation()">
            <summary aria-label="${escapeHtml(label)}" title="${escapeHtml(label)}">⋯</summary>
            <div class="more-menu-list" role="menu">
                ${items.map((item) => `<button type="button" role="menuitem" class="${item.danger ? 'danger' : ''}" onclick="this.closest('details').open = false; ${item.onclick}">${escapeHtml(item.label)}</button>`).join('')}
            </div>
        </details>`;
}

document.addEventListener('click', (event) => {
    document.querySelectorAll('details.more-menu[open]').forEach((menu) => {
        if (!menu.contains(event.target)) menu.open = false;
    });
});

async function confirmDanger(message, requireText, options = {}) {
    if (typeof window.showConfirm === 'function') {
        return await window.showConfirm(message, {
            danger: true,
            requireText: options.requireCheckbox ? undefined : requireText,
            requireCheckbox: options.requireCheckbox,
            confirmLabel: options.confirmLabel || 'Confirm',
            warning: options.warning || 'This operation cannot be undone.',
            details: options.details || []
        });
    }
    return false;
}

async function apiFetch(url, options = {}) {
    const response = await window.fetch(url, options);
    if (response.status === 401) {
        localStorage.removeItem('alvaos_token');
        window.location.href = '/login.html';
    }
    return response;
}

function getIgnoredDetectedPools() {
    try {
        const raw = localStorage.getItem(IGNORED_DETECTED_POOLS_KEY);
        const parsed = raw ? JSON.parse(raw) : [];
        return Array.isArray(parsed) ? new Set(parsed.map((v) => String(v))) : new Set();
    } catch {
        return new Set();
    }
}

function saveIgnoredDetectedPools(setValue) {
    const values = Array.from(setValue || []).map((v) => String(v)).filter(Boolean);
    localStorage.setItem(IGNORED_DETECTED_POOLS_KEY, JSON.stringify(values));
}

function ignoreDetectedPool(poolId) {
    if (!poolId) return;
    const ignored = getIgnoredDetectedPools();
    ignored.add(String(poolId));
    saveIgnoredDetectedPools(ignored);
    if (window.showToast) window.showToast('Hidden for now.', 'info');
    loadPools();
}

function unignoreDetectedPool(poolId) {
    if (!poolId) return;
    const ignored = getIgnoredDetectedPools();
    if (ignored.delete(String(poolId))) {
        saveIgnoredDetectedPools(ignored);
    }
}

async function importDetectedPool(poolId, poolName) {
    if (!poolId) return;
    if (!await showConfirm(`Use the pool "${poolName || poolId}" on this NAS?\n\nIts files stay as they are.`, { confirmLabel: 'Use this pool' })) {
        return;
    }

    try {
        const token = localStorage.getItem('alvaos_token');
        const response = await apiFetch(`${API_BASE}/storage/pools/import`, {
            method: 'POST',
            headers: {
                'Authorization': token || '',
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({
                pool_id: poolId,
                pool_name: poolName || undefined
            })
        });

        const result = await response.json();
        if (!response.ok) throw new Error(result.error || 'Failed to import pool');

        unignoreDetectedPool(poolId);
        if (window.showToast) window.showToast(result.message || 'Pool imported', 'success');
        showStorageTab('pools');
    } catch (error) {
        showError(error.message);
    }
}

// Tab switching. The tab is kept in the URL (#disks), so a link or a reload
// lands on the same tab. Pools come first: that is where the data lives.
const STORAGE_TABS = ['pools', 'disks', 'shares'];

// #pool=<id> opens one pool's detail view inside the Pools tab.
function showStorageTab(tabName) {
    if (tabName === 'users') {
        location.replace('users.html');
        return;
    }
    let poolId = String(tabName || '').startsWith('pool=') ? decodeURIComponent(tabName.slice(5)) : '';
    if (String(tabName || '').startsWith('space=')) {
        poolId = decodeURIComponent(tabName.slice(6));
        wantedSpace = poolId;
    }
    const name = poolId ? 'pools' : (STORAGE_TABS.includes(tabName) ? tabName : 'pools');
    const hash = poolId ? `pool=${encodeURIComponent(poolId)}` : name;
    document.querySelectorAll('.tab-btn').forEach((b) => b.classList.toggle('active', b.dataset.tab === name));
    document.querySelectorAll('.tab-content').forEach((c) => c.classList.toggle('active', c.id === `tab-${name}`));
    document.getElementById('create-pool-btn').hidden = name !== 'pools' || !!poolId;
    document.getElementById('create-share-btn').hidden = name !== 'shares';
    if (location.hash.slice(1) !== hash) {
        history.replaceState(null, '', hash === 'pools' ? location.pathname : `#${hash}`);
    }
    if (name === 'disks') {
        loadDisks();
    } else if (name === 'pools') {
        openedPoolId = poolId;
        loadPools();
    } else if (name === 'shares') {
        loadShares();
    }
}

document.addEventListener('DOMContentLoaded', () => {
    document.querySelectorAll('.tab-btn').forEach((btn) => {
        btn.addEventListener('click', () => showStorageTab(btn.dataset.tab));
    });
    window.addEventListener('hashchange', () => showStorageTab(location.hash.slice(1)));

    showStorageTab(location.hash.slice(1));

    // The lists refresh when the tab opens and when you come back to the page.
    const refreshVisible = () => {
        if (document.hidden) return;
        const tab = document.querySelector('.tab-content.active');
        if (tab && tab.id === 'tab-disks') loadDisks({ quiet: true });
    };
    window.addEventListener('focus', refreshVisible);
    document.addEventListener('visibilitychange', refreshVisible);

    const createPoolBtn = document.getElementById('create-pool-btn');
    if (createPoolBtn) createPoolBtn.addEventListener('click', () => showCreatePoolDialog());

    const createShareBtn = document.getElementById('create-share-btn');
    if (createShareBtn) createShareBtn.addEventListener('click', showCreateShareDialog);
});

// Load Disks
async function loadDisks({ quiet = false } = {}) {
    const container = document.getElementById('disks-container');

    if (!quiet || !storageDisksCache.length) {
        container.innerHTML = '<div class="tab-loading"><div class="spinner"></div><p style="margin-top: 1rem;">Loading disks…</p></div>';
    }

    try {
        const token = localStorage.getItem('alvaos_token');
        const headers = { 'Authorization': token || '' };
        const [response, poolsResponse] = await Promise.all([
            apiFetch(`${API_BASE}/storage/disks`, { headers }),
            apiFetch(`${API_BASE}/storage/pools`, { headers }).catch(() => null)
        ]);

        if (!response.ok) {
            throw new Error('Failed to load disks');
        }

        const data = await response.json();
        // Without the pool list the page would offer "Create pool" (which erases
        // the disk) instead of "Add to pool", so a failure here is a load failure.
        if (!poolsResponse || !poolsResponse.ok) {
            throw new Error('Failed to load pools');
        }
        const poolsData = await poolsResponse.json();
        storagePoolsCache = Array.isArray(poolsData.pools) ? poolsData.pools : [];
        await Promise.all(poolsForNewDisks().filter((p) => p.total_bytes).map(async (pool) => {
            try {
                const activity = await apiFetch(`${API_BASE}/storage/pools/${encodeURIComponent(pool.id)}/activity`, { headers });
                if (activity.ok) poolActivity[pool.id] = await activity.json();
            } catch {
                // Without the counters the disks' own health is still shown.
            }
        }));
        displayDisks(data.disks, data.error);
    } catch (error) {
        console.error('Error loading disks:', error);
        renderLoadFailure(container, {
            title: 'Could not read the disks',
            detail: 'The storage service did not answer. It may still be starting up after a restart or update.',
            onRetry: loadDisks
        });
    }
}

// Pools a disk can be added to: managed, not the system pool.
function poolsForNewDisks() {
    return storagePoolsCache.filter((pool) => pool && pool.is_managed !== false && !pool.is_system_pool);
}

// "Disk 1 · WDC WD40EFPX · 4 TB". The device name (sda) lives in the details.
function diskTitle(disk) {
    const number = diskNumber(disk);
    const size = sizeText(disk.size_bytes);
    const isSystem = disk.usage && disk.usage.role === 'system';
    const first = isSystem ? 'System disk' : (number ? `Disk ${number}` : '');
    return [first, diskModel(disk), size].filter(Boolean).join(' · ');
}

function selfTestText(disk) {
    const test = disk.self_test;
    if (!test) return '';
    const last = test.last_long && (!test.last_short || test.last_long >= test.last_short) ? test.last_long : test.last_short;
    const day = (iso) => new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
    if (test.running) return 'Self-test running';
    if (test.last && test.last.passed === false) return 'Last self-test failed';
    if (last && test.last && test.last.passed === true) return `Self-test passed ${day(last)}`;
    if (last) return `Self-test started ${day(last)}`;
    return '';
}

// What is wrong with a disk, or null: its own verdict, or what the nightly
// checks recorded ({severity: 'critical' | 'warning', text}).
function diskProblem(disk) {
    if (!disk) return null;
    if (disk.smart_status === 'failed') return { severity: 'critical', text: 'The disk reports that it is failing. Replace it soon.' };
    if (disk.self_test && disk.self_test.problem) return disk.self_test.problem;
    return ioErrors(disk) ? { severity: 'warning', text: 'It had read or write errors. Replace it soon.' } : null;
}

// Errors its pool counted for this disk, although the disk may say it is fine.
function ioErrors(disk) {
    const usage = disk.usage || {};
    if (usage.role !== 'pool') return 0;
    const pool = storagePoolsCache.find((p) => String(p.id) === String(usage.pool_id));
    const member = pool && poolMembers(pool).find((m) => !m.missing && (diskForMember(m) || {}).name === disk.name);
    return member ? memberErrors(pool, member) : 0;
}

// A small dot for a disk's health: green healthy, red failing, amber errors, grey unknown.
// Temperature, connection and self-tests are in "Health details".
function diskHealthDot(disk) {
    const problem = diskProblem(disk);
    const state = problem ? (problem.severity === 'critical' ? ['bad', 'Failing'] : ['warn', 'Reports errors'])
        : disk.smart_status === 'healthy' ? ['ok', 'Healthy'] : ['', 'Health unknown'];
    return `<span class="health-dot ${state[0]}" role="img" aria-label="${state[1]}" title="${state[1]}"></span>`;
}

function diskHealthPill(disk) {
    const problem = diskProblem(disk);
    if (problem) return problem.severity === 'critical' ? '<span class="pill bad">Failing</span>' : '<span class="pill warn">Check disk</span>';
    return disk.smart_status === 'healthy' ? '<span class="pill ok">Healthy</span>' : '';
}

// A sleeping disk is not woken to draw this page: the health shown is its last answer.
function diskAsleepPill(disk) {
    return disk.asleep ? '<span class="pill" title="Spun down to save power. Health details wakes it.">Asleep</span>' : '';
}

function diskActions(disk) {
    const usage = disk.usage || {};
    const name = jsArg(disk.name);
    const buttons = [];
    // A failing disk is not offered for a pool, and while another one needs
    // replacing, "Add to pool" is not the blue button.
    const failingHere = (diskProblem(disk) || {}).severity === 'critical';
    const somethingFailing = missingMembers().length > 0
        || storageDisksCache.some((d) => d.usage && d.usage.role === 'pool' && diskProblem(d));
    if (usage.can_add_to_pool && !failingHere) {
        const targets = poolsForNewDisks();
        buttons.push(`<button type="button" class="${targets.length || somethingFailing ? 'btn-secondary' : 'btn-primary'}" onclick="createPoolWithDisk('${name}')">Create pool</button>`);
        if (targets.length) {
            buttons.push(`<button type="button" class="${somethingFailing ? 'btn-secondary' : 'btn-primary'}" onclick="addDiskToPool('${name}')">${targets.length === 1 ? `Add to “${escapeHtml(targets[0].name)}”` : 'Add to a pool'}</button>`);
        }
    }
    if (usage.role === 'other_pool' && usage.pool_id) {
        buttons.push(`<button type="button" class="btn-secondary" onclick="importDetectedPool('${jsArg(usage.pool_id)}', '${jsArg(usage.pool_name || '')}')">Use this pool</button>`);
    }
    if (usage.role === 'pool') {
        buttons.push(`<button type="button" class="btn-secondary" onclick="openPoolFromDisks('${jsArg(usage.pool_id || '')}')">Open ${escapeHtml(usage.pool_name || 'pool')}</button>`);
    }
    if (usage.can_erase) {
        buttons.push(`<button type="button" class="btn-danger-quiet" onclick="wipeDisk('${name}')">Erase disk</button>`);
    }
    buttons.push(`<button type="button" class="btn-quiet" onclick="viewDiskDetails('${name}')">Health details</button>`);
    return buttons.join('');
}

// Whether every file of a pool is still on a second, working disk. Only then
// may the page say that the files are safe.
function poolSafeSentence(pool) {
    const protection = poolProtection(pool);
    if (!protection.failures) return 'This pool keeps only one copy of your files: copy the important ones somewhere else now.';
    const members = poolMembers(pool);
    const broken = members.filter((m) => m.missing || diskProblem(diskForMember(m)) || memberErrors(pool, m) > 0).length;
    const weak = Object.keys(pool.unprotected || {}).length;
    return broken <= protection.failures && !weak && pool.status !== 'degraded' && !Number(pool.missing_count || 0)
        ? 'Your files are still safe: there is a second copy on the other disks.' : '';
}

// Replacing a failing disk, right on its row, in plain steps.
function diskFixHtml(disk) {
    const problem = diskProblem(disk);
    const usage = disk.usage || {};
    if (!problem) return '';
    if (usage.can_add_to_pool) return `<div class="disk-fix"><p><strong>Do not use this disk.</strong> ${escapeHtml(problem.text)}</p></div>`;
    if (usage.role !== 'pool') return '';
    const pool = storagePoolsCache.find((p) => String(p.id) === String(usage.pool_id));
    const member = pool && poolMembers(pool).find((m) => !m.missing && (diskForMember(m) || {}).name === disk.name);
    if (!member || pool.is_system_pool) return '';
    const serial = diskSerialTail(disk);
    const which = [`Disk ${diskNumber(disk)}`, diskModel(disk), serial ? `serial ending ${serial}` : ''].filter(Boolean).join(', ');
    const size = sizeText(member.size_bytes || disk.size_bytes);
    return `
        <div class="disk-fix">
            <p><strong>${problem.severity === 'critical' ? 'This disk is failing.' : 'This disk reports errors.'}</strong> ${escapeHtml(poolSafeSentence(pool))}</p>
            <ol>
                <li>Get an empty disk of at least ${escapeHtml(size)} and put it in. Leave the old one in for now.</li>
                <li>Press Replace and choose the new disk.</li>
                <li>When it is done, take out the old one: ${escapeHtml(which)}.</li>
            </ol>
            <button type="button" class="btn-primary" onclick="showReplaceDiskDialog('${jsArg(pool.id)}', ${Number(member.devid)})">Replace</button>
        </div>`;
}

// Disks a pool expects but cannot find.
function missingMembers() {
    return poolsForNewDisks().filter((pool) => pool.mounted !== false)
        .flatMap((pool) => poolMembers(pool).filter((m) => m.missing).map((member) => ({ pool, member })));
}

function renderMissingRow({ pool, member }) {
    const size = sizeText(member.size_bytes || Math.max(0, ...poolMembers(pool).map((m) => Number(m.size_bytes) || 0)));
    const safe = poolProtection(pool).failures && poolMembers(pool).filter((m) => m.missing).length <= poolProtection(pool).failures
        ? 'Your files are still there, but there is no second copy until you replace it.'
        : 'Files on it may be lost: restore them from a backup.';
    return `
        <div class="disk-row">
            <div class="disk-row-icon">${window.alvaIcon ? window.alvaIcon('hard-drive', '', 'aria-hidden="true"') : ''}</div>
            <div class="disk-row-name"><span class="health-dot bad"></span>Missing disk${member.size_bytes ? ` · ${escapeHtml(sizeText(member.size_bytes))}` : ''}</div>
            <div class="disk-row-usage">Part of the pool "${escapeHtml(pool.name)}".</div>
            <div class="disk-fix">
                <p><strong>A disk is missing.</strong> ${escapeHtml(safe)}</p>
                <ol>
                    <li>Check its cables. If it has failed, put in an empty disk of at least ${escapeHtml(size)}.</li>
                    <li>Press Replace and choose the new disk.</li>
                </ol>
                <button type="button" class="btn-primary" onclick="showReplaceDiskDialog('${jsArg(pool.id)}', ${Number(member.devid)})">Replace</button>
            </div>
        </div>`;
}

function renderDiskRow(disk) {
    const usage = disk.usage || {};
    const icon = disk.is_removable ? 'plug-zap' : (usage.role === 'system' ? 'server' : 'hard-drive');
    const quiet = ['system', 'in_use'].includes(usage.role);
    return `
        <div class="disk-row" data-disk="${escapeHtml(disk.name)}" data-role="${escapeHtml(usage.role || '')}" title="${escapeHtml(`${disk.path || `/dev/${disk.name}`}${disk.serial && disk.serial !== 'N/A' ? ` · S/N ${disk.serial}` : ''}`)}">
            <div class="disk-row-icon">${window.alvaIcon ? window.alvaIcon(icon, '', 'aria-hidden="true"') : ''}</div>
            <div class="disk-row-name">${diskHealthDot(disk)}${escapeHtml(diskTitle(disk))}</div>
            ${diskProblem(disk) ? diskHealthPill(disk) : ''}
            ${diskAsleepPill(disk)}
            <div class="disk-row-usage${quiet ? ' muted' : ''}">${escapeHtml(usage.summary || '')}</div>
            ${diskFixHtml(disk)}
            <div class="disk-row-actions">${diskActions(disk)}</div>
        </div>
    `;
}

// Display Disks, grouped by what they are used for.
function displayDisks(disks, notice) {
    storageDisksCache = Array.isArray(disks) ? disks : [];
    const container = document.getElementById('disks-container');

    if (!storageDisksCache.length) {
        container.innerHTML = `<p style="text-align: center; color: var(--text-secondary); padding: 2rem 0;">${escapeHtml(notice || 'No disks found. Connect a disk; it appears here within a few seconds.')}</p>`;
        return;
    }

    const role = (disk) => (disk.usage && disk.usage.role) || '';
    // Failing and missing disks come first, in their own section.
    const attention = storageDisksCache.filter((d) => diskProblem(d));
    const missing = missingMembers();
    const rest = storageDisksCache.filter((d) => !attention.includes(d));
    const groups = [
        {
            title: 'Available',
            disks: rest.filter((d) => ['empty', 'has_data', 'other_pool'].includes(role(d)))
        },
        {
            title: 'In use',
            // The system disk last: it is not one you work with.
            disks: rest.filter((d) => role(d) === 'pool').concat(rest.filter((d) => role(d) === 'system'))
        },
        {
            title: 'Used outside AlvaOS',
            hint: 'Something else uses them, so AlvaOS leaves them alone.',
            disks: rest.filter((d) => role(d) === 'in_use' || !role(d))
        }
    ];

    const shown = groups.filter((g) => g.disks.length);
    const noneFree = !groups[0].disks.length;
    const urgent = attention.length || missing.length ? `
        <section class="disk-group">
            <h3 class="disk-group-title">Needs attention</h3>
            ${missing.map(renderMissingRow).join('')}
            ${attention.map(renderDiskRow).join('')}
        </section>` : '';
    container.innerHTML = urgent + shown.map((g) => `
        <section class="disk-group">
            <h3 class="disk-group-title">${escapeHtml(g.title)}</h3>
            ${g.hint ? `<p class="disk-group-hint">${escapeHtml(g.hint)}</p>` : ''}
            ${g.disks.map(renderDiskRow).join('')}
        </section>
    `).join('') + (noneFree ? '<p class="disk-group-hint">Connect another disk to add space.</p>' : '');
}

function createPoolWithDisk(diskName) {
    const disk = storageDisksCache.find((d) => d.name === diskName);
    showCreatePoolDialog(disk ? [disk.path] : []);
}

async function addDiskToPool(diskName) {
    const disk = storageDisksCache.find((d) => d.name === diskName);
    const targets = poolsForNewDisks();
    if (!disk || !targets.length) return;
    let pool = targets[0];
    if (targets.length > 1) {
        pool = await choosePool(targets);
        if (!pool) return;
    }
    showExpandPoolDialog(pool.id, pool.name, [disk.path]);
}

function choosePool(pools) {
    return new Promise((resolve) => {
        let picked = null;
        const dlg = openDialog({
            title: 'Add to which pool?',
            size: 'narrow',
            body: `
                <div class="choice-list">
                    ${pools.map((p, i) => `
                        <label class="choice">
                            <input type="radio" name="choose-pool" value="${i}" ${i === 0 ? 'checked' : ''}>
                            <div><strong>${escapeHtml(p.name)}</strong><span>${escapeHtml(sizeText(p.free_bytes) || p.free_size || '?')} free of ${escapeHtml(sizeText(p.total_bytes) || p.total_size || '?')}</span></div>
                        </label>
                    `).join('')}
                </div>`,
            actions: `
                <button type="button" class="btn-secondary" data-close>Cancel</button>
                <button type="button" class="btn-primary" data-act="ok">Continue</button>`,
            onClose: () => resolve(picked),
        });
        dlg.$('[data-act="ok"]').onclick = () => {
            const input = dlg.$('input[name="choose-pool"]:checked');
            picked = input ? pools[Number(input.value)] : null;
            dlg.close();
        };
    });
}

// Pools (overview and detail) live in storage-pools.js.

// Shares live in storage-shares.js.

// Erase a disk that still holds old data, so it can go into a pool.
async function wipeDisk(diskName) {
    const disk = storageDisksCache.find((item) => item.name === diskName) || {};
    const usage = disk.usage || {};
    const what = usage.role === 'other_pool'
        ? `It holds the pool "${usage.pool_name || 'unknown'}". Everything in that pool is deleted.`
        : 'Everything on it is deleted: files, partitions and file systems.';
    if (!await confirmDanger(`Erase ${diskTitle(disk)}?\n\n${what} Your pools and other disks are not touched.`, null, {
        confirmLabel: 'Erase disk',
        requireCheckbox: `I understand that the data on this disk is gone for good.`,
        warning: 'This cannot be undone.',
        details: diskDetailsForConfirm(diskName)
    })) {
        return;
    }

    const token = localStorage.getItem('alvaos_token');
    try {
        const response = await apiFetch(`${API_BASE}/storage/disks/${encodeURIComponent(diskName)}/wipe`, {
            method: 'POST',
            headers: { 'Authorization': token || '' }
        });

        const result = await response.json();
        if (!response.ok) throw new Error(result.error || 'The disk could not be erased.');

        showSuccess(result.message);
        loadDisks();
    } catch (error) {
        showError(error.message);
        loadDisks();
    }
}

// Time a disk has been powered on, in words.
function runningFor(hours) {
    if (hours < 48) return plural(Math.round(hours), 'hour');
    if (hours < 24 * 60) return plural(Math.round(hours / 24), 'day');
    if (hours < 24 * 730) return plural(Math.round(hours / 730), 'month');
    return plural(Math.round(hours / 8760), 'year');
}

// The few numbers that say something about a disk's health, in words.
function smartFacts(data, disk) {
    const nvme = data.nvme_smart_health_information_log;
    const raw = (id) => {
        const attr = (data.ata_smart_attributes?.table || []).find((a) => Number(a.id) === id);
        return attr ? Number(attr.raw?.value) : null;
    };
    const temp = data.temperature?.current || nvme?.temperature;
    const hours = data.power_on_time?.hours ?? nvme?.power_on_hours;
    const count = (value) => (value === 0 ? 'None' : String(value));
    const facts = [
        ['Temperature', temp ? `${temp} °C` : ''],
        ['Running for', hours ? runningFor(Number(hours)) : ''],
        ['Self-test', selfTestText(disk).replace(/^Self-test /, '').replace(/^Last self-test /, '')],
        ['Replaced bad sectors', raw(5) === null ? '' : count(raw(5))],
        ['Sectors waiting', raw(197) === null ? '' : count(raw(197))],
        ['Unreadable sectors', raw(198) === null ? '' : count(raw(198))],
    ];
    if (nvme) {
        const known = (value) => value !== undefined && value !== null;
        facts.push(['Wear', known(nvme.percentage_used) ? `${nvme.percentage_used} % used` : ''],
            ['Spare room', known(nvme.available_spare) ? `${nvme.available_spare} %` : ''],
            ['Data errors', known(nvme.media_errors) ? count(Number(nvme.media_errors)) : '']);
    }
    return facts.filter(([, value]) => value !== '')
        .map(([name, value]) => [name, value.charAt(0).toUpperCase() + value.slice(1)]);
}

// Everything the disk reported, as plain text to copy into a message.
function smartText(data, disk, deviceLine) {
    const lines = [deviceLine];
    const attributes = data.ata_smart_attributes?.table || [];
    if (attributes.length) {
        lines.push('', 'ID   Attribute                         Raw value      Normalized');
        attributes.forEach((a) => lines.push(`${String(a.id).padEnd(5)}${String(a.name).padEnd(34)}${String(a.raw?.value ?? '').padEnd(15)}${a.value ?? ''}`));
    }
    const nvme = data.nvme_smart_health_information_log;
    if (nvme) {
        lines.push('');
        Object.entries(nvme).forEach(([key, value]) => lines.push(`${key}: ${Array.isArray(value) ? value.join(', ') : value}`));
    }
    return lines.join('\n');
}

// View Disk Details (SMART): what matters on the first step, everything the
// disk reported as text on the second. Neither makes the dialog scroll.
async function viewDiskDetails(diskName) {
    const token = localStorage.getItem('alvaos_token');
    const disk = storageDisksCache.find((d) => d.name === diskName) || {};
    const dlg = openDialog({
        title: `Disk health: ${escapeHtml(diskNumber(disk) ? `Disk ${diskNumber(disk)}` : diskModel(disk))}`,
        size: 'wide',
        className: 'smart-dialog',
        // The report is read from the disk: room for the longest first step.
        steps: [{
            body: `<p class="smart-summary">Healthy</p><p class="smart-device">Disk 1, /dev/sda, S/N 0000000000</p>
                <dl class="smart-facts">${'<div><dt>Temperature</dt><dd>40 °C</dd></div>'.repeat(9)}</dl>`,
            actions: '<button type="button" class="btn-secondary">All values</button><button type="button" class="btn-secondary">Close</button>',
        }],
        body: `<p class="smart-loading">Reading the disk's own health report…</p>`,
        actions: '<button type="button" class="btn-secondary" data-close>Close</button>',
    });
    const actions = dlg.$('.modal-actions');

    try {
        const response = await apiFetch(`${API_BASE}/storage/disks/${encodeURIComponent(diskName)}/smart`, {
            headers: { 'Authorization': token || '' }
        });

        const data = await response.json();
        if (!response.ok) throw new Error(data.error || 'The disk did not report its health.');

        // Handle case where SMART is not supported but returned 200 (common for USB)
        if (data.error) {
            dlg.body.innerHTML = `
                <div class="smart-note warn">
                    <strong>This disk does not report its health</strong>
                    <p>${escapeHtml(data.error)}</p>
                </div>`;
            return;
        }

        const problem = diskProblem(disk)
            || (data.smart_status?.passed === false ? { severity: 'critical', text: 'The disk reports that it is failing. Replace it soon.' } : null);
        const status = !problem ? 'Healthy' : problem.severity === 'critical' ? 'Failing' : 'Reports errors';
        const tone = !problem ? 'ok' : problem.severity === 'critical' ? 'bad' : 'warn';
        const deviceLine = [diskTitle(disk), disk.path || `/dev/${diskName}`, disk.serial && disk.serial !== 'N/A' ? `S/N ${disk.serial}` : '']
            .filter(Boolean).join(' · ');
        const facts = smartFacts(data, disk);
        const summary = `
            <p class="smart-summary ${tone}">${status}</p>
            ${problem ? `<p class="smart-problem">${escapeHtml(problem.text)}</p>` : ''}
            <p class="smart-device">${escapeHtml(deviceLine)}</p>
            <dl class="smart-facts">${facts.map(([name, value]) => `<div><dt>${escapeHtml(name)}</dt><dd>${escapeHtml(value)}</dd></div>`).join('')}</dl>`;
        const text = smartText(data, disk, deviceLine);

        const first = () => {
            dlg.body.innerHTML = summary;
            actions.innerHTML = `<button type="button" class="btn-secondary btn-quiet smart-all">All values</button><span class="flow-spacer"></span><button type="button" class="btn-secondary" data-close>Close</button>`;
            actions.querySelector('.smart-all').addEventListener('click', all);
        };
        const all = () => {
            dlg.body.innerHTML = `<textarea class="smart-raw" readonly rows="10" aria-label="Everything the disk reported"></textarea>`;
            const area = dlg.body.querySelector('textarea');
            area.value = text;
            actions.innerHTML = `<button type="button" class="btn-secondary btn-quiet smart-back">Back</button><span class="flow-spacer"></span><button type="button" class="btn-secondary smart-copy">Copy</button><button type="button" class="btn-secondary" data-close>Close</button>`;
            actions.querySelector('.smart-back').addEventListener('click', first);
            actions.querySelector('.smart-copy').addEventListener('click', async (event) => {
                const button = event.currentTarget;
                area.select();
                // The clipboard API needs https; the older way works on the plain address too.
                let copied = document.execCommand && document.execCommand('copy');
                if (!copied && navigator.clipboard) copied = await navigator.clipboard.writeText(text).then(() => true, () => false);
                button.textContent = copied ? 'Copied' : 'Select and copy';
            });
        };
        first();
    } catch (error) {
        dlg.body.innerHTML = `<div class="smart-note warn"><strong>Could not read the health report</strong><p>${escapeHtml(error.message)}</p></div>`;
    }
}

// Show Create Pool Dialog
// Disks that may go into a pool (empty ones), from a fresh disk list. When
// none are free, explains why and opens the Disks tab, where it can be fixed.
async function loadEmptyDisks({ quietWhenNone = false } = {}) {
    const token = localStorage.getItem('alvaos_token');
    const response = await apiFetch(`${API_BASE}/storage/disks`, {
        headers: { 'Authorization': token || '' }
    });
    if (!response.ok) {
        showError('Could not read the disks.');
        return null;
    }
    const data = await response.json();
    const disks = Array.isArray(data.disks) ? data.disks : [];
    storageDisksCache = disks;
    const empty = disks.filter((d) => d.usage && d.usage.can_add_to_pool && (diskProblem(d) || {}).severity !== 'critical');
    if (!empty.length && !quietWhenNone) {
        const withData = disks.filter((d) => d.usage && d.usage.can_erase).length;
        const dlg = window.openDialog({
            title: 'No empty disk yet',
            body: withData
                ? `<p>${withData} ${withData === 1 ? 'disk still has' : 'disks still have'} old data on ${withData === 1 ? 'it' : 'them'}. AlvaOS never uses a disk with data on it without asking: erase one on the Disks tab to use it, or connect another disk.</p>`
                : '<p>A pool needs a disk that is empty. Connect a new disk to this NAS, wait a moment, and look at the Disks tab.</p>',
            actions: '<button type="button" class="btn-secondary" data-close>Close</button><button type="button" class="btn-primary" id="no-disk-show">Show the disks</button>',
        });
        dlg.$('#no-disk-show').addEventListener('click', () => { dlg.close(); showStorageTab('disks'); });
        return null;
    }
    return { empty, withData: disks.filter((d) => d.usage && d.usage.can_erase).length };
}

function diskChoiceHtml(disk, className, checked) {
    return `
        <label class="choice">
            <input type="checkbox" value="${escapeHtml(disk.path)}" class="${className}" ${checked ? 'checked' : ''}>
            <div class="disk-choice">${diskHealthDot(disk)}<strong>${escapeHtml(diskTitle(disk))}</strong></div>
        </label>
    `;
}

// How a pool can be laid out, described by what you get: how many disks can
// fail and how much space stays usable. The RAID name is only a small label.
const POOL_LAYOUTS = {
    raid1: { name: 'Mirrored', raid: 'RAID1', min: 2, copies: 2, fails: 1, help: 'Every file is kept on two disks. The safe choice.' },
    raid1c3: { name: 'Three copies', raid: 'RAID1c3', min: 3, copies: 3, fails: 2, help: 'Every file is kept on three disks.' },
    single: { name: 'Use all space', raid: 'Single', min: 1, fails: 0, help: 'No protection: if a disk fails, the files on it are lost. Keep a backup.' },
    raid1c4: { name: 'Four copies', raid: 'RAID1c4', min: 4, copies: 4, fails: 3, help: 'Every file is kept on four disks.' },
    raid10: { name: 'Mirrored and spread', raid: 'RAID10', min: 4, fails: 1, help: 'Mirrored pairs, spread over the disks for speed.' },
    raid5: { name: 'One parity disk', raid: 'RAID5', min: 3, fails: 1, help: 'More space than a mirror. Btrfs still calls parity experimental: a power cut while writing can damage recent files. Use a UPS and keep a backup.', experimental: true },
    raid6: { name: 'Two parity disks', raid: 'RAID6', min: 4, fails: 2, help: 'More space than copies. Btrfs still calls parity experimental: a power cut while writing can damage recent files. Use a UPS and keep a backup.', experimental: true },
    raid0: { name: 'Striped, no protection', raid: 'RAID0', min: 2, fails: 0, help: 'Faster, but if any one disk fails, the whole pool is lost.' }
};
const POOL_LAYOUTS_MAIN = ['raid1', 'raid1c3', 'single'];
const POOL_LAYOUTS_MORE = ['raid1c4', 'raid10', 'raid5', 'raid6', 'raid0'];

// Usable space for a layout, from the sizes of the chosen disks (bytes).
function layoutUsableBytes(layoutId, sizes) {
    const layout = POOL_LAYOUTS[layoutId];
    const n = sizes.length;
    const sum = sizes.reduce((a, b) => a + b, 0);
    const max = Math.max(0, ...sizes);
    const min = Math.min(...sizes);
    if (!n) return 0;
    if (layoutId === 'single' || layoutId === 'raid0') return sum;
    if (layout.copies) return Math.max(0, Math.min(sum / layout.copies, (sum - max) / (layout.copies - 1)));
    if (layoutId === 'raid10') return (min * n) / 2;
    if (layoutId === 'raid5') return min * (n - 1);
    if (layoutId === 'raid6') return min * (n - 2);
    return sum;
}

function layoutCardHtml(layoutId, sizes, checked, { showRaid = false } = {}) {
    const layout = POOL_LAYOUTS[layoutId];
    const failText = layout.fails === 0 ? 'No disk can fail' : `${plural(layout.fails, 'disk')} can fail`;
    return `
        <label class="layout-card">
            <input type="radio" name="pool-layout" value="${layoutId}" ${checked ? 'checked' : ''}>
            <div>
                <strong>${escapeHtml(layout.name)}${showRaid ? ` <span class="mono-text" style="font-weight: 400; color: var(--text-tertiary); font-size: 0.75rem;">${escapeHtml(layout.raid)}</span>` : ''}</strong>
                <small>${escapeHtml(layout.help)}</small>
            </div>
            <div class="layout-meta"><strong>${escapeHtml(sizeText(layoutUsableBytes(layoutId, sizes)))}</strong><span>usable · ${escapeHtml(failText)}</span></div>
        </label>`;
}

// A disk as a tile to tick: its number, size and kind. Model and health are in the title.
function diskTileHtml(disk, checked) {
    const kind = diskKind(disk) === 'ssd' ? 'SSD' : diskKind(disk) === 'hdd' ? 'Hard disk' : '';
    const number = diskNumber(disk);
    return `
        <label class="disk-tile" title="${escapeHtml(diskTitle(disk))}">
            <input type="checkbox" value="${escapeHtml(disk.path)}" class="disk-checkbox" ${checked ? 'checked' : ''}>
            <span class="disk-tile-main">${diskHealthDot(disk)}<strong>${escapeHtml(number ? `Disk ${number}` : diskModel(disk))}</strong></span>
            <span class="disk-tile-size">${escapeHtml(sizeText(disk.size_bytes))}</span>
            <span class="disk-tile-kind">${escapeHtml([kind, number ? diskModel(disk) : ''].filter(Boolean).join(' · '))}</span>
        </label>`;
}

// The one recommended choice, in plain words. RAID names stay under Advanced.
function layoutSummaryHtml(layoutId, sizes) {
    const info = POOL_LAYOUTS[layoutId];
    const usable = sizeText(layoutUsableBytes(layoutId, sizes));
    let title;
    let text;
    if (info.fails === 0) {
        title = 'No protection';
        text = `If a disk fails, the files on it are lost. Keep a backup. You can use ${usable}.${sizes.length === 1 ? ' Add a second disk later to protect your files.' : ''}`;
    } else {
        title = 'Protected';
        text = `${info.copies ? `Every file is kept on ${info.copies} disks.` : info.experimental ? 'Protection comes from extra parity data.' : info.help} ${info.fails === 1 ? 'One disk can' : `Up to ${info.fails} disks can`} fail and nothing is lost. You can use ${usable}.`;
    }
    const warn = info.experimental ? `<div class="layout-warn">${escapeHtml(info.help)}</div>` : '';
    return `<strong>${escapeHtml(title)}</strong><p>${escapeHtml(text)}</p>${warn}`;
}

function nextPoolName() {
    const taken = new Set(storagePoolsCache.map((p) => String(p.name || '').toLowerCase()));
    if (!taken.has('data')) return 'data';
    let n = 2;
    while (taken.has(`data${n}`)) n += 1;
    return `data${n}`;
}

function diskKind(disk) {
    if (disk.rotational === true) return 'hdd';
    if (disk.rotational === false) return 'ssd';
    return '';
}

async function showCreatePoolDialog(preselect = []) {
    const token = localStorage.getItem('alvaos_token');
    const found = await loadEmptyDisks();
    if (!found) return;
    const availableDisks = found.empty;
    const preselected = new Set(Array.isArray(preselect) ? preselect : []);
    // Without a choice from the caller, pre-tick the disks only when they are all
    // the same kind: hard disks and SSDs are never mixed on their own.
    if (!preselected.size) {
        const kinds = new Set(availableDisks.map(diskKind));
        if (kinds.size === 1 && !kinds.has('')) availableDisks.forEach((d) => preselected.add(d.path));
    }

    const dlg = openDialog({
        title: 'Create pool',
        size: 'wide',
        // Choosing other disks can add the warning and a longer explanation.
        steps: [({ $ }) => {
            $('#mixed-warning').hidden = false;
            $('#layout-area').innerHTML = layoutSummaryHtml('raid1', [1e12, 1e12]);
            $('#pool-create-hint').textContent = 'Choose at least one disk.';
        }],
        body: `
            <div class="form-field">
                <span class="field-label">Which disks should it use?</span>
                <div id="disk-selection" class="disk-tiles">
                    ${availableDisks.map((disk) => diskTileHtml(disk, preselected.has(disk.path))).join('')}
                </div>
                <div class="field-hint">
                    ${found.withData ? `${plural(found.withData, 'disk')} with old data ${found.withData === 1 ? 'is' : 'are'} on the Disks tab.` : ''}
                </div>
                <div id="mixed-warning" class="layout-warn" hidden>You picked hard disks and SSDs together. A pool is only as fast as its slowest disk, so they work best in separate pools.</div>
            </div>
            <div id="layout-area" class="protect-box"></div>
            <details class="layout-more" id="pool-advanced">
                <summary>Advanced</summary>
                <label class="form-field">
                    <span class="field-label">Name</span>
                    <input type="text" id="pool-name-input" value="${escapeHtml(nextPoolName())}" autocomplete="off" autocapitalize="none" spellcheck="false">
                    <div id="pool-name-error" class="field-error" style="display: none;"></div>
                </label>
                <div class="form-field">
                    <span class="field-label">Protection</span>
                    <div id="layout-adv"></div>
                </div>
            </details>
            <div id="pool-create-hint" class="field-hint" style="text-align: right;"></div>`,
        actions: `
            <button type="button" class="btn-secondary" data-close>Cancel</button>
            <button type="button" class="btn-primary" id="create-pool-confirm-btn" disabled>Create pool</button>`,
    });
    const wizard = dlg.dialog;

    const poolNameInput = wizard.querySelector('#pool-name-input');
    const poolNameError = wizard.querySelector('#pool-name-error');
    const createBtn = wizard.querySelector('#create-pool-confirm-btn');
    const hint = wizard.querySelector('#pool-create-hint');
    const checkboxes = wizard.querySelectorAll('.disk-checkbox');
    const layoutAdv = wizard.querySelector('#layout-adv');
    const advanced = wizard.querySelector('#pool-advanced');
    const layoutArea = wizard.querySelector('#layout-area');
    const mixedWarning = wizard.querySelector('#mixed-warning');
    let layout = 'raid1';
    let layoutChosen = false;

    const selectedDisks = () => Array.from(wizard.querySelectorAll('.disk-checkbox:checked')).map((cb) => diskByPath(cb.value)).filter(Boolean);

    const renderLayouts = () => {
        const disks = selectedDisks();
        const sizes = disks.map((d) => Number(d.size_bytes) || 0);
        const n = disks.length;
        if (!n) {
            layoutArea.innerHTML = '<p class="field-hint" style="margin: 0;">Choose at least one disk.</p>';
            layoutAdv.innerHTML = '';
            return;
        }
        const main = POOL_LAYOUTS_MAIN.filter((id) => n >= POOL_LAYOUTS[id].min);
        const more = POOL_LAYOUTS_MORE.filter((id) => n >= POOL_LAYOUTS[id].min);
        const allowed = [...main, ...more];
        // Until you pick one yourself, the safe choice follows the number of disks.
        if (!layoutChosen || !allowed.includes(layout)) layout = n >= 2 ? 'raid1' : 'single';
        layoutArea.innerHTML = layoutSummaryHtml(layout, sizes);
        layoutAdv.innerHTML = `
            <div class="layout-cards">${main.map((id) => layoutCardHtml(id, sizes, id === layout, { showRaid: true })).join('')}</div>
            ${more.length ? `<details class="layout-more" ${more.includes(layout) ? 'open' : ''}>
                <summary>More layouts</summary>
                <div class="layout-cards">${more.map((id) => layoutCardHtml(id, sizes, id === layout, { showRaid: true })).join('')}</div>
            </details>` : ''}`;
        layoutAdv.querySelectorAll('input[name="pool-layout"]').forEach((input) => input.addEventListener('change', () => {
            layout = input.value;
            layoutChosen = true;
            renderLayouts();
            validateForm();
        }));
    };

    const validateForm = () => {
        const poolName = poolNameInput.value.trim();
        const count = selectedDisks().length;
        const poolNamePattern = /^[a-z0-9](?:[a-z0-9_-]{0,61}[a-z0-9])?$/;
        let reason = '';

        poolNameError.style.display = 'none';
        if (!poolName) {
            reason = 'Give the pool a name.';
        } else if (!poolNamePattern.test(poolName)) {
            poolNameError.textContent = 'Use only lowercase letters, numbers, - and _.';
            poolNameError.style.display = 'block';
            advanced.open = true;
            reason = 'Fix the name.';
        } else if (storagePoolsCache.some((p) => String(p.name || '').toLowerCase() === poolName)) {
            poolNameError.textContent = `A pool called ${poolName} already exists.`;
            poolNameError.style.display = 'block';
            advanced.open = true;
            reason = 'Choose another name.';
        }
        if (!count) reason = 'Choose at least one disk.';
        else if (count < POOL_LAYOUTS[layout].min) reason = 'Choose one more disk for this layout.';

        createBtn.disabled = !!reason;
        hint.textContent = reason;
    };

    const onDisksChanged = () => {
        const disks = selectedDisks();
        const kinds = new Set(disks.map(diskKind).filter(Boolean));
        mixedWarning.hidden = kinds.size < 2;
        renderLayouts();
        validateForm();
    };

    checkboxes.forEach((cb) => cb.addEventListener('change', onDisksChanged));
    poolNameInput.addEventListener('input', () => {
        const lower = poolNameInput.value.toLowerCase();
        if (lower !== poolNameInput.value) poolNameInput.value = lower;
        validateForm();
    });
    onDisksChanged();

    createBtn.addEventListener('click', async () => {
        const poolName = poolNameInput.value.trim();
        const disks = selectedDisks();
        const raidLevel = layout;
        const info = POOL_LAYOUTS[raidLevel];
        const usable = sizeText(layoutUsableBytes(raidLevel, disks.map((d) => Number(d.size_bytes) || 0)));

        if (!await confirmDanger(`Create the pool "${poolName}"?\n\nEverything on the chosen ${plural(disks.length, 'disk')} will be erased.`, null, {
            confirmLabel: 'Erase disks and create pool',
            requireCheckbox: `I understand that creating this pool will erase all data on the chosen ${disks.length === 1 ? 'disk' : 'disks'}.`,
            details: [
                { label: 'Pool', value: poolName },
                { label: 'Protection', value: `${info.name}: ${usable} usable, ${info.fails === 0 ? 'no disk can fail' : `${plural(info.fails, 'disk')} can fail`}` },
                ...disks.map((d) => ({ label: 'Disk', value: `${diskModel(d)} · ${sizeText(d.size_bytes)}${diskSerialTail(d) ? ` · S/N ${diskSerialTail(d)}` : ''}` }))
            ]
        })) {
            return;
        }

        try {
            createBtn.disabled = true;
            createBtn.textContent = 'Creating pool…';

            const response = await apiFetch(`${API_BASE}/storage/pools`, {
                method: 'POST',
                headers: {
                    'Authorization': token || '',
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify({
                    name: poolName,
                    devices: disks.map((d) => d.path),
                    raid_level: raidLevel
                })
            });

            const result = await response.json();

            if (!response.ok) {
                throw new Error(result.error || 'The pool could not be created.');
            }

            showSuccess(result.message);
            dlg.close();
            showStorageTab('pools');
        } catch (error) {
            showError(error.message);
            createBtn.textContent = 'Create pool';
            validateForm();
        }
    });
}

// Show Expand Pool Dialog
async function showExpandPoolDialog(poolId, poolName, preselect = []) {
    const token = localStorage.getItem('alvaos_token');
    const found = await loadEmptyDisks();
    if (!found) return;
    const availableDisks = found.empty;
    const preselected = new Set(Array.isArray(preselect) ? preselect : []);

    const dlg = openDialog({
        title: `Add disks to “${escapeHtml(poolName)}”`,
        body: `
            <p style="margin-top: 0;">The pool grows by the space of the disks you add, right away. Choose a disk to add.</p>
            <div class="disk-pick">
                ${availableDisks.map((disk) => diskChoiceHtml(disk, 'expand-disk-checkbox', preselected.has(disk.path))).join('')}
            </div>`,
        actions: `
            <button type="button" class="btn-secondary" data-close>Cancel</button>
            <button type="button" class="btn-primary" id="confirm-expand-btn" disabled>Add disks</button>`,
    });
    const dialog = dlg.dialog;
    const addBtn = dialog.querySelector('#confirm-expand-btn');
    const syncAdd = () => { addBtn.disabled = !dialog.querySelector('.expand-disk-checkbox:checked'); };
    dialog.querySelectorAll('.expand-disk-checkbox').forEach((cb) => cb.addEventListener('change', syncAdd));
    syncAdd();
    addBtn.onclick = async () => {
        const selectedDisks = Array.from(dialog.querySelectorAll('.expand-disk-checkbox:checked')).map(cb => cb.value);

        if (selectedDisks.length === 0) return;

        if (!await confirmDanger(`Add ${plural(selectedDisks.length, 'disk')} to "${poolName}"?\n\nEverything on the chosen ${selectedDisks.length === 1 ? 'disk' : 'disks'} will be erased.`, null, {
            confirmLabel: 'Add disks',
            requireCheckbox: `I understand that everything on the chosen ${selectedDisks.length === 1 ? 'disk' : 'disks'} will be erased.`,
            details: [
                { label: 'Pool', value: poolName },
                ...selectedDisks.map((path) => { const d = diskByPath(path); return { label: 'Disk', value: d ? `${diskModel(d)} · ${sizeText(d.size_bytes)}${diskSerialTail(d) ? ` · S/N ${diskSerialTail(d)}` : ''}` : path }; })
            ]
        })) {
            return;
        }

        try {
            const response = await apiFetch(`${API_BASE}/storage/pools/${poolId}/expand`, {
                method: 'POST',
                headers: {
                    'Authorization': token || '',
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify({ devices: selectedDisks })
            });

            const result = await response.json();
            if (!response.ok) throw new Error(result.error || 'The disks could not be added.');

            showNotification(result.message, 'success');
            dlg.close();
            if (document.getElementById('tab-pools').classList.contains('active')) loadPools();
            else showStorageTab('pools');
        } catch (error) {
            showError(error.message);
        }
    };
}

// Remove a pool from AlvaOS. By default its data stays on the disks, so the
// pool can be imported again; erasing the disks is an explicit second choice.
function askHowToRemovePool(poolName) {
    return new Promise((resolve) => {
        let result = null;
        const dlg = openDialog({
            title: `Remove the pool “${escapeHtml(poolName)}”?`,
            body: `
                The pool disappears from AlvaOS. Shares on it must be stopped first, and apps using it must be stopped.
                <div class="choice-list">
                    <label class="choice">
                        <input type="radio" name="remove-pool-mode" value="keep" checked>
                        <div><strong>Keep the data</strong><span>The files stay on the disks. You can use the pool again at any time, here or on another AlvaOS.</span></div>
                    </label>
                    <label class="choice">
                        <input type="radio" name="remove-pool-mode" value="erase">
                        <div><strong>Erase the disks</strong><span>Every file in the pool is deleted for good, and the disks become empty for a new pool.</span></div>
                    </label>
                </div>`,
            actions: `
                <button type="button" class="btn-secondary" data-close>Cancel</button>
                <button type="button" class="btn-primary" data-act="ok">Remove pool</button>`,
            onClose: () => resolve(result),
        });
        const okBtn = dlg.$('[data-act="ok"]');
        const erasing = () => dlg.$('input[value="erase"]').checked;
        dlg.$$('input[name="remove-pool-mode"]').forEach((el) => el.addEventListener('change', () => {
            okBtn.textContent = erasing() ? 'Remove and erase' : 'Remove pool';
            okBtn.classList.toggle('btn-danger', erasing());
        }));
        okBtn.onclick = () => {
            result = erasing() ? 'erase' : 'keep';
            dlg.close();
        };
    });
}

async function deletePool(poolId, poolName) {
    const mode = await askHowToRemovePool(poolName);
    if (!mode) return;
    const erase = mode === 'erase';
    if (erase && !await confirmDanger(`Erase every disk of pool "${poolName}"?\n\nAll files in this pool are deleted. This cannot be undone.`, poolName, {
        confirmLabel: 'Erase all disks',
        warning: 'Only continue if you have a copy of anything you still need.',
        details: [{ label: 'Pool', value: poolName }]
    })) {
        return;
    }

    try {
        const token = localStorage.getItem('alvaos_token');
        const response = await apiFetch(`${API_BASE}/storage/pools`, {
            method: 'DELETE',
            headers: {
                'Authorization': token || '',
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({ pool_id: poolId, erase })
        });

        const result = await response.json();

        if (!response.ok) {
            throw new Error(result.error || 'The pool could not be removed.');
        }

        showNotification(result.message, result.failed ? 'warning' : 'success');
        showStorageTab('pools');
    } catch (error) {
        showError(error.message);
    }
}

// Folders of a pool (Btrfs subvolumes, but nobody needs to know that).
async function newFolder(poolId) {
    const name = await window.showPrompt('', { title: 'New folder', label: 'Name', confirmLabel: 'Create folder' });
    if (name === null || !name.trim()) return;
    try {
        const response = await apiFetch(`${API_BASE}/storage/pools/${encodeURIComponent(poolId)}/subvolumes`, {
            method: 'POST',
            headers: { 'Authorization': localStorage.getItem('alvaos_token') || '', 'Content-Type': 'application/json' },
            body: JSON.stringify({ name: name.trim() })
        });
        const result = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(result.error || 'The folder could not be created.');
        showSuccess('Folder created.');
        refreshPoolFolders(poolId);
    } catch (error) {
        showError(error.message);
    }
}

// Delete a folder
async function deleteSubvolume(poolId, subvolName) {
    if (!await confirmDanger(`Delete the folder "${subvolName}"?\n\nEverything in it is deleted.`, null, {
        confirmLabel: 'Delete folder',
        requireCheckbox: `I want to delete the folder "${subvolName}" and everything in it for good.`,
        details: [
            { label: 'Folder', value: subvolName }
        ]
    })) {
        return;
    }

    try {
        const token = localStorage.getItem('alvaos_token');
        const response = await apiFetch(`${API_BASE}/storage/pools/${poolId}/subvolumes`, {
            method: 'DELETE',
            headers: {
                'Authorization': token || '',
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({ name: subvolName })
        });

        const result = await response.json();

        if (!response.ok) {
            throw new Error(result.error || 'The folder could not be deleted.');
        }

        showSuccess(result.message);

        if (typeof refreshPoolFolders === 'function') refreshPoolFolders(poolId);
    } catch (error) {
        showError(error.message);
    }
}
