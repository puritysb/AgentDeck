#!/bin/bash
set -euo pipefail

desktop_app=/Applications/ChatGPT.app
codex_cli=$desktop_app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex
shared_socket=$HOME/.codex/app-server-control/app-server-control.sock
shared_url=ws+unix://localhost$shared_socket:/rpc
mode_key=CODEX_APP_SERVER_USE_LOCAL_DAEMON
url_key=CODEX_APP_SERVER_WS_URL

login_env() { /bin/launchctl "$@"; }
start_app_server() { CODEX_HOME="$HOME/.codex" "$codex_cli" app-server daemon start; }
shared_server_ready() {
  [[ -S "$shared_socket" ]] &&
    CODEX_HOME="$HOME/.codex" "$codex_cli" app-server daemon version >/dev/null
}

find_desktop_pid() {
  /bin/ps -axo pid=,comm= | /usr/bin/awk -v app="$desktop_app/Contents/MacOS/ChatGPT" '
    $2 == app && !found { print $1; found=1 }
  '
}

desktop_environment() { /bin/ps eww -p "$1" -o command=; }

restart_desktop() {
  local pid=$1 attempt
  [[ "$(find_desktop_pid)" == "$pid" ]] || return 1
  kill -TERM "$pid" || return 1
  for ((attempt = 0; attempt < 50; attempt++)); do
    if ! kill -0 "$pid" 2>/dev/null; then
      /usr/bin/open -a "$desktop_app" --env "$mode_key=1" --env "$url_key=$shared_url"
      return
    fi
    /bin/sleep 0.2
  done
  return 1
}

login_error() { printf '%s\n' "$*" >&2; return 1; }

run_shared_login() {
  local original_mode original_url pid desktop_env
  original_mode=$(login_env getenv "$mode_key")
  original_url=$(login_env getenv "$url_key")
  if [[ -n "$original_mode" && "$original_mode" != 1 ||
        -n "$original_url" && "$original_url" != "$shared_url" ||
        -n "$(login_env getenv CODEX_CLI_PATH)" ||
        -n "$(login_env getenv CODEX_APP_SERVER_FORCE_CLI)" ]]; then
    login_error 'Conflicting Codex login environment. Review the existing settings before enabling sharing.'
    return 1
  fi

  if ! shared_server_ready; then
    if ! start_app_server || ! shared_server_ready; then
      login_error 'Shared Codex App Server did not become ready.'
      return 1
    fi
  fi

  login_env setenv "$url_key" "$shared_url" || return 1
  if ! login_env setenv "$mode_key" 1; then
    if [[ -z "$original_url" ]]; then login_env unsetenv "$url_key"; fi
    return 1
  fi

  pid=$(find_desktop_pid) || return 1
  [[ -n "$pid" ]] || return 0
  # Process environment can contain credentials. Use it only for this comparison.
  desktop_env=$(desktop_environment "$pid") || return 1
  if [[ " $desktop_env " == *" $mode_key=1 "* &&
        " $desktop_env " == *" $url_key=$shared_url "* &&
        " $desktop_env " != *" CODEX_CLI_PATH="* &&
        " $desktop_env " != *" CODEX_APP_SERVER_FORCE_CLI="* ]]; then
    return 0
  fi
  restart_desktop "$pid" || login_error 'Could not reopen ChatGPT with the shared App Server settings.'
}

if [[ "${BASH_SOURCE[0]}" == "$0" ]]; then
  run_shared_login
fi
