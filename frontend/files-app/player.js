// Media in the AlvaOS Hub: one's own music, audiobooks and family videos. The player bar lives
// outside the views, so it keeps playing while one moves through the Hub. The data comes from
// backend/hub_media_library.py: only what the person may open as a file.
(function () {
    'use strict';
    const H = window.Hub;
    if (!H) return;
    const { esc, icon, api, toast } = H;
    H.addIcons({
        music: '<path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/>',
        book: '<path d="M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H19a1 1 0 0 1 1 1v18a1 1 0 0 1-1 1H6.5a1 1 0 0 1 0-5H20"/>',
        film: '<rect width="18" height="18" x="3" y="3" rx="2"/><path d="M7 3v18M17 3v18M3 7.5h4M3 12h18M3 16.5h4M17 7.5h4M17 16.5h4"/>',
        play: '<polygon points="6 3 20 12 6 21 6 3"/>',
        pause: '<rect x="14" y="4" width="4" height="16" rx="1"/><rect x="6" y="4" width="4" height="16" rx="1"/>',
        'skip-back': '<polygon points="19 20 9 12 19 4 19 20"/><path d="M5 19V5"/>',
        'skip-next': '<polygon points="5 4 15 12 5 20 5 4"/><path d="M19 5v14"/>',
        rewind: '<path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/>',
        forward: '<path d="M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/>',
        queue: '<path d="M21 15V6M18.5 18a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5ZM12 12H3M16 6H3M12 18H3"/>',
        shuffle: '<path d="m18 14 4 4-4 4M18 2l4 4-4 4"/><path d="M2 18h1.4c1.3 0 2.5-.6 3.3-1.7l6.1-8.6c.7-1.1 2-1.7 3.3-1.7H22"/><path d="M2 6h1.9c1.5 0 2.9.9 3.6 2.2M22 18h-5.9c-1.3 0-2.6-.7-3.3-1.8l-.5-.8"/>',
        repeat: '<path d="m17 2 4 4-4 4"/><path d="M3 11v-1a4 4 0 0 1 4-4h14"/><path d="m7 22-4-4 4-4"/><path d="M21 13v1a4 4 0 0 1-4 4H3"/>',
        dots: '<circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/><circle cx="5" cy="12" r="1"/>',
    });

    const KINDS = {
        music: { name: 'Music', icon: 'music', ask: 'Where is your music?', empty: 'Put music in a folder called "Music", or choose where yours is.' },
        audiobooks: { name: 'Audiobooks', icon: 'book', ask: 'Where are your audiobooks?', empty: 'Put audiobooks in a folder called "Audiobooks" (one folder per book), or choose where yours are.' },
        videos: { name: 'Videos', icon: 'film', ask: 'Where are your videos?', empty: 'Put films and family videos in a folder called "Videos", or choose where yours are.' },
    };
    const NATIVE_VIDEO = /\.(mp4|m4v|mov|webm|mkv|ogv)$/i;
    const q = (o) => new URLSearchParams(o).toString();
    const base = (p) => p.slice(p.lastIndexOf('/') + 1);
    const parent = (p) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '');
    const stem = (n) => n.replace(/\.[^.]+$/, '');
    const natural = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' }).compare;
    const keyOf = (t) => `${t.share}/${t.path}`;
    const coverUrl = (t) => `/api/media-library/cover?${q({ share: t.share, path: t.path, v: t.mtime })}`;
    const streamUrl = (t) => `/api/media-library/stream?${q({ share: t.share, path: t.path })}`;
    const clock = (s) => {
        if (!Number.isFinite(s) || s < 0) return '0:00';
        const t = Math.floor(s), h = Math.floor(t / 3600), m = Math.floor(t / 60) % 60;
        return `${h ? `${h}:${String(m).padStart(2, '0')}` : m}:${String(t % 60).padStart(2, '0')}`;
    };

    // What the files do not say is taken from their names and folders.
    function describe(item) {
        const name = base(item.path);
        const number = /^\s*(\d{1,3})\s*[-._ ]\s*(?=\D)/.exec(stem(name));
        const folder = parent(item.path);
        return {
            ...item,
            title: item.title || stem(name).slice(number ? number[0].length : 0) || name,
            track: item.track || (number ? Number(number[1]) : 0),
            artist: item.artist || item.album_artist || '',
            album: item.album || (folder !== item.root ? base(folder) : ''),
            folder,
        };
    }
    const byTrack = (a, b) => (a.disc || 0) - (b.disc || 0) || (a.track || 0) - (b.track || 0) || natural(a.path, b.path);

    // ── State ──────────────────────────────────────────────────────────────
    let root = null;
    let kind = 'music';
    let tab = 'albums';          // music: albums, artists, songs, folders
    let open = null;             // the album, artist, folder or book that is open
    let search = '';
    let limit = 300;
    const libs = {};             // kind -> {items, folders, pending, complete, chosen}
    let positions = {};
    let poll = 0;
    let problem = '';

    const visible = () => root && !root.hidden && root.isConnected;
    // The "Continue" button of an open book follows what was just played.
    const bookMoved = () => { if (visible() && kind === 'audiobooks' && open) render(); };

    async function load(k, fresh) {
        problem = '';
        render();
        try {
            const [lib, pos] = await Promise.all([
                api(`media-library?${q(fresh ? { kind: k, fresh: 1 } : { kind: k })}`),
                k === 'music' ? Promise.resolve(null) : api('media-library/positions')]);
            lib.items = lib.items.map(describe);
            libs[k] = lib;
            if (pos) positions = pos.positions || {};
        } catch (err) {
            problem = err.message;
        }
        render();
        watchPending();
    }
    // Titles are read in the background: look again until all are there.
    function watchPending() {
        clearTimeout(poll);
        const lib = libs[kind];
        if (!lib || !lib.pending) return;
        const k = kind;
        poll = setTimeout(async () => {
            if (!visible() || kind !== k) return;
            try {
                const next = await api(`media-library?${q({ kind: k })}`);
                next.items = next.items.map(describe);
                libs[k] = next;
                const typing = document.activeElement?.id === 'md-q';
                render(typing);
            } catch (_e) { /* the list stays as it is */ }
            watchPending();
        }, 3000);
    }

    // ── Groups ─────────────────────────────────────────────────────────────
    function group(items, keyFn, make) {
        const map = new Map();
        items.forEach((t) => {
            const key = keyFn(t);
            if (!map.has(key)) map.set(key, { key, tracks: [], ...make(t) });
            map.get(key).tracks.push(t);
        });
        return [...map.values()];
    }
    const albums = (items) => group(items, (t) => `${t.share}\n${t.album ? t.album.toLowerCase() : t.folder}\n${t.album_artist ? t.album_artist.toLowerCase() : t.folder}`,
        (t) => ({ name: t.album || 'Other songs' })).map((g) => {
        g.tracks.sort(byTrack);
        const artists = [...new Set(g.tracks.map((t) => t.album_artist || t.artist).filter(Boolean))];
        g.sub = artists.length > 1 ? 'Various artists' : artists[0] || '';
        return g;
    }).sort((a, b) => natural(a.name, b.name));
    const artists = (items) => group(items, (t) => (t.artist || '').toLowerCase(), (t) => ({ name: t.artist || 'Unknown artist' }))
        .map((g) => { g.tracks.sort((a, b) => natural(a.album, b.album) || byTrack(a, b)); g.sub = `${g.tracks.length} ${g.tracks.length === 1 ? 'song' : 'songs'}`; return g; })
        .sort((a, b) => natural(a.name, b.name));
    const folderGroups = (items) => group(items, (t) => `${t.share}/${t.folder}`, (t) => ({ name: t.folder ? base(t.folder) : t.share, sub: t.folder ? `${t.share}/${parent(t.folder)}`.replace(/\/$/, '') : 'Shared folder' }))
        .map((g) => { g.tracks.sort((a, b) => natural(a.path, b.path)); return g; })
        .sort((a, b) => natural(a.name, b.name));
    // A book: a folder of files (CD1, CD2 … belong together); a single file at the top is one too.
    function books(items) {
        const where = (t) => {
            if (t.folder === t.root) return t.path;
            return /^(cd|dis[ck]|teil|part)[ ._-]*\d+$/i.test(base(t.folder)) && parent(t.folder) !== t.root ? parent(t.folder) : t.folder;
        };
        return group(items, (t) => `${t.share}/${where(t)}`, (t) => ({ share: t.share, book: where(t) })).map((g) => {
            g.tracks.sort((a, b) => natural(a.folder, b.folder) || byTrack(a, b));
            const names = new Set(g.tracks.map((t) => t.album));
            g.name = (names.size === 1 && g.tracks[0].album) || (g.book === g.tracks[0].path ? g.tracks[0].title : base(g.book));
            g.sub = g.tracks[0].album_artist || g.tracks[0].artist;
            const saved = positions[`audiobooks:${g.key}`];
            const at = saved ? g.tracks.findIndex((t) => t.path === saved.path) : -1;
            g.resume = at >= 0 ? { index: at, time: saved.time, duration: saved.duration, updated: saved.updated } : null;
            return g;
        }).sort((a, b) => (b.resume?.updated || 0) - (a.resume?.updated || 0) || natural(a.name, b.name));
    }
    const matches = (t) => !search || `${t.title || ''} ${t.artist || ''} ${t.album || ''} ${t.path}`.toLowerCase().includes(search);

    // ── Views ──────────────────────────────────────────────────────────────
    function art(t, ic) {
        return `<span class="md-art">${icon(ic)}${t && t.cover ? `<img src="${esc(coverUrl(t))}" alt="" loading="lazy">` : ''}</span>`;
    }
    const card = (g, ic, extra = '') => `<button type="button" class="md-card" data-open="${esc(g.key)}">${art(g.tracks.find((t) => t.cover), ic)}<strong>${esc(g.name)}</strong><small>${esc(g.sub || '')}</small>${extra}</button>`;
    const row = (t, i, showArtist) => `<li><button type="button" class="md-row${player.current() && keyOf(player.current()) === keyOf(t) ? ' playing' : ''}" data-play="${i}"><span class="md-no">${esc(String(t.track || i + 1))}</span><span class="md-row-text"><strong>${esc(t.title)}</strong>${showArtist && (t.artist || t.album) ? `<small>${esc([t.artist, t.album].filter(Boolean).join(' · '))}</small>` : ''}</span></button></li>`;
    let listed = [];             // what data-play refers to

    function currentGroups() {
        const items = (libs[kind]?.items || []).filter(matches);
        if (kind === 'audiobooks') return books(items);
        if (tab === 'artists') return artists(items);
        if (tab === 'folders') return folderGroups(items);
        return albums(items);
    }

    function body() {
        const lib = libs[kind];
        if (problem) return `<div class="md-empty">${icon(KINDS[kind].icon)}<p>${esc(problem)}</p><button type="button" class="btn" data-do="reload">Try again</button></div>`;
        if (!lib) return '<div class="md-empty"><p>Looking…</p></div>';
        if (!lib.items.length) return `<div class="md-empty">${icon(KINDS[kind].icon)}<p>${esc(KINDS[kind].empty)}</p><button type="button" class="btn primary" data-do="folders">Choose folders</button></div>`;
        if (kind === 'videos') return videoGrid();
        if (open) {
            const g = currentGroups().find((x) => x.key === open);
            if (g) {
                listed = g.tracks;
                const main = kind !== 'audiobooks' ? 'Play' : g.resume ? `Continue: part ${g.resume.index + 1} at ${clock(g.resume.time)}` : 'Start';
                return `<div class="md-detail">${art(g.tracks.find((t) => t.cover), KINDS[kind].icon)}<div><h3>${esc(g.name)}</h3><p>${esc(g.sub || '')}</p>
                    <div class="md-actions"><button type="button" class="btn primary" data-do="play-all">${icon('play')}${esc(main)}</button>
                    ${kind === 'music' ? `<button type="button" class="btn" data-do="shuffle">${icon('shuffle')}Shuffle</button>` : ''}
                    ${kind === 'audiobooks' && g.resume ? '<button type="button" class="btn" data-do="restart">From the beginning</button>' : ''}
                    ${kind === 'music' ? '<button type="button" class="btn" data-do="enqueue">Add to queue</button>' : ''}</div></div></div>
                    <ol class="md-list">${g.tracks.map((t, i) => row(t, i, kind === 'music' && tab !== 'albums')).join('')}</ol>`;
            }
            open = null;
        }
        if (kind === 'music' && tab === 'songs') {
            listed = lib.items.filter(matches).sort((a, b) => natural(a.title, b.title));
            return `${listed.length ? shuffleAll : '<p class="md-none">Nothing found.</p>'}<ol class="md-list">${listed.slice(0, limit).map((t, i) => row(t, i, true)).join('')}</ol>${more(listed.length)}`;
        }
        const groups = currentGroups();
        if (!groups.length) return '<p class="md-none">Nothing found.</p>';
        const progress = (g) => (g.resume ? `<span class="md-progress"><span style="width:${Math.round(100 * (g.resume.index + (g.resume.duration ? g.resume.time / g.resume.duration : 0)) / g.tracks.length)}%"></span></span>` : '');
        return `${kind === 'music' ? shuffleAll : ''}<div class="md-grid">${groups.slice(0, limit).map((g) => card(g, KINDS[kind].icon, kind === 'audiobooks' ? progress(g) : '')).join('')}</div>${more(groups.length)}`;
    }
    const shuffleAll = `<div class="md-tools"><button type="button" class="btn" data-do="shuffle-all">${icon('shuffle')}Shuffle all</button></div>`;
    const more = (n) => (n > limit ? `<div class="md-more"><button type="button" class="btn" data-do="more">Show more (${n - limit})</button></div>` : '');

    function videoGrid() {
        const items = libs.videos.items.filter(matches).sort((a, b) => natural(a.path, b.path));
        const saved = (t) => positions[`videos:${keyOf(t)}`];
        const going = items.filter(saved).sort((a, b) => saved(b).updated - saved(a).updated).slice(0, 8);
        listed = [];
        const tile = (t) => {
            const i = listed.push(t) - 1;
            const s = saved(t);
            const thumb = `/api/thumb?${q({ share: t.share, path: t.path, v: t.mtime })}`;
            return `<button type="button" class="md-card video" data-video="${i}"><span class="md-art wide">${icon('film')}<img src="${esc(thumb)}" alt="" loading="lazy">${s && s.duration ? `<span class="md-progress"><span style="width:${Math.min(100, Math.round(100 * s.time / s.duration))}%"></span></span>` : ''}</span><strong>${esc(stem(base(t.path)))}</strong><small>${esc(t.folder !== t.root ? base(t.folder) : t.share)}</small></button>`;
        };
        if (!items.length) return '<p class="md-none">Nothing found.</p>';
        return `${going.length && !search ? `<h3 class="md-head">Continue watching</h3><div class="md-grid videos">${going.map(tile).join('')}</div><h3 class="md-head">All videos</h3>` : ''}
            <div class="md-grid videos">${items.slice(0, limit).map(tile).join('')}</div>${more(items.length)}`;
    }

    function render(keepFocus) {
        if (!root) return;
        const lib = libs[kind];
        root.querySelectorAll('[data-kind]').forEach((b) => b.setAttribute('aria-current', b.dataset.kind === kind ? 'page' : 'false'));
        const $ = (s) => root.querySelector(s);
        $('#md-title').textContent = KINDS[kind].name;
        $('#md-back').hidden = !open;
        $('#md-tabs').hidden = kind !== 'music' || !lib?.items.length;
        $('#md-tabs').querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.tab === tab)));
        $('#md-search').hidden = !lib?.items.length;
        if (!keepFocus) $('#md-q').value = search;
        const notes = [];
        if (lib?.pending) notes.push(`Reading titles… ${lib.pending} left.`);
        if (lib && !lib.complete) notes.push('This is a very large library: not everything is shown. Choose smaller folders.');
        const gone = (lib?.folders || []).filter((f) => !f.ok);
        if (gone.length) notes.push(`Not reachable: ${gone.map((f) => [f.share, f.path].filter(Boolean).join('/')).join(', ')}.`);
        $('#md-note').textContent = notes.join(' ');
        $('#md-note').hidden = !notes.length;
        $('#md-body').innerHTML = body();
        $('#md-body').querySelectorAll('img').forEach((img) => img.addEventListener('error', () => img.remove(), { once: true }));
    }

    function build() {
        root.classList.add('media');
        root.innerHTML = `
            <aside class="md-side">
                <div class="side-head"><div><h1 class="side-title">Media</h1></div></div>
                <nav class="md-kinds" aria-label="Media">${Object.entries(KINDS).map(([k, v]) => `<button type="button" class="side-item" data-kind="${k}">${icon(v.icon)}<span>${v.name}</span></button>`).join('')}</nav>
                <div class="md-foot">${H.foot()}</div>
            </aside>
            <section class="md-main">
                <header class="md-bar">
                    <button type="button" class="icon-btn" id="md-back" aria-label="Back" hidden>${icon('left')}</button>
                    <h2 id="md-title"></h2>
                    <div class="md-tabs" id="md-tabs" role="group" aria-label="Show">${['albums', 'artists', 'songs', 'folders'].map((t) => `<button type="button" data-tab="${t}">${t[0].toUpperCase()}${t.slice(1)}</button>`).join('')}</div>
                    <span class="md-grow"></span>
                    <label class="md-search" id="md-search">${icon('search')}<input type="search" id="md-q" placeholder="Search" aria-label="Search"></label>
                    <button type="button" class="icon-btn" data-do="folders" aria-label="Folders" title="Choose folders">${icon('folder')}</button>
                    <button type="button" class="icon-btn" data-do="reload" aria-label="Refresh" title="Look for new files">${icon('refresh')}</button>
                </header>
                <p class="md-note" id="md-note" role="status" hidden></p>
                <div class="md-body" id="md-body"></div>
            </section>`;
        root.onclick = onClick;
        root.querySelector('#md-q').addEventListener('input', (e) => {
            search = e.target.value.trim().toLowerCase();
            limit = 300;
            open = null;
            render(true);
        });
    }

    function onClick(e) {
        const t = e.target.closest('button');
        if (!t) return;
        const d = t.dataset;
        if (d.kind) { kind = d.kind; open = null; search = ''; limit = 300; if (libs[kind]) { render(); watchPending(); } else load(kind); return; }
        if (d.tab) { tab = d.tab; open = null; limit = 300; render(); return; }
        if (t.id === 'md-back') { open = null; render(); return; }
        if (d.open) { open = d.open; render(); root.querySelector('.md-body').scrollTop = 0; return; }
        if (d.play !== undefined) {
            const g = open ? currentGroups().find((x) => x.key === open) : null;
            player.play(listed, Number(d.play), kind, g);
            return;
        }
        if (d.video !== undefined) { showVideo(listed[Number(d.video)]); return; }
        if (d.do === 'reload') load(kind, true);
        else if (d.do === 'folders') chooseFolders(kind);
        else if (d.do === 'more') { limit += 600; render(); }
        else if (d.do === 'shuffle') player.shuffled(listed);
        else if (d.do === 'shuffle-all') player.shuffled(libs.music.items.filter(matches));
        else if (d.do === 'enqueue') { player.add(listed); toast('Added to the queue.'); }
        else if (d.do === 'play-all' || d.do === 'restart') {
            const g = currentGroups().find((x) => x.key === open);
            if (!g) return;
            const resume = d.do === 'play-all' && g.resume;
            player.play(g.tracks, resume ? g.resume.index : 0, kind, g, resume ? g.resume.time : 0);
        }
    }

    // ── "Where is your music?" ─────────────────────────────────────────────
    function chooseFolders(k) {
        const wrap = document.getElementById('dialog');
        let folders = (libs[k]?.folders || []).map((f) => ({ share: f.share, path: f.path }));
        let at = null;           // {share, path} while looking for one more
        const label = (f) => [f.share, f.path].filter(Boolean).join(' / ');
        const close = () => { wrap.hidden = true; wrap.innerHTML = ''; document.removeEventListener('keydown', escape, true); };
        const escape = (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };
        const save = async (value) => {
            try { await api('media-library/folders', { method: 'POST', json: { kind: k, folders: value } }); } catch (err) { toast(err.message, 'error'); return; }
            close();
            delete libs[k];
            open = null;
            load(k, true);
        };
        const draw = async () => {
            let inner;
            if (!at) {
                inner = `<ul class="md-folders">${folders.map((f, i) => `<li><span>${esc(label(f))}</span><button type="button" class="icon-btn" data-remove="${i}" aria-label="Remove ${esc(label(f))}">${icon('x')}</button></li>`).join('') || '<li><span class="muted">No folder yet.</span></li>'}</ul>
                    <button type="button" class="btn" data-add>${icon('folder-plus')}Add a folder</button>
                    <div class="actions">${libs[k]?.chosen ? '<button type="button" class="btn ghost" data-usual>Use the usual ones</button><span class="grow"></span>' : ''}<button type="button" class="btn" data-cancel>Cancel</button><button type="button" class="btn primary" data-save>Save folders</button></div>`;
            } else {
                let dirs;
                if (!at.share) dirs = (H.me()?.shares || []).map((s) => ({ name: s.name, share: s.name, path: '' }));
                else {
                    try {
                        const list = await api(`list?${q({ share: at.share, path: at.path })}`);
                        dirs = list.entries.filter((x) => x.type === 'folder' && !x.name.startsWith('.')).map((x) => ({ name: x.name, share: at.share, path: [at.path, x.name].filter(Boolean).join('/') }));
                    } catch (err) { toast(err.message, 'error'); at = null; draw(); return; }
                }
                inner = `<p class="muted">${esc(at.share ? label(at) : 'Your shared folders')}</p><ul class="md-folders browse">${dirs.map((x, i) => `<li><button type="button" data-into="${i}">${icon('folder')}${esc(x.name)}</button></li>`).join('') || '<li><span class="muted">No folders in here.</span></li>'}</ul>
                    <div class="actions"><button type="button" class="btn" data-up>Back</button><button type="button" class="btn primary" data-use${at.share ? '' : ' disabled'}>Use this folder</button></div>`;
                wrap.dirs = dirs;
            }
            wrap.innerHTML = `<div class="dialog tall md-pick" role="dialog" aria-modal="true" aria-label="${esc(KINDS[k].ask)}"><h2>${esc(KINDS[k].ask)}</h2>${inner}</div>`;
            wrap.hidden = false;
            wrap.querySelector('[data-save], [data-use]:not([disabled]), [data-up]')?.focus();
        };
        wrap.onclick = (e) => {
            if (e.target === wrap) { close(); return; }
            const b = e.target.closest('button');
            if (!b) return;
            const d = b.dataset;
            if (d.remove !== undefined) folders.splice(Number(d.remove), 1);
            else if (d.add !== undefined) at = { share: '', path: '' };
            else if (d.into !== undefined) { const x = wrap.dirs[Number(d.into)]; at = { share: x.share, path: x.path }; }
            else if (d.up !== undefined) {
                if (!at.share) at = null;
                else if (!at.path) at = { share: '', path: '' };
                else at = { share: at.share, path: parent(at.path) };
            } else if (d.use !== undefined) {
                if (!folders.some((f) => f.share === at.share && f.path === at.path)) folders.push(at);
                at = null;
            } else if (d.cancel !== undefined) { close(); return; }
            else if (d.usual !== undefined) { save(null); return; }
            else if (d.save !== undefined) { save(folders); return; }
            draw();
        };
        document.addEventListener('keydown', escape, true);
        draw();
    }

    // ── Positions ──────────────────────────────────────────────────────────
    function savePosition(data) {
        const key = `${data.kind}:${data.share}/${data.book}`;
        if (data.forget) delete positions[key];
        else positions[key] = { ...data, updated: Date.now() / 1000 };
        // keepalive: also when the page is being closed.
        fetch('/api/media-library/positions', { method: 'POST', keepalive: true, headers: { 'Content-Type': 'application/json', 'X-AlvaOS-Files': '1' }, body: JSON.stringify(data) }).catch(() => {});
    }

    // ── The player ─────────────────────────────────────────────────────────
    const player = (() => {
        const audio = new Audio();
        audio.preload = 'metadata';
        let queue = [], index = -1, type = 'music', book = null, bar = null;
        let rate = 1, sleepAt = 0, sleepEnd = false, sleepTimer = 0, savedAt = 0, startAt = 0, failed = 0;
        let shuffle = false, repeat = 'off', order = [];     // order: the queue as it was before shuffling
        let want = false, lastTime = 0, retry = 0;          // to go on where it was after the network changed
        const current = () => queue[index] || null;
        const $ = (s) => bar.querySelector(s);

        function make() {
            if (bar) return;
            bar = document.createElement('section');
            bar.className = 'mp-bar';
            bar.setAttribute('aria-label', 'Player');
            bar.innerHTML = `
                <div class="mp-queue" id="mp-queue" hidden></div>
                <input type="range" class="mp-seek" id="mp-seek" min="0" max="1000" value="0" aria-label="Position">
                <div class="mp-row">
                    <span class="md-art mp-art" id="mp-art"></span>
                    <div class="mp-text"><strong id="mp-title"></strong><small id="mp-sub"></small></div>
                    <div class="mp-buttons">
                        <button type="button" class="icon-btn mp-wide" data-mp="prev" aria-label="Previous">${icon('skip-back')}</button>
                        <button type="button" class="icon-btn mp-book" data-mp="back" aria-label="15 seconds back" title="15 seconds back">${icon('rewind')}<small>15</small></button>
                        <button type="button" class="icon-btn mp-play" data-mp="toggle" aria-label="Play">${icon('play')}</button>
                        <button type="button" class="icon-btn mp-book" data-mp="ahead" aria-label="30 seconds forward" title="30 seconds forward">${icon('forward')}<small>30</small></button>
                        <button type="button" class="icon-btn" data-mp="next" aria-label="Next">${icon('skip-next')}</button>
                    </div>
                    <span class="mp-time" id="mp-time"></span>
                    <div class="mp-extra" id="mp-extra">
                        <button type="button" class="icon-btn mp-music" data-mp="shuffle" aria-label="Shuffle" title="Shuffle" aria-pressed="false">${icon('shuffle')}</button>
                        <button type="button" class="icon-btn mp-music" data-mp="repeat" aria-label="Repeat: off" title="Repeat: off" aria-pressed="false">${icon('repeat')}</button>
                        <select id="mp-rate" aria-label="Speed" title="Speed">${[0.75, 1, 1.25, 1.5, 1.75, 2].map((r) => `<option value="${r}"${r === 1 ? ' selected' : ''}>${r}×</option>`).join('')}</select>
                        <select id="mp-sleep" aria-label="Sleep timer" title="Sleep timer"><option value="0">Sleep: off</option>${[15, 30, 45, 60].map((m) => `<option value="${m}">${m} min</option>`).join('')}<option value="end">End of this part</option></select>
                        <button type="button" class="icon-btn" data-mp="queue" aria-label="Queue" aria-expanded="false">${icon('queue')}</button>
                        <button type="button" class="icon-btn" data-mp="stop" aria-label="Close player">${icon('x')}</button>
                    </div>
                    <button type="button" class="icon-btn mp-more" data-mp="more" aria-label="More" aria-expanded="false">${icon('dots')}</button>
                </div>`;
            document.body.appendChild(bar);
            bar.addEventListener('click', (e) => {
                const b = e.target.closest('button');
                if (!b) return;
                if (b.dataset.jump !== undefined) { go(Number(b.dataset.jump)); return; }
                if (b.dataset.drop !== undefined) { drop(Number(b.dataset.drop)); return; }
                const what = b.dataset.mp;
                if (what === 'toggle') toggle();
                else if (what === 'prev') previous();
                else if (what === 'next') next();
                else if (what === 'back') seekBy(-15);
                else if (what === 'ahead') seekBy(30);
                else if (what === 'stop') stop();
                else if (what === 'shuffle') setShuffle(!shuffle);
                else if (what === 'repeat') { repeat = { off: 'all', all: 'one', one: 'off' }[repeat]; paintModes(); }
                else if (what === 'queue') { $('#mp-queue').hidden = !$('#mp-queue').hidden; b.setAttribute('aria-expanded', String(!$('#mp-queue').hidden)); paintQueue(); }
                else if (what === 'more') b.setAttribute('aria-expanded', String(bar.classList.toggle('open')));
            });
            $('#mp-seek').addEventListener('input', (e) => { if (audio.duration) audio.currentTime = audio.duration * e.target.value / 1000; });
            $('#mp-rate').addEventListener('change', (e) => { rate = Number(e.target.value); audio.playbackRate = rate; });
            $('#mp-sleep').addEventListener('change', (e) => sleep(e.target.value));
            new ResizeObserver(() => document.body.style.setProperty('--mp-h', `${bar.hidden ? 0 : bar.querySelector('.mp-row').offsetHeight + 8}px`)).observe(bar);
        }

        function sleep(value) {
            clearTimeout(sleepTimer);
            sleepEnd = value === 'end';
            sleepAt = 0;
            const minutes = Number(value);
            if (!minutes) return;
            sleepAt = Date.now() + minutes * 60000;
            // A timer alone can be late in a background tab: timeupdate checks too.
            sleepTimer = setTimeout(fallAsleep, minutes * 60000);
        }
        function fallAsleep() {
            clearTimeout(sleepTimer);
            sleepAt = 0;
            sleepEnd = false;
            if (bar) $('#mp-sleep').value = '0';
            audio.pause();
        }

        const mixed = (list) => {
            const out = list.slice();
            for (let i = out.length - 1; i > 0; i -= 1) { const j = Math.floor(Math.random() * (i + 1)); [out[i], out[j]] = [out[j], out[i]]; }
            return out;
        };
        // Shuffle keeps the song that plays and mixes the others; off puts them back in order.
        function setShuffle(on) {
            const now = current();
            shuffle = on;
            if (on) {
                order = queue.slice();
                queue = now ? [now, ...mixed(queue.filter((_t, i) => i !== index))] : mixed(queue);
                index = now ? 0 : -1;
            } else if (order.length) {
                queue = order;
                order = [];
                index = queue.indexOf(now);
            }
            paintModes();
            paintQueue();
        }
        function shuffled(list) {
            if (!list.length) return;
            const at = Math.floor(Math.random() * list.length);
            play(list, at, 'music');
            setShuffle(true);
            paint();
        }
        function paintModes() {
            if (!bar) return;
            $('[data-mp=shuffle]').setAttribute('aria-pressed', String(shuffle));
            const b = $('[data-mp=repeat]');
            const label = { off: 'Repeat: off', all: 'Repeat: all', one: 'Repeat: this song' }[repeat];
            b.setAttribute('aria-pressed', String(repeat !== 'off'));
            b.setAttribute('aria-label', label);
            b.title = label;
            b.innerHTML = `${icon('repeat')}${repeat === 'one' ? '<small>1</small>' : ''}`;
        }

        function play(list, at, k, g, time) {
            make();
            if (current()) remember();
            shuffle = false;
            order = [];
            if (k === 'audiobooks') repeat = 'off';
            queue = list.slice();
            type = k;
            book = k === 'audiobooks' && g ? { share: g.share, path: g.book } : null;
            if (type !== 'audiobooks' && rate !== 1 && $('#mp-rate')) { rate = 1; $('#mp-rate').value = '1'; }
            bar.hidden = false;
            document.body.classList.add('has-player');
            paintModes();
            go(at, time, true);
        }
        function go(at, time, already, paused) {
            if (at < 0 || at >= queue.length) return;
            if (!already) remember();
            index = at;
            const t = queue[index];
            startAt = time || 0;
            lastTime = startAt;
            want = !paused;
            clearTimeout(retry);
            audio.src = streamUrl(t);
            audio.playbackRate = rate;
            audio.defaultPlaybackRate = rate;
            if (!paused) audio.play().catch(() => paint());
            paint();
            session();
            if (visible()) render(document.activeElement?.id === 'md-q');
        }
        function add(list) {
            if (!current() || type !== 'music') { play(list, 0, 'music'); return; }
            queue.push(...list);
            if (shuffle) order.push(...list);
            paintQueue();
        }
        function drop(i) {
            if (i === index) return;
            const [gone] = queue.splice(i, 1);
            if (order.includes(gone)) order.splice(order.indexOf(gone), 1);
            if (i < index) index -= 1;
            paintQueue();
        }
        const toggle = () => (audio.paused ? audio.play().catch(() => {}) : audio.pause());
        function next() {
            if (index + 1 < queue.length) go(index + 1);
            else if (repeat === 'all') go(0);
        }
        function previous() {
            if (audio.currentTime > 4 || index === 0) audio.currentTime = 0;
            else go(index - 1);
        }
        function seekTo(s) { if (Number.isFinite(s)) audio.currentTime = Math.max(0, Math.min(s, audio.duration || s)); }
        const seekBy = (d) => seekTo(audio.currentTime + d);

        function remember() {
            const t = current();
            if (type !== 'audiobooks' || !book || !t || !audio.currentTime || audio.ended) return;
            savedAt = Date.now();
            savePosition({ kind: 'audiobooks', share: book.share, book: book.path, path: t.path, time: audio.currentTime, duration: Number.isFinite(audio.duration) ? audio.duration : 0 });
            bookMoved();
        }
        function stop() {
            remember();
            clearTimeout(sleepTimer);
            clearTimeout(retry);
            queue = []; index = -1; book = null; order = []; shuffle = false; repeat = 'off';
            audio.pause();
            audio.removeAttribute('src');
            audio.load();
            if (bar) { bar.hidden = true; $('#mp-queue').hidden = true; }
            document.body.classList.remove('has-player');
            if ('mediaSession' in navigator) { navigator.mediaSession.metadata = null; navigator.mediaSession.playbackState = 'none'; }
            window.AlvaApp?.mediaStop?.();
            if (visible()) render();
        }

        function paint() {
            const t = current();
            if (!t || !bar) return;
            bar.classList.toggle('book', type === 'audiobooks');
            paintModes();
            $('#mp-title').textContent = t.title;
            $('#mp-sub').textContent = type === 'audiobooks' ? [t.album, `part ${index + 1} of ${queue.length}`].filter(Boolean).join(' · ') : t.artist || t.album;
            const art = $('#mp-art');
            art.innerHTML = `${icon(type === 'audiobooks' ? 'book' : 'music')}${t.cover ? `<img src="${esc(coverUrl(t))}" alt="">` : ''}`;
            art.querySelector('img')?.addEventListener('error', (e) => e.target.remove());
            paintPlaying();
            paintTime();
            paintQueue();
        }
        function paintPlaying() {
            const b = $('[data-mp=toggle]');
            b.innerHTML = icon(audio.paused ? 'play' : 'pause');
            b.setAttribute('aria-label', audio.paused ? 'Play' : 'Pause');
            if ('mediaSession' in navigator) navigator.mediaSession.playbackState = audio.paused ? 'paused' : 'playing';
            phone();
        }
        // The Android app keeps playing with the screen off and shows its own notification with buttons.
        function phone() {
            const t = current();
            if (t && window.AlvaApp?.media) window.AlvaApp.media(JSON.stringify({ title: t.title, artist: t.artist || t.album || '', playing: !audio.paused }));
        }
        function paintTime() {
            const d = Number.isFinite(audio.duration) ? audio.duration : 0;
            $('#mp-time').textContent = d ? `${clock(audio.currentTime)} / ${clock(d)}` : clock(audio.currentTime);
            const seek = $('#mp-seek');
            seek.value = d ? String(Math.round(1000 * audio.currentTime / d)) : '0';
            seek.style.setProperty('--at', `${d ? 100 * audio.currentTime / d : 0}%`);
        }
        function paintQueue() {
            const box = bar && $('#mp-queue');
            if (!box || box.hidden) return;
            box.innerHTML = `<ol>${queue.map((t, i) => `<li class="${i === index ? 'playing' : ''}"><button type="button" data-jump="${i}"><strong>${esc(t.title)}</strong><small>${esc(t.artist || t.album)}</small></button>${i === index ? '' : `<button type="button" class="icon-btn" data-drop="${i}" aria-label="Remove ${esc(t.title)}">${icon('x')}</button>`}</li>`).join('')}</ol>`;
        }

        // Title and buttons on the lock screen and on headphones.
        function session() {
            const t = current();
            if (!t || !('mediaSession' in navigator)) return;
            navigator.mediaSession.metadata = new window.MediaMetadata({
                title: t.title, artist: t.artist || '', album: t.album || '',
                artwork: t.cover ? [{ src: new URL(coverUrl(t), location.href).href, sizes: '480x480', type: 'image/jpeg' }] : [],
            });
        }
        if ('mediaSession' in navigator) {
            const actions = {
                play: () => audio.play().catch(() => {}), pause: () => audio.pause(), stop,
                previoustrack: previous, nexttrack: next,
                seekbackward: (d) => seekBy(-(d.seekOffset || 15)), seekforward: (d) => seekBy(d.seekOffset || 30),
                seekto: (d) => seekTo(d.seekTime),
            };
            Object.entries(actions).forEach(([name, fn]) => { try { navigator.mediaSession.setActionHandler(name, fn); } catch (_e) { /* not there */ } });
        }
        const lockPosition = () => {
            if (!('mediaSession' in navigator) || !navigator.mediaSession.setPositionState || !Number.isFinite(audio.duration)) return;
            try { navigator.mediaSession.setPositionState({ duration: audio.duration, position: Math.min(audio.currentTime, audio.duration), playbackRate: audio.playbackRate }); } catch (_e) { /* fine */ }
        };

        audio.addEventListener('loadedmetadata', () => { if (startAt) audio.currentTime = Math.min(startAt, audio.duration || startAt); startAt = 0; lockPosition(); paintTime(); });
        audio.addEventListener('timeupdate', () => {
            if (!current()) return;
            if (!audio.error && audio.currentTime > 0) lastTime = audio.currentTime;
            paintTime();
            if (sleepAt && Date.now() >= sleepAt) fallAsleep();
            if (!audio.paused && Date.now() - savedAt > 10000) remember();
        });
        audio.addEventListener('play', () => { want = true; if (current()) paintPlaying(); document.querySelectorAll('video').forEach((v) => v.pause()); });
        audio.addEventListener('playing', () => { failed = 0; });
        audio.addEventListener('pause', () => {
            // A pause nobody asked for comes with an error: then playing is still wanted.
            if (!audio.error && !audio.ended) want = false;
            if (current()) { paintPlaying(); if (!audio.ended) remember(); }
        });
        audio.addEventListener('seeked', () => { if (!audio.error) lastTime = audio.currentTime; lockPosition(); if (current() && Date.now() - savedAt > 2000) remember(); });
        audio.addEventListener('ended', () => {
            if (!current()) return;
            if (repeat === 'one') { audio.currentTime = 0; audio.play().catch(() => {}); return; }
            if (index + 1 >= queue.length) {
                if (repeat === 'all') { go(0); return; }
                // The book is finished: next time it starts at the beginning.
                if (book) savePosition({ kind: 'audiobooks', share: book.share, book: book.path, path: current().path, forget: true });
                paintPlaying();
                return;
            }
            if (sleepEnd) { go(index + 1); audio.pause(); fallAsleep(); return; }
            go(index + 1);
        });
        // Either the file cannot be played, or the NAS cannot be reached just now (the phone changed
        // networks). Only the first skips on; the second waits and goes on at the same place.
        audio.addEventListener('error', async () => {
            const t = current();
            if (!t || !audio.getAttribute('src')) return;
            let status = 0;
            try { status = (await fetch(streamUrl(t), { headers: { Range: 'bytes=0-0' } })).status; } catch (_e) { /* not reachable */ }
            if (current() !== t) return;
            if (!status || status >= 500) {
                clearTimeout(retry);
                retry = setTimeout(() => { if (current() === t) go(index, lastTime, true, !want); }, 3000);
                return;
            }
            toast(`"${t.title}" cannot be played here.`, 'error');
            failed += 1;
            if (failed < 3) next();
        });
        // Something else starts to play (a video, the file viewer): the music pauses.
        document.addEventListener('play', (e) => { if (e.target !== audio) audio.pause(); }, true);
        window.addEventListener('pagehide', remember);
        window.addEventListener('hub-signout', () => { queue = []; index = -1; book = null; stop(); });

        // The buttons of the Android app's notification. state() and restore() carry what plays over
        // to a page loaded anew (the app does that when the phone leaves home or comes back).
        const commands = { play: () => audio.play().catch(() => {}), pause: () => { want = false; audio.pause(); }, previous, next, stop };
        const state = () => (current() ? {
            queue, order: order.map((t) => queue.indexOf(t)).filter((i) => i >= 0), index, type, book, shuffle, repeat, rate,
            time: !audio.error && audio.currentTime > 0 ? audio.currentTime : lastTime, playing: want, sleepEnd, sleepLeft: sleepAt ? Math.max(1000, sleepAt - Date.now()) : 0,
        } : null);
        function restore(s) {
            if (!s || !Array.isArray(s.queue) || !s.queue[s.index]) return;
            make();
            queue = s.queue;
            type = s.type;
            book = s.book;
            shuffle = !!s.shuffle;
            repeat = s.repeat || 'off';
            order = (s.order || []).map((i) => queue[i]).filter(Boolean);
            rate = s.rate || 1;
            $('#mp-rate').value = String(rate);
            sleep(s.sleepEnd ? 'end' : s.sleepLeft / 60000);
            if (s.sleepEnd) $('#mp-sleep').value = 'end';
            bar.hidden = false;
            document.body.classList.add('has-player');
            go(s.index, s.time, true, !s.playing);
        }
        window.HubPlayer = { command: (name) => { if (current()) commands[name]?.(); }, state, restore };

        return { play, add, stop, shuffled, toggle, pause: () => audio.pause(), next, previous, seekBy, current };
    })();

    // ── Videos ─────────────────────────────────────────────────────────────
    function showVideo(t) {
        document.getElementById('md-video')?.remove();
        const box = document.createElement('div');
        box.id = 'md-video';
        box.className = 'viewer';
        box.setAttribute('role', 'dialog');
        box.setAttribute('aria-label', stem(base(t.path)));
        box.innerHTML = `<div class="viewer-bar"><button type="button" class="vbtn" data-close aria-label="Close">${icon('x')}</button><span class="viewer-title">${esc(stem(base(t.path)))}</span></div><div class="viewer-body"><div>Loading…</div></div>`;
        document.body.appendChild(box);
        const body = box.querySelector('.viewer-body');
        const key = `videos:${keyOf(t)}`;
        const saved = positions[key];
        let video = null, savedAt = 0;
        const remember = () => {
            if (!video || !video.currentTime || !Number.isFinite(video.duration)) return;
            savedAt = Date.now();
            const done = video.currentTime > video.duration * 0.95;
            if (done || (video.currentTime > 10 && video.duration > 60)) savePosition({ kind: 'videos', share: t.share, book: t.path, path: t.path, time: video.currentTime, duration: video.duration, ...(done ? { forget: true } : {}) });
        };
        const close = () => {
            remember();
            video?.pause();
            box.remove();
            document.removeEventListener('keydown', keys, true);
            window.removeEventListener('pagehide', remember);
            window.removeEventListener('hashchange', close);
            window.removeEventListener('popstate', close);
            window.removeEventListener('hub-signout', close);
            if (visible()) render(false);
        };
        const keys = (e) => {
            if (e.key === 'Escape') { e.stopPropagation(); close(); return; }
            if (!video || e.target === video) return;      // the video has its own keys
            if (e.key === ' ') { e.preventDefault(); e.stopPropagation(); if (video.paused) video.play(); else video.pause(); }
            else if (e.key === 'ArrowLeft') video.currentTime -= 10;
            else if (e.key === 'ArrowRight') video.currentTime += 10;
        };
        box.querySelector('[data-close]').onclick = close;
        box.querySelector('[data-close]').focus();
        document.addEventListener('keydown', keys, true);
        window.addEventListener('pagehide', remember);
        window.addEventListener('popstate', close);
        window.addEventListener('hashchange', close);
        window.addEventListener('hub-signout', close);

        const start = (src, onError) => {
            const tracks = (t.subtitles || []).map((name) => {
                const lang = stem(name).slice(stem(base(t.path)).length + 1);
                const url = `/api/media-library/subtitle?${q({ share: t.share, path: [t.folder, name].filter(Boolean).join('/') })}`;
                return `<track kind="subtitles" src="${esc(url)}" label="${esc(lang || 'Subtitles')}"${/^[a-z]{2,3}$/i.test(lang) ? ` srclang="${esc(lang)}"` : ''}>`;
            }).join('');
            body.innerHTML = `<video src="${esc(src)}" controls autoplay playsinline preload="metadata">${tracks}</video>`;
            video = body.querySelector('video');
            if (saved && saved.time > 10) video.addEventListener('loadedmetadata', () => { video.currentTime = saved.time; }, { once: true });
            video.addEventListener('timeupdate', () => { if (!video.paused && Date.now() - savedAt > 10000) remember(); });
            video.addEventListener('pause', remember);
            video.addEventListener('ended', () => savePosition({ kind: 'videos', share: t.share, book: t.path, path: t.path, forget: true }));
            if (onError) video.addEventListener('error', onError, { once: true });
        };
        const note = (head, text, button) => {
            body.innerHTML = `<div class="viewer-note"><strong>${esc(head)}</strong><span>${esc(text)}</span>${button ? `<div class="viewer-note-actions"><button type="button" class="btn primary">${esc(button)}</button></div>` : ''}</div>`;
        };
        // Not a format the browser knows: the copy the NAS makes (the same as in Files).
        const convert = async () => {
            const params = { share: t.share, path: t.path, v: t.mtime };
            for (;;) {
                if (!box.isConnected) return;
                let st;
                try { st = await api(`video?${q(params)}`); } catch (err) { note('This video cannot be played', err.message); return; }
                if (st.state === 'ready') { start(st.url); return; }
                if (st.state === 'failed') { note('The video could not be converted', st.error || 'Something went wrong.'); return; }
                if (st.state === 'idle') {
                    if (!st.ffmpeg) { note('This video cannot be played in the browser', 'This NAS has no converter (ffmpeg). Download it in Files to play it on your device.'); return; }
                    note('This video cannot be played in the browser as it is', 'The NAS can make a copy that plays here. It takes a while, once; the original stays as it is.', 'Make a copy that plays here');
                    body.querySelector('button').onclick = async () => {
                        try { await api('video/convert', { method: 'POST', json: params }); } catch (err) { toast(err.message, 'error'); return; }
                        convert();
                    };
                    return;
                }
                note(st.state === 'queued' ? 'Waiting to convert this video…' : `Converting this video… ${st.percent}%`, 'You can close this and come back: the NAS keeps going.');
                await new Promise((r) => setTimeout(r, 1500));
            }
        };
        player.pause();
        if (NATIVE_VIDEO.test(t.path)) start(streamUrl(t), convert);
        else convert();
    }

    // Keys in Media (the lock screen and media keys work everywhere).
    document.addEventListener('keydown', (e) => {
        if (!player.current() || !visible() || !document.getElementById('dialog').hidden || e.ctrlKey || e.metaKey || e.altKey) return;
        if (e.target.closest('input, textarea, select, button, video')) return;
        if (e.key === ' ') player.toggle();
        else if (e.key === 'ArrowLeft') player.seekBy(-15);
        else if (e.key === 'ArrowRight') player.seekBy(30);
        else if (e.key === 'n') player.next();
        else if (e.key === 'p') player.previous();
        else return;
        e.preventDefault();
    });

    window.addEventListener('hub-signout', () => {
        clearTimeout(poll);
        Object.keys(libs).forEach((k) => delete libs[k]);
        positions = {};
        open = null;
        search = '';
        if (root) { root.innerHTML = ''; root = null; }
    });

    window.HubApps = window.HubApps || {};
    window.HubApps.media = {
        show(el) {
            if (root !== el || !el.firstChild) { root = el; build(); }
            load(kind);
        },
    };
})();
