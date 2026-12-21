#!/usr/bin/env python3
"""The admin terminal in the browser (Settings › Command line), see
docs/ADMIN-TERMINAL.md.

A real shell, as the AlvaOS service account `alvaos` (the account the web
pages run as). What needs root goes through the privilege helper as
everywhere else.

"As administrator" (root): the backend gains no new power for it. The admin
types the admin password (and the 2FA code) again; api_auth checks both and
hands the password over with the ticket. The terminal then starts the
system's own `su --login root` and answers its password prompt once with it,
so PAM decides as for anyone typing `su` in the normal terminal (the root
password is the admin password). No sudo rule, no helper command, no shell
the backend could open on its own; the password lives only in memory until
the ticket is used or runs out (one minute). The admin page asks the backend for a one-time
ticket (the admin is signed in there), the browser opens a WebSocket here
with it, and this starts one shell in a terminal (PTY) for that connection.

Limits: a ticket works once and for one minute; at most MAX_SESSIONS shells
at once; a shell ends after IDLE_SECONDS without typing, when the browser
goes away, or when the admin's sign-in ends (signed out, password changed,
expired). Input frames are small, output is sent in bounded pieces, and
nothing typed or shown is written to a log.

Plain HTTP on 8086 and HTTPS on 9446 (the NAS's own certificate), like the
screens of virtual machines (vm_console.py).
"""

import asyncio
import base64
import fcntl
import hashlib
import json
import os
import pwd
import secrets
import signal
import ssl
import struct
import subprocess
import termios
import threading
import time
from typing import Callable
from urllib.parse import parse_qs, urlsplit

PORT = 8086
TLS_PORT = 9446
TICKET_SECONDS = 60
MAX_TICKETS = 50
HEAD_LIMIT = 16 * 1024
MAX_SESSIONS = 3
IDLE_SECONDS = 30 * 60
CHECK_SECONDS = 20          # how often a shell asks whether its admin is still signed in
MAX_FRAME = 64 * 1024       # what the browser may send in one message
READ_CHUNK = 32 * 1024      # what the shell's output is sent in
SHELL = '/bin/bash'
ROOT_ARGV = ['/bin/su', '--login', 'root']
ROOT_IDLE_SECONDS = 10 * 60   # a root shell closes sooner when nobody types
SU_SECONDS = 3.5           # su answers a wrong password after about 2 seconds
ECHO_SECONDS = 1.5          # su may turn the echo off a moment after it asked
PROMPT_SECONDS = 10         # how long su may take to ask for the password
GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11'

_tickets: dict[str, tuple[str, float, str | None]] = {}
_lock = threading.Lock()
_open = 0
# Answers whether the sign-in a ticket was made for is still valid
# (alvaos-backend.py hands over auth_manager's check).
def _never(token: str) -> bool:
    return False


_still_signed_in: Callable[[str], bool] = _never


def setup(still_signed_in: Callable[[str], bool]) -> None:
    global _still_signed_in
    _still_signed_in = still_signed_in


def issue(session_token: str, root_password: str | None = None) -> str:
    """A one-time ticket for one shell, tied to the admin's sign-in. With the
    (already checked) admin password it is a ticket for a root shell."""
    ticket = secrets.token_urlsafe(24)
    now = time.monotonic()
    with _lock:
        for key in [k for k, v in _tickets.items() if v[1] < now]:
            del _tickets[key]
        while len(_tickets) >= MAX_TICKETS:
            del _tickets[min(_tickets, key=lambda k: _tickets[k][1])]
        _tickets[ticket] = (session_token, now + TICKET_SECONDS, root_password or None)
    return ticket


def drop_tickets(token: str | None = None) -> None:
    """Forget the tickets of one sign-in (signed out), or all (password changed):
    a ticket for a root shell holds the password it was made with."""
    with _lock:
        for key in [k for k, v in _tickets.items() if token is None or v[0] == token]:
            del _tickets[key]


MAX_PASSWORD_BYTES = 1000      # a terminal takes at most 4095 bytes in one line


def typeable(password) -> bool:
    """Whether a password can be typed into su's prompt as it is. In a terminal
    control characters are keys (Ctrl-C ends su, Ctrl-D, erase...), and a line is
    limited; such a password would not arrive as it is, so it is not typed at all."""
    if not isinstance(password, str) or not password:
        return False
    try:
        raw = password.encode('utf-8')
    except UnicodeEncodeError:
        return False
    return len(raw) <= MAX_PASSWORD_BYTES and not any(c < 32 or c == 127 for c in raw)


def _take(ticket: str) -> tuple[str, str | None] | None:
    """(sign-in token, root password or None), once."""
    now = time.monotonic()
    with _lock:
        found = _tickets.pop(ticket, None)
        for key in [k for k, v in _tickets.items() if v[1] < now]:   # a password does not wait in memory
            del _tickets[key]
    if not found or found[1] < now:
        return None
    return found[0], found[2]


def redeem(ticket: str) -> str | None:
    found = _take(ticket)
    return found[0] if found else None


def _refuse(status: str) -> bytes:
    return f'HTTP/1.1 {status}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n'.encode()


def _plain_http_refused(writer: asyncio.StreamWriter) -> bool:
    """With "HTTPS only" on, this door does not talk over plain HTTP either."""
    if writer.get_extra_info('ssl_object') is not None:
        return False
    import tls_manager
    return tls_manager.https_only()


def check_request(head: bytes) -> tuple[tuple[str, str, str | None] | None, str]:
    """((sign-in token, websocket key, root password or None), '') for a good
    request, else (None, status line)."""
    try:
        lines = head.decode('latin-1').split('\r\n')
        method, target, _version = lines[0].split(' ', 2)
        headers = {}
        for line in lines[1:]:
            if ':' in line:
                key, _, value = line.partition(':')
                headers[key.strip().lower()] = value.strip()
    except ValueError:
        return None, '400 Bad Request'
    key = headers.get('sec-websocket-key', '')
    if method != 'GET' or 'websocket' not in headers.get('upgrade', '').lower() or not key \
            or headers.get('sec-websocket-version') != '13':
        return None, '400 Bad Request'
    # Browsers always send the page's origin: only a page of this NAS may open it.
    origin = urlsplit(headers.get('origin', '')).hostname
    host = urlsplit('//' + headers.get('host', '')).hostname
    if not origin or origin != host:
        return None, '403 Forbidden'
    found = _take((parse_qs(urlsplit(target).query).get('ticket') or [''])[0])
    if not found or not _still_signed_in(found[0]):
        return None, '403 Forbidden'
    return (found[0], key, found[1]), ''


def accept_header(key: str) -> bytes:
    accept = base64.b64encode(hashlib.sha1((key + GUID).encode()).digest()).decode()
    return (f'HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n'
            f'Sec-WebSocket-Accept: {accept}\r\n\r\n').encode()


# ── WebSocket frames (RFC 6455), only what a browser terminal needs ──────────

def frame(opcode: int, payload: bytes) -> bytes:
    n = len(payload)
    if n < 126:
        head = struct.pack('!BB', 0x80 | opcode, n)
    elif n < 65536:
        head = struct.pack('!BBH', 0x80 | opcode, 126, n)
    else:
        head = struct.pack('!BBQ', 0x80 | opcode, 127, n)
    return head + payload


class Closed(Exception):
    pass


async def read_message(reader: asyncio.StreamReader) -> tuple[int, bytes]:
    """(opcode, payload) of one whole message; pings are (9, ...)."""
    opcode, parts, size = None, [], 0
    while True:
        b1, b2 = await reader.readexactly(2)
        fin, op, masked, n = b1 & 0x80, b1 & 0x0F, b2 & 0x80, b2 & 0x7F
        if not masked:
            raise Closed('unmasked frame')        # browsers always mask
        if n == 126:
            n = struct.unpack('!H', await reader.readexactly(2))[0]
        elif n == 127:
            n = struct.unpack('!Q', await reader.readexactly(8))[0]
        size += n
        if size > MAX_FRAME:
            raise Closed('message too large')
        mask = await reader.readexactly(4)
        data = bytes(b ^ mask[i % 4] for i, b in enumerate(await reader.readexactly(n)))
        if op >= 8:                               # control frames stand alone
            return op, data
        if opcode is None:
            opcode = op
        parts.append(data)
        if fin:
            return opcode, b''.join(parts)


# ── The shell ───────────────────────────────────────────────────────────────

def _clean_env(root: bool = False) -> dict[str, str]:
    """The shell gets a plain environment, not the web server's. For su the
    language is fixed too, so its prompt is the one answer_password_prompt knows."""
    me = pwd.getpwuid(os.getuid())
    extra = {'LC_ALL': 'C.UTF-8'} if root else {}
    return {**extra, 'TERM': 'xterm-256color', 'LANG': 'C.UTF-8', 'HOME': me.pw_dir, 'USER': me.pw_name,
            'LOGNAME': me.pw_name, 'SHELL': SHELL,
            'PATH': '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin'}


def start_shell(cols: int = 100, rows: int = 30, argv=None, root: bool = False) -> tuple[subprocess.Popen, int]:
    master, slave = os.openpty()
    resize(master, cols, rows)
    env = _clean_env(root)
    cwd = env['HOME'] if os.path.isdir(env['HOME']) else '/'
    proc = subprocess.Popen(argv or [SHELL, '--login'], stdin=slave, stdout=slave, stderr=slave, env=env, cwd=cwd,
                            start_new_session=True, close_fds=True)
    os.close(slave)
    os.set_blocking(master, False)
    return proc, master


def resize(fd: int, cols: int, rows: int) -> None:
    cols, rows = max(10, min(500, int(cols))), max(4, min(300, int(rows)))
    fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack('HHHH', rows, cols, 0, 0))


def end_shell(proc: subprocess.Popen, grace: float = 2, as_root: bool = False) -> None:
    """The whole process group: what the shell started ends with it. For a
    root shell only `su` itself can be signalled (this account may not signal
    root's processes). `su` passes SIGTERM on to the root shell and kills it
    after 2 seconds, which a plain hang-up would not do, hence SIGTERM and the
    longer grace."""
    for sig in ((signal.SIGTERM if as_root else signal.SIGHUP), signal.SIGKILL):
        try:
            os.killpg(proc.pid, sig)
        except ProcessLookupError:
            break
        except PermissionError:
            try:
                proc.send_signal(sig)
            except (ProcessLookupError, PermissionError):
                break
        try:
            proc.wait(timeout=grace)
            break
        except subprocess.TimeoutExpired:
            continue


def _echo_off(fd: int) -> bool:
    try:
        return not termios.tcgetattr(fd)[3] & termios.ECHO
    except (termios.error, OSError):
        return False


def _is_prompt(seen: bytes) -> bool:
    """su's question: the last line is a short text ending in a colon, in any
    language ("Password:", "Passwort:", "Mot de passe :")."""
    line = seen.replace(b'\r', b'\n').rsplit(b'\n', 1)[-1].rstrip()
    return 0 < len(line) <= 80 and line.endswith((b':', b'\xef\xbc\x9a'))


async def answer_password_prompt(master: int, password: str, seconds: float | None = None) -> bool:
    """Wait for su's password question and type the password once, and only
    while the terminal really does not echo (otherwise the password would be
    shown, and could end up in the output). Nothing is typed when no prompt
    comes (so it can never end up on a command line); what su printed before is
    not shown in the browser."""
    seen = b''
    deadline = time.monotonic() + (PROMPT_SECONDS if seconds is None else seconds)
    asked_at = 0.0
    while time.monotonic() < deadline:
        try:
            data = os.read(master, 1024)
        except (BlockingIOError, InterruptedError):
            data = None
        except OSError:
            return False
        if data == b'':
            return False
        if data:
            seen = (seen + data)[-256:]
            asked_at = time.monotonic() if _is_prompt(seen) else 0.0
        if asked_at:
            if _echo_off(master):
                os.write(master, password.encode() + b'\n')
                return True
            if time.monotonic() - asked_at > ECHO_SECONDS:
                return False                   # a question with the echo on: not a password prompt
        if data is None or asked_at:
            await asyncio.sleep(0.05)
    return False


NOT_ACCEPTED = ('The system did not accept the administrator password. It should be the same as the one you sign in '
                'with; changing it in Settings once sets both.')


async def _su_refused(proc: subprocess.Popen, seconds: float = SU_SECONDS) -> str | None:
    """A plain sentence when `su` ended right after the password (wrong
    password, or this system does not allow it), else None."""
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        if proc.poll() is not None:
            return NOT_ACCEPTED
        await asyncio.sleep(0.1)
    return None


async def _close_early(writer: asyncio.StreamWriter, text: str) -> None:
    try:
        writer.write(frame(1, json.dumps({'closed': text}).encode()))
        writer.write(frame(8, struct.pack('!H', 1000)))
        await writer.drain()
        writer.close()
    except (ConnectionError, OSError):
        pass


async def session(reader: asyncio.StreamReader, writer: asyncio.StreamWriter, token: str, argv=None,
                  root_password: str | None = None) -> None:
    loop = asyncio.get_running_loop()
    as_root = root_password is not None
    idle_limit = ROOT_IDLE_SECONDS if as_root else IDLE_SECONDS
    if as_root and not typeable(root_password):
        root_password = None
        await _close_early(writer, 'The administrator terminal could not start.')
        return
    proc, master = start_shell(argv=argv or (ROOT_ARGV if as_root else None), root=as_root)
    output: asyncio.Queue = asyncio.Queue(maxsize=64)
    last_input = [time.monotonic()]
    if as_root:
        try:
            answered = await answer_password_prompt(master, root_password or '')
        except BaseException:
            await loop.run_in_executor(None, end_shell, proc, 5, True)
            os.close(master)
            raise
        finally:
            root_password = None
        if not answered:
            await loop.run_in_executor(None, end_shell, proc, 5, True)
            os.close(master)
            try:
                writer.write(frame(1, json.dumps({'closed': 'The administrator terminal could not start.'}).encode()))
                writer.write(frame(8, struct.pack('!H', 1000)))
                await writer.drain()
                writer.close()
            except (ConnectionError, OSError):
                pass
            return

    def readable() -> None:
        try:
            data = os.read(master, READ_CHUNK)
        except (BlockingIOError, InterruptedError):
            return
        except OSError:
            data = b''
        if not data:
            loop.remove_reader(master)
        try:
            output.put_nowait(data)
        except asyncio.QueueFull:
            loop.remove_reader(master)            # the browser is slow: wait for it
            loop.create_task(_put_later(data))

    async def _put_later(data: bytes) -> None:
        await output.put(data)
        if data:
            loop.add_reader(master, readable)

    async def send_output() -> str:
        while True:
            data = await output.get()
            if not data:
                return 'The shell ended.'
            writer.write(frame(2, data))
            await writer.drain()

    async def write_all(data: bytes) -> None:
        # The master is non-blocking: a big paste is taken in pieces.
        view = memoryview(data)
        while view:
            try:
                view = view[os.write(master, view):]
            except BlockingIOError:
                await asyncio.sleep(0.01)

    async def receive_input() -> str:
        while True:
            op, data = await read_message(reader)
            if op == 8:
                return ''
            if op == 9:
                writer.write(frame(10, data))
                continue
            if op == 2:
                last_input[0] = time.monotonic()
                await write_all(data)
            elif op == 1:
                try:
                    msg = json.loads(data.decode('utf-8'))
                    size = msg.get('resize') if isinstance(msg, dict) else None
                    if isinstance(size, dict):
                        resize(master, size.get('cols', 100), size.get('rows', 30))
                except (ValueError, TypeError, OSError):
                    pass

    async def watch() -> str:
        while True:
            await asyncio.sleep(min(CHECK_SECONDS, 5) if as_root else CHECK_SECONDS)
            if not _still_signed_in(token):
                return 'You were signed out, so the terminal closed.'
            if time.monotonic() - last_input[0] > idle_limit:
                return f'Closed after {idle_limit // 60} minutes without typing.'

    if as_root:
        # su checks the password now; a wrong one ends it within a few seconds.
        refused = await _su_refused(proc)
        if refused:
            os.close(master)
            try:
                writer.write(frame(1, json.dumps({'closed': refused}).encode()))
                writer.write(frame(8, struct.pack('!H', 1000)))
                await writer.drain()
                writer.close()
            except (ConnectionError, OSError):
                pass
            return

    loop.add_reader(master, readable)
    tasks = [asyncio.ensure_future(t()) for t in (send_output, receive_input, watch)]
    reason = ''
    try:
        done, _ = await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
        for task in done:
            try:
                reason = task.result() or reason
            except (Closed, asyncio.IncompleteReadError, ConnectionError, OSError):
                pass
    finally:
        for task in tasks:
            task.cancel()
        try:
            loop.remove_reader(master)
        except (ValueError, OSError):
            pass
        await loop.run_in_executor(None, end_shell, proc, 5 if as_root else 2, as_root)
        os.close(master)
        try:
            if reason:
                writer.write(frame(1, json.dumps({'closed': reason}).encode()))
            writer.write(frame(8, struct.pack('!H', 1000)))
            await writer.drain()
            writer.close()
        except (ConnectionError, OSError):
            pass


async def handle(reader: asyncio.StreamReader, writer: asyncio.StreamWriter, argv=None, root_argv=None) -> None:
    global _open
    try:
        head = await asyncio.wait_for(reader.readuntil(b'\r\n\r\n'), 10)
    except (TimeoutError, asyncio.IncompleteReadError, asyncio.LimitOverrunError, ConnectionError):
        writer.close()
        return
    if len(head) > HEAD_LIMIT:
        writer.write(_refuse('431 Request Header Fields Too Large'))
        writer.close()
        return
    if _plain_http_refused(writer):
        writer.write(_refuse('403 Forbidden'))
        writer.close()
        return
    found, status = check_request(head)
    if not found:
        writer.write(_refuse(status))
        writer.close()
        return
    if _open >= MAX_SESSIONS:
        writer.write(_refuse('503 Service Unavailable'))
        writer.close()
        return
    _open += 1
    try:
        writer.write(accept_header(found[1]))
        await writer.drain()
        await session(reader, writer, found[0], argv if found[2] is None else root_argv, found[2])
    finally:
        _open -= 1


async def serve(port: int = PORT, tls_port: int | None = TLS_PORT, host: str = '0.0.0.0',
                context: ssl.SSLContext | None = None) -> None:
    servers = [await asyncio.start_server(handle, host, port, limit=HEAD_LIMIT)]
    if tls_port and context:
        servers.append(await asyncio.start_server(handle, host, tls_port, ssl=context, limit=HEAD_LIMIT))
    await asyncio.gather(*(s.serve_forever() for s in servers))


def serve_in_background() -> threading.Thread | None:
    """Start the terminal door next to the web page (alvaos-backend.py)."""
    context = None
    try:
        import tls_manager
        tls_manager.ensure_certificates()
        context = tls_manager.ssl_context()
    except Exception as e:  # noqa: BLE001 - HTTPS is extra; plain HTTP keeps working without it
        print(f'HTTPS for the admin terminal not started: {e}')

    def run() -> None:
        try:
            asyncio.run(serve(context=context))
        except OSError as e:
            print(f'The admin terminal could not start: {e}')

    thread = threading.Thread(target=run, name='admin-terminal', daemon=True)
    thread.start()
    return thread
