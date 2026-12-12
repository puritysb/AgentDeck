"""Read existing legacy pairing and remove saved connections on request."""

import errno
import os

DEFAULT_PORT = 9120
PAIRING_PATH = "/apps/AgentDeck/pairing.txt"


def settings_form():
    return {
        "title": "AgentDeck Connections",
        "form": [
            {"type": "input", "name": "daemon_host", "caption": "Saved legacy daemon address",
             "default": "", "attributes": {"maxLength": 253, "placeholder": "192.168.1.10"}},
            {"type": "input", "name": "daemon_port", "caption": "Saved legacy daemon port",
             "default": str(DEFAULT_PORT), "attributes": {"maxLength": 5}},
            {"type": "input", "name": "forget_pairing", "caption": "Forget saved connection",
             "default": "", "attributes": {"maxLength": 6, "placeholder": "UNPAIR"},
             "tip": "Type UNPAIR, save, then reopen AgentDeck. Removes the saved connection. Server credentials can be revoked separately."},
        ],
    }


def _endpoint(host, port):
    host = host.strip()
    if not host or len(host) > 253 or not all(
        char in "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789.-" for char in host
    ):
        raise ValueError("Invalid daemon address")
    port = int(port or DEFAULT_PORT)
    if not 1 <= port <= 65535:
        raise ValueError("Invalid daemon port")
    return host, port


def _valid_token(token):
    return isinstance(token, str) and len(token) == 32 and all(
        char in "0123456789abcdefABCDEF" for char in token
    )


def _stored_pairing():
    try:
        with open(PAIRING_PATH) as file:
            host = file.readline().strip()
            token = file.readline().strip()
            host, port = _endpoint(host, file.readline().strip())
    except (OSError, ValueError):
        return None
    return (host, port, token) if _valid_token(token) else None


def _remove_if_present(path):
    try:
        os.remove(path)
    except OSError as error:
        # A storage/access failure is not evidence that credentials are gone.
        if not error.args or error.args[0] != errno.ENOENT:
            raise


def _forget_pairing():
    # Remove a partially written credential too. Keep the request armed if
    # either removal fails, so the next resume cannot reconnect silently.
    _remove_if_present(PAIRING_PATH)
    _remove_if_present(PAIRING_PATH + ".new")
    secure_path = PAIRING_PATH.rsplit("/", 1)[0] + "/device-tls.json"
    _remove_if_present(secure_path)
    _remove_if_present(secure_path + ".new")
    _remove_if_present(secure_path + ".required")


def forget_connection(manager):
    """Honor explicit deletion before selecting either secure or legacy mode."""
    config = manager.config() if manager else None
    config = config if isinstance(config, dict) else {}
    forget = config.get("forget_pairing") or ""
    if not forget:
        return False
    if not isinstance(forget, str) or forget.strip().upper() != "UNPAIR":
        raise ValueError("Type UNPAIR to forget the connection")
    _forget_pairing()
    config["forget_pairing"] = ""
    config["pairing_code"] = ""
    manager.config(config)
    return True


def connection_settings(manager):
    if forget_connection(manager):
        return None
    config = manager.config() if manager else None
    config = config if isinstance(config, dict) else {}
    if config.get("pairing_code"):
        # An interrupted legacy setup can leave an unused code in settings.
        # Clear it without sending it or changing the saved endpoint.
        config["pairing_code"] = ""
        manager.config(config)
    _remove_if_present(PAIRING_PATH + ".new")
    saved = _stored_pairing()
    host = config.get("daemon_host") or ""
    if not host or (saved and _endpoint(host, config.get("daemon_port")) == saved[:2]):
        return saved
    return None
