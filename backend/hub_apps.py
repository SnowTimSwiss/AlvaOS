#!/usr/bin/env python3
"""AlvaOS Hub: which Hub apps are on, and who sees them.

The Hub is one address for the whole household (files_server.py, port 8090,
HTTPS 9443) with our own apps side by side. The admin turns each app on or
off in the admin pages (Hub) and chooses who sees it: everyone, or only some
people. The Hub server and WebDAV ask this module before they answer.

Where the apps keep data is part of the settings too (see docs/HUB.md):
personal data in each person's personal folder or, per app, on a pool of its
own (one share per person); which shared folders an app reads (Photos: photo
libraries); and the pool for caches such as thumbnails.

Settings live in /var/lib/alvaos/hub.json; both the admin backend and the
Hub server (same service account) read it. Without the file every app is on
for everyone (but Chat, which needs an AI service first, and Office, which installs its editor first, are off), personal data goes to the personal folder and caches stay on
the system disk, which is how Files behaved before the Hub.
"""

import json
import os
import re
from typing import Any, Iterable

SETTINGS_FILE = '/var/lib/alvaos/hub.json'
NAME = 'AlvaOS Hub'

# The Hub apps there are. `needs`: apps it is part of (Photos shows the
# pictures in the shared folders, so it needs Files). `personal`: the folder
# it keeps each person's own data in (None: it keeps none; a hidden folder
# for data not meant to be opened by hand); `libraries`: it also reads shared
# folders the admin marks; `models`: the admin chooses AI models for it;
# `off_at_first`: off until the admin turns it on (Chat needs an AI service
# first). Order = order in the bar.
APPS: list[dict[str, Any]] = [
    {'id': 'files', 'name': 'Files', 'icon': 'folder',
     'description': 'The shared folders in the browser: open, upload, share links, trash and previous versions.',
     'needs': [], 'personal': None, 'libraries': False},
    {'id': 'photos', 'name': 'Photos', 'icon': 'image',
     'description': 'Everyone\'s own photos and the family\'s photo libraries, newest first, by month.',
     'needs': ['files'], 'personal': 'Photos', 'libraries': True},
    {'id': 'calendar', 'name': 'Calendar', 'icon': 'calendar',
     'description': 'Everyone\'s own calendars and tasks, and family calendars in shared folders.',
     'needs': [], 'personal': '.alvaos/calendar', 'libraries': True},
    {'id': 'contacts', 'name': 'Contacts', 'icon': 'contact',
     'description': 'Everyone\'s address book, and shared ones for the household. Phones and computers sync them '
                    'by themselves (CardDAV).',
     'needs': [], 'personal': '.alvaos/contacts', 'libraries': True},
    {'id': 'media', 'name': 'Media', 'icon': 'music',
     'description': 'Everyone\'s own music, audiobooks and family videos, played from the shared folders.',
     'needs': ['files'], 'personal': None, 'libraries': False},
    {'id': 'chat', 'name': 'Chat', 'icon': 'message-circle',
     'description': 'Chat with an AI model, like ChatGPT. It cannot see or change anything on the NAS.',
     'needs': [], 'personal': '.alvaos/chat', 'libraries': False, 'models': True, 'off_at_first': True},
    # Edit documents, spreadsheets and presentations in Files (hub_office.py). No page of its own: a feature of Files.
    {'id': 'office', 'name': 'Office', 'icon': 'file-text', 'feature': True,
     'description': 'Edit documents, spreadsheets and presentations in the browser, right in Files. AlvaOS installs the editor (EuroOffice) by itself.',
     'needs': ['files'], 'personal': None, 'libraries': False, 'off_at_first': True},
]
CACHE_FOLDER = '.alvaos-hub'   # at the top of the cache pool, not shared
SHARE_NAME_RE = re.compile(r'^[A-Za-z0-9_-]{1,63}$')
MODEL_RE = re.compile(r'^[A-Za-z0-9._:/@+-]{1,120}$')
# A whole AI service ("home") or one model of it ("home/llama3.1"); see ai_assistant.py.
MODEL_REF_RE = re.compile(r'^[a-z0-9][a-z0-9-]{0,31}(/[A-Za-z0-9._:/@+-]{1,120})?$')
ACCESS_MODES = ('all', 'only', 'except')
MAX_REFS = 500
MAX_DAILY_LIMIT = 10000   # Chat: messages a person may send a day (0: no limit)
KEEP_DAYS = 30            # chats go after this many days without use, unless pinned or kept
MAX_KEEP_DAYS = 3650
APP_IDS = [a['id'] for a in APPS]
USER_RE = re.compile(r'^[a-z_][a-z0-9_-]{0,31}$')
STORE_ID_RE = re.compile(r'^[a-z0-9][a-z0-9_-]{0,63}$')

# Apps from the App Store (Docker, port of their own, their own sign-in) can
# be tiles in the Hub that open them. Off until the admin shows one.
STORE_STATE_FILE = '/var/lib/alvaos/apps_state.json'
CATALOG_FILES = ('/opt/alvaos/apps/catalog.json',
                 os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'apps', 'catalog.json'))


def load(path: str | None = None) -> dict[str, Any]:
    """{'apps': {id: {'enabled': bool, 'people': None or [names]}}}; None = everyone."""
    try:
        with open(path or SETTINGS_FILE) as f:
            raw = json.load(f)
    except (OSError, ValueError):
        raw = {}
    found = raw.get('apps') if isinstance(raw, dict) else None
    raw_apps: dict[str, Any] = found if isinstance(found, dict) else {}
    apps: dict[str, dict[str, Any]] = {}
    for app in APPS:
        item = raw_apps.get(app['id'])
        entry: dict[str, Any] = item if isinstance(item, dict) else {}
        people = entry.get('people')
        apps[app['id']] = {
            'enabled': bool(entry.get('enabled', not app.get('off_at_first'))),
            'people': sorted({str(p) for p in people if USER_RE.match(str(p))}) if isinstance(people, list) else None,
        }
        if app['personal']:
            apps[app['id']]['location'] = _clean_location(entry.get('location'))
        if app['libraries']:
            libs = entry.get('libraries')
            names = sorted({str(n) for n in libs if SHARE_NAME_RE.match(str(n))}) if isinstance(libs, list) else []
            # Photos has a default until the admin chooses (see libraries()): None means "not chosen".
            # An empty list without the mark is what older versions wrote by themselves.
            chosen = bool(names) or (isinstance(libs, list) and bool(entry.get('libraries_chosen')))
            apps[app['id']]['libraries'] = names if chosen or app['id'] != 'photos' else None
            if app['id'] == 'photos' and chosen:
                apps[app['id']]['libraries_chosen'] = True
        if app.get('models'):
            apps[app['id']].update(_clean_models(entry))
    raw_storage = raw.get('storage') if isinstance(raw, dict) else None
    storage: dict[str, Any] = raw_storage if isinstance(raw_storage, dict) else {}
    raw_store = raw.get('store') if isinstance(raw, dict) else None
    store: dict[str, dict[str, Any]] = {}
    for app_id, entry in (raw_store.items() if isinstance(raw_store, dict) else []):
        if STORE_ID_RE.match(str(app_id)) and isinstance(entry, dict):
            people = entry.get('people')
            store[str(app_id)] = {
                'shown': bool(entry.get('shown')),
                'embed': bool(entry.get('embed')),
                'people': sorted({str(p) for p in people if USER_RE.match(str(p))}) if isinstance(people, list) else None,
            }
    return {'apps': apps, 'storage': {'cache_pool': str(storage.get('cache_pool') or '')}, 'store': store}


def _clean_rule(raw: Any) -> dict[str, Any] | None:
    """Which models: {'mode': 'all' | 'only' | 'except', 'items': [service or service/model]}."""
    if not isinstance(raw, dict) or raw.get('mode') not in ACCESS_MODES:
        return None
    found = raw.get('items')
    items: list[Any] = found if isinstance(found, list) else []
    return {'mode': raw['mode'],
            'items': list(dict.fromkeys(str(i) for i in items if MODEL_REF_RE.match(str(i))))[:MAX_REFS]}


def _clean_models(entry: dict[str, Any]) -> dict[str, Any]:
    """Chat: the models for everyone, rules for single people (on top of the
    one for everyone), and after how many days unused chats go (0: never).
    Before beta-v0.4.0 it was a list of model names of the one AI service."""
    access = _clean_rule(entry.get('access'))
    if access is None:
        legacy = [str(m) for m in entry.get('models') or [] if MODEL_RE.match(str(m))] \
            if isinstance(entry.get('models'), list) else []
        access = {'mode': 'only', 'items': [f'main/{m}' for m in legacy]} if legacy else {'mode': 'all', 'items': []}
    found = entry.get('people_access')
    raw_people: dict[str, Any] = found if isinstance(found, dict) else {}
    people: dict[str, dict[str, Any]] = {}
    for person, raw in raw_people.items():
        rule = _clean_rule(raw)
        if USER_RE.match(str(person)) and rule:
            people[str(person)] = rule
    # Web search (when on in Settings › Assistant): None for everyone, or these people.
    who = entry.get('search_people')
    search_people = sorted({str(p) for p in who if USER_RE.match(str(p))}) if isinstance(who, list) else None
    days = entry.get('keep_days', KEEP_DAYS)
    limit = entry.get('daily_limit', 0)
    limit = limit if isinstance(limit, int) and not isinstance(limit, bool) and 0 <= limit <= MAX_DAILY_LIMIT else 0
    days = days if isinstance(days, int) and not isinstance(days, bool) and 0 <= days <= MAX_KEEP_DAYS else KEEP_DAYS
    return {'access': access, 'people_access': people, 'keep_days': days, 'search_people': search_people,
            'daily_limit': limit}


def _clean_location(raw: Any) -> dict[str, Any]:
    if isinstance(raw, dict) and raw.get('mode') == 'pool' and raw.get('pool_id'):
        limit = raw.get('limit_gb')
        return {'mode': 'pool', 'pool_id': str(raw['pool_id']),
                'limit_gb': limit if isinstance(limit, (int, float)) and limit > 0 else None}
    return {'mode': 'personal'}


def save(payload: dict[str, Any], known_people: Iterable[str], path: str | None = None,
         pools: dict[str, Any] | None = None, shares: Iterable[str] | None = None,
         store_ids: Iterable[str] | None = None) -> tuple[dict[str, Any] | None, str]:
    """Change apps and where they keep things:
    {'apps': {id: {'enabled', 'people', 'location', 'libraries', 'models'}}, 'storage': {'cache_pool'},
     'store': {app id: {'shown', 'people'}}}.
    `pools` (id -> pool), `shares` (names) and `store_ids` (installed apps with
    a page) are what may be chosen."""
    path = path or SETTINGS_FILE
    settings = load(path)
    known = set(known_people)
    pools = pools or {}
    share_names = set(shares or [])
    if not isinstance(payload, dict) or not (payload.get('apps') or payload.get('storage') or payload.get('store')):
        return None, 'Nothing to change.'
    changes = payload.get('apps') or {}
    if not isinstance(changes, dict):
        return None, 'Nothing to change.'
    for app_id, change in changes.items():
        if app_id not in APP_IDS or not isinstance(change, dict):
            return None, f'There is no Hub app "{app_id}".'
        app = next(a for a in APPS if a['id'] == app_id)
        entry = settings['apps'][app_id]
        if 'enabled' in change:
            entry['enabled'] = bool(change['enabled'])
        if 'people' in change:
            people = change['people']
            if people is None:
                entry['people'] = None
            elif isinstance(people, list):
                unknown = sorted({str(p) for p in people} - known)
                if unknown:
                    return None, f'There is no person called {", ".join(unknown)}.'
                if not people:
                    return None, 'Choose at least one person, or everyone.'
                entry['people'] = sorted({str(p) for p in people})
            else:
                return None, 'Choose everyone or a list of people.'
        if 'location' in change:
            if not app['personal']:
                return None, f'{app["name"]} keeps no data of its own.'
            location = change['location'] if isinstance(change['location'], dict) else {}
            if location.get('mode') == 'pool':
                if str(location.get('pool_id') or '') not in pools:
                    return None, 'Choose a storage pool.'
                limit = location.get('limit_gb')
                if limit not in (None, '', 0):
                    try:
                        limit = float(limit)
                    except (TypeError, ValueError):
                        return None, 'The limit is a number of GB.'
                    if limit <= 0:
                        return None, 'The limit is a number of GB.'
                entry['location'] = _clean_location({'mode': 'pool', 'pool_id': location['pool_id'],
                                                     'limit_gb': limit or None})
            elif location.get('mode') == 'personal':
                entry['location'] = {'mode': 'personal'}
            else:
                return None, 'Choose the personal folder or a storage pool.'
        if 'libraries' in change:
            if not app['libraries']:
                return None, f'{app["name"]} reads no shared folders.'
            libs = change['libraries']
            if not isinstance(libs, list) or not set(map(str, libs)) <= share_names:
                return None, 'Choose shared folders that exist.'
            entry['libraries'] = sorted({str(n) for n in libs})
            if app_id == 'photos':
                entry['libraries_chosen'] = True
        if any(k in change for k in ('access', 'people_access', 'keep_days', 'search_people', 'daily_limit')) \
                and not app.get('models'):
            return None, f'{app["name"]} uses no AI models.'
        if 'access' in change:
            rule = _clean_rule(change['access'])
            if rule is None or len(rule['items']) != len(set(map(str, change['access'].get('items') or []))):
                return None, 'Choose all models, only some, or all but some.'
            entry['access'] = rule
        if 'people_access' in change:
            if not isinstance(change['people_access'], dict):
                return None, 'Choose the models for each person.'
            rules = dict(entry.get('people_access') or {})
            for person, raw in change['people_access'].items():
                if str(person) not in known | {'admin'}:
                    return None, f'There is no person called {person}.'
                if raw is None:
                    rules.pop(str(person), None)    # the same as everyone
                    continue
                rule = _clean_rule(raw)
                if rule is None:
                    return None, 'Choose all models, only some, or all but some.'
                rules[str(person)] = rule
            entry['people_access'] = rules
        if 'search_people' in change:
            who = change['search_people']
            if who is None:
                entry['search_people'] = None
            elif isinstance(who, list):
                unknown = sorted({str(p) for p in who} - known - {'admin'})
                if unknown:
                    return None, f'There is no person called {", ".join(unknown)}.'
                entry['search_people'] = sorted({str(p) for p in who})
            else:
                return None, 'Choose everyone or a list of people for web search.'
        if 'daily_limit' in change:
            limit = change['daily_limit']
            if not isinstance(limit, int) or isinstance(limit, bool) or not 0 <= limit <= MAX_DAILY_LIMIT:
                return None, 'Choose how many messages each person may send a day.'
            entry['daily_limit'] = limit
        if 'keep_days' in change:
            days = change['keep_days']
            if not isinstance(days, int) or isinstance(days, bool) or not 0 <= days <= MAX_KEEP_DAYS:
                return None, 'Choose how long chats are kept.'
            entry['keep_days'] = days
    store_changes = payload.get('store') or {}
    if not isinstance(store_changes, dict):
        return None, 'Nothing to change.'
    for app_id, change in store_changes.items():
        if app_id not in set(store_ids or []) or not isinstance(change, dict):
            return None, f'There is no installed app "{app_id}" with a page to open.'
        entry = settings['store'].setdefault(app_id, {'shown': False, 'embed': False, 'people': None})
        if 'shown' in change:
            entry['shown'] = bool(change['shown'])
        if 'embed' in change:
            entry['embed'] = bool(change['embed'])
        if 'people' in change:
            people = change['people']
            if people is None:
                entry['people'] = None
            elif isinstance(people, list) and people:
                unknown = sorted({str(p) for p in people} - known)
                if unknown:
                    return None, f'There is no person called {", ".join(unknown)}.'
                entry['people'] = sorted({str(p) for p in people})
            else:
                return None, 'Choose everyone or at least one person.'
    storage = payload.get('storage')
    if isinstance(storage, dict) and 'cache_pool' in storage:
        pool_id = str(storage.get('cache_pool') or '')
        if pool_id and pool_id not in pools:
            return None, 'Choose a storage pool for the cache.'
        settings['storage']['cache_pool'] = pool_id
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = f'{path}.tmp'
    with open(tmp, 'w') as f:
        json.dump(settings, f, indent=1)
    os.replace(tmp, path)
    return settings, ''


def allowed(app_id: str, user: str, role: str = 'user', settings: dict[str, Any] | None = None) -> bool:
    """May this person use this app? The admin account may use every app that is on."""
    settings = settings or load()
    entry = settings['apps'].get(app_id)
    if not entry or not entry['enabled']:
        return False
    app = next(a for a in APPS if a['id'] == app_id)
    if not all(allowed(need, user, role, settings) for need in app['needs']):
        return False
    return role == 'admin' or entry['people'] is None or user in entry['people']


def visible(user: str, role: str = 'user', settings: dict[str, Any] | None = None) -> list[dict[str, Any]]:
    """The apps this person sees in the Hub, in bar order."""
    settings = settings or load()
    return [{'id': a['id'], 'name': a['name'], 'icon': a['icon'], 'feature': bool(a.get('feature'))}
            for a in APPS if allowed(a['id'], user, role, settings)]


def overview(settings: dict[str, Any] | None = None, shares: Iterable[Any] = ()) -> list[dict[str, Any]]:
    """Every app with its settings, for the admin pages. For apps that read
    shared folders, `libraries` is what they read now."""
    settings = settings or load()
    shares = list(shares)
    out = []
    for a in APPS:
        entry = {**{k: a[k] for k in ('id', 'name', 'icon', 'description', 'needs', 'personal', 'libraries')},
                 'models_choice': bool(a.get('models')), 'feature': bool(a.get('feature')),
                 **settings['apps'][a['id']]}
        if a['libraries']:
            entry['libraries_automatic'] = settings['apps'][a['id']].get('libraries') is None
            entry['libraries'] = libraries(a['id'], shares, settings)
        out.append(entry)
    return out


# ── Where things are ─────────────────────────────────────────────────────────

def app_share_name(app_id: str, user: str) -> str:
    """The share an app keeps one person's data in when it has a pool of its own."""
    return f'{user}-{app_id}'


# A shared folder with one of these in its name is a photo library until the admin changes the list.
PHOTO_NAMES = ('photo', 'foto', 'picture', 'bilder')


def libraries(app_id: str, shares: Iterable[Any], settings: dict[str, Any] | None = None) -> list[str]:
    """The shared folders an app reads. Photos: until the admin chooses, every
    shared folder for people (not someone's own) named like one for pictures.
    This only says where to look; who sees what is decided by each person's
    rights on the folder."""
    settings = settings or load()
    chosen = settings['apps'][app_id].get('libraries')
    if chosen is not None:
        return list(chosen)
    return sorted(str(s['name']) for s in shares
                  if isinstance(s, dict) and s.get('name') and s.get('protocol', 'smb') == 'smb'
                  and not s.get('personal_for') and not s.get('hub_for')
                  and any(word in str(s['name']).lower() for word in PHOTO_NAMES))


def own_folder(app_id: str, user: str, shares_state: dict[str, Any],
               settings: dict[str, Any] | None = None) -> tuple[str, str] | None:
    """(share name, folder in it) where an app keeps this person's own data,
    or None when there is no such place yet (no personal folder)."""
    settings = settings or load()
    app = next((a for a in APPS if a['id'] == app_id), None)
    if not app or not app['personal']:
        return None
    shares = [s for s in shares_state.values() if isinstance(s, dict)]
    if settings['apps'][app_id]['location']['mode'] == 'pool':
        name = app_share_name(app_id, user)
        found = next((s for s in shares if s.get('name') == name and s.get('hub_for') == user), None)
        return (name, '') if found else None
    personal = next((s for s in shares if s.get('personal_for') == user), None)
    return (str(personal['name']), app['personal']) if personal else None


def cache_dir(pools_state: dict[str, Any], settings: dict[str, Any] | None = None) -> str | None:
    """The folder for caches on the chosen pool, or None for the system disk."""
    settings = settings or load()
    pool = pools_state.get(settings['storage']['cache_pool']) if settings['storage']['cache_pool'] else None
    mount = str((pool or {}).get('mount_point') or '') if isinstance(pool, dict) else ''
    if not mount or mount == '/' or not os.path.ismount(mount):
        return None
    return os.path.join(mount, CACHE_FOLDER)


# ── Apps from the App Store ──────────────────────────────────────────────────

def _read_json(path: str) -> Any:
    try:
        with open(path) as f:
            return json.load(f)
    except (OSError, ValueError):
        return None


def store_apps(apps_state: dict[str, Any] | None = None, catalog: dict[str, Any] | None = None
               ) -> list[dict[str, Any]]:
    """Installed App Store apps that have a page in the browser: id, name,
    the port it is on (the one chosen at install, else the catalog's) and
    the path to open. Apps added as a compose file have no known page."""
    if apps_state is None:
        apps_state = _read_json(STORE_STATE_FILE)
    if catalog is None:
        catalog = next((c for c in (_read_json(p) for p in CATALOG_FILES) if isinstance(c, dict)), {})
    found = []
    for app_id, state in sorted((apps_state or {}).items()):
        entry = catalog.get(app_id) if isinstance(catalog, dict) else None
        if not STORE_ID_RE.match(str(app_id)) or not isinstance(entry, dict) or not isinstance(state, dict) \
                or entry.get('internal'):
            continue
        raw_schema = entry.get('config_schema')
        schema: dict[str, Any] = raw_schema if isinstance(raw_schema, dict) else {}
        web = next((p for p in schema.get('ports') or [] if isinstance(p, dict)
                    and re.search(r'\b(web|ui)\b', str(p.get('description', '')).lower())), None)
        if not web:
            continue
        raw_chosen = state.get('port_mappings')
        chosen: dict[Any, Any] = raw_chosen if isinstance(raw_chosen, dict) else {}
        try:
            port = int(str(chosen.get(str(web.get('internal')), chosen.get(web.get('internal'), web.get('external')))))
        except (TypeError, ValueError):
            continue
        path = str(schema.get('webui_path') or entry.get('webui_path') or '/')
        if not 1 <= port <= 65535 or not re.match(r'^/[A-Za-z0-9._~/-]*$', path):
            continue
        found.append({'id': app_id, 'name': str(entry.get('name') or state.get('name') or app_id)[:40],
                      'port': port, 'path': path})
    return found


def store_overview(settings: dict[str, Any] | None = None, apps: list[dict[str, Any]] | None = None
                   ) -> list[dict[str, Any]]:
    """Every installed app with a page, and whether the Hub shows it to whom."""
    settings = settings or load()
    apps = store_apps() if apps is None else apps
    return [{**a, 'embed': False, **settings['store'].get(a['id'], {'shown': False, 'people': None})} for a in apps]


def store_tiles(user: str, role: str = 'user', settings: dict[str, Any] | None = None,
                apps: list[dict[str, Any]] | None = None) -> list[dict[str, Any]]:
    """The App Store apps this person sees as tiles in the Hub."""
    out = []
    for app in store_overview(settings, apps):
        if app['shown'] and (role == 'admin' or app['people'] is None or user in app['people']):
            tile = {k: app[k] for k in ('id', 'name', 'port', 'path')}
            if app.get('embed'):
                # Opens in the Hub's window, through the proxy of embed_proxy.py.
                import embed_proxy
                tile['embed_port'] = embed_proxy.embed_port(app['port'])
            out.append(tile)
    return out


def embed_targets(settings: dict[str, Any] | None = None, apps: list[dict[str, Any]] | None = None) -> dict[int, int]:
    """{port of the proxy: port of the app} for the apps shown in the Hub's window."""
    import embed_proxy
    out = {}
    for app in store_overview(settings, apps):
        port = embed_proxy.embed_port(app['port'])
        if app['shown'] and app.get('embed') and port:
            out[port] = app['port']
    # The editor of Office is an app of its own that people reach only through this proxy.
    ds = office_port(settings)
    ds_embed = embed_proxy.embed_port(ds) if ds else None
    if ds and ds_embed:
        out[ds_embed] = ds
    return out


def office_port(settings: dict[str, Any] | None = None, apps_state: dict[str, Any] | None = None) -> int | None:
    """The port of the Document Server, when Office is on and the editor is installed, else None."""
    import hub_office
    settings = settings or load()
    entry = settings['apps'].get('office')
    if not entry or not entry['enabled']:
        return None
    state = (apps_state if apps_state is not None else _read_json(STORE_STATE_FILE)).get(hub_office.DS_APP_ID)
    return hub_office.DS_PORT if isinstance(state, dict) else None
