// A dialog takes the height of its largest step when it opens and keeps it, so
// nothing moves while one goes through it (the admin UI does the same in
// notifications.js). Lists loaded or walked through later get the class "tall"
// instead: one height from the start, the list scrolls in the middle.
//
//   hubDialog.hold(dialogElement, [(copy) => { copy.querySelector('#more').hidden = false; }]);
//
// Each step changes a hidden copy the way the dialog can change later.
(() => {
    function measure(box, steps) {
        const copy = box.cloneNode(true);
        copy.style.cssText += `;position:absolute;visibility:hidden;animation:none;width:${box.offsetWidth}px;min-height:0`;
        copy.inert = true;
        // The copy must not take over radio buttons or the focus.
        copy.querySelectorAll('input[type="radio"]').forEach((el) => el.removeAttribute('name'));
        copy.querySelectorAll('[autofocus]').forEach((el) => el.removeAttribute('autofocus'));
        box.parentNode.appendChild(copy);
        const base = copy.innerHTML;
        let height = copy.offsetHeight;
        steps.forEach((step) => {
            copy.innerHTML = base;
            step(copy);
            height = Math.max(height, copy.offsetHeight);
        });
        copy.remove();
        return height;
    }

    function hold(box, steps = []) {
        box.classList.add('held');
        let width = 0;
        const size = () => {
            if (!box.isConnected) { window.removeEventListener('resize', size); return; }
            if (width === window.innerWidth) return;   // a phone keyboard changes the height only
            width = window.innerWidth;
            box.style.minHeight = '';
            box.style.minHeight = `min(${measure(box, steps)}px, calc(100vh - 32px))`;
        };
        size();
        window.addEventListener('resize', size);
    }

    window.hubDialog = { hold };
})();
