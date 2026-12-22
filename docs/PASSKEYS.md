# Passkeys

**Switched off in 1.0** (`ENABLED` in `backend/passkeys.py`): the sign-in works in our tests, but still needs an independent security review and tests on real devices. While it is off, nothing offers, adds or accepts a passkey. The rest of this page describes how it works once it is on.

Sign in with Face ID, Windows Hello, a fingerprint or a phone instead of typing the password: the admin web interface and the Hub. The password always keeps working.

## Where they work, and where not

A browser only offers passkeys on a secure page under a name. AlvaOS uses `<name>.local` as the passkey's domain (RP ID), so a passkey needs:

1. the NAS opened as `https://<name>.local:8443` (admin) or `https://<name>.local:9443` (Hub), and
2. a device that trusts the NAS's certificate (Settings, Sign-in & security, HTTPS). A clicked-through warning is not enough: the browser refuses.

There is no passkey with `http://`, an IP address, another name (`<name>.lan`), or through AlvaOS Link (the phone and desktop apps reach the NAS at `127.0.0.1`). The sign-in pages then show no passkey button, and Settings says what is needed. Trusting the certificate is one manual step per device that most people never take, so expect passkeys to be used by few people.

Devices must be able to resolve `.local` names: the installer sets up avahi; Android resolves them in Chrome on recent versions only.

**Renaming the NAS** changes the RP ID. Passkeys made before stop working (the list says so) and have to be added again. The password is not affected.

One passkey of the admin signs in to both the admin interface and the Hub (as `admin`). A person's passkey signs in to the Hub only.

## Using them

- Admin: Settings, Sign-in & security, Passkeys. Hub: "Passkeys" at the bottom of the side bar (shown when one can be added or exists).
- Adding and removing ask for the password, and the code with two-step sign-in.
- A passkey that checked the person (biometrics or PIN) counts as password and code: no code is asked.
- Changing the admin password keeps passkeys; the dialog offers to remove them. When the admin removes a person or sets a new password for them, their passkeys are removed. A new first-run setup removes all.
- The terminal as administrator still asks for the password.

## What the server checks

`backend/passkeys.py`. Challenges are random, used once, live 5 minutes and are bound to their flow (registration: the session and account; sign-in: admin or Hub). Checked: origin (exactly the page's), RP ID hash, type, no cross-origin, user presence and user verification, signature (ES256, RS256 of 2048 bits or more, EdDSA), a counter that never goes back, the user handle and the account behind the credential. Attestation is `none` and ignored. Passkey sign-ins share the rate limit of passwords; on the admin page they are in the sign-in log.

Stored in `/var/lib/alvaos/passkeys.json` (owner only, written atomically under a lock, used by the backend and the Hub). Public keys only. A missing or damaged file means no passkeys, never a failed sign-in; a damaged file is kept as `passkeys.json.damaged`.

## Dependency

python-fido2 1.2.0 parses CBOR, COSE keys and authenticator data. The AlvaOS package and the installer carry the wheel in `/opt/alvaos/vendor` (checksum pinned in `scripts/package/build-deb.sh` and `installer/build.sh`), because updates install with `dpkg -i` and could not fetch a new Debian dependency. It needs `python3-cryptography` below 45; check this when Debian or the pinned version changes. Without the library passkeys are simply not offered and nothing else changes.

## Testing

`backend/tests/test_passkeys.py` uses a software authenticator. Browser runs use Chromium's virtual authenticator against the real backend and Hub over HTTPS with the NAS's authority trusted. Real devices (iPhone, Android, Windows Hello, security keys) have not been tried.
