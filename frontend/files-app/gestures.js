// The phone's back gesture and swipes for the Hub. Loaded before app.js.
//
// Back: every window that opens over the page (a dialog, the viewer, the side drawer, a small
// calendar window) puts one step into the browser history. The back gesture or button then
// closes the top window first, and only then goes back through folders. In the AlvaOS app the
// Android back gesture is the same thing (the web view goes back).
//
// Swipes (touch only): from the left edge opens the folder drawer, swipe the drawer shut; swipe
// down on a window or the viewer's picture closes it; swipe sideways in the viewer for the
// next picture, and in the calendar's month and schedule for the next or last period.
(function () {
    const $ = (id) => document.getElementById(id);
    const reduced = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    // ── Back closes the top window ─────────────────────────────────────────
    // The windows we know: fixed ones with a hidden flag, and ones the pages add to <body>.
    function openOverlays() {
        const out = [];
        const dialog = $('dialog');
        if (dialog && !dialog.hidden && dialog.firstElementChild) out.push(dialog);
        const viewer = $('viewer');
        if (viewer && !viewer.hidden) out.push(viewer);
        const side = $('side');
        if (side && side.classList.contains('open') && !$('scrim')?.hidden) out.push(side);
        document.querySelectorAll('body > .dialog-wrap, body > .cal-pop').forEach((el) => { if (el.id !== 'dialog' && !el.hidden) out.push(el); });
        return out;
    }
    function closeOverlay(el) {
        if (el.id === 'viewer') { $('viewer-close')?.click(); return; }
        if (el.id === 'side') { $('scrim')?.click(); return; }
        const button = el.querySelector('[data-close], [data-act="close"]');
        if (button) { button.click(); return; }
        if (el.id === 'dialog') { el.hidden = true; el.innerHTML = ''; return; }
        el.remove();
    }

    let depth = 0;          // history steps we added for open windows
    let ignore = 0;         // popstate events we caused ourselves
    let queued = false;
    function sync() {
        queued = false;
        const n = openOverlays().length;
        if (n > depth) {
            for (; depth < n; depth += 1) history.pushState({ overlay: depth + 1 }, '', location.href);
        } else if (n < depth) {
            const back = depth - n;
            depth = n;
            ignore += 1;
            history.go(-back);
        }
    }
    const schedule = () => { if (!queued) { queued = true; requestAnimationFrame(sync); } };
    new MutationObserver(schedule).observe(document.documentElement, {
        subtree: true, childList: true, attributes: true, attributeFilter: ['hidden', 'class'],
    });
    window.addEventListener('popstate', (e) => {
        if (ignore) { ignore -= 1; e.stopImmediatePropagation(); return; }
        if (depth > 0) {
            const all = openOverlays();
            if (all.length) {
                depth -= 1;
                e.stopImmediatePropagation();
                closeOverlay(all[all.length - 1]);
                return;
            }
            depth = 0;
        }
    });

    // ── Zooming into a picture ──────────────────────────────────────────────
    // Two fingers or a double tap (mouse: wheel or double click) zoom, one finger then moves the
    // picture. The original is fetched the first time someone zooms in. Zoomed, a swipe moves the
    // picture and does not turn the page (the "zoomed" class says so).
    let zoom = null;
    function attach(img, original) {
        reset();
        const z = { img, scale: 1, x: 0, y: 0, pointers: new Map(), original, loaded: false, tap: 0, moved: false };
        zoom = z;
        const apply = () => {
            const box = img.parentElement.getBoundingClientRect();
            // The picture inside its element (it is fitted, with bars left and right or above and below).
            const fit = img.naturalWidth ? Math.min(img.offsetWidth / img.naturalWidth, img.offsetHeight / img.naturalHeight) : 0;
            const maxX = Math.max(0, ((fit ? img.naturalWidth * fit : img.offsetWidth) * z.scale - box.width) / 2);
            const maxY = Math.max(0, ((fit ? img.naturalHeight * fit : img.offsetHeight) * z.scale - box.height) / 2);
            z.x = Math.max(-maxX, Math.min(maxX, z.x));
            z.y = Math.max(-maxY, Math.min(maxY, z.y));
            img.style.transform = z.scale === 1 ? '' : `translate(${z.x}px, ${z.y}px) scale(${z.scale})`;
            img.style.cursor = z.scale === 1 ? '' : 'grab';
            $('viewer')?.classList.toggle('zoomed', z.scale > 1.01);
            if (z.scale > 1.2 && z.original && !z.loaded) {
                z.loaded = true;
                z.original().then((url) => {
                    const big = new Image();
                    big.onload = () => { if (zoom === z) { img.src = big.src; img.dataset.state = 'original'; } };
                    big.src = url;
                }).catch(() => { z.loaded = false; });
            }
        };
        // Zoom to `scale`, keeping the point (cx, cy) of the screen where it is.
        const to = (scale, cx, cy) => {
            const next = Math.max(1, Math.min(8, scale));
            const r = img.parentElement.getBoundingClientRect();
            const px = cx - (r.left + r.width / 2);
            const py = cy - (r.top + r.height / 2);
            const k = next / z.scale;
            z.x = next === 1 ? 0 : px - (px - z.x) * k;
            z.y = next === 1 ? 0 : py - (py - z.y) * k;
            z.scale = next;
            apply();
        };
        const centre = () => { const [a, b] = [...z.pointers.values()]; return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, d: Math.hypot(a.x - b.x, a.y - b.y) }; };
        img.addEventListener('pointerdown', (e) => {
            z.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
            if (z.pointers.size === 1) z.moved = false;
            try { img.setPointerCapture(e.pointerId); } catch (_e) { /* fine without */ }
        });
        img.addEventListener('pointermove', (e) => {
            const p = z.pointers.get(e.pointerId);
            if (!p) return;
            const before = z.pointers.size === 2 ? centre() : null;
            const dx = e.clientX - p.x;
            const dy = e.clientY - p.y;
            if (Math.hypot(dx, dy) > 4) z.moved = true;
            z.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
            if (before) {
                const now = centre();
                z.moved = true;
                if (before.d > 0) { z.x += now.x - before.x; z.y += now.y - before.y; to(z.scale * (now.d / before.d), now.x, now.y); }
            } else if (z.scale > 1) { z.x += dx; z.y += dy; apply(); }
        });
        const up = (e) => {
            if (!z.pointers.delete(e.pointerId) || z.pointers.size || z.moved || e.type !== 'pointerup') return;
            const now = Date.now();
            if (now - z.tap < 320) { z.tap = 0; to(z.scale > 1.01 ? 1 : 3, e.clientX, e.clientY); } else z.tap = now;
        };
        img.addEventListener('pointerup', up);
        img.addEventListener('pointercancel', up);
        img.addEventListener('wheel', (e) => { e.preventDefault(); to(z.scale * Math.exp(-e.deltaY / 300), e.clientX, e.clientY); }, { passive: false });
    }
    function reset() { zoom = null; $('viewer')?.classList.remove('zoomed'); }
    window.hubZoom = { attach, reset };

    // ── Swipes ──────────────────────────────────────────────────────────────
    if (!window.matchMedia('(pointer: coarse)').matches) return;
    let t = null;
    const sheetOf = (el) => el.closest('.cal-pop.sheet, #dialog > .dialog, .cal-dialog');
    document.addEventListener('touchstart', (e) => {
        if (e.touches.length !== 1) { t = null; return; }
        const p = e.touches[0];
        const target = e.target;
        if (target.closest('input, textarea, select, [contenteditable]')) { t = null; return; }
        t = { x: p.clientX, y: p.clientY, at: Date.now(), target, sheet: sheetOf(target), moved: false, edge: p.clientX < 18 };
        if (t.sheet) {
            const r = t.sheet.getBoundingClientRect();
            t.grab = p.clientY - r.top < 64 || t.sheet.scrollTop === 0;   // the top of a window, or a window not scrolled
        }
    }, { passive: true });
    document.addEventListener('touchmove', (e) => {
        if (!t) return;
        const p = e.touches[0];
        const dx = p.clientX - t.x;
        const dy = p.clientY - t.y;
        // A window follows the finger down.
        if (t.sheet && t.grab && dy > 8 && Math.abs(dy) > Math.abs(dx) * 1.5) {
            t.moved = true;
            t.sheet.style.transition = 'none';
            t.sheet.style.transform = `translateY(${dy}px)`;
        }
    }, { passive: true });
    document.addEventListener('touchend', (e) => {
        if (!t) return;
        const p = e.changedTouches[0];
        const dx = p.clientX - t.x;
        const dy = p.clientY - t.y;
        const fast = Date.now() - t.at < 600;
        const start = t;
        t = null;
        const horizontal = Math.abs(dx) > Math.abs(dy) * 1.6;
        const vertical = Math.abs(dy) > Math.abs(dx) * 1.6;
        if (start.sheet && start.moved) {
            const el = start.sheet;
            if (dy > 90 || (fast && dy > 50)) {
                el.style.transition = reduced() ? 'none' : 'transform .16s ease-in';
                el.style.transform = 'translateY(100%)';
                setTimeout(() => { closeOverlay(el.closest('#dialog, .dialog-wrap, .cal-pop') || el); el.style.transform = ''; el.style.transition = ''; }, reduced() ? 0 : 150);
            } else {
                el.style.transition = reduced() ? 'none' : 'transform .18s ease-out';
                el.style.transform = '';
            }
            return;
        }
        const viewer = $('viewer');
        if (viewer && !viewer.hidden && start.target.closest('#viewer')) {
            if (viewer.classList.contains('zoomed')) return;
            if (horizontal && Math.abs(dx) > 60) (dx < 0 ? $('viewer-next') : $('viewer-prev'))?.click();
            else if (vertical && dy > 90) $('viewer-close')?.click();
            return;
        }
        const side = $('side');
        if (side && side.classList.contains('open') && horizontal && dx < -60) { $('scrim')?.click(); return; }
        const menu = $('menu-btn');
        if (start.edge && horizontal && dx > 60 && menu && menu.offsetParent !== null && !openOverlays().length) { menu.click(); return; }
        const body = $('cal-body');
        if (body && body.contains(start.target) && Date.now() - start.at < 340 && start.target.closest('.mo-grid, .mo-week, .sch') && horizontal && Math.abs(dx) > 70) {
            (dx < 0 ? $('cal-next') : $('cal-prev'))?.click();
        }
    }, { passive: true });
}());
