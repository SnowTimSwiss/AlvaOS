(function () {
    const FEEDBACK_EMAIL = 'feedback-alvaos@timserver.uk';
    function notify(message, type = 'info') {
        if (window.showToast) {
            window.showToast(message, type);
            return;
        }
        if (type === 'error') {
            console.error(message);
        } else {
            console.log(message);
        }
    }

    function buildPayload() {
        const categoryEl = document.getElementById('feedback-category');
        const messageEl = document.getElementById('feedback-message');
        const contactEl = document.getElementById('feedback-contact');

        const category = String(categoryEl?.value || 'general').trim();
        const message = String(messageEl?.value || '').trim();
        const contact = String(contactEl?.value || '').trim();
        const page = window.location.pathname || '/';
        const ts = new Date().toISOString();

        return {
            category,
            message,
            contact,
            page,
            timestamp: ts
        };
    }

    function payloadText(payload) {
        return [
            `Category: ${payload.category}`,
            `Page: ${payload.page}`,
            `Timestamp: ${payload.timestamp}`,
            payload.contact ? `Contact: ${payload.contact}` : 'Contact: (not provided)',
            '',
            'Message:',
            payload.message
        ].join('\n');
    }

    async function copyToClipboard(text) {
        if (navigator.clipboard && navigator.clipboard.writeText) {
            await navigator.clipboard.writeText(text);
            return true;
        }

        const temp = document.createElement('textarea');
        temp.value = text;
        temp.setAttribute('readonly', 'readonly');
        temp.style.position = 'fixed';
        temp.style.left = '-9999px';
        document.body.appendChild(temp);
        temp.focus();
        temp.select();
        const ok = document.execCommand('copy');
        document.body.removeChild(temp);
        return ok;
    }

    function openGithubIssue(payload) {
        const title = `[Feedback] ${payload.category}`;
        const body = payloadText(payload);
        const url = `https://github.com/SnowTimSwiss/AlvaOS/issues/new?title=${encodeURIComponent(title)}&body=${encodeURIComponent(body)}`;
        window.open(url, '_blank', 'noopener,noreferrer');
    }

    function sendByEmail(payload) {
        const subject = `[AlvaOS Feedback] ${payload.category}`;
        const body = payloadText(payload);
        const url = `mailto:${FEEDBACK_EMAIL}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
        window.location.href = url;
    }

    let feedbackDialog = null;

    function openModal() {
        if (feedbackDialog) return;
        feedbackDialog = openDialog({
            title: 'Send feedback',
            className: 'feedback-modal',
            onClose: () => { feedbackDialog = null; },
            body: `
                <p class="feedback-sub">Share bugs, ideas, or UX pain points for AlvaOS.</p>
                <div class="setting-group">
                    <label class="setting-label" for="feedback-category">Category</label>
                    <select id="feedback-category">
                        <option value="general">General</option>
                        <option value="bug">Bug</option>
                        <option value="ux">UX</option>
                        <option value="performance">Performance</option>
                        <option value="feature">Feature Request</option>
                    </select>
                </div>
                <div class="setting-group">
                    <label class="setting-label" for="feedback-message">Message</label>
                    <textarea id="feedback-message" rows="6" placeholder="What happened, what you expected, and steps to reproduce (if bug)."></textarea>
                </div>
                <div class="setting-group">
                    <label class="setting-label" for="feedback-contact">Contact (optional)</label>
                    <input id="feedback-contact" type="text" placeholder="Email or handle">
                </div>
                <button id="feedback-github-link" class="feedback-github-link" type="button">Prefer GitHub? Open an issue instead</button>`,
            actions: `
                <button type="button" id="feedback-copy-btn" class="btn-secondary">Copy feedback</button>
                <button type="button" id="feedback-email-btn" class="btn-primary">Send by email</button>`,
        });
        const overlay = feedbackDialog.dialog;

        overlay.querySelector('#feedback-copy-btn')?.addEventListener('click', async () => {
            const payload = buildPayload();
            if (!payload.message) {
                notify('Please add a feedback message first.', 'warning');
                return;
            }
            try {
                const ok = await copyToClipboard(payloadText(payload));
                if (ok) notify('Feedback copied to clipboard.', 'success');
                else notify('Could not copy feedback text.', 'error');
            } catch {
                notify('Clipboard access failed.', 'error');
            }
        });

        overlay.querySelector('#feedback-email-btn')?.addEventListener('click', () => {
            const payload = buildPayload();
            if (!payload.message) {
                notify('Please add a feedback message first.', 'warning');
                return;
            }
            sendByEmail(payload);
        });

        overlay.querySelector('#feedback-github-link')?.addEventListener('click', () => {
            const payload = buildPayload();
            if (!payload.message) {
                notify('Please add a feedback message first.', 'warning');
                return;
            }
            openGithubIssue(payload);
        });

        overlay.querySelector('#feedback-message')?.focus();
    }

    // "Send feedback" sits in the account menu, above "Log out".
    function init() {
        const menu = document.getElementById('account-menu');
        if (!menu || document.getElementById('feedback-menu-item')) return;

        const item = document.createElement('button');
        item.type = 'button';
        item.id = 'feedback-menu-item';
        item.setAttribute('role', 'menuitem');
        item.textContent = 'Send feedback';
        menu.insertBefore(item, menu.querySelector('button[onclick*="alvaosLogout"]'));
        item.addEventListener('click', () => {
            const account = document.getElementById('account-btn');
            menu.hidden = true;
            account?.setAttribute('aria-expanded', 'false');
            account?.focus(); // focus returns here when the dialog closes
            openModal();
        });
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();
