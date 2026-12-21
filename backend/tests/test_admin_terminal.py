"""The admin terminal in the browser (backend/admin_terminal.py)."""

import asyncio
import base64
import json
import os
import struct

import pytest

import admin_terminal as at


def masked(opcode, payload):
    mask = os.urandom(4)
    n = len(payload)
    head = struct.pack("!BB", 0x80 | opcode, 0x80 | n) if n < 126 else struct.pack("!BBH", 0x80 | opcode, 0x80 | 126, n)
    return head + mask + bytes(b ^ mask[i % 4] for i, b in enumerate(payload))


async def read_frame(reader):
    b1, b2 = await reader.readexactly(2)
    n = b2 & 0x7F
    if n == 126:
        n = struct.unpack("!H", await reader.readexactly(2))[0]
    elif n == 127:
        n = struct.unpack("!Q", await reader.readexactly(8))[0]
    return b1 & 0x0F, await reader.readexactly(n)


async def connect(port, ticket, origin="http://nas.local:8080"):
    reader, writer = await asyncio.open_connection("127.0.0.1", port)
    key = base64.b64encode(os.urandom(16)).decode()
    writer.write((f"GET /?ticket={ticket} HTTP/1.1\r\nHost: nas.local:{port}\r\nUpgrade: websocket\r\n"
                  f"Connection: Upgrade\r\nSec-WebSocket-Key: {key}\r\nSec-WebSocket-Version: 13\r\n"
                  f"Origin: {origin}\r\n\r\n").encode())
    await writer.drain()
    status = (await reader.readuntil(b"\r\n\r\n")).split(b"\r\n")[0]
    return reader, writer, status, key


async def collect(reader, until, limit=5.0):
    out, closed = b"", None
    async def run():
        nonlocal out, closed
        while until not in out and closed is None:
            op, data = await read_frame(reader)
            if op == 2:
                out += data
            elif op == 1:
                closed = json.loads(data)["closed"]
            elif op == 8:
                break
    await asyncio.wait_for(run(), limit)
    return out, closed


@pytest.fixture
def server(monkeypatch):
    signed_in = {"good"}
    at.setup(lambda token: token in signed_in)
    monkeypatch.setattr(at, "CHECK_SECONDS", 0.1)

    async def start():
        srv = await asyncio.start_server(lambda r, w: at.handle(r, w, argv=["/bin/sh"]), "127.0.0.1", 0)
        return srv, srv.sockets[0].getsockname()[1]
    return start, signed_in


def test_a_shell_runs_after_the_ticket_and_ends_with_the_connection(server):
    start, _ = server

    async def run():
        srv, port = await start()
        reader, writer, status, key = await connect(port, at.issue("good"))
        assert status == b"HTTP/1.1 101 Switching Protocols"
        writer.write(masked(1, json.dumps({"resize": {"cols": 120, "rows": 40}}).encode()))
        writer.write(masked(2, b"stty size; echo hello-$((40+2))\n"))
        out, _ = await collect(reader, b"hello-42")
        assert b"40 120" in out and b"hello-42" in out
        writer.write(masked(9, b"ping"))
        writer.write(masked(2, b"exit\n"))
        _, closed = await collect(reader, b"never")
        assert closed == "The shell ended."
        writer.close()
        srv.close()
    asyncio.run(run())


def test_no_shell_without_a_good_ticket_or_from_another_website(server):
    start, signed_in = server

    async def run():
        srv, port = await start()
        assert (await connect(port, "made-up"))[2].startswith(b"HTTP/1.1 403")
        ticket = at.issue("good")
        assert (await connect(port, ticket, origin="https://evil.example"))[2].startswith(b"HTTP/1.1 403")
        assert (await connect(port, ticket))[2].endswith(b"101 Switching Protocols")
        assert (await connect(port, ticket))[2].startswith(b"HTTP/1.1 403")        # used once already
        signed_in.discard("good")
        assert (await connect(port, at.issue("good")))[2].startswith(b"HTTP/1.1 403")   # signed out since
        srv.close()
    asyncio.run(run())


def test_signing_out_closes_the_terminal(server):
    start, signed_in = server

    async def run():
        srv, port = await start()
        reader, writer, status, _ = await connect(port, at.issue("good"))
        assert status.endswith(b"101 Switching Protocols")
        signed_in.discard("good")
        _, closed = await collect(reader, b"never")
        assert "signed out" in closed
        srv.close()
    asyncio.run(run())


def test_only_a_few_at_once_and_no_big_messages(server, monkeypatch):
    start, _ = server
    monkeypatch.setattr(at, "MAX_SESSIONS", 1)

    async def run():
        srv, port = await start()
        reader, writer, status, _ = await connect(port, at.issue("good"))
        assert status.endswith(b"101 Switching Protocols")
        assert (await connect(port, at.issue("good")))[2].startswith(b"HTTP/1.1 503")
        big = b"y" * (at.MAX_FRAME + 1)
        mask = os.urandom(4)
        writer.write(struct.pack("!BBQ", 0x82, 0x80 | 127, len(big)) + mask)
        await writer.drain()
        _, closed = await collect(reader, b"never")
        assert closed is None                                  # the connection just ends
        srv.close()
    asyncio.run(run())


def test_the_shell_gets_a_plain_environment(monkeypatch):
    monkeypatch.setenv("SECRET_TOKEN", "x")
    env = at._clean_env()
    assert "SECRET_TOKEN" not in env and env["TERM"] == "xterm-256color"


def test_plain_http_is_refused_while_https_only_is_on(server, monkeypatch):
    import tls_manager
    start, _ = server
    monkeypatch.setattr(tls_manager, "https_only", lambda path=None: True)

    async def run():
        srv, port = await start()
        assert (await connect(port, at.issue("good")))[2].startswith(b"HTTP/1.1 403")
        srv.close()
    asyncio.run(run())


def test_a_large_paste_arrives_whole(server):
    start, _ = server
    lines = b"".join(b"x" * 99 + b"\n" for _ in range(2000))      # 200000 bytes

    async def run():
        srv, port = await start()
        reader, writer, status, key = await connect(port, at.issue("good"))
        assert status.endswith(b"101 Switching Protocols")
        writer.write(masked(2, b"stty -echo; cat | wc -c | sed 's/^/count-/'\n"))
        data = lines + b"\x04"
        for start_at in range(0, len(data), 50000):
            writer.write(masked(2, data[start_at:start_at + 50000]))
        out, _ = await collect(reader, b"count-200000")
        assert b"count-200000" in out
        writer.close()
        srv.close()
    asyncio.run(run())


# ── As administrator: su is started and its password prompt answered once ──

FAKE_SU = ["/bin/sh", "-c", "printf 'Password: '; stty -echo; read p; stty echo; echo; echo \"root-with-$p\"; exec /bin/sh"]


@pytest.fixture
def root_server(monkeypatch):
    signed_in = {"good"}
    at.setup(lambda token: token in signed_in)
    monkeypatch.setattr(at, "CHECK_SECONDS", 0.1)
    monkeypatch.setattr(at, "SU_SECONDS", 0.5)

    def start(root_argv):
        async def go():
            srv = await asyncio.start_server(lambda r, w: at.handle(r, w, argv=["/bin/sh"], root_argv=root_argv),
                                             "127.0.0.1", 0)
            return srv, srv.sockets[0].getsockname()[1]
        return go()
    return start, signed_in


def test_a_root_ticket_answers_the_password_prompt_once(root_server):
    start, _ = root_server

    async def run():
        srv, port = await start(FAKE_SU)
        reader, writer, status, _ = await connect(port, at.issue("good", root_password="a long secret"))
        assert status.endswith(b"101 Switching Protocols")
        out, _ = await collect(reader, b"root-with-a long secret")
        assert b"Password:" not in out                 # su's prompt is answered, not shown
        writer.write(masked(2, b"echo still-$((1+1))\n"))
        out, _ = await collect(reader, b"still-2")
        writer.close()
        srv.close()
    asyncio.run(run())


def test_without_a_prompt_the_password_is_never_typed(root_server, monkeypatch):
    start, _ = root_server
    monkeypatch.setattr(at, "PROMPT_SECONDS", 0.5)

    async def run():
        srv, port = await start(["/bin/sh", "-c", "read x; echo \"typed-$x\""])
        reader, writer, status, _ = await connect(port, at.issue("good", root_password="a long secret"))
        assert status.endswith(b"101 Switching Protocols")
        out, closed = await collect(reader, b"never")
        assert closed == "The administrator terminal could not start." and b"typed" not in out
        srv.close()
    asyncio.run(run())


def test_a_root_ticket_works_once_and_the_normal_ticket_stays_normal():
    plain = at.issue("good")
    root = at.issue("good", root_password="a long secret")
    assert at._take(plain) == ("good", None)
    assert at._take(root) == ("good", "a long secret")
    assert at._take(root) is None and at.redeem(plain) is None
    assert at.ROOT_ARGV[0] == "/bin/su" and "root" in at.ROOT_ARGV


def test_a_password_su_does_not_accept_says_so_in_a_plain_sentence(root_server):
    start, _ = root_server
    refusing = ["/bin/sh", "-c", "printf 'Password: '; stty -echo; read p; echo; echo 'su: Authentication failure'; exit 1"]

    async def run():
        srv, port = await start(refusing)
        reader, writer, status, _ = await connect(port, at.issue("good", root_password="not the root one"))
        assert status.endswith(b"101 Switching Protocols")
        out, closed = await collect(reader, b"never")
        assert closed == at.NOT_ACCEPTED and b"not the root one" not in out
        srv.close()
    asyncio.run(run())


def test_a_root_shell_ends_when_the_sign_in_ends(root_server):
    start, signed_in = root_server

    ends_on_term = ["/bin/sh", "-c", "printf 'Password: '; stty -echo; read p; echo up-$p; trap 'exit 0' TERM; while :; do sleep 0.1; done"]

    async def run():
        srv, port = await start(ends_on_term)
        reader, writer, _, _ = await connect(port, at.issue("good", root_password="a long secret"))
        await collect(reader, b"up-a long secret")
        signed_in.clear()
        _, closed = await collect(reader, b"never")
        assert closed == "You were signed out, so the terminal closed."
        srv.close()
    asyncio.run(run())


def test_an_old_ticket_does_not_keep_its_password(monkeypatch):
    at._tickets.clear()
    old = at.issue("good", root_password="a long secret")
    at._tickets[old] = ("good", 0.0, "a long secret")      # long expired
    at._take(at.issue("good"))
    assert old not in at._tickets


def test_a_prompt_in_another_language_is_answered_and_the_language_is_fixed(root_server):
    start, _ = root_server
    german = ["/bin/sh", "-c", "printf 'Passwort: '; stty -echo; read p; stty echo; echo; echo \"lang-$LC_ALL-$p\"; exec /bin/sh"]

    async def run():
        srv, port = await start(german)
        reader, writer, _, _ = await connect(port, at.issue("good", root_password="Grüße ☃ ünï"))
        out, _ = await collect(reader, b"lang-C.UTF-8-Gr\xc3\xbc\xc3\x9fe \xe2\x98\x83 \xc3\xbcn\xc3\xaf")
        writer.close()
        srv.close()
    asyncio.run(run())


def test_the_password_is_not_typed_while_the_terminal_echoes(root_server, monkeypatch):
    start, _ = root_server
    monkeypatch.setattr(at, "ECHO_SECONDS", 0.3)
    imitation = ["/bin/sh", "-c", "printf 'Password: '; read p; echo \"typed-$p\""]     # echo stays on

    async def run():
        srv, port = await start(imitation)
        reader, writer, _, _ = await connect(port, at.issue("good", root_password="a long secret"))
        out, closed = await collect(reader, b"never")
        assert closed == "The administrator terminal could not start." and b"a long secret" not in out
        srv.close()
    asyncio.run(run())


def test_text_that_only_looks_like_a_prompt_gets_nothing(root_server):
    start, _ = root_server
    chatty = ["/bin/sh", "-c", "stty -echo; echo 'Press a key to continue'; read p; echo \"typed-$p\""]

    async def run():
        srv, port = await start(chatty)
        reader, writer, _, _ = await connect(port, at.issue("good", root_password="a long secret"))
        out, closed = await collect(reader, b"never", limit=15)
        assert closed and b"typed-a long" not in out
        srv.close()
    asyncio.run(run())


def test_a_password_a_terminal_cannot_carry_is_never_typed():
    assert at.typeable("a long secret ünï ☃") and at.typeable("co:lon")
    assert not at.typeable("") and not at.typeable(None)
    assert not at.typeable("ctrl\x03c") and not at.typeable("end\x04here") and not at.typeable("tab\there!")
    assert not at.typeable("x" * 1001) and not at.typeable("lone \ud800 surrogate")


def test_tickets_end_with_the_sign_in_and_are_capped(monkeypatch):
    at._tickets.clear()
    mine, other = at.issue("a", root_password="pw one one"), at.issue("b", root_password="pw two two")
    at.drop_tickets("a")
    assert at._take(mine) is None and at._take(other) == ("b", "pw two two")
    first = at.issue("a", root_password="pw one one")
    at.drop_tickets()
    assert at._take(first) is None and not at._tickets
    for _ in range(at.MAX_TICKETS + 10):
        at.issue("a", root_password="pw one one")
    assert len(at._tickets) == at.MAX_TICKETS
    at._tickets.clear()


def test_two_redeems_at_once_give_one_shell():
    at._tickets.clear()
    ticket = at.issue("good", root_password="a long secret")
    import threading
    got = []
    threads = [threading.Thread(target=lambda: got.append(at._take(ticket))) for _ in range(20)]
    [t.start() for t in threads]
    [t.join() for t in threads]
    assert sum(1 for g in got if g) == 1


def test_a_password_with_control_characters_starts_nothing(root_server):
    start, _ = root_server

    async def run():
        srv, port = await start(["/bin/sh", "-c", "echo started; sleep 30"])
        reader, writer, _, _ = await connect(port, at.issue("good", root_password="bad\x03password"))
        out, closed = await collect(reader, b"never")
        assert closed == "The administrator terminal could not start." and b"started" not in out
        writer.close()
        srv.close()
    asyncio.run(run())
