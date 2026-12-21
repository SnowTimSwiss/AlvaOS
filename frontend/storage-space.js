// AlvaOS Storage: "What uses the space" on a pool's detail page.
//
// One button measures the pool in the background (folders, apps, restore
// points). The answer stays until the next check. The safe cleanup offered
// here is deleting restore points, showing about how much each one frees.
// Uses helpers from storage.js and storage-pools.js (sizeText, icon, storagePoolsCache).

const poolSpace = {};
let poolSpaceTimer = null;
const spaceOpen = {};   // pools whose restore points are shown because space is wanted

// "Free up space" on a full pool: open it at "What uses the space".
function freeUpSpace(poolId) {
    spaceOpen[poolId] = true;
    showStorageTab(`space=${poolId}`);
}

async function showWantedSpace(poolId) {
    if (wantedSpace !== String(poolId)) return;
    wantedSpace = '';
    spaceOpen[poolId] = true;
    const report = poolSpace[poolId];
    if (!report || (!report.result && report.state !== 'running')) await startPoolSpaceCheck(poolId);
    else paintPoolSpace(poolId);
    setTimeout(() => document.getElementById('pool-space')?.scrollIntoView({ block: 'start' }), 400);
}

function spaceAge(iso) {
    const when = new Date(iso || '');
    if (Number.isNaN(when.getTime())) return '';
    const minutes = Math.round((Date.now() - when.getTime()) / 60000);
    if (minutes < 2) return 'just now';
    if (minutes < 60) return `${minutes} minutes ago`;
    const hours = Math.round(minutes / 60);
    if (hours < 36) return `${hours} hour${hours === 1 ? '' : 's'} ago`;
    return when.toLocaleDateString();
}

// Bars are drawn against the size of the pool, so a bar's length is its share
// of the whole pool.
function spaceRow(label, bytes, total, kind, extra) {
    const width = total > 0 && bytes > 0 ? Math.max(1, Math.round((bytes / total) * 100)) : 0;
    return `
        <div class="space-row ${kind}">
            <div class="space-row-head"><span class="space-name">${icon(kind === 'app' ? 'package' : kind === 'snap' ? 'clock-3' : kind === 'other' ? 'layers' : 'folder')}${escapeHtml(label)}</span>
                <span class="space-size">${escapeHtml(sizeText(bytes))}</span></div>
            <div class="space-bar"><span style="width: ${width}%"></span></div>
            ${extra || ''}
        </div>`;
}

function renderPoolSpace(poolId) {
    const report = poolSpace[poolId];
    const id = jsArg(poolId);
    const head = `<h3>What uses the space</h3>${spaceOpen[poolId] ? '<p class="space-sub" style="margin: -6px 0 10px;">To free space, delete old restore points below, or delete folders you no longer need (⋯ under Folders).</p>' : ''}`;
    if (!report) return `${head}<div class="pool-line">${icon('loader-circle')}<span>Loading…</span></div>`;
    if (report.state === 'running') {
        return `${head}<div class="pool-line">${icon('loader-circle')}<span>Measuring every folder. On a big pool this takes a few minutes; you can leave this page.</span></div>`;
    }
    const result = report.result;
    if (!result) {
        return `${head}
            <div class="pool-offer">${icon('search')}<span>See which folders, apps and restore points take up room${report.state === 'error' ? `. The last check did not work: ${escapeHtml(report.error || 'unknown error')}` : '.'}</span>
                <button type="button" class="btn-secondary" onclick="startPoolSpaceCheck('${id}')">Check what uses space</button></div>`;
    }

    const folders = result.folders || [];
    const apps = result.apps || [];
    const snaps = result.restore_points || { count: 0, exclusive_bytes: 0, items: [] };
    const appsTotal = apps.reduce((sum, a) => sum + a.bytes, 0);
    const pool = storagePoolsCache.find((p) => String(p.id) === String(poolId)) || {};
    const usage = usageSummary(pool);
    const accounted = folders.reduce((s, f) => s + f.bytes, 0) + appsTotal + snaps.exclusive_bytes;
    // Scale to the pool; fall back to the biggest row when the pool size is unknown.
    const max = usage.totalBytes || Math.max(1, ...folders.map((f) => f.bytes), appsTotal, snaps.exclusive_bytes);
    const rows = folders.slice(0, 4).map((f) => spaceRow(f.name, f.bytes, max, 'folder'));
    const restFolders = folders.slice(4);
    if (restFolders.length) {
        rows.push(spaceRow(`${restFolders.length} more folder${restFolders.length === 1 ? '' : 's'}`, restFolders.reduce((s, f) => s + f.bytes, 0), max, 'folder'));
    }
    if (apps.length) {
        rows.push(spaceRow(`Apps (${apps.length})`, appsTotal, max, 'app'));
    }
    if (snaps.count) {
        const biggest = (snaps.items || []).filter((s) => s.exclusive_bytes > 0).slice(0, 5);
        rows.push(spaceRow(`Restore points (${snaps.count})`, snaps.exclusive_bytes, max, 'snap', `
            ${biggest.length ? `<details class="space-more" ${spaceOpen[poolId] ? 'open' : ''}><summary>Free up space</summary>
                <p class="space-sub">Deleting a restore point frees about the size shown. Your files stay.</p>
                ${biggest.map((s) => `
                    <div class="space-snap">
                        <span><strong>${escapeHtml(String(s.source_path || '').split('/').pop() || 'Folder')}</strong> · ${escapeHtml(new Date(s.created_at || '').toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }))}</span>
                        <span class="space-size">${escapeHtml(sizeText(s.exclusive_bytes))}</span>
                        <button type="button" class="btn-secondary" onclick="deleteRestorePointForSpace('${id}', '${jsArg(s.snapshot_path)}')">Delete</button>
                    </div>`).join('')}
            </details>` : ''}`));
    }
    // What is left over (system files, metadata, copies) so the rows add up to "used".
    const other = (usage.usedBytes || 0) - accounted;
    if (usage.usedBytes && other > 0 && rows.length) {
        rows.push(spaceRow('Other', other, max, 'other'));
    }
    if (!rows.length) rows.push(`<div class="pool-line">${icon('circle-check')}<span>This pool is empty.</span></div>`);
    return `${head}${rows.join('')}
        <div class="space-foot">Measured ${escapeHtml(spaceAge(report.finished_at))} ·
            <button type="button" class="btn-link" onclick="startPoolSpaceCheck('${id}')">Measure again</button></div>`;
}

function paintPoolSpace(poolId) {
    const box = document.getElementById('pool-space');
    if (box && box.dataset.pool === String(poolId)) box.innerHTML = renderPoolSpace(poolId);
}

async function loadPoolSpace(poolId, force) {
    clearTimeout(poolSpaceTimer);
    if (!force && poolSpace[poolId] && poolSpace[poolId].state !== 'running') {
        paintPoolSpace(poolId);
        return;
    }
    try {
        const token = localStorage.getItem('alvaos_token');
        const response = await apiFetch(`${API_BASE}/storage/pools/${encodeURIComponent(poolId)}/space`, { headers: { 'Authorization': token || '' } });
        const data = await response.json().catch(() => ({}));
        poolSpace[poolId] = response.ok ? data : { state: 'error', error: data.error || 'The pool could not be measured.' };
    } catch (_e) {
        poolSpace[poolId] = { state: 'error', error: 'The NAS did not answer.' };
    }
    paintPoolSpace(poolId);
    if (poolSpace[poolId].state === 'running' && openedPoolId === String(poolId)) {
        poolSpaceTimer = setTimeout(() => loadPoolSpace(poolId, true), 5000);
    }
}

async function startPoolSpaceCheck(poolId) {
    try {
        poolSpace[poolId] = await poolPost(poolId, 'space', {});
    } catch (error) {
        showError(error.message);
        return;
    }
    paintPoolSpace(poolId);
    loadPoolSpace(poolId, true);
}

async function deleteRestorePointForSpace(poolId, snapshotPath) {
    if (!await showConfirm('Delete this restore point?\nYour current files stay as they are. You can no longer go back to this point in time.', { confirmLabel: 'Delete restore point' })) return;
    try {
        const token = localStorage.getItem('alvaos_token');
        const response = await apiFetch(`${API_BASE}/backup/snapshots`, {
            method: 'DELETE',
            headers: { 'Authorization': token || '', 'Content-Type': 'application/json' },
            body: JSON.stringify({ snapshot_path: snapshotPath }),
        });
        const data = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(data.error || 'The restore point was not deleted.');
    } catch (error) {
        showError(error.message);
        return;
    }
    const report = poolSpace[poolId];
    const snaps = report?.result?.restore_points;
    if (snaps) {
        const gone = (snaps.items || []).find((s) => s.snapshot_path === snapshotPath);
        snaps.items = (snaps.items || []).filter((s) => s.snapshot_path !== snapshotPath);
        snaps.count = Math.max(0, snaps.count - 1);
        snaps.exclusive_bytes = Math.max(0, snaps.exclusive_bytes - (gone?.exclusive_bytes || 0));
    }
    showSuccess('Restore point deleted. The space is freed within a few minutes.');
    paintPoolSpace(poolId);
}
