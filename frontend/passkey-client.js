// Passkeys in the browser (backend/passkeys.py, docs/PASSKEYS.md): the admin sign-in
// page, Settings and the Hub use this. It is also registered for a moment as a
// service worker to find out whether this device trusts the NAS's certificate, so
// it must do nothing without a window.
(function () {
    'use strict';
    if (typeof window === 'undefined') return;

    const toBytes = (value) => Uint8Array.from(atob(value.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
    const toText = (buffer) => btoa(String.fromCharCode(...new Uint8Array(buffer))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

    // A certificate the device does not trust (clicked through) still looks like a
    // secure page, but the browser then refuses passkeys. It refuses service workers
    // the same way, and that can be asked without bothering anyone.
    let trustCheck = null;
    function trusted() {
        if (!trustCheck) {
            trustCheck = (async () => {
                if (!navigator.serviceWorker) return true;
                try {
                    const registration = await navigator.serviceWorker.register('/passkey-client.js', { scope: '/pk-probe/' });
                    registration.unregister();
                    return true;
                } catch (error) {
                    return error.name !== 'SecurityError';
                }
            })();
        }
        return trustCheck;
    }

    // '' when a passkey can be used on this page, else why not: 'browser' or 'untrusted'.
    async function problem() {
        if (!window.isSecureContext || !window.PublicKeyCredential || !navigator.credentials) return 'browser';
        return (await trusted()) ? '' : 'untrusted';
    }

    async function conditionalAvailable() {
        try {
            return !!(window.PublicKeyCredential.isConditionalMediationAvailable
                && await window.PublicKeyCredential.isConditionalMediationAvailable());
        } catch (_e) {
            return false;
        }
    }

    async function create(options) {
        const publicKey = {
            ...options,
            challenge: toBytes(options.challenge),
            user: { ...options.user, id: toBytes(options.user.id) },
            excludeCredentials: (options.excludeCredentials || []).map((c) => ({ ...c, id: toBytes(c.id) })),
        };
        const made = await navigator.credentials.create({ publicKey });
        return {
            id: toText(made.rawId),
            response: { clientDataJSON: toText(made.response.clientDataJSON), attestationObject: toText(made.response.attestationObject) },
        };
    }

    async function get(options, extra = {}) {
        const publicKey = { ...options, challenge: toBytes(options.challenge), allowCredentials: [] };
        const used = await navigator.credentials.get({ publicKey, ...extra });
        const r = used.response;
        return {
            id: toText(used.rawId),
            response: {
                clientDataJSON: toText(r.clientDataJSON), authenticatorData: toText(r.authenticatorData),
                signature: toText(r.signature), userHandle: r.userHandle ? toText(r.userHandle) : '',
            },
        };
    }

    // What to say when the browser gave up. '' for a cancel: the person knows.
    function explain(error) {
        if (error && (error.name === 'NotAllowedError' || error.name === 'AbortError')) return '';
        if (error && error.name === 'InvalidStateError') return 'This device already has a passkey for this account.';
        return 'This browser could not use a passkey here.';
    }

    // The sign-in page: shows `button` only when a passkey can work, and offers the
    // passkey in the field's suggestions where the browser can (conditional UI).
    //   setupSignIn({ statusUrl, beginUrl, finishUrl, headers, button, onSuccess, onError })
    async function setupSignIn({ statusUrl, beginUrl, finishUrl, headers = {}, button, onSuccess, onError }) {
        button.hidden = true;
        const offered = await fetch(statusUrl).then((r) => r.json()).then((d) => d.offer === true).catch(() => false);
        if (!offered || await problem()) return () => {};
        let options = null;
        let madeAt = 0;
        let waiting = null;       // the AbortController of the suggestion that is waiting
        let stopped = false;
        let renew = 0;
        let refusals = 0;         // suggestions the NAS turned down: not asked again forever

        async function post(url, body) {
            const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) throw Object.assign(new Error(data.error || 'That passkey did not work.'), { fromNas: true });
            return data;
        }
        async function fresh() {
            // Fetched ahead: some browsers only open their passkey window right after a click.
            if (!options || Date.now() - madeAt > 4 * 60 * 1000) {
                options = (await post(beginUrl, {})).options;
                madeAt = Date.now();
            }
            return options;
        }
        async function finish(credential) {
            options = null;       // a challenge works once
            onSuccess(await post(finishUrl, { credential }));
        }
        function stopWaiting() {
            if (waiting) waiting.abort();
            waiting = null;
            clearTimeout(renew);
        }
        async function suggest() {
            if (stopped || !(await conditionalAvailable())) return;
            stopWaiting();
            const mine = new AbortController();
            waiting = mine;
            try {
                const request = await fresh();
                if (waiting !== mine) return;
                renew = setTimeout(suggest, 4 * 60 * 1000);
                const credential = await get(request, { mediation: 'conditional', signal: mine.signal });
                await finish(credential);
            } catch (error) {
                if (mine.signal.aborted) return;
                options = null;
                if (error.fromNas) {
                    onError(error.message);
                    refusals += 1;
                    if (refusals < 2) suggest();
                }
            }
        }
        button.onclick = async () => {
            stopWaiting();
            button.disabled = true;
            onError('');
            try {
                await finish(await get(await fresh()));
            } catch (error) {
                options = null;
                onError(error.fromNas ? error.message : explain(error));
                await fresh().catch(() => {});
                suggest();
            } finally {
                button.disabled = false;
            }
        };
        await fresh().catch(() => {});
        if (!options) return () => {};
        button.hidden = false;
        suggest();
        return () => { stopped = true; stopWaiting(); };
    }

    window.AlvaPasskeys = { problem, create, get, explain, setupSignIn };
})();
