#!/usr/bin/env python3
"""Title, artist, album, track and cover picture from audio files.

A small reader for the tags people's music actually has: ID3 (MP3, AAC),
Vorbis comments (FLAC, Ogg, Opus) and MP4 (M4A, M4B). The files are untrusted
input: every length is checked, the number of reads and bytes is limited, and
whatever goes wrong the answer is just "no tags". No library needed.

`read(start, length)` gives bytes of the file; only what is needed is asked for.
"""

import base64
import binascii
import struct
from typing import Any, Callable

BLOCK = 128 * 1024
MAX_BYTES = 12 * 1024 ** 2        # all that is ever read of one file
MAX_PICTURE = 8 * 1024 ** 2
MAX_TEXT = 300                    # characters of a title and so on
MAX_STEPS = 4000                  # frames, boxes, comments, pages

Reader = Callable[[int, int], 'bytes | None']


class Bad(Exception):
    """The file is not what it says, or asks for too much."""


class _File:
    def __init__(self, read: Reader, size: int):
        self._read, self.size = read, max(0, size)
        self._blocks: dict[int, bytes] = {}
        self._spent = 0

    def at(self, start: int, length: int) -> bytes:
        """Up to `length` bytes from `start`; less only at the end of the file."""
        if start < 0 or length < 0 or length > MAX_BYTES:
            raise Bad()
        end = min(self.size, start + length)
        out = b''
        while start < end:
            index = start // BLOCK
            block = self._blocks.get(index)
            if block is None:
                want = min(BLOCK, self.size - index * BLOCK)
                self._spent += want
                if self._spent > MAX_BYTES:
                    raise Bad()
                block = self._read(index * BLOCK, want) or b''
                self._blocks[index] = block
            piece = block[start - index * BLOCK:end - index * BLOCK]
            if not piece:
                break
            out += piece
            start += len(piece)
        return out


def _clean(value: str) -> str:
    value = value.split('\x00')[0]
    return ''.join(c for c in value if c >= ' ' and not '\ud800' <= c <= '\udfff').strip()[:MAX_TEXT]


def _number(value: str) -> int:
    """"3/12" or "03" -> 3; 0 when there is none."""
    head = value.split('/')[0].strip()
    return int(head) if head.isascii() and head.isdigit() and len(head) < 6 else 0


# ── ID3 (MP3 and AAC) ───────────────────────────────────────────────────────

_ID3_TEXT = {'TIT2': 'title', 'TPE1': 'artist', 'TALB': 'album', 'TPE2': 'album_artist', 'TRCK': 'track', 'TPOS': 'disc',
             'TT2': 'title', 'TP1': 'artist', 'TAL': 'album', 'TP2': 'album_artist', 'TRK': 'track', 'TPA': 'disc'}


def _syncsafe(data: bytes) -> int:
    return (data[0] & 127) << 21 | (data[1] & 127) << 14 | (data[2] & 127) << 7 | (data[3] & 127)


def _id3_string(data: bytes) -> str:
    if not data:
        return ''
    codec = {0: 'latin-1', 1: 'utf-16', 2: 'utf-16-be', 3: 'utf-8'}.get(data[0], 'latin-1')
    return data[1:].decode(codec, 'replace')


def _apic(data: bytes, short: bool) -> bytes:
    """The picture in an APIC (or PIC) frame."""
    encoding, rest = data[0], data[1:]
    if short:
        rest = rest[3:]                       # "JPG" / "PNG"
    else:
        end = rest.index(b'\x00')             # the MIME type
        rest = rest[end + 1:]
    rest = rest[1:]                           # picture type
    if encoding in (1, 2):                    # the description ends with two zero bytes, on an even position
        i = 0
        while i + 1 < len(rest) and rest[i:i + 2] != b'\x00\x00':
            i += 2
        return rest[i + 2:]
    return rest[rest.index(b'\x00') + 1:]


def _id3v2(f: _File, out: dict[str, Any], picture: bool) -> None:
    head = f.at(0, 10)
    if len(head) < 10 or head[:3] != b'ID3' or head[3] not in (2, 3, 4):
        return
    version, flags = head[3], head[5]
    end = min(f.size, 10 + _syncsafe(head[6:10]))
    pos = 10
    if flags & 0x40 and version > 2:          # extended header
        ext = f.at(pos, 4)
        if len(ext) < 4:
            return
        pos += _syncsafe(ext) if version == 4 else 4 + struct.unpack('>I', ext)[0]
    head_len = 6 if version == 2 else 10
    for _ in range(MAX_STEPS):
        if pos + head_len > end:
            return
        frame = f.at(pos, head_len)
        if len(frame) < head_len or frame[0] == 0:
            return
        if version == 2:
            name, size = frame[:3].decode('latin-1'), int.from_bytes(frame[3:6], 'big')
        else:
            name = frame[:4].decode('latin-1')
            size = _syncsafe(frame[4:8]) if version == 4 else struct.unpack('>I', frame[4:8])[0]
        pos += head_len
        if size <= 0 or pos + size > end:
            return
        key = _ID3_TEXT.get(name)
        if key:
            out.setdefault(key, _id3_string(f.at(pos, min(size, 4 * MAX_TEXT))))
        elif name in ('APIC', 'PIC'):
            out['cover'] = True
            if picture and size <= MAX_PICTURE and 'picture' not in out:
                out['picture'] = _apic(f.at(pos, size), version == 2)
        pos += size


def _id3v1(f: _File, out: dict[str, Any]) -> None:
    if f.size < 128:
        return
    tail = f.at(f.size - 128, 128)
    if tail[:3] != b'TAG':
        return
    for key, start, length in (('title', 3, 30), ('artist', 33, 30), ('album', 63, 30)):
        if not out.get(key):
            out[key] = tail[start:start + length].decode('latin-1')
    if not out.get('track') and tail[125] == 0 and tail[126]:
        out['track'] = str(tail[126])


# ── Vorbis comments (FLAC, Ogg Vorbis, Opus) ────────────────────────────────

_VORBIS = {'title': 'title', 'artist': 'artist', 'album': 'album', 'albumartist': 'album_artist',
           'tracknumber': 'track', 'discnumber': 'disc'}


def _flac_picture(data: bytes) -> bytes:
    """The picture in a FLAC PICTURE block."""
    pos = 4
    for _ in range(2):                        # MIME type, description
        pos += 4 + struct.unpack_from('>I', data, pos)[0]
    pos += 16                                 # width, height, depth, colours
    length = struct.unpack_from('>I', data, pos)[0]
    return data[pos + 4:pos + 4 + length]


def _comments(data: bytes, out: dict[str, Any], picture: bool) -> None:
    pos = 4 + struct.unpack_from('<I', data, 0)[0]      # the vendor string
    count = struct.unpack_from('<I', data, pos)[0]
    pos += 4
    for _ in range(min(count, MAX_STEPS)):
        if pos + 4 > len(data):
            return
        length = struct.unpack_from('<I', data, pos)[0]
        item = data[pos + 4:pos + 4 + length]
        pos += 4 + length
        key, sep, value = item.partition(b'=')
        if not sep:
            continue
        name = key.decode('ascii', 'replace').lower()
        if name in _VORBIS:
            out.setdefault(_VORBIS[name], value[:4 * MAX_TEXT].decode('utf-8', 'replace'))
        elif name == 'metadata_block_picture':
            out['cover'] = True
            if picture and 'picture' not in out and len(value) <= MAX_PICTURE * 4 // 3:
                try:
                    out['picture'] = _flac_picture(base64.b64decode(value))
                except (binascii.Error, ValueError, struct.error):
                    pass


def _flac(f: _File, out: dict[str, Any], picture: bool, pos: int) -> None:
    pos += 4
    for _ in range(128):
        head = f.at(pos, 4)
        if len(head) < 4:
            return
        kind, length = head[0] & 127, int.from_bytes(head[1:4], 'big')
        pos += 4
        if kind == 4:
            _comments(f.at(pos, min(length, MAX_PICTURE)), out, picture)
        elif kind == 6:
            out['cover'] = True
            if picture and 'picture' not in out and length <= MAX_PICTURE:
                out['picture'] = _flac_picture(f.at(pos, length))
        pos += length
        if head[0] & 128:
            return


def _ogg(f: _File, out: dict[str, Any], picture: bool) -> None:
    """The second packet of the stream holds the comments; it can span many pages."""
    pos, packet, packets, serial = 0, bytearray(), [], None    # bytearray: bytes += would copy it all each time
    for _ in range(MAX_STEPS):
        head = f.at(pos, 27)
        if len(head) < 27 or head[:4] != b'OggS':
            break
        table = f.at(pos + 27, head[26])
        body_at = pos + 27 + head[26]
        body = f.at(body_at, sum(table))
        pos = body_at + sum(table)
        if serial is None:
            serial = head[14:18]
        if head[14:18] != serial:
            continue
        offset = 0
        for lace in table:
            packet += body[offset:offset + lace]
            offset += lace
            if lace < 255:
                packets.append(bytes(packet))
                packet.clear()
        if len(packets) >= 2 or len(packet) > MAX_PICTURE:
            break
    if len(packets) < 2:
        return
    second = packets[1]
    if second.startswith(b'\x03vorbis'):
        _comments(second[7:], out, picture)
    elif second.startswith(b'OpusTags'):
        _comments(second[8:], out, picture)


# ── MP4 (M4A, M4B) ──────────────────────────────────────────────────────────

_MP4_TEXT = {b'\xa9nam': 'title', b'\xa9ART': 'artist', b'\xa9alb': 'album', b'aART': 'album_artist'}


def _boxes(f: _File, start: int, end: int):
    """(type, where its content starts, where it ends) of the boxes between start and end."""
    for _ in range(MAX_STEPS):
        if start + 8 > end:
            return
        head = f.at(start, 16)
        if len(head) < 8:
            return
        size, kind, skip = struct.unpack('>I', head[:4])[0], head[4:8], 8
        if size == 1 and len(head) == 16:
            size, skip = struct.unpack('>Q', head[8:16])[0], 16
        elif size == 0:
            size = end - start
        if size < skip or start + size > end:
            return
        yield kind, start + skip, start + size
        start += size


def _child(f: _File, start: int, end: int, kind: bytes):
    return next(((a, b) for k, a, b in _boxes(f, start, end) if k == kind), None)


def _mp4(f: _File, out: dict[str, Any], picture: bool) -> None:
    box = (0, f.size)
    for name in (b'moov', b'udta', b'meta', b'ilst'):
        found = _child(f, box[0], box[1], name)
        if not found:
            return
        box = (found[0] + 4, found[1]) if name == b'meta' else found      # meta has a version word
    for kind, start, end in _boxes(f, box[0], box[1]):
        data = _child(f, start, end, b'data')
        if not data:
            continue
        at, length = data[0] + 8, data[1] - data[0] - 8              # after type and locale
        if length <= 0:
            continue
        if kind in _MP4_TEXT:
            out[_MP4_TEXT[kind]] = f.at(at, min(length, 4 * MAX_TEXT)).decode('utf-8', 'replace')
        elif kind in (b'trkn', b'disk') and length >= 4:
            out['track' if kind == b'trkn' else 'disc'] = str(int.from_bytes(f.at(at, 4)[2:4], 'big'))
        elif kind == b'covr':
            out['cover'] = True
            if picture and length <= MAX_PICTURE:
                out['picture'] = f.at(at, length)


# ── All of them ─────────────────────────────────────────────────────────────

def read_tags(name: str, size: int, read: Reader, picture: bool = False) -> dict[str, Any]:
    """{title, artist, album, album_artist, track, disc, cover, picture?}; empty strings and 0 for
    what is not there. Never raises for a damaged file."""
    found: dict[str, Any] = {}
    try:
        f = _File(read, size)
        head = f.at(0, 12)
        if head[:4] == b'fLaC':
            _flac(f, found, picture, 0)
        elif head[:4] == b'OggS':
            _ogg(f, found, picture)
        elif head[4:8] == b'ftyp':
            _mp4(f, found, picture)
        elif name.lower().endswith(('.mp3', '.aac', '.flac')):
            _id3v2(f, found, picture)
            if name.lower().endswith('.mp3'):
                _id3v1(f, found)
    except Exception:  # noqa: BLE001 - a damaged file simply has no (or half) tags
        pass
    result: dict[str, Any] = {k: _clean(str(found.get(k) or '')) for k in ('title', 'artist', 'album', 'album_artist')}
    result['track'] = _number(str(found.get('track') or ''))
    result['disc'] = _number(str(found.get('disc') or ''))
    result['cover'] = bool(found.get('cover'))
    if picture and found.get('picture'):
        result['picture'] = bytes(found['picture'])
    return result
