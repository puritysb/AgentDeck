"""Clear abandoned codes and honor explicit local removal requests."""

import errno
import os

PAIRING_PATH = "/apps/AgentDeck/pairing.txt"


def settings_form():
    return {
        "title": "AgentDeck Connections",
        "form": [
            {"type": "input", "name": "forget_pairing", "caption": "Forget saved connection",
             "default": "", "attributes": {"maxLength": 6, "placeholder": "UNPAIR"},
             "tip": "Type UNPAIR, save, then reopen AgentDeck. Removes the saved connection. Server credentials can be revoked separately."},
        ],
    }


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
    """Never read a saved shared secret, even when TLS setup is missing."""
    config = manager.config() if manager else None
    config = config if isinstance(config, dict) else {}
    forget = config.get("forget_pairing") or ""
    if not forget:
        if config.get("pairing_code"):
            # Clear interrupted legacy setup without transmitting its code.
            config["pairing_code"] = ""
            manager.config(config)
        _remove_if_present(PAIRING_PATH + ".new")
        return False
    if not isinstance(forget, str) or forget.strip().upper() != "UNPAIR":
        raise ValueError("Type UNPAIR to forget the connection")
    _forget_pairing()
    config["forget_pairing"] = ""
    config["pairing_code"] = ""
    manager.config(config)
    return True
