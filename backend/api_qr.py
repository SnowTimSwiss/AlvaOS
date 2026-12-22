"""The Hub address as a QR code, for the person's phone (Users). See files_server.py for the other one."""

import base64
import io
import ipaddress
import socket

from flask import Blueprint, jsonify

import tls_manager
from api_files import HTTPS_PORT, PORT
from auth_manager import require_auth

bp = Blueprint('qr', __name__)

HOME_NETS = tuple(ipaddress.ip_network(n) for n in ('10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16'))
NOT_THE_LAN = ('lo', 'docker', 'veth', 'br-', 'virbr', 'tun', 'tap', 'wg', 'tailscale')


def _at_home(address: str) -> bool:
    ip = ipaddress.ip_address(address)
    return any(ip in net for net in HOME_NETS)


def lan_ip() -> str:
    """The NAS's address in the home network, or '' if there is none."""
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as probe:
            probe.connect(('192.0.2.1', 9))      # sends nothing: only asks which address the default route uses
            address = probe.getsockname()[0]
        if _at_home(address):
            return address
    except OSError:
        pass                                     # no default route: look at the network cards
    try:
        import psutil
        for name, addresses in psutil.net_if_addrs().items():
            if name.startswith(NOT_THE_LAN):
                continue
            for entry in addresses:
                if entry.family == socket.AF_INET and _at_home(entry.address):
                    return entry.address
    except Exception:  # noqa: BLE001 - no psutil or no cards: no QR code, the page shows the address
        pass
    return ''


def hub_url() -> str:
    # The IP, not name.local (many Android phones cannot look that up); https only if required (else a certificate warning).
    address = lan_ip()
    if not address:
        return ''
    if tls_manager.https_only():
        return f'https://{address}:{HTTPS_PORT}/'
    return f'http://{address}:{PORT}/'


def _qr_data_url(text: str) -> str:
    """Dark on white with the usual quiet margin, so it also scans from a dark page."""
    try:
        import qrcode
        import qrcode.image.svg
        image = qrcode.make(text, image_factory=qrcode.image.svg.SvgPathFillImage, border=4)
        buf = io.BytesIO()
        image.save(buf)
        return 'data:image/svg+xml;base64,' + base64.b64encode(buf.getvalue()).decode()
    except Exception:  # noqa: BLE001 - the QR code is optional
        return ''


@bp.route('/api/v1/hub/qr', methods=['GET'])
@require_auth(require_admin=True)
def hub_qr():
    """{qr: image data URL or ''}. Holds only the Hub address: no password, no sign-in token."""
    url = hub_url()
    return jsonify({'qr': _qr_data_url(url) if url else ''})
