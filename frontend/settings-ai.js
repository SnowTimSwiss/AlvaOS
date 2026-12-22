// Settings › Assistant: one card with the state (on or off, which AI service),
// the AI services as small cards, and everything else in dialogs: a service's
// address, key and models behind its "Edit", the assistant's model and what it
// may do behind "Edit" on the state card. Chat in the Hub offers the models;
// who may use which is on the Hub page.
(function () {
    const $ = (id) => document.getElementById(id);
    const esc = (v) => (window.escapeHtml ? window.escapeHtml(String(v)) : String(v).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`));
    const HINTS = {
        'ollama-local': 'Free and private: Ollama on a computer at home (ollama.com).',
        'ollama-cloud': 'Make a key at ollama.com › Settings › Keys.',
        openai: 'Make a key at platform.openai.com. Each question costs a little.',
        other: 'Any OpenAI-compatible service: OpenRouter, LM Studio, Groq…',
    };
    // Services whose address people type in; the others have a fixed one.
    const OWN_ADDRESS = ['ollama-local', 'other'];
    let settings = null;

    async function api(path, options = {}) {
        const res = await fetch(`${API_BASE}${path}`, {
            ...options,
            headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw Object.assign(new Error(data.error || 'That did not work.'), { data });
        return data;
    }
    const icon = (name) => (window.alvaIcon ? window.alvaIcon(name, '', 'aria-hidden="true"') : '');
    const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
    const active = () => settings.connections.find((c) => c.id === (settings.assistant || {}).connection);

    // ── The state card ───────────────────────────────────────────────────
    function renderHero() {
        const none = !settings.connections.length;
        const conn = active();
        const on = !!settings.enabled && !!conn;
        $('ai-hero').dataset.state = none ? 'none' : (on ? 'on' : 'off');
        $('ai-hero-title').textContent = none ? 'No AI service yet' : (on ? 'Assistant is on' : 'Assistant is off');
        $('ai-summary').textContent = none
            ? 'Connect one to ask questions about your NAS in your own words.'
            : (on ? `Answers with ${settings.model} from ${conn.name}.${settings.level === 'command' ? ' It may propose terminal commands; you run them.' : ''}`
                : 'Turn it on to ask about your NAS from any page.');
        $('ai-toggle').hidden = none;
        $('ai-enabled').checked = on;
        $('ai-connect').hidden = !none;
        $('ai-test').hidden = !on;
        $('ai-edit').hidden = none;
        $('ai-services-group').hidden = none;
        $('ai-search-group').hidden = none;
        $('ai-search').checked = !!(settings.search || {}).enabled;
    }

    // ── The services, as cards ───────────────────────────────────────────
    function cardHtml(c) {
        const preset = settings.providers[c.provider] || {};
        let line = plural(c.models.length, 'model', 'models');
        if (preset.needs_key && !c.key_set) line = '<span class="ai-warn">Needs a key</span>';
        else if (!c.models.length) line = '<span class="ai-warn">No models yet</span>';
        return `<div class="ai-card" data-svc="${esc(c.id)}">
            <span class="ai-card-icon">${icon(c.provider === 'ollama-local' ? 'server' : 'cloud')}</span>
            <div class="ai-card-text"><strong>${esc(c.name)}</strong><span>${line}</span></div>
            <button type="button" class="btn-secondary" data-edit>Edit</button>
        </div>`;
    }
    function renderCards() {
        $('ai-services').innerHTML = settings.connections.map(cardHtml).join('');
    }
    function render() {
        renderHero();
        renderCards();
    }

    async function saveServices(list) {
        const connections = list.map((c) => ({
            id: c.id, name: c.name, provider: c.provider, base_url: c.base_url, models: c.models,
            api_key: c.api_key || '',
        }));
        settings = await api('/ai/settings', { method: 'POST', body: JSON.stringify({ connections }) });
        render();
    }

    // ── A service in a dialog: address, key and models ───────────────────
    function serviceDialog(saved) {
        const p = settings.providers['ollama-local'] || {};
        const c = saved
            ? { ...saved, models: [...saved.models], api_key: '' }
            : { id: '', name: p.label, provider: 'ollama-local', base_url: p.base_url, models: [], api_key: '' };
        const first = !settings.connections.length;
        let found = null;     // the models the service listed

        const body = () => {
            const preset = settings.providers[c.provider] || {};
            const providers = Object.entries(settings.providers)
                .map(([id, x]) => `<option value="${id}"${id === c.provider ? ' selected' : ''}>${esc(x.label)}</option>`).join('');
            const ownAddress = OWN_ADDRESS.includes(c.provider);
            const needsKey = preset.needs_key || c.provider === 'other';
            const pills = c.models.map((m, i) => `<span class="ai-model-pill">${esc(m)}<button type="button" data-drop="${i}" aria-label="Remove ${esc(m)}">×</button></span>`).join('');
            const offer = found === null ? '' : found.error
                ? `<p class="pw-error">${esc(found.error)}</p>`
                : `<div class="ai-found">${found.models.filter((m) => !c.models.includes(m)).map((m) => `<button type="button" class="ai-chip" data-add="${esc(m)}">+ ${esc(m)}</button>`).join('') || 'All of them are added.'}</div>`;
            const address = `<label class="pw-field">Address <input type="url" id="svc-url" value="${esc(c.base_url || '')}" placeholder="http://192.168.1.20:11434/v1" autocomplete="off" spellcheck="false"></label>`;
            return `
                <label class="pw-field">Service <select id="svc-provider">${providers}</select><small>${esc(HINTS[c.provider] || '')}</small></label>
                ${ownAddress ? address : ''}
                ${needsKey ? `<label class="pw-field">Key <input type="password" id="svc-key" autocomplete="new-password" spellcheck="false" value="${esc(c.api_key || '')}" placeholder="${saved && saved.key_set ? 'Saved. Type to replace it.' : (preset.needs_key ? 'Needed' : 'Only if it asks for one')}"></label>` : ''}
                <div class="pw-field"><span>Models</span>
                    <div class="ai-models">${pills || '<small>None yet. Find them, or type a name.</small>'}</div>
                    <div class="ai-model-add"><input type="text" id="svc-model" placeholder="like qwen3:8b" spellcheck="false" aria-label="Add a model"><button type="button" class="btn-secondary" id="svc-model-add">Add</button><button type="button" class="btn-secondary" id="svc-find">Find models</button></div>
                    ${offer}
                </div>
                <details class="set-details"><summary>Name${ownAddress ? '' : ' and address'}</summary>
                    <div class="pw-form" style="margin-top:10px">
                        <label class="pw-field">Name <input type="text" id="svc-name" maxlength="40" value="${esc(c.name || '')}" placeholder="${esc(preset.label || '')}"></label>
                        ${ownAddress ? '' : address}
                    </div>
                </details>
                <div class="pw-error" id="svc-error" role="alert"></div>
                <div class="pw-ok" id="svc-ok" role="status"></div>`;
        };

        // Every service has its own fields; "Find models" adds a row of answers.
        const sizes = () => Object.keys(settings.providers).map((provider) => {
            const keep = [c.provider, found];
            c.provider = provider;
            found = { models: ['llama3.1:8b', 'qwen3:8b', 'mistral:7b', 'gemma3:12b', 'phi4:14b', 'deepseek-r1:8b'] };
            const html = body();
            [c.provider, found] = keep;
            return { body: html };
        });

        const dlg = openDialog({
            steps: sizes,
            title: saved ? esc(saved.name) : 'Connect an AI service',
            form: true,
            className: 'ai-dlg',
            bodyClass: 'pw-form',
            body: body(),
            actions: `
                ${saved ? '<button type="button" class="btn-quiet ai-dlg-remove" id="svc-remove">Remove</button>' : ''}
                <button type="button" class="btn-secondary" id="svc-test">Try it</button>
                <button type="submit" class="btn-primary" id="svc-save">${saved ? 'Save' : 'Connect'}</button>`,
        });

        const fromForm = () => {
            c.name = (dlg.$('#svc-name')?.value || '').trim() || c.name;
            if (dlg.$('#svc-url')) c.base_url = dlg.$('#svc-url').value.trim();
            if (dlg.$('#svc-key')) c.api_key = dlg.$('#svc-key').value.trim();
        };
        const draft = () => ({ id: c.id, name: c.name, provider: c.provider, base_url: c.base_url, api_key: c.api_key });
        const addModel = (name) => {
            const m = String(name || '').trim();
            if (m && !c.models.includes(m)) c.models.push(m);
        };
        const redraw = (focus) => {
            dlg.body.innerHTML = body();
            bind();
            if (focus) dlg.$(focus)?.focus();
        };
        const bind = () => {
            dlg.$('#svc-provider').addEventListener('change', (e) => {
                fromForm();
                const preset = settings.providers[e.target.value] || {};
                const before = settings.providers[c.provider] || {};
                if (!c.name || c.name === before.label) c.name = preset.label;
                c.base_url = preset.base_url || '';
                c.provider = e.target.value;
                found = null;
                redraw('#svc-provider');
            });
            dlg.$('#svc-model-add').addEventListener('click', () => {
                fromForm();
                const name = dlg.$('#svc-model').value;
                if (!/^[A-Za-z0-9._:/@+-]{1,120}$/.test(name.trim())) { dlg.$('#svc-error').textContent = 'Model names look like llama3.1 or gpt-4o-mini.'; return; }
                addModel(name);
                redraw('#svc-model');
            });
            dlg.$('#svc-model').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); dlg.$('#svc-model-add').click(); } });
            dlg.$('#svc-find').addEventListener('click', (e) => busy(e.target, 'Asking…', dlg, async () => {
                fromForm();
                try {
                    const data = await api('/ai/models', { method: 'POST', body: JSON.stringify({ connection: draft() }) });
                    found = { models: data.models || [] };
                    // The first time, take what the service has: one click less.
                    if (!c.models.length && found.models.length) addModel(found.models[0]);
                } catch (err) {
                    found = { error: err.message, models: [] };
                }
                redraw();
            }));
            dlg.$$('[data-add]').forEach((b) => b.addEventListener('click', () => { fromForm(); addModel(b.dataset.add); redraw(); }));
            dlg.$$('[data-drop]').forEach((b) => b.addEventListener('click', () => { fromForm(); c.models.splice(Number(b.dataset.drop), 1); redraw(); }));
        };
        bind();

        dlg.$('#svc-test').addEventListener('click', (e) => busy(e.target, 'Asking…', dlg, async () => {
            fromForm();
            if (!c.models.length) throw new Error('Add a model first.');
            const data = await api('/ai/test', { method: 'POST', body: JSON.stringify({ connection: draft(), model: c.models[0] }) });
            dlg.$('#svc-ok').textContent = `${c.models[0]} answered: “${data.reply || '(nothing)'}”`;
        }));
        dlg.$('#svc-remove')?.addEventListener('click', async () => {
            if (!window.confirm(`Remove ${saved.name}? Its models go out of Chat and the assistant.`)) return;
            try {
                await saveServices(settings.connections.filter((x) => x.id !== saved.id));
                dlg.close();
                window.showToast?.(`${saved.name} removed.`, 'success');
            } catch (err) {
                dlg.$('#svc-error').textContent = err.message;
            }
        });
        dlg.form.addEventListener('submit', (e) => {
            e.preventDefault();
            busy(dlg.$('#svc-save'), saved ? 'Saving…' : 'Connecting…', dlg, async () => {
                fromForm();
                const before = new Set(settings.connections.map((x) => x.id));
                const list = settings.connections.map((x) => (x.id === c.id ? c : x));
                if (!c.id) list.push(c);
                await saveServices(list);
                // The first service turns the assistant on with its first model.
                const added = settings.connections.find((x) => !before.has(x.id));
                if (first && added && added.models.length) {
                    settings = await api('/ai/settings', { method: 'POST', body: JSON.stringify({ enabled: true, assistant: { connection: added.id, model: added.models[0] } }) });
                    render();
                    window.alvaosAssistantChanged?.(settings.enabled);
                }
                dlg.close();
                window.showToast?.(first && settings.enabled ? 'Connected. The assistant is on.' : 'Saved.', 'success');
            });
        });
    }

    // ── The assistant in a dialog: which model, what it may do ───────────
    function assistantDialog() {
        const conn = active();
        const options = settings.connections.filter((c) => c.models.length).map((c) => `<optgroup label="${esc(c.name)}">${
            c.models.map((m) => `<option value="${esc(`${c.id}/${m}`)}"${conn && conn.id === c.id && m === settings.model ? ' selected' : ''}>${esc(m)}</option>`).join('')}</optgroup>`).join('');
        const level = settings.level || 'read';
        const choice = (value, title, hint) => `<label class="choice"><input type="radio" name="ai-level" value="${value}"${level === value ? ' checked' : ''}><div><strong>${title}</strong>${hint ? `<span>${hint}</span>` : ''}</div></label>`;
        // What goes to which service, for the model that is chosen right now.
        const note = (value, chosen) => {
            const c = settings.connections.find((x) => chosen.startsWith(`${x.id}/`));
            const outside = !!c && (c.outside || /[:-]cloud$/.test(chosen));
            const to = c ? `${c.name}${outside ? ', outside your home network' : ''}` : 'the AI service';
            return value === 'command'
                ? `Your questions, and everything a command you run prints (which can include file contents), go to ${to}.`
                : `Your questions go to ${to}. Passwords and file contents never do.`;
        };
        const dlg = openDialog({
            // The note about what goes where is longest for terminal commands.
            steps: [({ $ }) => { $('#ai-dlg-note').textContent = note('command', $('#ai-model').value); }],
            title: 'Assistant',
            form: true,
            className: 'ai-dlg',
            bodyClass: 'pw-form',
            body: `
                <label class="pw-field">Model <select id="ai-model"${options ? '' : ' disabled'}>${options || '<option>Add a model to a service first</option>'}</select></label>
                <fieldset class="ai-level">
                    <legend>What it may do</legend>
                    ${choice('read', 'Only look and explain', '')}
                    ${choice('ask', 'Also suggest changes', 'Nothing happens until you press “Do it”.')}
                    ${choice('command', 'Also run terminal commands', 'You read each command and press “Run”.')}
                </fieldset>
                <p class="ai-dlg-note" id="ai-dlg-note"></p>
                <div class="pw-error" id="ai-dlg-error" role="alert"></div>`,
            actions: `
                <button type="button" class="btn-secondary" data-close>Cancel</button>
                <button type="submit" class="btn-primary" id="ai-dlg-save">Save</button>`,
        });
        const picked = () => dlg.$('input[name="ai-level"]:checked')?.value || 'read';
        const show = () => { dlg.$('#ai-dlg-note').textContent = note(picked(), dlg.$('#ai-model').value); };
        dlg.$$('input[name="ai-level"]').forEach((r) => r.addEventListener('change', show));
        dlg.$('#ai-model').addEventListener('change', show);
        show();
        dlg.form.addEventListener('submit', (e) => {
            e.preventDefault();
            const body = { level: picked() };
            const v = dlg.$('#ai-model').value;
            const cut = v.indexOf('/');
            if (cut > 0) body.assistant = { connection: v.slice(0, cut), model: v.slice(cut + 1) };
            if (body.level === 'command' && level !== 'command') {
                const about = note('command', v);
                dlg.close();
                commandsDialog(body, about);
                return;
            }
            busy(dlg.$('#ai-dlg-save'), 'Saving…', dlg, async () => {
                await saveAssistant(body);
                dlg.close();
            });
        }, { once: false });
    }

    async function saveAssistant(body) {
        settings = await api('/ai/settings', { method: 'POST', body: JSON.stringify(body) });
        render();
        window.alvaosAssistantChanged?.(settings.enabled, settings.level);
        window.showToast?.('Saved.', 'success');
    }

    // Terminal commands are turned on with the password, after one warning.
    async function commandsDialog(body, about) {
        // Asked first, so the dialog has its full size from the start.
        const twoStep = !!(await api('/auth/2fa/status').catch(() => ({}))).enabled;
        const dlg = openDialog({
            title: 'Turn on terminal commands',
            form: true,
            className: 'ai-dlg',
            bodyClass: 'pw-form',
            steps: [({ $ }) => { $('#ai-code-field').hidden = false; }],
            body: `
                <p class="ai-dlg-note ai-dlg-risk">A wrong or manipulated command can delete files or lock you out: run only what you understand.</p>
                <p class="ai-dlg-note">${esc(about)}</p>
                <label class="pw-field">Your password <input type="password" id="ai-password" autocomplete="current-password"></label>
                <label class="pw-field" id="ai-code-field"${twoStep ? '' : ' hidden'}>Code from your authenticator app <input type="text" id="ai-code" inputmode="numeric" autocomplete="one-time-code" maxlength="10"></label>
                <div class="pw-error" id="ai-cmd-error" role="alert"></div>`,
            actions: `
                <button type="button" class="btn-secondary" data-close>Cancel</button>
                <button type="submit" class="btn-primary" id="ai-cmd-save">Turn on commands</button>`,
        });
        dlg.$('#ai-password').focus();
        dlg.form.addEventListener('submit', (e) => {
            e.preventDefault();
            busy(dlg.$('#ai-cmd-save'), 'Checking…', dlg, async () => {
                const password = dlg.$('#ai-password').value;
                if (!password) throw new Error('Type your password to turn this on.');
                try {
                    await saveAssistant({ ...body, password, code: dlg.$('#ai-code').value.trim() });
                } catch (err) {
                    if (err.data?.require_2fa) {
                        dlg.$('#ai-code-field').hidden = false;
                        dlg.$('#ai-code').focus();
                    }
                    throw err;
                }
                dlg.close();
            });
        }, { once: false });
    }

    // A button that works: its label while busy, errors into the dialog (or the card).
    async function busy(button, label, dlg, work) {
        const before = button.textContent;
        const err = dlg ? dlg.$('.pw-error') : $('ai-error');
        const ok = dlg ? dlg.$('.pw-ok') : $('ai-ok');
        button.disabled = true;
        button.textContent = label;
        if (err) err.textContent = '';
        if (ok) ok.textContent = '';
        try {
            await work();
        } catch (e) {
            const now = dlg ? dlg.$('.pw-error') : $('ai-error');
            if (now) now.textContent = e.message; else window.showToast?.(e.message, 'error');
        } finally {
            button.disabled = false;
            button.textContent = before;
        }
    }

    async function load() {
        if (!$('ai-hero')) return;
        try {
            settings = await api('/ai/settings');
        } catch (_e) {
            $('ai-hero-title').textContent = 'Assistant';
            $('ai-summary').textContent = 'Could not be loaded.';
            return;
        }
        render();
        $('ai-connect').addEventListener('click', () => serviceDialog(null));
        $('ai-add').addEventListener('click', () => serviceDialog(null));
        $('ai-edit').addEventListener('click', assistantDialog);
        $('ai-services').addEventListener('click', (e) => {
            if (!e.target.closest('[data-edit]')) return;
            const box = e.target.closest('[data-svc]');
            const c = box && settings.connections.find((x) => x.id === box.dataset.svc);
            if (c) serviceDialog(c);
        });
        $('ai-test').addEventListener('click', (event) => busy(event.target, 'Asking…', null, async () => {
            const conn = active();
            if (!conn) throw new Error('Choose a model first: Edit.');
            const data = await api('/ai/test', { method: 'POST', body: JSON.stringify({ connection: { id: conn.id }, model: settings.model }) });
            $('ai-ok').textContent = `It answered: “${data.reply || '(nothing)'}”`;
        }));
        $('ai-enabled').addEventListener('change', async (event) => {
            const on = event.target.checked;
            const body = { enabled: on };
            // Turning it on without a model picks the first one there is.
            if (on && !active()) {
                const c = settings.connections.find((x) => x.models.length);
                if (!c) { event.target.checked = false; $('ai-error').textContent = 'Add a model to a service first.'; return; }
                body.assistant = { connection: c.id, model: c.models[0] };
            }
            try {
                settings = await api('/ai/settings', { method: 'POST', body: JSON.stringify(body) });
                render();
                window.alvaosAssistantChanged?.(settings.enabled);
                window.showToast?.(on ? 'The assistant is on. Find it at the top of every page.' : 'The assistant is off.', 'success');
            } catch (e) {
                event.target.checked = !on;
                $('ai-error').textContent = e.message;
            }
        });
        $('ai-search').addEventListener('change', async (event) => {
            const on = event.target.checked;
            try {
                settings = await api('/ai/settings', { method: 'POST', body: JSON.stringify({ search: { enabled: on } }) });
                window.showToast?.(on ? 'Web search is on in Chat.' : 'Web search is off.', 'success');
            } catch (e) {
                event.target.checked = !on;
                window.showToast?.(e.message, 'error');
            }
        });
        $('ai-search-test').addEventListener('click', async (e) => {
            const btn = e.target;
            btn.disabled = true;
            btn.textContent = 'Searching…';
            try {
                const data = await api('/ai/search-test', { method: 'POST', body: '{}' });
                window.showToast?.(`DuckDuckGo answered: ${(data.titles || []).join(' · ')}`, 'success');
            } catch (err) {
                window.showToast?.(err.message, 'error');
            } finally {
                btn.disabled = false;
                btn.textContent = 'Try';
            }
        });
    }

    load();
})();
