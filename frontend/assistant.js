// The AlvaOS assistant: a chat panel in the top bar, once it is turned on in
// Settings › Assistant. It looks at this NAS; at the "ask" level it also
// suggests changes, which run only when the person presses "Do it"; at the
// "command" level also a terminal command, shown complete, run only by "Run".
(function () {
    const HISTORY_KEY = 'alvaos_ai_history';
    const SUGGESTIONS = ['How is my NAS doing?', 'Are my backups working?', 'How full are my disks?'];
    // The friendly empty state; the rest of the panel is styled in styles.css.
    const STYLE = `
        .ai-hello { display: flex; flex-direction: column; align-items: center; text-align: center; gap: 10px; padding: 28px 8px 8px; }
        .ai-hello-icon { width: 52px; height: 52px; border-radius: 16px; display: inline-flex; align-items: center; justify-content: center;
            background: var(--accent-primary-soft, rgba(59,130,246,.14)); color: var(--accent-primary); }
        .ai-hello-icon svg { width: 26px; height: 26px; }
        .ai-hello h3 { margin: 4px 0 0; font-size: 1.15rem; color: var(--text-primary); }
        .ai-hello p { margin: 0; font-size: 0.92rem; color: var(--text-secondary); }
        .ai-hello .ai-suggestions { flex-direction: column; align-items: stretch; width: 100%; max-width: 300px; margin-top: 10px; }
        .ai-hello .ai-chip { justify-content: center; padding: 9px 14px; font-size: 0.92rem; cursor: pointer; }
        .ai-cmd { min-width: 0; }
        .ai-cmd.risky { border-color: var(--accent-danger); background: transparent; }
        .ai-cmd pre { margin: 4px 0; padding: 8px 10px; border-radius: 8px; background: var(--track); color: var(--text-primary);
            font-family: var(--font-mono); font-size: 0.84rem; line-height: 1.45; white-space: pre-wrap; overflow-wrap: anywhere;
            font-variant-ligatures: none; }
        .ai-cmd pre.ai-cmd-out { max-height: 260px; overflow: auto; font-size: 0.78rem; }
        .ai-cmd .ai-cmd-odd { background: var(--accent-warning); color: #111; border-radius: 3px; }
        .ai-cmd .ai-cmd-risk { margin: 0; padding-left: 18px; color: var(--accent-danger); font-size: 0.85rem; font-weight: 600; }
        .ai-cmd.done, .ai-cmd.failed, .ai-cmd.skipped { opacity: 1; }
        @media (max-width: 600px) { .ai-cmd .ai-proposal-actions button { min-height: 44px; flex: 1; } }`;
    const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    let history = [];
    let panel = null;
    let busy = false;
    let live = null;          // the answer while it is written: { text, looking: [] }
    let level = 'read';
    let running = false;      // a confirmed command is running

    function loadHistory() {
        try { history = JSON.parse(sessionStorage.getItem(HISTORY_KEY) || '[]') || []; } catch (_e) { history = []; }
        if (!Array.isArray(history)) history = [];
        history.flatMap((m) => m.proposals || []).filter((p) => p.state === 'busy').forEach((p) => {
            p.state = 'failed';
            p.result = 'The page was left while this ran. Notifications say whether it ran.';
        });
    }

    function saveHistory() {
        try { sessionStorage.setItem(HISTORY_KEY, JSON.stringify(history.slice(-30))); } catch (_e) { /* storage off */ }
    }

    // Pages the assistant may link to (ai_assistant.PAGES); other links stay text.
    const PAGES = ['index.html', 'storage.html', 'users.html', 'files.html', 'apps.html', 'backup.html', 'updates.html', 'system.html', 'vms.html'];
    const pageLink = (_m, label, href) => {
        const [file, anchor = ''] = href.split('#');
        if (!PAGES.includes(file) || !/^[a-z=-]{0,20}$/.test(anchor)) return label;
        return `<a href="${file}${anchor ? `#${anchor}` : ''}" class="ai-page-link">${label}</a>`;
    };

    // Replies are plain text with a little Markdown. Everything is escaped
    // first; only bold, code, lists and links to AlvaOS pages are turned back
    // into markup.
    function format(text) {
        const inline = (line) => esc(line)
            .replace(/`([^`]+)`/g, '<code>$1</code>')
            .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
            .replace(/\[([^\]]{1,60})\]\(([a-z]+\.html(?:#[a-z=-]*)?)\)/g, pageLink);
        const out = [];
        let list = null;
        for (const raw of String(text || '').split('\n')) {
            const item = raw.match(/^\s*(?:[-*•]|\d+[.)])\s+(.*)$/);
            if (item) {
                if (!list) { list = []; out.push(list); }
                list.push(`<li>${inline(item[1])}</li>`);
                continue;
            }
            list = null;
            const heading = raw.match(/^#{1,4}\s+(.*)$/);
            if (heading) out.push(`<p><strong>${inline(heading[1])}</strong></p>`);
            else if (raw.trim()) out.push(`<p>${inline(raw)}</p>`);
        }
        return out.map((part) => (Array.isArray(part) ? `<ul>${part.join('')}</ul>` : part)).join('');
    }

    function looked(names, ran) {
        const unique = [...new Set(names || [])].map((n) => n.replace(/_/g, ' '));
        const commands = [...new Set(ran || [])];
        return (unique.length ? `<div class="ai-looked">Looked at: ${esc(unique.join(', '))}</div>` : '')
            + (commands.length ? `<div class="ai-looked ai-ran">Ran: ${commands.map((c) => `<code>${esc(c)}</code>`).join(' ')}</div>` : '');
    }

    function render() {
        const list = panel.querySelector('.ai-messages');
        if (!history.length) {
            const bot = window.alvaIcon ? window.alvaIcon('bot', '', 'aria-hidden="true"') : '';
            list.innerHTML = `
                <div class="ai-welcome ai-hello">
                    <span class="ai-hello-icon">${bot}</span>
                    <h3>Hi! What would you like to know?</h3>
                    <p>${level === 'read' ? 'I look at your NAS and explain. I change nothing.' : 'I look at your NAS and suggest fixes. You decide.'}</p>
                    <div class="ai-suggestions">${SUGGESTIONS.map((s) => `<button type="button" class="ai-chip">${esc(s)}</button>`).join('')}</div>
                </div>`;
            list.querySelectorAll('.ai-chip').forEach((b) => b.addEventListener('click', () => ask(b.textContent)));
            return;
        }
        list.innerHTML = history.filter((m) => !m.note).map((m) => (m.role === 'user'
            ? `<div class="ai-msg ai-user">${esc(m.content)}</div>`
            : `<div class="ai-msg ai-bot${m.error ? ' ai-error' : ''}">${format(m.content)}${looked(m.looked_at, m.ran)}${proposalsHtml(m)}</div>`)).join('')
            + (busy ? liveHtml() : '');
        list.querySelectorAll('[data-decide]').forEach((b) => b.addEventListener('click', () => decide(b.dataset.id, b.dataset.decide)));
        list.scrollTop = list.scrollHeight;
    }

    function liveHtml() {
        if (live && live.text) return `<div class="ai-msg ai-bot" aria-live="polite">${format(live.text)}</div>`;
        const what = live && live.looking.length ? `Looking at ${esc(live.looking[live.looking.length - 1].replace(/_/g, ' '))}` : 'Looking';
        return `<div class="ai-msg ai-bot ai-thinking" role="status">${what}<span>.</span><span>.</span><span>.</span></div>`;
    }

    // Lines of JSON from the NAS while the answer is written (api_ai.ai_chat with "stream").
    async function readStream(res) {
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        let painted = 0;
        for (;;) {
            const { value, done } = await reader.read();
            buffer += decoder.decode(value || new Uint8Array(), { stream: !done });
            const lines = buffer.split('\n');
            buffer = done ? '' : lines.pop();
            for (const line of lines) {
                if (!line.trim()) continue;
                const event = JSON.parse(line);
                if (event.error) throw new Error(event.error);
                if (event.done) return event.done;
                if (event.t) live.text += event.t;
                if (event.reset) live.text = '';
                if (event.looking) live.looking.push(event.looking);
            }
            if (Date.now() - painted > 60) { painted = Date.now(); render(); }
            if (done) throw new Error('The answer stopped before it was finished.');
        }
    }

    // A change the assistant suggests. It runs only when the person presses
    // "Do it"; the NAS runs exactly what is described, with their session.
    function proposalsHtml(m) {
        return (m.proposals || []).map((p) => (p.kind === 'command' ? commandHtml(p) : `
            <div class="ai-proposal${p.state ? ` ${p.state}` : ''}">
                <strong>${esc(p.title)}</strong>
                <span>${esc(p.detail)}</span>
                ${p.state ? `<em>${esc(p.result || '')}</em>` : `<div class="ai-proposal-actions">
                    <button type="button" class="btn-primary" data-decide="run" data-id="${esc(p.id)}">Do it</button>
                    <button type="button" class="btn-secondary" data-decide="skip" data-id="${esc(p.id)}">No</button></div>`}
            </div>`)).join('');
    }

    // Every character as it is; anything outside plain ASCII (ä, é) is marked
    // with its code (the NAS refuses everything that could not be seen).
    const exact = (command) => Array.from(String(command || ''), (c) => (c >= ' ' && c <= '~' ? esc(c)
        : `<span class="ai-cmd-odd" title="U+${c.codePointAt(0).toString(16).toUpperCase().padStart(4, '0')}">${esc(c)}</span>`)).join('');

    function commandHtml(p) {
        const risky = (p.warnings || []).length > 0;
        const where = p.outside
            ? `The output is then sent to ${p.service}, outside your home network.`
            : `The output is then sent to ${p.service}.`;
        const output = p.output === undefined ? '' : `<pre class="ai-cmd-out" tabindex="0" aria-label="Output">${esc(p.output || '(no output)')}</pre>`;
        return `
            <div class="ai-proposal ai-cmd${risky ? ' risky' : ''}${p.state ? ` ${p.state}` : ''}">
                <strong>Run this command?</strong>
                <span>The assistant says: ${esc(p.explain)}</span>
                <pre class="ai-cmd-text" dir="ltr">${exact(p.command)}</pre>
                ${risky ? `<ul class="ai-cmd-risk">${p.warnings.map((w) => `<li>${esc(w)}</li>`).join('')}</ul>` : ''}
                ${p.state ? `<em role="status">${esc(p.result || '')}</em>${output}` : `<span>Runs as the NAS service account, not as administrator. ${esc(where)}</span>
                <div class="ai-proposal-actions">
                    <button type="button" class="${risky ? 'btn-danger-outline' : 'btn-primary'}" data-decide="run" data-id="${esc(p.id)}">Run</button>
                    <button type="button" class="btn-secondary" data-decide="skip" data-id="${esc(p.id)}">Don't run</button></div>`}
            </div>`;
    }

    async function decide(id, decision) {
        const item = history.flatMap((m) => m.proposals || []).find((p) => p.id === id);
        if (!item || item.state || (item.kind === 'command' && decision === 'run' && (busy || running))) return;
        const command = item.kind === 'command';
        item.state = 'busy';
        item.result = decision === 'run' ? (command ? 'Running… (at most a minute)' : 'Working…') : '';
        running = command && decision === 'run';
        let note = '';
        render();
        try {
            const res = await fetch(`${API_BASE}/ai/actions/${encodeURIComponent(id)}`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ decision }),
            });
            const data = await res.json().catch(() => ({}));
            if (data.busy) {                  // still open on the NAS: it can be pressed again
                delete item.state;
                running = false;
                window.showToast?.(data.error, 'error');
                render();
                return;
            }
            if (!res.ok) throw new Error(data.error || 'That did not work.');
            item.state = data.done ? 'done' : 'skipped';
            item.result = data.done ? data.message : (command ? 'Not run.' : 'Not done.');
            if (command && data.done) {
                item.output = data.output;
                note = data.note;
            }
        } catch (e) {
            item.state = 'failed';
            item.result = e.message;
        }
        running = false;
        // The assistant knows what happened in the next answer.
        const what = command ? `running \`${item.command}\`` : item.title;
        history.push({ role: 'user', content: note || `[${item.state === 'done' ? 'Done' : item.state === 'skipped' ? 'I said no to' : 'It failed'}: ${what}. ${item.result}]`, note: true });
        saveHistory();
        render();
        // A command's output goes to the assistant, which says what it shows.
        if (note && panel && !busy) await respond();
    }

    async function ask(text) {
        const question = String(text || '').trim();
        if (!question || busy || running) return;
        history.push({ role: 'user', content: question });
        panel.querySelector('textarea').value = '';
        await respond();
    }

    async function respond() {
        busy = true;
        render();
        const input = panel.querySelector('textarea');
        try {
            const res = await fetch(`${API_BASE}/ai/chat`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    messages: history.filter((m) => !m.error).map(({ role, content }) => ({ role, content })),
                    page: window.location.pathname.split('/').pop() || 'index.html',
                    stream: !!(window.ReadableStream && window.TextDecoder),
                }),
            });
            live = { text: '', looking: [] };
            let data;
            if (res.ok && (res.headers.get('Content-Type') || '').includes('ndjson')) {
                data = await readStream(res);
            } else {
                data = await res.json().catch(() => ({}));
                if (!res.ok) throw new Error(data.error || 'The assistant could not answer.');
            }
            history.push({ role: 'assistant', content: data.reply, looked_at: data.looked_at, ran: data.ran || [], proposals: data.proposals || [] });
        } catch (e) {
            history.push({ role: 'assistant', content: e.message, error: true });
        } finally {
            busy = false;
            live = null;
            saveHistory();
            render();
            input.focus();
        }
    }

    function open() {
        panel.hidden = false;
        document.body.classList.add('ai-open');
        document.getElementById('ai-btn')?.setAttribute('aria-expanded', 'true');
        render();
        panel.querySelector('textarea').focus();
    }

    function close() {
        panel.hidden = true;
        document.body.classList.remove('ai-open');
        const button = document.getElementById('ai-btn');
        button?.setAttribute('aria-expanded', 'false');
        button?.focus();
    }

    function build(actions) {
        const button = document.createElement('button');
        button.type = 'button';
        button.id = 'ai-btn';
        button.className = 'notif-bell-btn';
        button.setAttribute('aria-label', 'Assistant');
        button.setAttribute('aria-controls', 'ai-panel');
        button.setAttribute('aria-expanded', 'false');
        button.title = 'Ask the assistant';
        button.innerHTML = window.alvaIcon ? window.alvaIcon('bot', 'notif-bell-icon', 'aria-hidden="true"') : 'AI';
        actions.prepend(button);

        if (!document.getElementById('ai-hello-style')) {
            const style = document.createElement('style');
            style.id = 'ai-hello-style';
            style.textContent = STYLE;
            document.head.appendChild(style);
        }
        panel = document.createElement('aside');
        panel.id = 'ai-panel';
        panel.className = 'ai-panel';
        panel.hidden = true;
        panel.setAttribute('aria-label', 'Assistant');
        panel.innerHTML = `
            <div class="ai-head">
                <strong>Assistant</strong>
                <span class="ai-head-actions">
                    <button type="button" class="ai-link" id="ai-clear">New chat</button>
                    <button type="button" class="modal-close-x" id="ai-close" aria-label="Close">&times;</button>
                </span>
            </div>
            <div class="ai-messages" aria-live="polite"></div>
            <form class="ai-form">
                <textarea rows="1" placeholder="Ask anything about your NAS" aria-label="Your question" maxlength="4000"></textarea>
                <button type="submit" class="btn-primary">Ask</button>
            </form>`;
        document.body.appendChild(panel);

        button.addEventListener('click', () => (panel.hidden ? open() : close()));
        panel.querySelector('#ai-close').addEventListener('click', close);
        panel.querySelector('#ai-clear').addEventListener('click', () => {
            history = [];
            saveHistory();
            render();
            panel.querySelector('textarea').focus();
        });
        const input = panel.querySelector('textarea');
        panel.querySelector('form').addEventListener('submit', (event) => {
            event.preventDefault();
            ask(input.value);
        });
        input.addEventListener('keydown', (event) => {
            if (event.key === 'Enter' && !event.shiftKey) {
                event.preventDefault();
                ask(input.value);
            } else if (event.key === 'Escape') {
                close();
            }
        });
    }

    async function start() {
        const path = window.location.pathname;
        if (path.includes('login.html') || path.includes('setup.html')) return;
        if (!localStorage.getItem('alvaos_token')) return;
        const actions = document.querySelector('.topbar .topbar-actions');
        if (!actions || document.getElementById('ai-btn')) return;
        try {
            const res = await fetch(`${API_BASE}/ai/settings`);
            const data = res.ok ? await res.json() : {};
            if (!data.enabled) return;
            level = data.level || 'read';
        } catch (_e) {
            return;
        }
        loadHistory();
        build(actions);
    }

    // Settings › Assistant turns it on or off without a reload.
    window.alvaosAssistantChanged = (enabled, newLevel) => {
        if (newLevel) level = newLevel;
        const button = document.getElementById('ai-btn');
        if (enabled && !button) start();
        if (!enabled && button) {
            button.remove();
            panel?.remove();
            panel = null;
            document.body.classList.remove('ai-open');
        }
    };

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', start);
    } else {
        start();
    }
})();
