// AlvaOS Storage: pools overview and pool detail.
//
// The overview answers "is my storage fine and how full is it?" at a glance:
// one card per pool with usage, protection and its disks. Clicking a pool opens
// its detail (storage.html#pool=<id>): usage first, then the disks with Replace
// and Add disk, the data check, folders, and the technical details folded away.
// Uses helpers from app.js (escapeHtml, jsArg, renderLoadFailure) and
// storage.js (apiFetch, showStorageTab, disk helpers, dialogs).

let storagePoolsCache = [];
let openedPoolId = '';
let wantedSpace = '';   // pool to show at "What uses the space" (#space=<id>)
const poolActivity = {};
let poolActivityTimer = null;
let healthSettings = { scrub: 'monthly', start_hour: 3, smart: 'standard' };

const PROTECTION = {
    single: { failures: 0, text: 'No protection: if a disk fails, the data on it is lost.' },
    raid0: { failures: 0, text: 'Striped for speed, no protection: if any disk fails, the whole pool is lost.' },
    dup: { failures: 0, text: 'Two copies on one disk: protects against bad sectors, not a failed disk.' },
    raid1: { failures: 1, text: 'Mirrored: every file is on two disks, so one disk can fail.' },
    raid1c3: { failures: 2, text: 'Three copies: two disks can fail at the same time.' },
    raid1c4: { failures: 3, text: 'Four copies: three disks can fail at the same time.' },
    raid10: { failures: 1, text: 'Striped mirrors: one disk can fail.' },
    raid5: { failures: 1, text: 'Parity: one disk can fail.' },
    raid6: { failures: 2, text: 'Double parity: two disks can fail at the same time.' }
};

function poolProtection(pool) {
    return PROTECTION[String(pool.raid_level || 'single').toLowerCase()] || { failures: 0, text: `Profile ${pool.raid_level}.` };
}

function usageBar(percent, big) {
    const p = Math.max(0, Math.min(100, Number(percent) || 0));
    const tone = p >= 90 ? 'bad' : p >= 80 ? 'warn' : '';
    return `<div class="usage-bar${big ? ' big' : ''}" role="progressbar" aria-valuenow="${p}" aria-valuemin="0" aria-valuemax="100"><span class="${tone}" style="width: ${p}%"></span></div>`;
}

function icon(name) {
    return window.alvaIcon ? window.alvaIcon(name, '', 'aria-hidden="true"') : '';
}

// The inventory entry (model, SMART) for a pool member's device path.
function diskForMember(member) {
    const base = String(member.path || '').replace(/^\/dev\//, '').replace(/(nvme\d+n\d+|mmcblk\d+)p\d+$/, '$1').replace(/^([a-z]+)\d+$/, '$1');
    return storageDisksCache.find((d) => d.name === base) || null;
}

// "Disk 1 · WDC WD40EFPX · 4 TB" for a pool member; the device name stays in the details.
function memberName(member) {
    const disk = diskForMember(member);
    if (disk) return diskTitle(disk);
    return `Disk ${member.devid}${member.size_bytes ? ` · ${sizeText(member.size_bytes)}` : ''}`;
}

function poolMembers(pool) {
    if (Array.isArray(pool.members) && pool.members.length) return pool.members;
    return (pool.devices || []).map((path, i) => ({ devid: i + 1, path, size: '', missing: false }));
}

function memberErrors(pool, member) {
    const stats = (poolActivity[pool.id] || {}).device_stats || {};
    const counters = stats[member.path] || stats[`devid:${member.devid}`] || {};
    return Object.values(counters).reduce((sum, n) => sum + (Number(n) || 0), 0);
}

// One word for the state of the pool, plus what needs doing, if anything.
function poolState(pool) {
    const members = poolMembers(pool);
    const missing = Math.max(members.filter((m) => m.missing).length, Number(pool.missing_count || 0));
    const failing = members.filter((m) => !m.missing && (diskProblem(diskForMember(m)) || memberErrors(pool, m) > 0));
    if (pool.is_backup_disk && pool.mounted === false) {
        return { pill: '<span class="pill">Backup disk</span>', tone: '', line: { tone: 'info', text: 'Not connected. That is normal: connect it now and then, and AlvaOS copies your restore points to it.' } };
    }
    if (pool.is_backup_disk && pool.status !== 'degraded') {
        return { pill: '<span class="pill ok">Backup disk</span>', tone: '', line: null };
    }
    if (pool.status === 'missing') {
        return { pill: '<span class="pill bad">Not connected</span>', tone: 'attention', line: { tone: 'bad', text: 'The disks of this pool are not connected. Connect them and restart the NAS; your files on them are not lost.' } };
    }
    if (pool.is_managed === false && !pool.is_system_pool) {
        return { pill: '<span class="pill warn">Not imported</span>', tone: 'notice', line: { tone: 'warn', text: 'Found on disks connected to this NAS. Import it to use its data.' } };
    }
    if (pool.status === 'degraded' || missing) {
        const redundant = poolProtection(pool).failures > 0;
        return {
            pill: '<span class="pill bad">Degraded</span>',
            tone: 'attention',
            line: {
                tone: 'bad',
                text: redundant
                    ? `${missing || 'A'} disk${missing > 1 ? 's are' : ' is'} missing. ${pool.mounted_degraded_at ? 'AlvaOS started the pool without it so your files stay reachable, but' : 'The pool still works, but'} it is no longer protected. Replace the disk soon.`
                    : 'A disk is missing and this pool has no protection. Data on that disk is gone; restore it from a backup.'
            },
            needsReplace: redundant
        };
    }
    if (failing.length) {
        const critical = failing.some((m) => (diskProblem(diskForMember(m)) || {}).severity === 'critical');
        const many = failing.length > 1;
        const what = critical ? (many ? 'are failing' : 'is failing') : (many ? 'report errors' : 'reports errors');
        return {
            pill: `<span class="pill ${critical ? 'bad' : 'warn'}">Check disks</span>`,
            tone: critical ? 'attention' : 'notice',
            line: {
                tone: critical ? 'bad' : 'warn',
                text: `${joinNames(failing.map((m) => memberName(m)))} ${what}. ${poolSafeSentence(pool)} Replace ${many ? 'them' : 'it'} soon.`.replace('  ', ' ')
            },
            needsReplace: true
        };
    }
    const percent = usageSummary(pool).percent;
    if (!pool.is_system_pool && pool.mounted !== false && percent >= 85) {
        const full = percent >= 95;
        return {
            pill: `<span class="pill ${full ? 'bad' : 'warn'}">${full ? 'Full' : 'Almost full'}</span>`,
            tone: full ? 'attention' : 'notice',
            line: {
                tone: full ? 'bad' : 'warn',
                text: `${full ? 'This pool is full: new files may not be saved.' : 'This pool is almost full.'} Files already there are safe. Delete old restore points or big folders, or add a disk.`
            },
            full: true
        };
    }
    return { pill: pool.is_system_pool ? '<span class="pill">Runs AlvaOS</span>' : '<span class="pill ok">Healthy</span>', tone: '', line: null };
}

function usageSummary(pool) {
    if (pool.total_bytes) {
        // Used is total minus free, so used + free always adds up to the size.
        const total = Number(pool.total_bytes);
        const free = Math.min(total, Math.max(0, Number(pool.free_bytes) || 0));
        const used = total - free;
        return {
            percent: Math.round((used / total) * 100),
            used: sizeText(used),
            free: sizeText(free),
            total: sizeText(total),
            usedBytes: used,
            totalBytes: total
        };
    }
    return { percent: null, used: pool.used_size || 'unknown', free: pool.free_size || '', total: pool.total_size || 'unknown' };
}

function activityLine(pool) {
    const act = poolActivity[pool.id];
    if (!act) return '';
    const job = act.replace && act.replace.state === 'running' ? { label: 'Replacing a disk', percent: act.replace.percent }
        : act.balance && ['running', 'paused'].includes(act.balance.state) ? { label: act.balance.state === 'paused' ? 'Spreading data over the disks (paused)' : 'Spreading data over the disks', percent: act.balance.percent }
        : act.scrub && act.scrub.state === 'running' ? { label: 'Checking data', percent: act.scrub.percent }
        : null;
    if (!job) return '';
    const pct = job.percent === null || job.percent === undefined ? '' : ` · ${Math.round(job.percent)}%`;
    return `<div class="progress-line">${escapeHtml(job.label + pct)}${job.percent !== null && job.percent !== undefined ? usageBar(job.percent) : ''}</div>`;
}

function isJobRunning(act) {
    return !!act && ((act.replace && act.replace.state === 'running')
        || (act.balance && ['running', 'paused'].includes(act.balance.state))
        || (act.scrub && act.scrub.state === 'running'));
}

// ── Loading ──────────────────────────────────────────────────────────────────

async function loadPools() {
    const container = document.getElementById('pools-container');
    if (!storagePoolsCache.length) {
        container.innerHTML = '<div style="text-align: center; padding: 2rem;"><div class="spinner"></div><p style="color: var(--text-secondary); margin-top: 1rem;">Reading pools…</p></div>';
    }
    try {
        const token = localStorage.getItem('alvaos_token');
        const headers = { 'Authorization': token || '' };
        const [response, disksResponse] = await Promise.all([
            apiFetch(`${API_BASE}/storage/pools`, { headers }),
            apiFetch(`${API_BASE}/storage/disks`, { headers }).catch(() => null)
        ]);
        if (!response.ok) throw new Error('Failed to load pools');
        const data = await response.json();
        const disksData = disksResponse && disksResponse.ok ? await disksResponse.json() : {};
        if (Array.isArray(disksData.disks)) storageDisksCache = disksData.disks;
        const ignored = getIgnoredDetectedPools();
        storagePoolsCache = (Array.isArray(data.pools) ? data.pools : []).filter((pool) => (
            pool && (pool.is_managed !== false || !ignored.has(String(pool.id || '')))
        ));
        await loadHealthSettings();
        renderPools();
        await loadPoolActivity();
    } catch (error) {
        console.error('Error loading pools:', error);
        showPoolsView();
        renderLoadFailure(container, {
            title: 'Could not read the storage pools',
            detail: 'The storage service did not answer. It may still be starting up after a restart or update. Your data is not affected by this.',
            onRetry: loadPools
        });
    }
}

// Replace, balance and scrub status for every mounted, managed pool. Polls
// while a job runs, so progress moves without a reload.
async function loadPoolActivity() {
    clearTimeout(poolActivityTimer);
    const token = localStorage.getItem('alvaos_token');
    const pools = storagePoolsCache.filter((p) => p.is_managed !== false && !p.is_system_pool && p.total_bytes);
    await Promise.all(pools.map(async (pool) => {
        try {
            const response = await apiFetch(`${API_BASE}/storage/pools/${encodeURIComponent(pool.id)}/activity`, {
                headers: { 'Authorization': token || '' }
            });
            if (response.ok) poolActivity[pool.id] = await response.json();
        } catch {
            // Activity is extra information; the pool view works without it.
        }
    }));
    renderPools();
    if (pools.some((p) => isJobRunning(poolActivity[p.id])) && document.getElementById('tab-pools').classList.contains('active')) {
        poolActivityTimer = setTimeout(loadPoolActivity, 10000);
    }
}

function showPoolsView() {
    document.getElementById('pools-overview').hidden = false;
    document.getElementById('pool-detail').hidden = true;
}

function renderPools() {
    const pool = openedPoolId ? storagePoolsCache.find((p) => String(p.id) === openedPoolId && (p.is_managed !== false || p.is_system_pool)) : null;
    if (pool) {
        document.getElementById('pools-overview').hidden = true;
        const detail = document.getElementById('pool-detail');
        detail.hidden = false;
        detail.innerHTML = renderPoolDetail(pool);
        if (!pool.is_system_pool && typeof loadPoolSpace === 'function') {
            loadPoolSpace(pool.id).then(() => showWantedSpace(pool.id));
        }
        if (!pool.is_system_pool) refreshPoolFolders(pool.id);
        return;
    }
    showPoolsView();
    displayPools(storagePoolsCache.filter((p) => !p.is_system_pool));
    renderAvailableDisks();
    renderSystemPools(storagePoolsCache.filter((p) => p.is_system_pool));
}

function openPool(poolId) {
    showStorageTab(`pool=${poolId}`);
    window.scrollTo(0, 0);
}

// ── Overview ─────────────────────────────────────────────────────────────────

function displayPools(pools) {
    const container = document.getElementById('pools-container');
    if (!pools.length) {
        const empty = storageDisksCache.filter((d) => d.usage && d.usage.can_add_to_pool).length;
        container.innerHTML = `
            <div class="pool-section" style="grid-column: 1 / -1; text-align: center; padding: 2.5rem 1.5rem;">
                <div class="pool-name" style="margin-bottom: 6px;">No pool yet</div>
                <p style="color: var(--text-secondary); margin: 0 auto 16px; max-width: 460px;">
                    A pool combines one or more disks into storage for your shares, apps and backups.
                    ${empty ? `${empty} empty disk${empty > 1 ? 's are' : ' is'} ready.` : 'Connect a disk to get started.'}
                </p>
                <button type="button" class="btn-primary" onclick="showCreatePoolDialog()">Create pool</button>
            </div>`;
        return;
    }
    container.innerHTML = pools.map(renderPoolCard).join('');
}

// Empty disks that could go into a pool, so they are not only found on the Disks tab.
function renderAvailableDisks() {
    const box = document.getElementById('pools-available');
    if (!box) return;
    const empty = storageDisksCache.filter((d) => d.usage && d.usage.can_add_to_pool);
    if (!empty.length || !storagePoolsCache.length) {
        box.innerHTML = '';
        return;
    }
    const targets = poolsForNewDisks();
    box.innerHTML = `
        <h2 class="section-heading" style="margin: 24px 0 12px;">Available disks</h2>
        ${empty.map((disk) => `
            <div class="disk-row">
                <div class="disk-row-icon">${icon('hard-drive')}</div>
                <div class="disk-row-name">${diskHealthDot(disk)}${escapeHtml(diskTitle(disk))}</div>
                <div class="disk-row-actions">
                    ${targets.length ? `<button type="button" class="btn-secondary" onclick="addDiskToPool('${jsArg(disk.name)}')">${targets.length === 1 ? `Add to “${escapeHtml(targets[0].name)}”` : 'Add to a pool'}</button>` : ''}
                    <button type="button" class="btn-quiet" onclick="createPoolWithDisk('${jsArg(disk.name)}')">Use for a new pool</button>
                </div>
            </div>`).join('')}`;
}

// The disk AlvaOS runs from: last, small and quiet. Your files never go there.
function renderSystemPools(pools) {
    const box = document.getElementById('pools-system');
    if (!box) return;
    if (!pools.length) {
        box.innerHTML = '';
        return;
    }
    box.innerHTML = `
        <h2 class="section-heading" style="margin: 28px 0 12px;">System</h2>
        ${pools.map((pool) => {
            const state = poolState(pool);
            const usage = usageSummary(pool);
            const members = poolMembers(pool).filter((m) => !m.missing);
            const disks = members.map((m) => diskForMember(m)).filter(Boolean);
            const what = disks.map((d) => diskModel(d)).join(', ');
            const replace = state.needsReplace && poolProtection(pool).failures > 0;
            return `
            <div class="system-row${state.tone ? ` ${state.tone}` : ''}" role="link" tabindex="0" onclick="openPool('${jsArg(pool.id)}')"
                onkeydown="if (event.key === 'Enter' && event.target === this) this.click()">
                <span class="disk-row-icon">${icon('server')}</span>
                <div class="system-row-text">
                    <div class="system-row-name">${members.length > 1 ? 'System disks' : 'System disk'} <span class="pill">Runs AlvaOS</span></div>
                    <div class="system-row-line">${state.line
                        ? `<span class="${state.line.tone}">${escapeHtml(state.line.text)}</span>`
                        : `AlvaOS starts and runs from ${members.length > 1 ? 'these disks' : 'this disk'}. Your files are kept on your pools.`}</div>
                    <div class="system-row-line">${escapeHtml([what, usage.percent !== null ? `${usage.used} of ${usage.total} used` : ''].filter(Boolean).join(' · '))}</div>
                </div>
                ${replace ? `<button type="button" class="btn-primary" onclick="event.stopPropagation(); showExpandPoolDialog('${jsArg(pool.id)}', '${jsArg(pool.name)}')">Replace mirror disk</button>` : ''}
            </div>`;
        }).join('')}`;
}

function renderPoolCard(pool) {
    const state = poolState(pool);
    const id = jsArg(pool.id);
    const name = jsArg(pool.name);
    const managed = pool.is_managed !== false || pool.is_system_pool;
    const usage = usageSummary(pool);
    const members = poolMembers(pool);
    const actions = [];
    if (!managed) {
        actions.push(`<button type="button" class="btn-primary" onclick="event.stopPropagation(); importDetectedPool('${id}', '${name}')">Use this pool</button>`);
        actions.push(`<button type="button" class="btn-quiet" onclick="event.stopPropagation(); ignoreDetectedPool('${id}')">Hide</button>`);
    } else {
        if (state.needsReplace && !pool.is_system_pool) {
            actions.push(`<button type="button" class="btn-primary" onclick="event.stopPropagation(); showReplaceDiskDialog('${id}')">Replace disk</button>`);
        }
        if (state.full) {
            actions.push(`<button type="button" class="btn-primary" onclick="event.stopPropagation(); freeUpSpace('${id}')">Free up space</button>`);
        }
        if (!pool.is_system_pool || poolProtection(pool).failures > 0) {
            actions.push(`<button type="button" class="${state.full ? 'btn-secondary' : 'btn-quiet'}" onclick="event.stopPropagation(); showExpandPoolDialog('${id}', '${name}')">${pool.is_system_pool && state.needsReplace ? 'Replace mirror disk' : 'Add disk'}</button>`);
        }
    }
    return `
        <div class="pool-card ${state.tone}" role="link" tabindex="0" data-pool="${escapeHtml(pool.id)}"
            onclick="${managed ? `openPool('${id}')` : ''}" onkeydown="if (event.key === 'Enter' && event.target === this) this.click()">
            <div class="pool-head">
                <span class="disk-row-icon" style="grid-row: auto;">${icon(pool.is_system_pool ? 'server' : 'database')}</span>
                <span class="pool-name">${escapeHtml(pool.name)}</span>
                ${state.pill}
            </div>
            ${managed ? `
                <div>
                    ${usage.percent !== null ? usageBar(usage.percent) : ''}
                    <div class="usage-text">
                        <span><strong>${escapeHtml(usage.used)}</strong> used</span>
                        <span>${escapeHtml(usage.free)} free of ${escapeHtml(usage.total)}</span>
                    </div>
                </div>` : ''}
            ${state.line ? `<div class="pool-line ${state.line.tone}">${icon('triangle-alert')}<span>${escapeHtml(state.line.text)}</span></div>`
                : pool.is_system_pool
                    ? `<div class="pool-line">${icon('server')}<span>AlvaOS runs from this disk. Your files go on a pool of their own.</span></div>`
                    : `<div class="pool-line">${icon('shield-check')}<span>${escapeHtml(poolProtection(pool).text)}</span></div>`}
            ${activityLine(pool)}
            <div class="member-chips">${members.map((m) => memberChip(pool, m)).join('')}</div>
            <div class="pool-actions">${actions.join('')}</div>
        </div>`;
}

function memberChip(pool, member) {
    if (member.missing) return `<span class="member-chip missing"><span class="dot bad"></span>Missing disk</span>`;
    const disk = diskForMember(member) || {};
    const problem = diskProblem(member.path ? diskForMember(member) : null);
    const bad = (problem && problem.severity === 'critical') || memberErrors(pool, member) > 0;
    const dot = bad ? 'bad' : problem ? 'warn' : disk.smart_status === 'healthy' ? 'ok' : '';
    const number = diskNumber(disk);
    const size = sizeText(disk.size_bytes || member.size_bytes);
    const label = `${number ? `Disk ${number}` : `Disk ${member.devid}`}${size ? ` · ${size}` : ''}`;
    const tip = [disk.model, diskSerialTail(disk) ? `S/N ${diskSerialTail(disk)}` : ''].filter(Boolean).join(' · ');
    return `<span class="member-chip" title="${escapeHtml(tip)}"><span class="dot ${dot}"></span>${escapeHtml(label)}</span>`;
}

// ── Detail ───────────────────────────────────────────────────────────────────

function renderPoolDetail(pool) {
    const state = poolState(pool);
    const id = jsArg(pool.id);
    const name = jsArg(pool.name);
    const usage = usageSummary(pool);
    const act = poolActivity[pool.id] || {};
    const protection = poolProtection(pool);
    const system = !!pool.is_system_pool;
    const running = isJobRunning(act);

    const headActions = [];
    if (state.full) {
        headActions.push(`<button type="button" class="btn-primary" onclick="freeUpSpace('${id}')">Free up space</button>`);
    }
    if (!system) {
        headActions.push(`<button type="button" class="btn-secondary" onclick="showExpandPoolDialog('${id}', '${name}')">${icon('plus')} Add disk</button>`);
    }
    const menu = [{ label: 'Details', onclick: `showPoolDetails('${id}')` }];
    if (!system) {
        if (!running) menu.push({ label: 'Replace a disk', onclick: `showReplaceDiskDialog('${id}')` });
        menu.push({ label: 'Remove pool', onclick: `deletePool('${id}', '${name}')`, danger: true });
    }
    headActions.push(moreMenu(menu, `More for ${pool.name}`));

    return `
        <button type="button" class="pool-back" onclick="showStorageTab('pools')">← All pools</button>
        <div class="pool-detail-head">
            <h2>${escapeHtml(system ? 'System disk' : pool.name)}</h2>
            ${state.pill}
            <div class="pool-actions">${headActions.join('')}</div>
        </div>

        ${state.line ? `<div class="pool-section"><div class="pool-line ${state.line.tone}">${icon('triangle-alert')}<span>${escapeHtml(state.line.text)}</span></div></div>` : ''}

        <section class="pool-section">
            <h3>Usage</h3>
            ${usage.percent !== null ? usageBar(usage.percent, true) : ''}
            <div class="usage-stats">
                <div><div class="k">Used</div><div class="v">${escapeHtml(usage.used)}${usage.percent !== null ? ` <span style="font-size: 0.85rem; font-weight: 400; white-space: nowrap;">(${usage.percent} %)</span>` : ''}</div></div>
                <div><div class="k">Free</div><div class="v">${escapeHtml(usage.free || '–')}</div></div>
                <div><div class="k">Size</div><div class="v">${escapeHtml(usage.total)}</div></div>
            </div>
            <div class="pool-line" style="margin-top: 14px;">${icon(system ? 'server' : 'shield-check')}<span>${escapeHtml(system ? 'AlvaOS starts and runs from this disk. Your files are kept on your pools.' : protection.text)}</span></div>
            ${system ? '' : renderPoolOffers(pool, running)}
        </section>

        <section class="pool-section">
            <h3>Disks <span style="font-weight: 400; color: var(--text-secondary);">· ${poolMembers(pool).length}</span></h3>
            ${poolMembers(pool).map((m) => renderMemberRow(pool, m, running)).join('')}
        </section>

        ${system || typeof renderPoolSpace !== 'function' ? '' : `<section class="pool-section" id="pool-space" data-pool="${escapeHtml(pool.id)}">${renderPoolSpace(pool.id)}</section>`}

        ${system ? '' : `
        <section class="pool-section" id="pool-folders" data-pool="${escapeHtml(pool.id)}">${renderPoolFolders(pool.id)}</section>`}

        ${system ? '' : renderActivitySection(pool, act)}

        `;
}

// Technical facts of a pool, for whoever wants them.
function showPoolDetails(poolId) {
    const pool = storagePoolsCache.find((p) => String(p.id) === String(poolId));
    if (!pool) return;
    openDialog({
        title: `Details of “${escapeHtml(pool.name)}”`,
        body: `
            <div class="kv-grid" style="padding: 0;">
                <div><div class="k">Layout</div><div class="v">${escapeHtml(pool.raid_level || 'single')}</div></div>
                <div><div class="k">Mounted at</div><div class="v">${escapeHtml(pool.mount_point || '–')}</div></div>
                <div style="grid-column: 1 / -1;"><div class="k">UUID</div><div class="v">${escapeHtml(pool.uuid || pool.id)}</div></div>
                <div style="grid-column: 1 / -1;"><div class="k">Disks</div><div class="v">${poolMembers(pool).map((m) => escapeHtml(`${memberName(m)} · ${m.path || 'missing'}`)).join('<br>')}</div></div>
                ${renderErrorCounters(poolActivity[pool.id] || {})}
            </div>`,
        actions: '<button type="button" class="btn-secondary" data-close>Close</button>',
    });
}

// ── Folders of a pool ────────────────────────────────────────────────────────

const poolFolders = {};

function renderPoolFolders(poolId) {
    const id = jsArg(poolId);
    const data = poolFolders[poolId];
    const head = `<h3>Folders <span class="pool-actions"><button type="button" class="btn-secondary" onclick="newFolder('${id}')">${icon('plus')} New folder</button></span></h3>`;
    if (!data) return `${head}<div class="pool-line">${icon('loader-circle')}<span>Loading…</span></div>`;
    if (!data.length) return `${head}<div class="pool-line">${icon('folder')}<span>No folders yet. Folders keep files apart: each one can be shared and backed up on its own.</span></div>`;
    const space = ((poolSpace[poolId] || {}).result || {}).folders || [];
    return `${head}${data.map((folder) => {
        const measured = space.find((f) => f.name === folder.name);
        const shared = sharesCache.some((sh) => sh.path === folder.path || String(sh.path).startsWith(`${folder.path}/`));
        return `<div class="folder-row">${icon('folder')}<span class="folder-name">${escapeHtml(folder.name)}</span>
            ${measured ? `<span class="folder-size">${escapeHtml(sizeText(measured.bytes))}</span>` : ''}
            <span class="tag">${shared ? 'Shared' : 'Not shared'}</span>
            ${moreMenu([{ label: 'Delete folder', onclick: `deleteSubvolume('${jsArg(poolId)}', '${jsArg(folder.name)}')`, danger: true }], `More for ${folder.name}`)}</div>`;
    }).join('')}`;
}

async function refreshPoolFolders(poolId) {
    try {
        const token = localStorage.getItem('alvaos_token');
        const headers = { 'Authorization': token || '' };
        const [folders, shares] = await Promise.all([
            apiFetch(`${API_BASE}/storage/pools/${encodeURIComponent(poolId)}/subvolumes`, { headers }),
            apiFetch(`${API_BASE}/storage/shares`, { headers }).catch(() => null)
        ]);
        if (folders.ok) poolFolders[poolId] = (await folders.json()).subvolumes || [];
        if (shares && shares.ok) sharesCache = (await shares.json()).shares || sharesCache;
    } catch (_e) {
        poolFolders[poolId] = poolFolders[poolId] || [];
    }
    const box = document.getElementById('pool-folders');
    if (box && box.dataset.pool === String(poolId)) box.innerHTML = renderPoolFolders(poolId);
}

// Things worth doing that only apply sometimes: unused space after a disk
// was replaced by a bigger one, and parity pools with parity metadata.
function growableSpace(pool) {
    return poolMembers(pool).reduce((sum, member) => {
        if (member.missing || !member.path) return sum;
        const disk = storageDisksCache.find((d) => d.path === member.path);
        const extra = Number(disk?.size_bytes || 0) - Number(member.size_bytes || 0);
        return extra >= 1024 ** 3 ? sum + extra : sum;
    }, 0);
}

function renderPoolOffers(pool, running) {
    const id = jsArg(pool.id);
    const rows = [];
    const extra = growableSpace(pool);
    if (extra) {
        rows.push(`<div class="pool-offer">${icon('circle-arrow-up')}<span>A disk in this pool is bigger than the part the pool uses: ${escapeHtml(sizeText(extra))} are unused.</span>
            <button type="button" class="btn-secondary" onclick="growPool('${id}')" ${running ? 'disabled title="Wait until the current job is done"' : ''}>Use the extra space</button></div>`);
    }
    const level = String(pool.raid_level || '').toUpperCase();
    const meta = String(pool.metadata_profile || '').toUpperCase();
    if (['RAID5', 'RAID6'].includes(level) && ['RAID5', 'RAID6'].includes(meta)) {
        rows.push(`<div class="pool-offer warn">${icon('triangle-alert')}<span>The folder structure of this pool is stored with parity, which is not recommended: a power cut while writing can damage it. Keeping it mirrored takes a few minutes and little space.</span>
            <button type="button" class="btn-secondary" onclick="mirrorPoolMetadata('${id}')" ${running ? 'disabled title="Wait until the current job is done"' : ''}>Mirror the folder structure</button></div>`);
    }
    const weak = Object.keys(pool.unprotected || {});
    const degraded = pool.status === 'degraded' || Number(pool.missing_count || 0) > 0;
    if (weak.length && !degraded) {
        rows.push(`<div class="pool-offer warn">${icon('shield-plus')}<span>Some ${weak.includes('data') ? 'files were' : 'of the folder structure was'} written while a disk was missing and ${weak.includes('data') ? 'have' : 'has'} only one copy. Copy ${weak.includes('data') ? 'them' : 'it'} onto the other disks to protect ${weak.includes('data') ? 'them' : 'it'} again.</span>
            <button type="button" class="btn-secondary" onclick="restorePoolProtection('${id}')" ${running ? 'disabled title="Wait until the current job is done"' : ''}>Restore protection</button></div>`);
    }
    return rows.join('');
}

async function restorePoolProtection(poolId) {
    try {
        showSuccess((await poolPost(poolId, 'restore-protection', {})).message);
    } catch (error) {
        showError(error.message);
    }
    loadPools();
}

async function growPool(poolId) {
    try {
        showSuccess((await poolPost(poolId, 'grow', {})).message);
    } catch (error) {
        showError(error.message);
    }
    loadPools();
}

async function mirrorPoolMetadata(poolId) {
    if (!await showConfirm('Mirror the folder structure?\nThe pool stays usable. The folder structure is rewritten in the background; this takes a few minutes.', { confirmLabel: 'Start' })) return;
    try {
        showSuccess((await poolPost(poolId, 'mirror-metadata', {})).message);
    } catch (error) {
        showError(error.message);
    }
    loadPools();
}

// One line about the automatic data checks: how often, when last, what it found.
function checkLine(scrub) {
    const how = healthSettings.scrub === 'off' ? 'Automatic checks are off'
        : `Checked every ${healthSettings.scrub === 'weekly' ? 'week' : 'month'}`;
    if (!scrub.state || scrub.state === 'never') {
        return { tone: '', text: healthSettings.scrub === 'off' ? `${how}.` : `${how}. The first check runs at night.` };
    }
    const at = new Date(scrub.started || '');
    const day = Number.isNaN(at.getTime()) ? (scrub.started || 'an unknown date')
        : at.toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
    const last = `${how}, last on ${day}`;
    if (scrub.uncorrectable) return { tone: 'bad', text: `${last}: ${scrub.uncorrectable} problem(s) could not be repaired. Restore those files from a backup.` };
    if (scrub.errors) return { tone: 'warn', text: `${last}: ${scrub.errors} problem(s) found and repaired.` };
    if (scrub.state !== 'finished') return { tone: '', text: `${last}. That check was stopped before the end.` };
    return { tone: '', text: `${last}. No problems found.` };
}

function renderActivitySection(pool, act) {
    const id = jsArg(pool.id);
    const rows = [];
    if (act.replace && act.replace.state === 'running') {
        rows.push(progressRow('Replacing a disk', act.replace.percent, 'The pool stays usable. Do not unplug any disk until this is done.'));
    } else if (act.replace && act.replace.state === 'finished' && act.replace.errors) {
        rows.push(`<div class="pool-line warn">${icon('triangle-alert')}<span>The last disk replacement finished with ${act.replace.errors} error(s). Run a data check.</span></div>`);
    }
    if (act.balance && ['running', 'paused'].includes(act.balance.state)) {
        rows.push(progressRow(act.balance.state === 'paused' ? 'Spreading data over the disks (paused)' : 'Spreading data over the disks', act.balance.percent, 'Runs after adding a disk, so the new disk is used and protected.'));
    }
    const scrub = act.scrub || {};
    if (scrub.state === 'running') {
        rows.push(progressRow('Checking data', scrub.percent, scrub.time_left ? `About ${scrub.time_left} left.` : 'Every file is read and compared with its checksum.')
            + `<div class="pool-actions" style="margin-top: 8px;"><button type="button" class="btn-secondary btn-quiet" onclick="cancelScrub('${id}')">Stop check</button></div>`);
    }
    if (!Object.keys(act).length) {
        rows.push(`<div class="pool-line">${icon('info')}<span>Health checks are shown once the pool is mounted.</span></div>`);
    } else if (scrub.state !== 'running') {
        const line = checkLine(scrub);
        rows.push(`<div class="pool-line ${line.tone}">${icon(line.tone ? 'triangle-alert' : 'circle-check')}<span>${escapeHtml(line.text)}</span></div>`);
    }
    rows.push(`<div class="pool-actions">
        ${scrub.state !== 'running' ? `<button type="button" class="btn-secondary" onclick="startScrub('${id}')" ${isJobRunning(act) ? 'disabled title="Wait until the current job is done"' : ''}>Check data now</button>` : ''}
        <button type="button" class="btn-quiet" onclick="showHealthScheduleDialog()">Automatic checks…</button></div>`);
    return `<section class="pool-section"><h3>Health checks</h3>${rows.join('<div style="height: 12px;"></div>')}</section>`;
}

// How often every pool gets a data check (one setting for all pools).
async function loadHealthSettings() {
    try {
        const response = await apiFetch(`${API_BASE}/storage/health-checks`, {
            headers: { 'Authorization': localStorage.getItem('alvaos_token') || '' }
        });
        if (response.ok) healthSettings = (await response.json()).settings || healthSettings;
    } catch (_error) {
        // Keep the default; the select still shows it.
    }
}

// How often data is checked and disks test themselves (all pools, all disks).
function showHealthScheduleDialog() {
    const option = (value, label, current) => `<option value="${value}"${current === value ? ' selected' : ''}>${label}</option>`;
    const scrub = healthSettings.scrub || 'monthly';
    const smart = healthSettings.smart || 'standard';
    const hour = `${String(Number(healthSettings.start_hour ?? 3)).padStart(2, '0')}:00`;
    const dlg = openDialog({
        title: 'Automatic checks',
        size: 'narrow',
        form: true,
        body: `
            <p class="field-hint" style="margin: 0 0 14px; font-size: 0.9rem;">They run at night around ${escapeHtml(hour)}. Everything stays usable.</p>
            <label class="form-field"><span class="field-label">Check the data on every pool</span>
                <select id="health-scrub">${option('monthly', 'Every month (recommended)', scrub)}${option('weekly', 'Every week', scrub)}${option('off', 'Off', scrub)}</select></label>
            <label class="form-field"><span class="field-label">Let every disk test itself</span>
                <select id="health-smart">${option('standard', 'Quick every week, full every month (recommended)', smart)}${option('short', 'Quick every week', smart)}${option('off', 'Off', smart)}</select></label>`,
        actions: `
            <button type="button" class="btn-secondary" data-close>Cancel</button>
            <button type="submit" class="btn-primary">Save</button>`,
    });
    dlg.form.addEventListener('submit', async (event) => {
        event.preventDefault();
        const change = {};
        if (dlg.$('#health-scrub').value !== scrub) change.scrub = dlg.$('#health-scrub').value;
        if (dlg.$('#health-smart').value !== smart) change.smart = dlg.$('#health-smart').value;
        dlg.close();
        if (Object.keys(change).length) await saveHealthSchedule(change);
    });
}

async function saveHealthSchedule(change) {
    try {
        const response = await apiFetch(`${API_BASE}/storage/health-checks`, {
            method: 'POST',
            headers: { 'Authorization': localStorage.getItem('alvaos_token') || '', 'Content-Type': 'application/json' },
            body: JSON.stringify(change)
        });
        const result = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(result.error || 'The setting was not saved.');
        healthSettings = result.settings || healthSettings;
        showSuccess('Automatic checks saved.');
    } catch (error) {
        showError(error.message);
    }
    renderPools();
}

function progressRow(label, percent, hint) {
    const pct = percent === null || percent === undefined ? '' : ` · ${Math.round(percent)}%`;
    return `<div class="progress-line">${escapeHtml(label + pct)}${usageBar(percent || 0)}</div><div class="pool-line" style="margin-top: 6px; font-size: 0.8rem;">${escapeHtml(hint)}</div>`;
}

function renderMemberRow(pool, member, running) {
    const id = jsArg(pool.id);
    const system = !!pool.is_system_pool;
    if (member.missing) {
        return `
            <div class="member-row">
                <div>
                    <div class="disk-row-name">Missing disk${member.size_bytes ? ` · ${escapeHtml(sizeText(member.size_bytes))}` : ''}</div>
                    <div class="pool-line" style="font-size: 0.82rem;">Disconnected or failed. The pool runs on the remaining disks.</div>
                </div>
                <div class="member-status"><span class="pill bad">Missing</span></div>
                <div class="disk-row-actions">
                    ${system ? `<button type="button" class="btn-primary" onclick="showExpandPoolDialog('${id}', '${jsArg(pool.name)}')">Replace mirror disk</button>`
                        : `<button type="button" class="btn-primary" onclick="showReplaceDiskDialog('${id}', ${Number(member.devid)})" ${running ? 'disabled' : ''}>Replace</button>`}
                </div>
            </div>`;
    }
    const disk = diskForMember(member) || {};
    const errors = memberErrors(pool, member);
    const problem = diskProblem(disk);
    const failing = !!problem || errors > 0;
    const pills = [
        problem ? diskHealthPill(disk) : '',
        diskAsleepPill(disk),
        errors ? `<span class="pill warn">${plural(errors, 'I/O error')}</span>` : ''
    ].join('');
    // One line per disk: health dot, name, and "Health details" for the rest.
    return `
        <div class="member-row compact">
            <div class="disk-row-name">${diskHealthDot(disk)}${escapeHtml(memberName(member))}</div>
            <div class="member-status">
                ${pills}
                ${system || !failing ? '' : `<button type="button" class="btn-primary" onclick="showReplaceDiskDialog('${id}', ${Number(member.devid)})" ${running ? 'disabled' : ''}>Replace</button>`}
                ${disk.name ? `<button type="button" class="btn-quiet" onclick="viewDiskDetails('${jsArg(disk.name)}')">Health details</button>` : ''}
            </div>
        </div>`;
}

function renderErrorCounters(act) {
    const stats = act.device_stats || {};
    const devices = Object.keys(stats);
    if (!devices.length) return '';
    return `<div style="grid-column: 1 / -1;"><div class="k">Error counters</div><div class="v">${devices.map((dev) => {
        const counters = Object.entries(stats[dev]).map(([k, v]) => `${k.replace(/_errs$/, '')} ${v}`).join(' · ');
        return escapeHtml(`${dev}: ${counters}`);
    }).join('<br>')}</div></div>`;
}

// ── Actions ──────────────────────────────────────────────────────────────────

async function poolPost(poolId, action, body) {
    const token = localStorage.getItem('alvaos_token');
    const response = await apiFetch(`${API_BASE}/storage/pools/${encodeURIComponent(poolId)}/${action}`, {
        method: 'POST',
        headers: { 'Authorization': token || '', 'Content-Type': 'application/json' },
        body: JSON.stringify(body || {})
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || 'The request failed.');
    return result;
}

async function startScrub(poolId) {
    const pool = storagePoolsCache.find((p) => String(p.id) === String(poolId)) || {};
    if (!await showConfirm(`Check the data in "${pool.name || poolId}"?\n\nEvery file is read and compared with its checksum. Damaged copies are repaired from the good one where the pool has protection. The pool stays usable, but is slower until the check is done (minutes to hours, depending on size).`, {
        confirmLabel: 'Start check'
    })) return;
    try {
        showSuccess((await poolPost(poolId, 'scrub', {})).message);
    } catch (error) {
        showError(error.message);
    }
    loadPools();
}

async function cancelScrub(poolId) {
    try {
        showSuccess((await poolPost(poolId, 'scrub', { action: 'cancel' })).message);
    } catch (error) {
        showError(error.message);
    }
    loadPools();
}

// The member the dialog starts on: a missing one, else the failing one. With
// no clear answer nothing is chosen, so nobody replaces a healthy disk by habit.
function suggestedReplacement(pool) {
    const members = poolMembers(pool);
    const missing = members.find((m) => m.missing);
    if (missing) return missing.devid;
    const score = (m) => {
        const problem = diskProblem(diskForMember(m));
        if (problem && problem.severity === 'critical') return 3;
        if (memberErrors(pool, m) > 0) return 2;
        return problem ? 1 : 0;
    };
    const worst = Math.max(0, ...members.map(score));
    const hits = members.filter((m) => score(m) === worst);
    return worst > 0 && hits.length === 1 ? hits[0].devid : undefined;
}

// Replace one member with an empty disk of at least the same size.
async function showReplaceDiskDialog(poolId, devid) {
    const pool = storagePoolsCache.find((p) => String(p.id) === String(poolId));
    if (!pool) return;
    const members = poolMembers(pool);
    const found = await loadEmptyDisks({ quietWhenNone: true });
    if (!found) return;

    const initial = devid !== undefined ? devid : suggestedReplacement(pool);
    const optionLabel = (m) => {
        if (m.missing) return `Missing disk${m.size_bytes ? ` (${sizeText(m.size_bytes)})` : ''}`;
        const disk = diskForMember(m);
        const serial = disk ? diskSerialTail(disk) : '';
        const flag = diskProblem(disk) || memberErrors(pool, m) > 0 ? ' – failing' : '';
        return `${memberName(m)}${serial ? ` · ${serial}` : ''}${flag}`;
    };
    // A missing disk may not report its size: then the biggest one counts.
    const neededBytes = (m) => Number(m.size_bytes) || Math.max(0, ...members.map((x) => Number(x.size_bytes) || 0));
    const dlg = openDialog({
        title: `Replace a disk in “${escapeHtml(pool.name)}”`,
        actions: `
            <button type="button" class="btn-secondary" data-act="cancel" data-close>Cancel</button>
            <button type="button" class="btn-primary" data-act="ok">Replace disk</button>`,
        body: `
                The data is copied onto the new disk while the pool keeps running.
                <label for="replace-source" style="display: block; margin-top: 1rem; font-weight: 600;">Disk to replace</label>
                <select id="replace-source" style="width: 100%; margin-top: 6px;">
                    ${initial === undefined ? '<option value="" selected disabled>Choose the disk to replace…</option>' : ''}
                    ${members.map((m) => `<option value="${escapeHtml(m.devid)}" data-bytes="${neededBytes(m)}" ${Number(m.devid) === Number(initial) ? 'selected' : ''}>${escapeHtml(optionLabel(m))}</option>`).join('')}
                </select>
                <div style="margin-top: 1rem; font-weight: 600;">New disk</div>
                <div id="replace-targets" class="choice-list" style="margin-top: 6px;"></div>
                <div id="replace-hint" style="font-size: 0.85rem; color: var(--text-secondary); margin-top: 8px;"></div>`,
    });
    const overlay = dlg.dialog;

    const source = overlay.querySelector('#replace-source');
    const targets = overlay.querySelector('#replace-targets');
    const hint = overlay.querySelector('#replace-hint');
    const okBtn = overlay.querySelector('[data-act="ok"]');
    const renderTargets = () => {
        const need = source.value ? Number(source.selectedOptions[0].dataset.bytes || 0) : 0;
        const fits = found.empty.filter((d) => !need || Number(d.size_bytes || 0) >= need);
        const tooSmall = found.empty.length - fits.length;
        const size = sizeText(need || Math.min(...members.map(neededBytes)));
        targets.innerHTML = fits.map((d, i) => `
            <label class="choice">
                <input type="radio" name="replace-target" value="${escapeHtml(d.path)}" ${i === 0 ? 'checked' : ''}>
                <div class="disk-choice">${diskHealthDot(d)}<strong>${escapeHtml(diskTitle(d))}</strong></div>
            </label>`).join('') || `<div class="pool-line warn">No empty disk is large enough. You need an empty disk of at least ${escapeHtml(size)}: put one in, then press Replace again.</div>`;
        hint.textContent = fits.length && tooSmall ? `${plural(tooSmall, 'empty disk')} too small to be used (at least ${size} needed).` : '';
        okBtn.disabled = !fits.length || !source.value;
    };
    source.addEventListener('change', renderTargets);
    renderTargets();

    const close = () => dlg.close();
    okBtn.onclick = async () => {
        const target = overlay.querySelector('input[name="replace-target"]:checked');
        if (!target || !source.value) return;
        const sourceDevid = Number(source.value);
        const sourceLabel = source.selectedOptions[0].textContent;
        const targetDisk = diskByPath(target.value);
        const targetLabel = targetDisk ? diskTitle(targetDisk) : target.value;
        close();
        if (!await confirmDanger(`Replace ${sourceLabel} with ${targetLabel}?\n\nEverything on the new disk is erased. The copy runs in the background and can take hours.`, null, {
            confirmLabel: 'Replace disk',
            requireCheckbox: 'I understand that the new disk is erased.',
            warning: 'Do not unplug any disk of this pool until the replacement is done.',
            details: [{ label: 'Pool', value: pool.name }, { label: 'Replace', value: sourceLabel }, { label: 'With', value: targetLabel }]
        })) return;
        try {
            showSuccess((await poolPost(poolId, 'replace', { source: sourceDevid, target: target.value })).message);
        } catch (error) {
            showError(error.message);
        }
        showStorageTab(`pool=${poolId}`);   // the progress is shown on the pool
    };
}
