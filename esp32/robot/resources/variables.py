"""
Dynamic variables for Robot Framework ESP32 tests.

Robot Framework imports this as a variable file:
  Variables    ../resources/variables.py

Provides board configurations, firmware size limits, and paths.
"""

import os
import platform

import yaml

# --- Paths ---
PROJECT_DIR = os.path.normpath(os.path.join(os.path.dirname(__file__), '..', '..'))
BUILD_DIR = os.path.join(PROJECT_DIR, '.pio', 'build')

# --- Board configurations ---
with open(os.path.join(os.path.dirname(__file__), 'device_inventory.yaml')) as inventory:
    BOARDS = yaml.safe_load(inventory)['devices']
ALL_BOARD_ENVS = [b['env'] for b in BOARDS.values() if 'min_firmware_bytes' in b]
BOARDS['boot_test_qspi'] = {'env': BOARDS['round_amoled']['boot_test_env']}

# --- Serial settings ---
SERIAL_BAUDRATE = 115200
BOOT_TIMEOUT_SEC = 30

# --- Firmware paths ---
def firmware_path(board_env: str) -> str:
    return os.path.join(BUILD_DIR, board_env, 'firmware.bin')

def partitions_path(board_env: str) -> str:
    return os.path.join(BUILD_DIR, board_env, 'partitions.bin')

# --- Robot Framework variable interface ---
def get_variables():
    """Called by Robot Framework to get variables."""
    return {
        'PROJECT_DIR': PROJECT_DIR,
        'BUILD_DIR': BUILD_DIR,
        'BOARDS': BOARDS,
        'ALL_BOARD_ENVS': ALL_BOARD_ENVS,
        'SERIAL_BAUDRATE': SERIAL_BAUDRATE,
        'BOOT_TIMEOUT_SEC': BOOT_TIMEOUT_SEC,
        'IS_MACOS': platform.system() == 'Darwin',
        'IS_LINUX': platform.system() == 'Linux',
    }
