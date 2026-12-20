#!/usr/bin/env python3
"""Chat in the AlvaOS Hub: talk to an AI model, like ChatGPT.

Only a chat: no tools, nothing on the NAS is read or changed (that is the
assistant in the admin pages, ai_assistant.py, a different thing). It uses
the AI services set up in Settings › Assistant (address, key, models); keys never
leave the NAS. On the Hub page the admin chooses which models Chat offers
(all, only some, all but some; whole services or single models), and may
narrow that further for single people.

Each person's chats are files in their own place (hub_data.py), by default
".alvaos/chat/" in their personal folder: chats.json (the list) and
chat-<id>.json per chat. Chats not used for 30 days (the admin can change
it) go, unless pinned or kept. A private chat is never written anywhere:
the page sends what was said so far with each message.

Answers stream to the page as lines of JSON: {"chat": {...}} first, then
{"r": "..."} (thinking) and {"t": "..."} (the answer) as they come, and
{"done": true} or {"error": "..."} at the end.
"""

import json
import os
import re
import secrets
import threading
import time
from datetime import datetime, timedelta, UTC
from typing import Any, Callable, Iterator

from flask import Blueprint, Response, jsonify, request

import ai_assistant
import files_manager
import hub_apps
import hub_data
import web_search
from common import StateFileError, read_json_state, write_json_atomic

bp = Blueprint('hub_chat', __name__)

INDEX = 'chats.json'
ID_RE = re.compile(r'^[A-Za-z0-9_-]{6,40}$')
EFFORTS = ('low', 'medium', 'high')
MAX_CHATS = 2000
MAX_MESSAGE = 32000
MAX_CONTEXT_MESSAGES = 40
# Pictures in a message, for models that can read them: data URLs the page made smaller.
IMAGE_RE = re.compile(r'^data:image/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/]+={0,2}$')
MAX_IMAGES = 4                 # in one message
MAX_IMAGE_CHARS = 3_000_000    # one picture as a data URL (about 2 MB)
IMAGES_IN_CONTEXT = 4          # pictures of the last messages that are sent again with a question
# Files in a message (PDF, Office, text): their words, read on the NAS as the person (files_ops.text_of).
MAX_FILES = 3
MAX_FILE_CHARS = 100_000
MAX_FILE_BYTES = 20 * 1024 ** 2
USAGE_FILE = '/var/lib/alvaos/chat_usage.json'   # messages per person today, for the daily limit
_usage_lock = threading.Lock()
SYSTEM_PROMPT = ('You are a helpful assistant. Answer in the language of the question. Use Markdown where it '
                 'helps (lists, code blocks, tables). Today is {today}.')


def clean_images(raw: Any) -> tuple[list[str], str]:
    """The pictures of a message, or why not."""
    if raw in (None, []):
        return [], ''
    if not isinstance(raw, list) or len(raw) > MAX_IMAGES:
        return [], f'Add up to {MAX_IMAGES} pictures to a message.'
    out = []
    for item in raw:
        if not isinstance(item, str) or len(item) > MAX_IMAGE_CHARS or not IMAGE_RE.match(item):
            return [], 'A picture could not be used (PNG, JPEG, WebP or GIF, up to about 2 MB).'
        out.append(item)
    return out, ''


def clean_files(raw: Any) -> tuple[list[dict[str, str]], str]:
    """The files of a message as {name, text}, or why not."""
    if raw in (None, []):
        return [], ''
    if not isinstance(raw, list) or len(raw) > MAX_FILES:
        return [], f'Add up to {MAX_FILES} files to a message.'
    out = []
    for item in raw:
        if not isinstance(item, dict) or not isinstance(item.get('name'), str) or not isinstance(item.get('text'), str):
            return [], 'A file could not be used.'
        name = re.sub(r'[\x00-\x1f/\\]', ' ', item['name']).strip()[:120] or 'file'
        out.append({'name': name, 'text': item['text'][:MAX_FILE_CHARS]})
    return out, ''


def _with_files(text: str, files: list[dict[str, str]]) -> str:
    """The message for the model: each file's words before the question, marked as a file."""
    parts = [f'File "{f.get("name", "")}":\n<<<\n{f.get("text", "")}\n>>>' for f in files]
    return '\n\n'.join(parts + ([text] if text else []))


def model_messages(history: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """What was said, for the model: the pictures of the last few messages go along
    (OpenAI's content parts), older ones are only named, so a long chat stays small."""
    recent = history[-MAX_CONTEXT_MESSAGES:]
    left = IMAGES_IN_CONTEXT
    with_pictures: set[int] = set()
    for i in range(len(recent) - 1, -1, -1):
        if recent[i].get('images') and left > 0:
            with_pictures.add(i)
            left -= len(recent[i]['images'])
    out = []
    for i, m in enumerate(recent):
        if m.get('role') not in ('user', 'assistant'):
            continue
        found = m.get('files')
        files: list = found if isinstance(found, list) else []
        text = _with_files(str(m.get('content') or ''), [f for f in files if isinstance(f, dict)])
        images = m.get('images') if isinstance(m.get('images'), list) else []
        if images and i in with_pictures:
            parts: list[dict[str, Any]] = [{'type': 'text', 'text': text}] if text else []
            parts += [{'type': 'image_url', 'image_url': {'url': url}} for url in images]
            out.append({'role': m['role'], 'content': parts})
        else:
            note = f' [{len(images)} picture{"s" if len(images) != 1 else ""} sent earlier]' if images else ''
            out.append({'role': m['role'], 'content': text + note})
    return out


def _today() -> str:
    return datetime.now().strftime('%Y-%m-%d')


def used_today(user: str) -> int:
    try:
        data = read_json_state(USAGE_FILE, {})
    except StateFileError:
        return 0
    entry = data.get(user) if isinstance(data, dict) else None
    return int(entry.get('count') or 0) if isinstance(entry, dict) and entry.get('day') == _today() else 0


def take_message(user: str, limit: int) -> bool:
    """Count one message of this person today; False when the day's limit is reached (0: no limit)."""
    with _usage_lock:
        try:
            data = read_json_state(USAGE_FILE, {})
        except StateFileError:
            data = {}
        data = data if isinstance(data, dict) else {}
        today = _today()
        entry = data.get(user)
        count = int(entry.get('count') or 0) if isinstance(entry, dict) and entry.get('day') == today else 0
        if limit and count >= limit:
            return False
        data = {k: v for k, v in data.items() if isinstance(v, dict) and v.get('day') == today}
        data[user] = {'day': today, 'count': count + 1}
        os.makedirs(os.path.dirname(USAGE_FILE), exist_ok=True)
        write_json_atomic(USAGE_FILE, data, mode=0o600)
    return True


def _stamp() -> str:
    return datetime.now(UTC).isoformat(timespec='seconds')


def _chat_file(chat_id: str) -> str:
    return f'chat-{chat_id}.json'


# Models that refused to think although the service said they could: no
# "Think" for them any more (until the Hub restarts).
_cannot_think: set = set()


def catalog(ai: dict[str, Any] | None = None) -> list[dict[str, Any]]:
    """Every model of every AI service AlvaOS can talk to."""
    ai = ai or ai_assistant.load_settings()
    return [{'id': f"{c['id']}/{m}", 'model': m, 'service': c['name'], 'connection': c['id'],
             'thinking': 'none' if f"{c['id']}/{m}" in _cannot_think else ai_assistant.thinking_of(c, m)}
            for c in ai['connections'] if ai_assistant.usable(c) for m in c['models']]


def _apply(items: list[dict[str, Any]], rule: dict[str, Any]) -> list[dict[str, Any]]:
    refs = set(rule.get('items') or [])

    def listed(item: dict[str, Any]) -> bool:
        return item['connection'] in refs or item['id'] in refs
    if rule.get('mode') == 'only':
        return [i for i in items if listed(i)]
    if rule.get('mode') == 'except':
        return [i for i in items if not listed(i)]
    return items


def offered(user: str, ai: dict[str, Any] | None = None,
            hub: dict[str, Any] | None = None) -> tuple[list[dict[str, Any]], str]:
    """The models this person may choose, and why there are none ('' when there are)."""
    ai = ai or ai_assistant.load_settings()
    entry = (hub or hub_apps.load())['apps']['chat']
    every = catalog(ai)
    if not every:
        if not any(ai_assistant.usable(c) for c in ai['connections']):
            return [], 'No AI service is set up yet. Ask the person who looks after the NAS (Settings › Assistant).'
        return [], 'The AI service has no models yet. Ask the person who looks after the NAS (Settings › Assistant).'
    items = _apply(every, entry['access'])
    if user in entry['people_access']:
        items = _apply(items, entry['people_access'][user])
    return items, '' if items else 'No model is open to you. Ask the person who looks after the NAS.'


def may_search(user: str, ai: dict[str, Any] | None = None, hub: dict[str, Any] | None = None) -> bool:
    """Web search is on (Settings › Assistant) and open to this person (Hub page)."""
    ai = ai or ai_assistant.load_settings()
    if not ai.get('search', {}).get('enabled'):
        return False
    people = (hub or hub_apps.load())['apps']['chat'].get('search_people')
    return people is None or user in people


def search_query(service: dict[str, Any], model: str, history: list[dict[str, Any]], text: str,
                 post: Callable[..., Any] | None = None) -> str:
    """What to search for. A follow-up ("and tomorrow?") needs the chat
    before it: then the model writes the query; else the question is it."""
    if not any(m.get('role') == 'assistant' for m in history):
        return text
    if post is None:
        import requests
        post = requests.post
    said = '\n'.join(f"{m['role']}: {str(m.get('content') or '')[:600]}" for m in history[-6:]
                     if m.get('role') in ('user', 'assistant'))
    headers = {'Content-Type': 'application/json'}
    if service.get('api_key'):
        headers['Authorization'] = f"Bearer {service['api_key']}"
    body = {'model': model, 'stream': False, 'temperature': 0, 'messages': [
        {'role': 'system', 'content': 'Write one short web search query (at most 12 words) that finds what the '
                                      'last user message asks, using the chat for context. Only the query.'},
        {'role': 'user', 'content': f'{said}\nuser: {text}'}]}
    if service['provider'].startswith('ollama'):
        body['reasoning_effort'] = 'none'
    try:
        res = post(service['base_url'].rstrip('/') + '/chat/completions', headers=headers, json=body, timeout=(10, 30))
        content = str((((res.json().get('choices') or [{}])[0] or {}).get('message') or {}).get('content') or '')
    except Exception:  # noqa: BLE001 - then the question itself
        return text
    lines = re.sub(r'<think>.*?</think>', '', content, flags=re.S).strip().strip('"').splitlines()
    return (lines[0].strip() if lines and lines[0].strip() else text)[:web_search.MAX_QUERY]


def summary() -> dict[str, Any]:
    """For the admin's Hub page: the services and their models, without keys."""
    from urllib.parse import urlparse
    ai = ai_assistant.load_settings()
    services = [{'id': c['id'], 'name': c['name'], 'host': urlparse(c['base_url']).netloc,
                 'ready': ai_assistant.usable(c), 'models': c['models']} for c in ai['connections']]
    return {'ready': bool(catalog(ai)), 'services': services, 'search': bool(ai.get('search', {}).get('enabled'))}


def title_for(message: str) -> str:
    words = re.sub(r'\s+', ' ', message).strip()
    return words if len(words) <= 60 else words[:57].rsplit(' ', 1)[0] + '…'


def _own(session: dict[str, Any]) -> hub_data.Place | None:
    return hub_data.own_place('chat', session)


NO_PLACE = ('You have no personal folder yet, so your chats have nowhere to go. '
            'Ask the person who looks after the NAS to make you one.')


def _row(chat: dict[str, Any]) -> dict[str, Any]:
    return {k: chat.get(k) for k in ('id', 'title', 'created', 'updated', 'model', 'pinned', 'kept')}


def _expire(place: hub_data.Place, days: int) -> None:
    """Chats not used for `days` go, unless pinned or kept."""
    if days <= 0:
        return
    cutoff = (datetime.now(UTC) - timedelta(days=days)).isoformat(timespec='seconds')
    with hub_data.lock(place, INDEX):
        index, _ = hub_data.read(place, INDEX)
        rows = [c for c in (index or {}).get('chats') or [] if isinstance(c, dict)]
        old = [c for c in rows if not c.get('pinned') and not c.get('kept')
               and str(c.get('updated') or c.get('created') or '') < cutoff]
        if not old or index is None:
            return
        if hub_data.write(place, INDEX, {'chats': [c for c in rows if c not in old]}):
            return
        for c in old:
            if ID_RE.match(str(c.get('id'))):
                hub_data.delete(place, _chat_file(str(c['id'])))


@bp.get('/api/chat')
def overview():
    """The models to choose from, and this person's chats, newest first."""
    session, refused = hub_data.need_session('chat')
    if refused:
        return refused
    hub = hub_apps.load()
    items, problem = offered(session['user'], hub=hub)
    days = hub['apps']['chat']['keep_days']
    place = _own(session)
    chats: list[dict[str, Any]] = []
    if place:
        _expire(place, days)
        index, error = hub_data.read(place, INDEX)
        if index is None:
            problem = problem or error
        else:
            chats = [c for c in index.get('chats') or [] if isinstance(c, dict) and ID_RE.match(str(c.get('id')))]
    else:
        problem = problem or NO_PLACE
    chats.sort(key=lambda c: str(c.get('updated') or ''), reverse=True)
    return jsonify({'models': [{k: i[k] for k in ('id', 'model', 'service', 'thinking')} for i in items],
                    'chats': chats, 'problem': problem, 'keep_days': days,
                    'search': may_search(session['user'], hub=hub),
                    'limit': {'per_day': hub['apps']['chat']['daily_limit'], 'used': used_today(session['user'])}})


@bp.get('/api/chat/<chat_id>')
def one(chat_id: str):
    session, refused = hub_data.need_session('chat')
    if refused:
        return refused
    place = _own(session)
    if not place or not ID_RE.match(chat_id):
        return jsonify({'error': 'This chat is not there.'}), 404
    chat, error = hub_data.read(place, _chat_file(chat_id))
    if chat is None:
        return jsonify({'error': error}), 409
    if not chat:
        return jsonify({'error': 'This chat is not there (any more).'}), 404
    return jsonify(chat)


def _save(place: hub_data.Place, chat: dict[str, Any]) -> str:
    """The chat's file, and its line in the list."""
    error = hub_data.write(place, _chat_file(chat['id']), chat)
    if error:
        return error
    with hub_data.lock(place, INDEX):
        index, error = hub_data.read(place, INDEX)
        if index is None:
            return error
        rows = [c for c in index.get('chats') or [] if isinstance(c, dict) and c.get('id') != chat['id']]
        rows.append(_row(chat))
        rows.sort(key=lambda c: str(c.get('updated') or ''), reverse=True)
        return hub_data.write(place, INDEX, {'chats': rows[:MAX_CHATS]})


@bp.post('/api/chat/<chat_id>/rename')
def rename(chat_id: str):
    session, refused = hub_data.need_session('chat')
    if refused:
        return refused
    title = str((request.get_json(silent=True) or {}).get('title') or '').strip()[:120]
    place = _own(session)
    if not place or not ID_RE.match(chat_id):
        return jsonify({'error': 'This chat is not there.'}), 404
    if not title:
        return jsonify({'error': 'Give the chat a name.'}), 400
    with hub_data.lock(place, _chat_file(chat_id)):
        chat, error = hub_data.read(place, _chat_file(chat_id))
        if not chat:
            return jsonify({'error': error or 'This chat is not there (any more).'}), 404
        chat['title'] = title
        error = _save(place, chat)
    return (jsonify({'error': error}), 409) if error else jsonify({'success': True, 'title': title})


@bp.post('/api/chat/<chat_id>/delete')
def delete(chat_id: str):
    session, refused = hub_data.need_session('chat')
    if refused:
        return refused
    place = _own(session)
    if not place or not ID_RE.match(chat_id):
        return jsonify({'error': 'This chat is not there.'}), 404
    with hub_data.lock(place, INDEX):
        index, error = hub_data.read(place, INDEX)
        if index is None:
            return jsonify({'error': error}), 409
        rows = [c for c in index.get('chats') or [] if isinstance(c, dict) and c.get('id') != chat_id]
        error = hub_data.write(place, INDEX, {'chats': rows}) or hub_data.delete(place, _chat_file(chat_id))
    return (jsonify({'error': error}), 409) if error else jsonify({'success': True})


def _flag(chat_id: str, key: str):
    session, refused = hub_data.need_session('chat')
    if refused:
        return refused
    on = bool((request.get_json(silent=True) or {}).get(key))
    place = _own(session)
    if not place or not ID_RE.match(chat_id):
        return jsonify({'error': 'This chat is not there.'}), 404
    with hub_data.lock(place, _chat_file(chat_id)):
        chat, error = hub_data.read(place, _chat_file(chat_id))
        if not chat:
            return jsonify({'error': error or 'This chat is not there (any more).'}), 404
        chat[key] = on
        error = _save(place, chat)
    return (jsonify({'error': error}), 409) if error else jsonify({'success': True, key: on})


@bp.post('/api/chat/<chat_id>/pin')
def pin(chat_id: str):
    """Pinned: on top of the list, and never deleted by itself."""
    return _flag(chat_id, 'pinned')


@bp.post('/api/chat/<chat_id>/keep')
def keep(chat_id: str):
    """Kept: stays where it is in the list, and is never deleted by itself."""
    return _flag(chat_id, 'kept')


@bp.post('/api/chat/burn')
def burn():
    """The flame: every chat goes at once, except pinned and kept ones unless `everything`."""
    session, refused = hub_data.need_session('chat')
    if refused:
        return refused
    everything = bool((request.get_json(silent=True) or {}).get('everything'))
    place = _own(session)
    if not place:
        return jsonify({'error': NO_PLACE}), 409
    with hub_data.lock(place, INDEX):
        index, error = hub_data.read(place, INDEX)
        if index is None:
            return jsonify({'error': error}), 409
        rows = [c for c in index.get('chats') or [] if isinstance(c, dict)]
        stay = [] if everything else [c for c in rows if c.get('pinned') or c.get('kept')]
        gone = [c for c in rows if c not in stay]
        error = hub_data.write(place, INDEX, {'chats': stay})
        if not error:
            for c in gone:
                if ID_RE.match(str(c.get('id'))):
                    hub_data.delete(place, _chat_file(str(c['id'])))
    return (jsonify({'error': error}), 409) if error else jsonify({'success': True, 'deleted': len(gone),
                                                                    'stayed': len(stay)})


# ── Talking to the model ─────────────────────────────────────────────────────

class ThinkSplitter:
    """Some models write their thinking into the answer as <think>…</think>;
    this sends that part to the thinking instead."""

    OPEN, CLOSE = '<think>', '</think>'

    def __init__(self) -> None:
        self.state = 'start'   # start → (think →) answer
        self.buffer = ''

    def feed(self, text: str) -> list[tuple[str, str]]:
        self.buffer += text
        out: list[tuple[str, str]] = []
        if self.state == 'start':
            head = self.buffer.lstrip()
            if head.startswith(self.OPEN):
                self.state, self.buffer = 'think', head[len(self.OPEN):]
            elif self.OPEN.startswith(head):
                return out   # could still become <think>
            else:
                self.state = 'answer'
        if self.state == 'think':
            end = self.buffer.find(self.CLOSE)
            if end < 0:
                keep = len(self.CLOSE) - 1   # the end tag may come in pieces
                if len(self.buffer) > keep:
                    out.append(('r', self.buffer[:-keep]))
                    self.buffer = self.buffer[-keep:]
                return out
            if end:
                out.append(('r', self.buffer[:end]))
            self.state, self.buffer = 'answer', self.buffer[end + len(self.CLOSE):].lstrip('\n')
        if self.state == 'answer' and self.buffer:
            out.append(('t', self.buffer))
            self.buffer = ''
        return out

    def flush(self) -> list[tuple[str, str]]:
        rest, self.buffer = self.buffer, ''
        return [('r' if self.state == 'think' else 't', rest)] if rest else []


def _error_text(res: Any, service: dict[str, Any], model: str) -> str:
    detail = ''
    try:
        body = res.json()
        detail = str((body.get('error') or {}).get('message') if isinstance(body.get('error'), dict)
                     else body.get('error') or '')
    except Exception:  # noqa: BLE001 - any body
        detail = str(getattr(res, 'text', ''))[:200]
    if res.status_code == 401:
        return 'The AI service does not accept its key. Ask the person who looks after the NAS.'
    if res.status_code == 404 and 'model' in detail.lower():
        return f'The AI service does not know the model "{model}".'
    return f'The AI service answered {res.status_code}{": " + detail if detail else ""}'


def _open(service: dict[str, Any], model: str, messages: list[dict[str, str]], reasoning: bool, effort: str,
          post: Callable[..., Any]) -> tuple[Any, str, bool]:
    """The streaming answer, or why not. Tries again without the thinking
    setting when the service or model does not know it."""
    headers = {'Content-Type': 'application/json'}
    if service.get('api_key'):
        headers['Authorization'] = f"Bearer {service['api_key']}"
    # include_usage: the last piece says how many tokens the answer took (shown under it).
    body: dict[str, Any] = {'model': model, 'messages': messages, 'stream': True,
                            'stream_options': {'include_usage': True}}
    if reasoning:
        body['reasoning_effort'] = effort
    elif service['provider'].startswith('ollama'):
        body['reasoning_effort'] = 'none'   # Ollama: do not think first
    url = service['base_url'].rstrip('/') + '/chat/completions'
    dropped_thinking = False
    for _attempt in (1, 2, 3):
        try:
            res = post(url, headers=headers, json=body, stream=True, timeout=(15, 300))
        except Exception as e:  # noqa: BLE001 - requests raises many kinds
            if 'Timeout' in type(e).__name__:
                return None, 'The AI service took too long to answer.', False
            return None, f'The NAS cannot reach the AI service at {service["base_url"]}.', False
        if res.status_code < 400:
            return res, '', dropped_thinking and reasoning
        text = _error_text(res, service, model)
        if 'stream_options' in body and res.status_code in (400, 422) and re.search(r'stream_options|include_usage', text, re.I):
            del body['stream_options']      # a service that does not know it: the answer without a count
            continue
        if 'reasoning_effort' in body and res.status_code in (400, 422) \
                and re.search(r'reason|think|effort|unknown|unrecognized|extra', text, re.I):
            del body['reasoning_effort']
            dropped_thinking = True
            continue
        return None, text, False
    return None, 'The AI service did not answer.', False


def stream_answer(service: dict[str, Any], model: str, history: list[dict[str, Any]], reasoning: bool,
                  effort: str, post: Callable[..., Any] | None = None,
                  found: str = '') -> Iterator[tuple[str, str]]:
    """('r' | 't' | 'note' | 'error', text) as the model answers. `found`:
    web search results, given just before the last question."""
    if post is None:
        import requests
        post = requests.post
    messages = [{'role': 'system', 'content': SYSTEM_PROMPT.format(today=datetime.now().strftime('%A, %d %B %Y'))}]
    messages += model_messages(history)
    if found:
        messages.insert(len(messages) - 1, {'role': 'system', 'content': found})
    res, error, no_thinking = _open(service, model, messages, reasoning, effort, post)
    if res is None:
        yield 'error', error
        return
    if no_thinking:
        yield 'note', 'This model answers without thinking first.'
    splitter = ThinkSplitter()
    try:
        # Bytes, decoded as UTF-8 by us: with decode_unicode the answer came out as Latin-1 when the service
        # sent "text/event-stream" without a charset, and every umlaut turned into two odd characters.
        for raw in res.iter_lines():
            line = raw.decode('utf-8', 'replace') if isinstance(raw, bytes) else raw
            if not line or not line.startswith('data:'):
                continue
            payload = line[5:].strip()
            if payload == '[DONE]':
                break
            try:
                chunk = json.loads(payload)
            except ValueError:
                continue
            if chunk.get('error'):
                err = chunk['error']
                yield 'error', str(err.get('message') if isinstance(err, dict) else err)
                return
            usage = chunk.get('usage')
            if isinstance(usage, dict) and isinstance(usage.get('completion_tokens'), int):
                yield 'usage', json.dumps({'in': int(usage.get('prompt_tokens') or 0), 'out': usage['completion_tokens']})
            delta = ((chunk.get('choices') or [{}])[0] or {}).get('delta') or {}
            thinking = delta.get('reasoning_content') or delta.get('reasoning')
            if thinking:
                yield 'r', str(thinking)
            if delta.get('content'):
                yield from splitter.feed(str(delta['content']))
        yield from splitter.flush()
    finally:
        res.close()


def _private_history(raw: Any) -> list[dict[str, Any]]:
    """What was said so far in a private chat, as the page sends it."""
    out = []
    for m in (raw if isinstance(raw, list) else [])[-MAX_CONTEXT_MESSAGES:]:
        if isinstance(m, dict) and m.get('role') in ('user', 'assistant'):
            files, _ = clean_files(m.get('files'))        # a private chat keeps its files only in the page
            out.append({'role': m['role'], 'content': str(m.get('content') or '')[:MAX_MESSAGE * 2],
                        **({'files': files} if files else {})})
    return out


@bp.post('/api/chat/read-file')
def read_file():
    """The words of a file the person adds to a message (?name=, the file as the body). Read by the
    helper as the person, so a crafted PDF reaches no more than they can anyway."""
    session, refused = hub_data.need_session('chat')
    if refused:
        return refused
    name = str(request.args.get('name') or '')
    if not name or len(name) > 255 or (request.content_length or 0) > MAX_FILE_BYTES:
        return jsonify({'error': 'Choose a file of up to 20 MB.'}), 400
    result, error = files_manager.pipe_helper(['files-text-of', name], request.stream,
                                              user=hub_data.as_user(session))
    if result is None:
        return jsonify({'error': error or 'The file could not be read.'}), 400
    return jsonify({'name': name, 'text': str(result.get('text') or ''), 'cut': bool(result.get('cut'))})


@bp.post('/api/chat/send')
def send():
    """A message into a chat (a new one without `chat`), the answer streamed.
    With `private` nothing is kept: the page sends `history` itself."""
    session, refused = hub_data.need_session('chat')
    if refused:
        return refused
    body = request.get_json(silent=True) or {}
    text = str(body.get('message') or '').strip()
    images, problem = clean_images(body.get('images'))
    files, file_problem = clean_files(body.get('files'))
    if problem or file_problem:
        return jsonify({'error': problem or file_problem}), 400
    if not text and not images and not files:
        return jsonify({'error': 'Type a message.'}), 400
    if len(text) > MAX_MESSAGE:
        return jsonify({'error': 'That message is too long.'}), 400
    ai = ai_assistant.load_settings()
    items, problem = offered(session['user'], ai=ai)
    if problem:
        return jsonify({'error': problem}), 409
    wanted = str(body.get('model') or items[0]['id'])
    item = next((i for i in items if i['id'] == wanted), None)
    if item is None:
        return jsonify({'error': 'Choose one of the models.'}), 400
    conn = next(c for c in ai['connections'] if c['id'] == item['connection'])
    service = {k: conn[k] for k in ('provider', 'base_url', 'api_key')}
    model = item['model']
    # Thinking only where the model can; how hard only where it can be told.
    reasoning = bool(body.get('reasoning')) and item['thinking'] != 'none'
    effort = str(body.get('effort') or 'medium')
    effort = effort if effort in EFFORTS and item['thinking'] == 'effort' else 'medium'
    private = bool(body.get('private'))
    search = bool(body.get('search')) and may_search(session['user'], ai=ai)

    place = None if private else _own(session)
    if not private and not place:
        return jsonify({'error': NO_PLACE}), 409
    chat_id = '' if private else str(body.get('chat') or '')
    if private:
        chat: dict[str, Any] = {'id': '', 'title': title_for(text or (files[0]['name'] if files else 'A picture')), 'messages': _private_history(body.get('history'))}
    elif chat_id:
        if not ID_RE.match(chat_id) or place is None:
            return jsonify({'error': 'This chat is not there.'}), 404
        found, error = hub_data.read(place, _chat_file(chat_id))
        if found is None:
            return jsonify({'error': error}), 409
        if not found:
            return jsonify({'error': 'This chat is not there (any more).'}), 404
        chat = found
    else:
        chat_id = secrets.token_urlsafe(9)
        chat = {'id': chat_id, 'title': title_for(text or (files[0]['name'] if files else 'A picture')), 'created': _stamp(), 'messages': []}
    limit = hub_apps.load()['apps']['chat']['daily_limit']
    if not take_message(session['user'], limit):
        return jsonify({'error': f'You have sent {limit} messages today, as many as you may. '
                                 'Chat works again tomorrow; the person who looks after the NAS can change the limit.',
                        'limit_reached': True}), 429
    chat['messages'] = [m for m in chat.get('messages') or [] if isinstance(m, dict)]
    chat['messages'].append({'role': 'user', 'content': text, 'at': _stamp(), **({'images': images} if images else {}),
                             **({'files': files} if files else {})})
    chat['model'], chat['updated'] = wanted, _stamp()
    if place:
        error = _save(place, chat)
        if error:
            return jsonify({'error': error}), 409

    def lines() -> Iterator[str]:
        answer: dict[str, Any] = {'role': 'assistant', 'content': '', 'reasoning': '', 'model': model,
                                  'service': item['service']}
        started = time.monotonic()
        thought_until: float | None = None
        yield json.dumps({'chat': {'id': chat_id, 'title': chat['title'], 'private': private}}) + '\n'
        failed = ''
        found = ''
        if search:
            query = search_query(service, model, chat['messages'][:-1], text)
            yield json.dumps({'searching': query}) + '\n'
            results, why = web_search.gather(query)
            if results:
                answer['sources'] = [{'title': r['title'], 'url': r['url']} for r in results]
                answer['searched'] = query
                found = web_search.context(results)
                yield json.dumps({'sources': answer['sources']}) + '\n'
            else:
                yield json.dumps({'note': f'No web search this time: {why}'}) + '\n'
        try:
            for kind, piece in stream_answer(service, model, list(chat['messages']), reasoning, effort, found=found):
                if kind == 'error':
                    failed = piece
                    break
                if kind == 'note':
                    _cannot_think.add(item['id'])
                if kind == 'usage':
                    answer['tokens'] = json.loads(piece)
                    continue
                if kind == 'r':
                    answer['reasoning'] += piece
                elif kind == 't':
                    if answer['reasoning'] and thought_until is None:
                        thought_until = time.monotonic()
                    answer['content'] += piece
                yield json.dumps({kind: piece}) + '\n'
        finally:
            # Also when the person pressed stop: keep what came so far (not in a private chat).
            if answer['reasoning']:
                answer['thought_seconds'] = round((thought_until or time.monotonic()) - started)
            if failed:
                answer['error'] = failed
            answer['at'] = _stamp()
            if place and (answer['content'] or answer['reasoning'] or failed):
                chat['messages'].append(answer)
                chat['updated'] = _stamp()
                _save(place, chat)
        yield json.dumps({'error': failed} if failed else {'done': True,
                                                           'thought_seconds': answer.get('thought_seconds'),
                                                           'tokens': answer.get('tokens')}) + '\n'

    return Response(lines(), mimetype='application/x-ndjson',
                    headers={'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no'})
