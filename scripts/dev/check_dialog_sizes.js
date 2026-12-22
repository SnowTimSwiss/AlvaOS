#!/usr/bin/env node
// Every dialog keeps the size it opened with. Opens each one on the preview
// server, goes through its steps and fails when the frame moves by more than 1px.
//
//   python3 scripts/dev/preview_server.py --port 8171 &
//   NODE_PATH=$(npm root -g) node scripts/dev/check_dialog_sizes.js [port] [name-filter]
//
// "scrolls" marks a step whose middle part does not fit and scrolls inside.
const { chromium } = require('playwright');

const PORT = process.argv[2] || 8171;
const ONLY = process.argv[3] || '';
const SIZES = [[1366, 650], [390, 844]];

const TOP = '.modal-overlay:last-of-type';
const click = (selector) => `document.querySelector('${TOP} ${selector}')?.click()`;
const openAll = `document.querySelectorAll('${TOP} details').forEach((d) => { d.open = true; })`;
const errorLine = (selector) => `(() => { const e = document.querySelector('${TOP} ${selector}'); if (e) { e.textContent = 'That did not work. Try again in a moment.'; } })()`;
const pool = 'storagePoolsCache.find((p) => !p.is_system_pool)';

// name, page, how to open it, then [step name, what to do]
const DIALOGS = [
    ['Confirm', 'storage.html', "showConfirm('Stop sharing \"Photos\"?\\nThe folder and its files stay on the NAS.')"],
    ['Prompt', 'storage.html', "showPrompt('', { title: 'New folder', label: 'Name' })"],
    ['Create pool', 'storage.html', 'showCreatePoolDialog()', ['no disk', "document.querySelectorAll('.disk-checkbox:checked').forEach((c) => c.click())"],
        ['one disk', "document.querySelector('.disk-checkbox').click()"], ['advanced', openAll]],
    ['Add disks to pool', 'storage.html', `showExpandPoolDialog(${pool}.id, ${pool}.name)`],
    ['Disk health', 'storage.html', 'viewDiskDetails(storageDisksCache[0].name)', ['all values', click('.smart-all')], ['back', click('.smart-back')]],
    ['Add share', 'storage.html', 'showCreateShareDialog()', ['more options', openAll], ['error', errorLine('[data-form-error]')]],
    ['Who can open a share', 'storage.html', 'loadShares().then(() => showShareAccessDialog(sharesCache[0].id))'],
    ['Pool details', 'storage.html', `showPoolDetails(${pool}.id)`],
    ['Automatic checks', 'storage.html', 'showHealthScheduleDialog()'],
    ['Replace a disk', 'storage.html', `showReplaceDiskDialog(${pool}.id)`],
    ['Remove pool', 'storage.html', "askHowToRemovePool('data')", ['erase', click('input[value=erase]')]],
    ['Add person', 'users.html', 'showCreateUserModal()', ['errors', click('#confirm-create-btn')], ['folder settings', openAll],
        ['last step', "showHubStep({ dialog: document.querySelector('.modal-overlay .modal-content'), body: document.querySelector('.modal-overlay .modal-body'), $: (s) => document.querySelector('.modal-overlay ' + s) }, 'maria')"]],
    ['What they can open', 'users.html', "showAccessDialog('anna')"],
    ['Personal folder', 'users.html', "showPersonalFolderDialog('anna')", ['other amount', "(() => { const s = document.querySelector('#personal-limit'); if (s) { s.value = 'other'; s.dispatchEvent(new Event('change')); } })()"], ['error', errorLine('#personal-error')]],
    ['New password', 'users.html', "showPasswordResetModal('anna')", ['error', errorLine('#reset-pass-error')]],
    ['Connect their phone', 'users.html', "showPhoneDialog('anna')"],
    ['App details', 'apps.html', 'selectInstalledApp(installedAppsCache[0].app_id)', ['details', openAll]],
    ['Custom app', 'apps.html', 'openComposeDialog()'],
    ['Install app', 'apps.html', 'loadAvailableApps().then(() => showInstallWizard(availableAppsCache[0].id || availableAppsCache[0].app_id))', ['advanced', openAll],
        ['progress', "setInstallView('progress')"], ['done', "setInstallView('done')"]],
    ['App folders and ports', 'apps.html', 'showAppSettingsDialog(installedAppsCache[0].app_id)'],
    ['Uninstall app', 'apps.html', 'showUninstallDialog(installedAppsCache[0].app_id)'],
    ['Tailscale sign-in', 'apps.html', 'openTailscaleSignIn()'],
    ['Backup settings', 'backup.html', 'openPoolSettings()', ['only newest', "(() => { const s = document.querySelector('#ps-retention'); s.value = 'count'; s.dispatchEvent(new Event('change')); })()"]],
    ['System backup settings', 'backup.html', 'openSystemSettings()'],
    ['Restore points', 'backup.html', "openPointsManager('pool')", ['next folder', "(() => { const s = document.querySelector('#pm-source'); if (s) { s.selectedIndex = 1; s.dispatchEvent(new Event('change')); } })()"]],
    ['Restart to finish', 'backup.html', 'showRebootRequiredDialog()'],
    ['Restore files', 'backup.html', 'openPoolRestore()', ['pick folder', click('[data-source]')], ['back', click('[data-back]')]],
    ['Put folder back', 'backup.html', 'confirmPutBack(poolPoints[0])'],
    ['Go back (system)', 'backup.html', 'openSystemRestore()', ['confirm', click('.when-time')]],
    ['USB backup disk', 'backup.html', 'window.backupDisk.open()'],
    ['Buddy settings', 'backup.html', 'openBuddySettings()', ['details', openAll]],
    ['One buddy', 'backup.html', 'openBuddyPeerSettings(buddyPeers()[0].node_id)', ['details', openAll]],
    ["Copies at a buddy's", 'backup.html', 'openBuddyCopiesManager(buddyPeers()[0].node_id)'],
    ['Pair a buddy', 'backup.html', 'openBuddyPairing()', ['make', click('[data-go=make]')], ['code', click('#flow-make')], ['back', click('[data-back]')],
        ['back again', click('[data-back]')], ['paste', click('[data-go=paste]')]],
    ['Set up a buddy', 'backup.html', 'openBuddySetup(buddyPeers()[0])', ['when', click('#flow-next')], ['space', click('#flow-next')], ['password', click('#flow-next')], ['back', click('[data-back]')]],
    ['Restore from a buddy', 'backup.html', 'openBuddyRestore()', ['buddy', click('[data-node]')], ['settings', click('[data-config]')], ['restore these settings', click('.when-time')], ['back', click('[data-back]')]],
    ['Recovery kit export', 'backup.html', 'exportRecoveryKit()'],
    ['Use a recovery kit', 'backup.html', 'importRecoveryKit()', ['file', click('[data-go=file]')], ['back', click('[data-back]')], ['text', click('[data-go=text]')]],
    ['NAS name', 'system.html', "document.getElementById('change-hostname-btn').click()"],
    ['Time zone', 'system.html', "document.getElementById('change-time-btn').click()"],
    ['Change password', 'system.html', "document.getElementById('change-password-btn').click()", ['error', errorLine('#pw-error')]],
    ['Passkeys', 'system.html', "document.getElementById('passkey-manage-btn').click()", ['add', click('[data-add]')]],
    ['Certificate', 'system.html', "document.getElementById('tls-setup-btn').click()", ['mac', "(() => { const s = document.querySelector('#tls-device'); s.value = 'mac'; s.dispatchEvent(new Event('change')); })()"], ['details', openAll]],
    ['Telegram', 'system.html', "document.getElementById('configure-telegram-btn').click()"],
    ['Email', 'system.html', "document.getElementById('configure-email-btn').click()", ['other provider', "(() => { const s = document.querySelector('#mail-provider'); s.value = 'other'; s.dispatchEvent(new Event('change')); })()"], ['error', errorLine('#mail-error')]],
    ['Laptop battery', 'system.html', "document.getElementById('configure-ups-btn').click()"],
    ['UPS', 'system.html', "(document.getElementById('nut-change') || document.getElementById('nut-setup'))?.click()"],
    ['Terminal as administrator', 'system.html', "document.getElementById('term-open-root')?.click()", ['code', "document.querySelector('#term-root-code-field').hidden = false"]],
    ['AI service', 'system.html', "(document.getElementById('ai-connect')?.offsetParent ? document.getElementById('ai-connect') : document.getElementById('ai-add')).click()",
        ['other service', "(() => { const s = document.querySelector('#svc-provider'); s.selectedIndex = s.options.length - 1; s.dispatchEvent(new Event('change')); })()"]],
    ['Assistant', 'system.html', "document.getElementById('ai-edit').click()", ['commands', click('input[value=command]')]],
    ['Graphics card', 'apps.html', 'window.alvaosGpu.open()'],
    ['Feedback', 'system.html', "document.getElementById('feedback-menu-item').click()"],
    ['Update from USB', 'updates.html', 'PANELS.usb()', ['look', click('#upd-offline-scan')]],
    ['Update history', 'updates.html', 'PANELS.history()'],
    ['Earlier version', 'updates.html', 'PANELS.rollback()'],
    ['Update settings', 'updates.html', 'PANELS.settings()'],
    ['Choose packages', 'updates.html', 'PANELS.packages()'],
    ['New virtual machine', 'vms.html', "document.querySelector('#vm-new, [data-act=new]')?.click()", ['other system', click('.vm-os label:last-child input')], ['more', openAll]],
    ['VM settings', 'vms.html', "document.querySelector('[data-act=settings]')?.click()", ['more', openAll]],
    ['VM restore points', 'vms.html', "document.querySelector('[data-act=snapshots]')?.click()"],
    ['Hub settings', 'files.html', "document.getElementById('hub-settings').click()"],
    ['Hub app', 'files.html', "document.querySelector('#hub-app-list [data-open]')?.click()"],
    ['Import photos', 'storage.html', "document.querySelector('#usb-banner [data-usb=import], #usb-banner [data-usb=open]')?.click()"],
];

// What the preview server has none of: buddies and their copies, a UPS, a card to import.
const PEER = { node_id: 'maria-77aa10', name: 'Maria', status: 'active', policy: { enabled: true, interval_minutes: 1440, send_time: '02:00', max_storage_gb: 200, outgoing_sources: [] }, runtime: { online: true } };
const COPIES = [1, 2, 3, 4].map((n) => ({ id: `s${n}`, source_path: '/mnt/tank/Photos', created_at: new Date(Date.now() - n * 86400000).toISOString(), kind: 'vault' }));
const MOCKS = [
    ['**/backup/pairing/status', (json) => ({ ...json, peers: [PEER, { ...PEER, node_id: 'tom-1', name: 'Tom' }] })],
    ['**/backup/buddy/remote/snapshots*', () => ({ success: true, streams: COPIES, vault: {} })],
    ['**/backup/buddy/config/list', () => ({ success: true, copies: COPIES })],
    ['**/backup/buddy/config/preview', () => ({ success: true, hostname: 'alvanas', created_at: new Date().toISOString(), accounts: ['anna', 'tim'], shares: ['Photos', 'Documents'], apps: ['jellyfin'], waiting: ['Documents'], devices: ["Anna's phone", 'Tim Laptop'], needs_replace: true })],
    ['**/system/ups', () => ({ success: true, settings: { enabled: true, name: 'Eaton 3S', shutdown_after_minutes: 5 }, detected: [], shutdown_choices: [0, 2, 5, 15], live: {}, job: {} })],
    ['**/usb-import', () => ({ success: true, volumes: [{ id: 'sd1', kind: 'SD card', size: 64e9 }], run: { phase: 'idle' }, destination: null, destinations: [{ id: 'photos', name: 'Photos' }] })],
    ['**/api/v1/vms', (json) => ({ ...json, vms: (json.vms || []).map((vm) => ({ ...vm, state: 'stopped' })) })],
    ['**/tailscale/sign-in', () => ({ state: 'login', url: 'https://login.tailscale.com/a/1234' })],
];

async function measure(page) {
    return page.evaluate(() => {
        const overlays = document.querySelectorAll('.modal-overlay');
        if (!overlays.length) return null;
        const dialog = overlays[overlays.length - 1].firstElementChild;
        const body = dialog.querySelector('.modal-body');
        return {
            w: dialog.offsetWidth,
            h: dialog.offsetHeight,
            scrolls: body ? Math.max(0, body.scrollHeight - body.clientHeight) : 0,
            spare: body ? Math.max(0, body.clientHeight - [...body.children].reduce((sum, el) => sum + el.offsetHeight, 0)) : 0,
            primary: body ? [...body.querySelectorAll('.btn-primary')].filter((el) => el.offsetParent).map((el) => el.textContent.trim()) : [],
        };
    });
}

(async () => {
    const browser = await chromium.launch();
    let failures = 0;
    for (const [width, height] of SIZES) {
        const context = await browser.newContext({ viewport: { width, height } });
        const page = await context.newPage();
        // Nothing outside the preview server is asked for.
        await page.route((url) => url.hostname !== '127.0.0.1', (route) => route.abort());
        for (const [pattern, change] of MOCKS) {
            await page.route(pattern, async (route) => {
                const json = await route.fetch().then((r) => r.json()).catch(() => ({}));
                await route.fulfill({ json: change(json) });
            });
        }
        page.on('pageerror', (error) => console.log('  page error:', error.stack.split('\n').slice(0, 3).join(' ')));
        console.log(`\n== ${width}x${height}`);
        for (const [name, url, open, ...steps] of DIALOGS) {
            if (ONLY && !name.toLowerCase().includes(ONLY.toLowerCase())) continue;
            await page.goto(`http://127.0.0.1:${PORT}/${url}`, { waitUntil: 'networkidle' });
            // Not awaited: a dialog that asks for an answer resolves only when closed.
            await page.evaluate((code) => { setTimeout(() => { (0, eval)(code); }, 0); }, open);
            await page.waitForTimeout(500);
            const first = await measure(page);
            if (!first) { console.log(`  ${name}: DID NOT OPEN`); failures += 1; continue; }
            const notes = [];
            let worst = 0;
            const look = (step, now) => {
                if (now.scrolls > 1) notes.push(`${step} scrolls ${now.scrolls}`);
                if (now.primary.length) notes.push(`${step} has "${now.primary.join('", "')}" in the body`);
            };
            look('open', first);
            for (const [step, code] of steps) {
                await page.evaluate((source) => { (0, eval)(source); }, code);
                await page.waitForTimeout(350);
                const now = await measure(page);
                if (!now) { notes.push(`${step}: closed`); break; }
                const moved = Math.max(Math.abs(now.w - first.w), Math.abs(now.h - first.h));
                worst = Math.max(worst, moved);
                if (moved > 1) notes.push(`${step}: ${first.w}x${first.h} -> ${now.w}x${now.h}`);
                look(step, now);
            }
            if (worst > 1) failures += 1;
            console.log(`  ${worst > 1 ? 'MOVES ' : 'ok    '}${name}: ${first.w}x${first.h}, spare ${first.spare}${notes.length ? ` | ${notes.join('; ')}` : ''}`);
        }
        await context.close();
    }
    await browser.close();
    console.log(failures ? `\n${failures} dialog(s) failed` : '\nAll dialogs keep their size.');
    process.exit(failures ? 1 : 0);
})();
