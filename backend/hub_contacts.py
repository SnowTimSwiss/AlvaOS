#!/usr/bin/env python3
"""Contacts in the AlvaOS Hub: a person's address book.

One file per person, contacts.json (hub_data.py), in their personal folder
(".alvaos/contacts/"), written as the person:

    {"contacts": [{"id", "first", "last", "org", "title", "nickname",
                   "phones": [{"type", "value"}], "emails": [{"type", "value"}],
                   "addresses": [{"type", "value"}], "birthday", "url", "notes",
                   "favourite", "updated", "uid", "href"}]}

`uid` and `href` are how a phone knows a contact (CardDAV, hub_carddav.py);
the page never shows them. vCard files can be imported and exported
(hub_vcard.py).
"""

import re
import secrets
from datetime import datetime, UTC
from typing import Any, Callable

from flask import Blueprint, Response, jsonify, request

import hub_apps
import hub_data
import hub_vcard

bp = Blueprint('hub_contacts', __name__)

FILE = 'contacts.json'
MAX_CONTACTS = 5000
MAX_IMPORT = 2 * 1024 * 1024
ID_RE = re.compile(r'^[A-Za-z0-9_-]{1,40}$')
LIMITS = {'first': 80, 'last': 80, 'org': 120, 'title': 120, 'nickname': 80, 'url': 300, 'notes': 4000}


def _text(value: Any, limit: int) -> str:
    return hub_vcard.strip_control(value or '').strip()[:limit]


def _entries(raw: Any, kinds: tuple[str, ...], limit: int, one_line: bool) -> list[dict[str, str]]:
    out: list[dict[str, str]] = []
    for e in (raw if isinstance(raw, list) else [])[:20]:
        if not isinstance(e, dict):
            continue
        value = _text(e.get('value'), limit)
        if one_line:
            value = re.sub(r'\s+', ' ', value)
        if value:
            kind = str(e.get('type') or 'other')
            out.append({'type': kind if kind in kinds else 'other', 'value': value})
    return out


def check_contact(raw: dict[str, Any]) -> tuple[dict[str, Any] | None, str]:
    item: dict[str, Any] = {k: _text(raw.get(k), n) for k, n in LIMITS.items()}
    for key in ('first', 'last', 'org', 'title', 'nickname', 'url'):
        item[key] = re.sub(r'\s+', ' ', item[key])
    item['phones'] = _entries(raw.get('phones'), hub_vcard.PHONE_TYPES, 40, True)
    item['emails'] = _entries(raw.get('emails'), hub_vcard.EMAIL_TYPES, 160, True)
    item['addresses'] = _entries(raw.get('addresses'), hub_vcard.ADDRESS_TYPES, 300, False)
    birthday = str(raw.get('birthday') or '').strip()
    if birthday and not hub_vcard.BIRTHDAY_RE.match(birthday):
        return None, 'The birthday is not a date.'
    item['birthday'] = birthday
    item['favourite'] = bool(raw.get('favourite'))
    photo = raw.get('photo')
    if photo:
        if not isinstance(photo, str) or len(photo) > hub_vcard.PHOTO_MAX * 4 // 3 + 64 \
                or not hub_vcard.PHOTO_RE.match(photo):
            return None, 'The photo could not be used (a JPEG or PNG of up to 256 KB).'
        item['photo'] = photo
    if not (item['first'] or item['last'] or item['org'] or item['phones'] or item['emails']):
        return None, 'Give the contact a name, a phone number or an email address.'
    item['id'] = str(raw.get('id') or '') if ID_RE.match(str(raw.get('id') or '')) else secrets.token_urlsafe(9)
    return item, ''


def clean(data: dict[str, Any]) -> dict[str, Any]:
    contacts = data.get('contacts')
    return {'contacts': [c for c in contacts if isinstance(c, dict) and c.get('id')]
            if isinstance(contacts, list) else []}


def _place(session: dict[str, Any], book: str = 'own') -> hub_data.Place | None:
    """The person's own address book ('own'), or a shared one ('shared:<folder>') the admin chose
    on the Hub page and this person can open."""
    settings = hub_apps.load()
    if book == 'own':
        return hub_data.own_place('contacts', session, settings)
    return next((p for p in hub_data.shared_places('contacts', session, settings) if p.id == book), None)


def shared_books(session: dict[str, Any]) -> list[hub_data.Place]:
    return hub_data.shared_places('contacts', session, hub_apps.load())


def _book() -> str:
    data = request.get_json(silent=True) if request.method != 'GET' else None
    raw = (data.get('book') if isinstance(data, dict) else None) or request.args.get('book') or 'own'
    return str(raw)[:200]


def _stamp() -> str:
    return datetime.now(UTC).isoformat(timespec='seconds')


def upsert(items: list[dict[str, Any]], item: dict[str, Any]) -> str:
    item['updated'] = _stamp()
    for i, old in enumerate(items):
        if old.get('id') == item['id']:
            for key in ('uid', 'href'):                     # how a phone knows it
                if old.get(key) and not item.get(key):
                    item[key] = old[key]
            items[i] = item
            return ''
    if len(items) >= MAX_CONTACTS:
        return 'That is a lot of contacts. Delete some you no longer need.'
    items.append(item)
    return ''


@bp.get('/api/contacts')
def everything():
    session, refused = hub_data.need_session('contacts')
    if refused:
        return refused
    books = []
    for place in shared_books(session):
        data, _ = hub_data.read(place, FILE)
        books.append({'id': place.id, 'name': place.name, 'writable': place.writable,
                      'contacts': [_public(c) for c in clean(data or {})['contacts']]})
    own = _place(session)
    if not own:
        return jsonify({'contacts': [], 'has_own': False, 'writable': False, 'books': books})
    place = own
    data, error = hub_data.read(place, FILE)
    if data is None:
        return jsonify({'error': error}), 409
    contacts = [_public(c) for c in clean(data)['contacts']]
    return jsonify({'contacts': contacts, 'has_own': True, 'writable': place.writable, 'books': books})


def _public(c: dict[str, Any]) -> dict[str, Any]:
    """A contact for the page: the photo only as "there is one" (it comes from /api/contacts/photo)."""
    out = {k: v for k, v in c.items() if k not in ('uid', 'href', 'photo')}
    if c.get('photo'):
        out['photo'] = True
    return out


@bp.get('/api/contacts/photo/<contact_id>')
def photo(contact_id):
    import base64
    session, refused = hub_data.need_session('contacts')
    if refused:
        return refused
    place = _place(session, _book())
    data, _ = hub_data.read(place, FILE) if place else ({}, '')
    found = next((c for c in clean(data or {})['contacts'] if c.get('id') == contact_id), None)
    picture = str((found or {}).get('photo') or '')
    if not hub_vcard.PHOTO_RE.match(picture):
        return jsonify({'error': 'No photo.'}), 404
    kind, raw = picture[5:].split(';base64,', 1)
    return Response(base64.b64decode(raw), 200, {'Content-Type': kind, 'Cache-Control': 'private, max-age=300',
                                                 'X-Content-Type-Options': 'nosniff'})


def change(session: dict[str, Any], work: Callable[[dict[str, Any]], tuple[Any, str]]):
    book = _book()
    place = _place(session, book)
    if not place:
        if book != 'own':
            return jsonify({'error': 'That address book is not there for you (any more).'}), 404
        return jsonify({'error': 'You have no place for contacts yet. Ask whoever runs this NAS for a '
                                 'personal folder.'}), 409
    if not place.writable:
        return jsonify({'error': 'You can only look at these contacts, not change them.'}), 403
    with hub_data.lock(place, FILE):
        data, error = hub_data.read(place, FILE)
        if data is None:
            return jsonify({'error': error}), 409
        data = clean(data)
        result, problem = work(data)
        if problem:
            return jsonify({'error': problem}), 400
        error = hub_data.write(place, FILE, data)
        if error:
            return jsonify({'error': error}), 409
    return jsonify({'success': True, 'result': result})


@bp.post('/api/contacts/item')
def save_item():
    """Make or change one contact: {item}."""
    session, refused = hub_data.need_session('contacts')
    if refused:
        return refused
    raw = (request.get_json(silent=True) or {}).get('item')
    if not isinstance(raw, dict):
        return jsonify({'error': 'Nothing to save.'}), 400

    def work(data: dict[str, Any]) -> tuple[Any, str]:
        if raw.get('photo') is True:          # the page only knows there is a photo: keep it
            old: dict[str, Any] = next((c for c in data['contacts'] if c.get('id') == raw.get('id')), {})
            raw['photo'] = old.get('photo') or ''
        item, problem = check_contact(raw)
        if item is None:
            return None, problem
        problem = upsert(data['contacts'], item)
        return (_public(item), problem)

    return change(session, work)


@bp.post('/api/contacts/delete')
def delete_item():
    session, refused = hub_data.need_session('contacts')
    if refused:
        return refused
    ids = (request.get_json(silent=True) or {}).get('ids')
    if not isinstance(ids, list) or not ids:
        return jsonify({'error': 'Nothing to delete.'}), 400
    gone = {str(i) for i in ids}

    def work(data: dict[str, Any]) -> tuple[Any, str]:
        before = len(data['contacts'])
        data['contacts'] = [c for c in data['contacts'] if c['id'] not in gone]
        return {'deleted': before - len(data['contacts'])}, ''

    return change(session, work)


@bp.post('/api/contacts/import')
def import_cards():
    """{text}: the contents of a .vcf file (many cards allowed). A card that is
    in the book already (same UID, or same name and number) is left alone."""
    session, refused = hub_data.need_session('contacts')
    if refused:
        return refused
    text = str((request.get_json(silent=True) or {}).get('text') or '')
    if not text.strip() or len(text) > MAX_IMPORT:
        return jsonify({'error': 'Choose a .vcf file of up to 2 MB.'}), 400
    cards = hub_vcard.cards(text)
    if not cards:
        return jsonify({'error': 'There are no contacts in this file.'}), 400
    counts = {'added': 0, 'skipped': 0}

    def work(data: dict[str, Any]) -> tuple[Any, str]:
        have_uid = {c.get('uid') for c in data['contacts'] if c.get('uid')}
        have_key = {_key(c) for c in data['contacts']}
        for card in cards:
            uid = card.pop('uid', '')
            item, _ = check_contact(card)
            if item is None or (uid and uid in have_uid) or _key(item) in have_key:
                counts['skipped'] += 1
                continue
            if uid:
                item['uid'] = uid[:255]
            problem = upsert(data['contacts'], item)
            if problem:
                return None, problem
            have_key.add(_key(item))
            counts['added'] += 1
        return dict(counts), ''

    return change(session, work)


def _key(c: dict[str, Any]) -> str:
    phone = re.sub(r'\D', '', (c.get('phones') or [{}])[0].get('value', ''))
    email = ((c.get('emails') or [{}])[0].get('value', '')).lower()
    return f"{(c.get('first') or '').lower()}|{(c.get('last') or '').lower()}|{phone}|{email}"


@bp.get('/api/contacts/export')
def export_cards():
    session, refused = hub_data.need_session('contacts')
    if refused:
        return refused
    place = _place(session, _book())
    data, error = hub_data.read(place, FILE) if place else ({}, '')
    if data is None:
        return jsonify({'error': error}), 409
    body = ''.join(hub_vcard.vcard_of(c, c.get('uid') or c['id']) for c in clean(data)['contacts'])
    return Response(body.encode('utf-8'), 200, {'Content-Type': 'text/vcard; charset=utf-8',
                                                'Content-Disposition': 'attachment; filename="contacts.vcf"'})
