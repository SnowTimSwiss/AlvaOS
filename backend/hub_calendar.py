#!/usr/bin/env python3
"""Calendar in the AlvaOS Hub: calendars, events and tasks, like Google Calendar.

Each place keeps one file, calendar.json (hub_data.py): the person's own
place (in their personal folder, ".alvaos/calendar/") and every shared
folder the admin marked as a family calendar. A place holds calendars (name
and colour), events and tasks:

    {"calendars": [{"id": "main", "name": "Anna", "color": "#039be5"}],
     "events": [{"id", "calendar", "title", "start", "end", "all_day", "color",
                 "location", "notes", "repeat", "until"}],
     "tasks": [{"id", "title", "notes", "date", "time", "done"}]}

Times are local times of the NAS ("2026-10-04T09:30"), whole days are dates
("2026-10-04", the end day included). Repeating events are stored once and
repeated by the page for the days it shows.
"""

import json
import os
import re
import secrets
import threading
from datetime import date, datetime, UTC
from typing import Any, Callable

from flask import Blueprint, jsonify, request

import hub_apps
import hub_data
import hub_vcard

bp = Blueprint('hub_calendar', __name__)

FILE = 'calendar.json'
# Google Calendar's colours: Peacock first, the default.
COLORS = ['#039be5', '#7986cb', '#33b679', '#8e24aa', '#e67c73', '#f6bf26', '#f4511e', '#3f51b5',
          '#616161', '#0b8043', '#d50000']
REPEATS = ('', 'daily', 'weekdays', 'weekly', 'monthly', 'yearly')
# A reminder: minutes before the start (negative: after it, e.g. -540 is 9:00 on an all-day event's
# day). The phone's calendar shows it; the NAS only keeps it and hands it on over CalDAV (VALARM).
REMINDER_MIN, REMINDER_MAX = -1440, 4 * 7 * 1440
ID_RE = re.compile(r'^[A-Za-z0-9_-]{1,40}$')
MAX_EVENTS = 20000
MAX_TASKS = 5000
MAX_CALENDARS = 30


def _new_id() -> str:
    return secrets.token_urlsafe(9)


def _text(value: Any, limit: int) -> str:
    return hub_vcard.strip_control(value or '').strip()[:limit]


def _day(value: Any) -> str | None:
    try:
        return date.fromisoformat(str(value)).isoformat()
    except ValueError:
        return None


def _moment(value: Any) -> str | None:
    try:
        return datetime.strptime(str(value), '%Y-%m-%dT%H:%M').strftime('%Y-%m-%dT%H:%M')
    except ValueError:
        return None


def _color(value: Any, empty_ok: bool = True) -> str | None:
    value = str(value or '').lower()
    if value in COLORS or (empty_ok and not value):
        return value
    return None


def defaults(place: hub_data.Place) -> dict[str, Any]:
    return {'calendars': [{'id': 'main', 'name': place.name, 'color': COLORS[0] if place.own else COLORS[2]}],
            'events': [], 'tasks': []}


def clean(data: dict[str, Any], place: hub_data.Place) -> dict[str, Any]:
    """What a calendar file holds, with anything odd left out."""
    out = defaults(place)
    cals = [c for c in data.get('calendars') or [] if isinstance(c, dict) and ID_RE.match(str(c.get('id')))]
    if cals:
        out['calendars'] = [{'id': str(c['id']), 'name': _text(c.get('name'), 80) or 'Calendar',
                             'color': _color(c.get('color'), False) or COLORS[0]} for c in cals[:MAX_CALENDARS]]
    out['events'] = [e for e in (data.get('events') or []) if isinstance(e, dict)][:MAX_EVENTS]
    out['tasks'] = [t for t in (data.get('tasks') or []) if isinstance(t, dict)][:MAX_TASKS]
    return out


def check_event(item: dict[str, Any], calendars: list[str]) -> tuple[dict[str, Any] | None, str]:
    all_day = bool(item.get('all_day'))
    parse: Callable[[Any], str | None] = _day if all_day else _moment
    start, end = parse(item.get('start')), parse(item.get('end') or item.get('start'))
    if not start or not end:
        return None, 'Choose when it starts and ends.'
    if end < start or (not all_day and end == start):
        return None, 'It has to end after it starts.'
    calendar = str(item.get('calendar') or calendars[0])
    if calendar not in calendars:
        return None, 'Choose one of the calendars.'
    color = _color(item.get('color'))
    if color is None:
        return None, 'Choose one of the colours.'
    repeat = str(item.get('repeat') or '')
    if repeat not in REPEATS:
        return None, 'Choose how it repeats.'
    until = _day(item.get('until')) if item.get('until') and repeat else None
    if item.get('until') and repeat and not until:
        return None, 'Choose the last day it repeats.'
    reminder = item.get('reminder')
    if reminder is not None and (isinstance(reminder, bool) or not isinstance(reminder, int)
                                 or not REMINDER_MIN <= reminder <= REMINDER_MAX):
        return None, 'Choose when to be reminded.'
    return {'id': str(item['id']) if ID_RE.match(str(item.get('id') or '')) else _new_id(),
            'calendar': calendar, 'title': _text(item.get('title'), 300), 'start': start, 'end': end,
            'all_day': all_day, 'color': color, 'location': _text(item.get('location'), 300),
            'notes': _text(item.get('notes'), 8000), 'repeat': repeat, 'until': until or '',
            **({'reminder': reminder} if reminder is not None else {})}, ''


def check_task(item: dict[str, Any]) -> tuple[dict[str, Any] | None, str]:
    title = _text(item.get('title'), 300)
    if not title:
        return None, 'Give the task a title.'
    day = _day(item.get('date')) if item.get('date') else ''
    if day is None:
        return None, 'Choose a day, or none.'
    time = str(item.get('time') or '')
    if time and (not day or not re.match(r'^([01]\d|2[0-3]):[0-5]\d$', time)):
        return None, 'Choose a time on that day, or none.'
    return {'id': str(item['id']) if ID_RE.match(str(item.get('id') or '')) else _new_id(),
            'title': title, 'notes': _text(item.get('notes'), 8000), 'date': day, 'time': time,
            'done': bool(item.get('done'))}, ''


def check_calendar(item: dict[str, Any]) -> tuple[dict[str, Any] | None, str]:
    name = _text(item.get('name'), 80)
    if not name:
        return None, 'Give the calendar a name.'
    color = _color(item.get('color'), False)
    if not color:
        return None, 'Choose one of the colours.'
    return {'id': str(item['id']) if ID_RE.match(str(item.get('id') or '')) else _new_id(),
            'name': name, 'color': color}, ''


def _places(session: dict[str, Any]) -> tuple[list[hub_data.Place], bool]:
    settings = hub_apps.load()
    own = hub_data.own_place('calendar', session, settings)
    places = ([own] if own else []) + hub_data.shared_places('calendar', session, settings)
    return places + granted_places(session, settings), own is not None


# ── A person's calendar shared with other people ────────────────────────────
#
# A person may let others see, or also change, one of their own calendars.
# Nothing is copied: the others read and write that one calendar in the
# owner's file, as the owner. They never get the other calendars, the tasks,
# or the calendar's name and colour to change. The list of who may is kept by
# the Hub (calendar_shares.json); it ends when either side removes it.

ACCESS = ('read', 'write')
_shares_lock = threading.Lock()


def _shares_file() -> str:
    return os.path.join(hub_data.state_dir(), 'calendar_shares.json')


def _load_shares() -> list[dict[str, Any]]:
    try:
        with open(_shares_file()) as f:
            found = json.load(f).get('shares')
    except (OSError, ValueError, AttributeError):
        return []
    return [x for x in found or [] if isinstance(x, dict) and isinstance(x.get('to'), dict)]


def _save_shares(shares: list[dict[str, Any]]) -> None:
    tmp = _shares_file() + '.tmp'
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, 'w') as f:
        json.dump({'shares': shares}, f, indent=1)
    os.replace(tmp, _shares_file())


def _person(name: str, people: dict[str, Any]) -> dict[str, Any] | None:
    """A person who can sign in and use Calendar."""
    record = people.get(name)
    if not isinstance(record, dict) or not record.get('files_auth') or not hub_apps.allowed('calendar', name, 'user'):
        return None
    return record


def _since(record: dict[str, Any]) -> str:
    # A new person with the name of someone removed must not inherit what was shared with them.
    return str(record.get('created_at') or '')


def _owner_place(owner: str, settings: dict[str, Any]) -> hub_data.Place | None:
    place = hub_data.own_place('calendar', {'user': owner, 'role': 'user'}, settings)
    return place._replace(user=owner) if place else None


def granted_places(session: dict[str, Any], settings: dict[str, Any]) -> list[hub_data.Place]:
    """The calendars other people shared with this person."""
    if session.get('role') == 'admin':
        return []
    people = hub_data.people()
    me = _person(session['user'], people)
    if me is None:
        return []
    out = []
    for share in _load_shares():
        owner, calendar = str(share.get('owner') or ''), str(share.get('calendar') or '')
        entry = share['to'].get(session['user'])
        if not isinstance(entry, dict) or owner == session['user'] or _person(owner, people) is None \
                or entry.get('since') != _since(me):
            continue
        base = _owner_place(owner, settings)
        if not base or not ID_RE.match(calendar):
            continue
        out.append(base._replace(id=f'from:{owner}:{calendar}', name=f'from {owner}', own=False, only=calendar,
                                 owner=owner, writable=base.writable and entry.get('access') == 'write'))
    return out


def view(data: dict[str, Any], place: hub_data.Place) -> dict[str, Any] | None:
    """What this person sees of a calendar file; None when the shared calendar is not there any more."""
    if not place.only:
        return clean(data, place)
    full = clean(data, place._replace(name=place.owner, own=True))
    calendars = [c for c in full['calendars'] if c['id'] == place.only]
    if not calendars:
        return None
    return {'calendars': calendars, 'events': [e for e in full['events'] if e.get('calendar') == place.only],
            'tasks': []}


def _stamp() -> str:
    return datetime.now(UTC).isoformat(timespec='seconds')


def birthdays(session: dict[str, Any]) -> dict[str, Any] | None:
    """The birthdays of the person's contacts as a calendar of its own, read only
    (Contacts, hub_contacts.py). None when there are none or Contacts is not theirs."""
    import hub_contacts
    if not hub_apps.allowed('contacts', session['user'], session.get('role', 'user')):
        return None
    place = hub_data.own_place('contacts', session, hub_apps.load())
    data, _ = hub_data.read(place, hub_contacts.FILE) if place else (None, '')
    events = []
    for c in hub_contacts.clean(data or {})['contacts']:
        m = re.fullmatch(r'(\d{4}-|--)(\d{2})-(\d{2})', str(c.get('birthday') or ''))
        if not m:
            continue
        year = '2000' if m.group(1) == '--' else m.group(1)[:4]
        day = f'{year}-{m.group(2)}-{m.group(3)}'
        if _day(day) is None:
            continue
        name = ' '.join(p for p in (c.get('first'), c.get('last')) if p) or str(c.get('org') or '')
        events.append({'id': f"birthday-{c['id']}", 'calendar': 'birthdays', 'title': f"{name}'s birthday",
                       'start': day, 'end': day, 'all_day': True, 'color': '', 'location': '', 'notes': '',
                       'repeat': 'yearly', 'until': '', 'born': int(m.group(1)[:4]) if m.group(1) != '--' else None})
    if not events:
        return None
    return {'id': 'birthdays', 'name': 'Birthdays', 'own': False, 'writable': False,
            'calendars': [{'id': 'birthdays', 'name': 'Birthdays', 'color': COLORS[5]}],
            'events': events, 'tasks': []}


@bp.get('/api/calendar')
def everything():
    """Every place with its calendars, events and tasks."""
    session, refused = hub_data.need_session('calendar')
    if refused:
        return refused
    places, has_own = _places(session)
    out, problems = [], []
    for place in places:
        data, error = hub_data.read(place, FILE)
        if data is None:
            problems.append(f'{place.name}: {error}')
            continue
        seen = view(data, place)
        if seen is None:
            continue
        out.append({'id': place.id, 'name': place.name, 'own': place.own, 'writable': place.writable,
                    **({'from': place.owner} if place.only else {}), **seen})
    out_birthdays = birthdays(session)
    if out_birthdays:
        out.append(out_birthdays)
    return jsonify({'places': out, 'has_own': has_own, 'problems': problems, 'colors': COLORS,
                    'today': date.today().isoformat()})


def _change(session: dict[str, Any], place_id: str, work: Callable[[dict[str, Any], hub_data.Place], tuple[Any, str]]):
    places, _ = _places(session)
    place = next((p for p in places if p.id == place_id), None)
    if not place:
        return jsonify({'error': 'This calendar is not yours to change.'}), 404
    if not place.writable:
        return jsonify({'error': f'You can only look at "{place.name}", not change it.'}), 403
    with hub_data.lock(place, FILE):
        data, error = hub_data.read(place, FILE)
        if data is None:
            return jsonify({'error': error}), 409
        seen = view(data, place)
        if seen is None:
            return jsonify({'error': 'This calendar is not shared with you any more.'}), 404
        data = clean(data, place._replace(name=place.owner, own=True) if place.only else place)
        result, problem = work(data, place)
        if problem:
            return jsonify({'error': problem}), 400
        error = hub_data.write(place, FILE, data)
        if error:
            return jsonify({'error': error}), 409
    calendars = [c for c in data['calendars'] if not place.only or c['id'] == place.only]
    return jsonify({'success': True, 'item': result, 'calendars': calendars})


def _upsert(items: list[dict[str, Any]], item: dict[str, Any], limit: int) -> str:
    item['updated'] = _stamp()
    for i, old in enumerate(items):
        if old.get('id') == item['id']:
            for key in ('uid', 'href'):   # how a phone knows it (hub_caldav.py)
                if old.get(key) and not item.get(key):
                    item[key] = old[key]
            items[i] = item
            return ''
    if len(items) >= limit:
        return 'There are too many already.'
    items.append(item)
    return ''


@bp.post('/api/calendar/item')
def save_item():
    """Make or change one event, task or calendar: {place, kind, item}."""
    session, refused = hub_data.need_session('calendar')
    if refused:
        return refused
    body = request.get_json(silent=True) or {}
    kind, raw = body.get('kind'), body.get('item')
    if kind not in ('event', 'task', 'calendar') or not isinstance(raw, dict):
        return jsonify({'error': 'Nothing to save.'}), 400

    def work(data: dict[str, Any], place: hub_data.Place) -> tuple[Any, str]:
        if place.only:
            if kind != 'event':
                return None, f'Only {place.owner} can change that.'
            if any(e.get('id') == raw.get('id') and e.get('calendar') != place.only for e in data['events']):
                return None, f'Only {place.owner} can change that.'
            item, problem = check_event({**raw, 'calendar': place.only}, [place.only])
            return (item, problem or _upsert(data['events'], item, MAX_EVENTS)) if item else (None, problem)
        if kind == 'event':
            item, problem = check_event(raw, [c['id'] for c in data['calendars']])
            return (item, problem or _upsert(data['events'], item, MAX_EVENTS)) if item else (None, problem)
        if kind == 'task':
            item, problem = check_task(raw)
            return (item, problem or _upsert(data['tasks'], item, MAX_TASKS)) if item else (None, problem)
        item, problem = check_calendar(raw)
        return (item, problem or _upsert(data['calendars'], item, MAX_CALENDARS)) if item else (None, problem)

    return _change(session, str(body.get('place') or ''), work)


def _own_calendar(session: dict[str, Any], calendar: str) -> bool:
    """Whether this is one of the person's own calendars (only those can be shared)."""
    place = None if session.get('role') == 'admin' else hub_data.own_place('calendar', session, hub_apps.load())
    if not place:
        return False
    data, _ = hub_data.read(place, FILE)
    return data is not None and any(c['id'] == calendar for c in clean(data, place)['calendars'])


def _sharing(session: dict[str, Any], calendar: str) -> dict[str, Any]:
    people = hub_data.people()
    entry = next((x for x in _load_shares() if x.get('owner') == session['user'] and x.get('calendar') == calendar), None)
    to = {name: v.get('access') for name, v in (entry or {}).get('to', {}).items()
          if (record := _person(name, people)) is not None and v.get('since') == _since(record)}
    return {'people': sorted(n for n in people if n != session['user'] and _person(n, people) is not None), 'to': to}


@bp.get('/api/calendar/sharing')
def sharing():
    """Who one of the person's own calendars is shared with: ?calendar=ID."""
    session, refused = hub_data.need_session('calendar')
    if refused:
        return refused
    calendar = str(request.args.get('calendar') or '')
    if not _own_calendar(session, calendar):
        return jsonify({'error': 'You can only share your own calendars.'}), 403
    return jsonify(_sharing(session, calendar))


@bp.post('/api/calendar/sharing')
def share_calendar():
    """{calendar, to: {name: 'read'|'write'}}; an empty `to` stops sharing."""
    session, refused = hub_data.need_session('calendar')
    if refused:
        return refused
    body = request.get_json(silent=True) or {}
    calendar, to = str(body.get('calendar') or ''), body.get('to')
    if not _own_calendar(session, calendar):
        return jsonify({'error': 'You can only share your own calendars.'}), 403
    people = hub_data.people()
    if not isinstance(to, dict) or len(to) > 100 or any(
            name == session['user'] or _person(str(name), people) is None or access not in ACCESS
            for name, access in to.items()):
        return jsonify({'error': 'Choose people who use Calendar here, and whether they may change it.'}), 400
    with _shares_lock:
        shares = [x for x in _load_shares()
                  if not (x.get('owner') == session['user'] and x.get('calendar') == calendar)]
        if to:
            shares.append({'owner': session['user'], 'calendar': calendar, 'to': {
                name: {'access': access, 'since': _since(people[name])} for name, access in to.items()}})
        _save_shares(shares)
    return jsonify(_sharing(session, calendar))


@bp.post('/api/calendar/leave')
def leave_calendar():
    """Takes a calendar someone shared with the person out of their list: {place}."""
    session, refused = hub_data.need_session('calendar')
    if refused:
        return refused
    place = str((request.get_json(silent=True) or {}).get('place') or '')
    with _shares_lock:
        shares = _load_shares()
        entry = next((x for x in shares if f"from:{x.get('owner')}:{x.get('calendar')}" == place
                      and session['user'] in x['to']), None)
        if not entry:
            return jsonify({'error': 'This calendar is not shared with you.'}), 404
        del entry['to'][session['user']]
        _save_shares([x for x in shares if x['to']])
    return jsonify({'success': True})


@bp.post('/api/calendar/delete')
def delete_item():
    """Delete one event, task or calendar (with its events): {place, kind, id}."""
    session, refused = hub_data.need_session('calendar')
    if refused:
        return refused
    body = request.get_json(silent=True) or {}
    kind, item_id = body.get('kind'), str(body.get('id') or '')
    if kind not in ('event', 'task', 'calendar'):
        return jsonify({'error': 'Nothing to delete.'}), 400

    def work(data: dict[str, Any], place: hub_data.Place) -> tuple[Any, str]:
        if place.only:
            if kind != 'event' or not any(e.get('id') == item_id and e.get('calendar') == place.only
                                          for e in data['events']):
                return None, f'Only {place.owner} can delete that.'
            data['events'] = [e for e in data['events'] if e.get('id') != item_id]
            return {'id': item_id}, ''
        if kind == 'calendar':
            if len(data['calendars']) < 2:
                return None, 'Keep at least one calendar here.'
            data['calendars'] = [c for c in data['calendars'] if c['id'] != item_id]
            data['events'] = [e for e in data['events'] if e.get('calendar') != item_id]
            if place.own:
                with _shares_lock:
                    _save_shares([x for x in _load_shares()
                                  if not (x.get('owner') == session['user'] and x.get('calendar') == item_id)])
        else:
            key = 'events' if kind == 'event' else 'tasks'
            data[key] = [e for e in data[key] if e.get('id') != item_id]
        return {'id': item_id}, ''

    return _change(session, str(body.get('place') or ''), work)
