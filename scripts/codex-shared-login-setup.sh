#!/bin/bash
set -euo pipefail

script_dir=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
source "$script_dir/codex-shared-login.sh"

desktop_cli_available() { [[ -x "$codex_cli" ]]; }

stop_job() {
  local job=$1
  if login_env print "$job" >/dev/null 2>&1; then
    login_env bootout "$job"
  fi
}

configure_login() (
  label=dev.agentdeck.codex-shared-login
  domain=gui/$(/usr/bin/id -u)
  job=$domain/$label
  directory=$HOME/Library/Application\ Support/AgentDeck/CodexShared
  # Reuse the original AgentDeck login job's path when upgrading a manual install.
  runner=$directory/app-server-login.zsh
  plist=$HOME/Library/LaunchAgents/$label.plist
  log_directory=$HOME/Library/Logs/AgentDeck
  log_file=$log_directory/codex-shared-login.log

  if [[ -L "$plist" || -L "$runner" ]]; then
    login_error 'The AgentDeck login job uses a symbolic link. Inspect it before proceeding.'
  fi

  if [[ -e "$plist" ]]; then
    if [[ "$(/usr/bin/plutil -extract Label raw -o - "$plist")" != "$label" ||
          "$(/usr/bin/plutil -extract ProgramArguments.1 raw -o - "$plist")" != "$runner" ]]; then
      login_error 'The existing login job points to a different program.'
    fi
  elif [[ -e "$runner" ]] || login_env print "$job" >/dev/null 2>&1; then
    login_error 'An existing login job or runner has no matching plist. Inspect it before proceeding.'
  fi

  if [[ "$1" == uninstall ]]; then
    [[ -e "$plist" ]] || exit 0
    stop_job "$job"
    if [[ "$(login_env getenv "$url_key")" == "$shared_url" ]]; then
      if [[ "$(login_env getenv "$mode_key")" == 1 ]]; then login_env unsetenv "$mode_key"; fi
      login_env unsetenv "$url_key"
    fi
    /bin/rm -f "$plist" "$runner"
    printf 'Removed the login job. Reopen ChatGPT when ready to use its regular launch settings.\n'
    exit 0
  fi

  if ! desktop_cli_available; then
    login_error 'Install ChatGPT Desktop in /Applications before installing the login job.'
  fi

  umask 077
  /bin/mkdir -p "$directory" "$(dirname "$plist")" "$log_directory"
  runner_stage=$(/usr/bin/mktemp "$directory/.runner.XXXXXXXX")
  plist_stage=$(/usr/bin/mktemp "$(dirname "$plist")/.codex-shared-login.XXXXXXXX")
  trap '/bin/rm -f "$runner_stage" "$plist_stage"' EXIT

  /bin/cp "$script_dir/codex-shared-login.sh" "$runner_stage"
  /usr/bin/plutil -create xml1 "$plist_stage"
  /usr/bin/plutil -insert Label -string "$label" "$plist_stage"
  /usr/bin/plutil -insert ProgramArguments -json '["/bin/bash"]' "$plist_stage"
  /usr/bin/plutil -insert ProgramArguments.1 -string "$runner" "$plist_stage"
  /usr/bin/plutil -insert LimitLoadToSessionType -string Aqua "$plist_stage"
  /usr/bin/plutil -insert RunAtLoad -bool YES "$plist_stage"
  /usr/bin/plutil -insert StandardOutPath -string "$log_file" "$plist_stage"
  /usr/bin/plutil -insert StandardErrorPath -string "$log_file" "$plist_stage"
  /usr/bin/plutil -lint "$plist_stage" >/dev/null

  stop_job "$job"
  /bin/mv -f "$runner_stage" "$runner"
  /bin/mv -f "$plist_stage" "$plist"
  login_env bootstrap "$domain" "$plist"
  printf 'Loaded %s. Check %s for login-time errors.\n' "$label" "$log_file"
)

if [[ "${BASH_SOURCE[0]}" == "$0" ]]; then
  if [[ "$(/usr/bin/uname -s)" != Darwin || $# != 1 || ( "$1" != install && "$1" != uninstall ) ]]; then
    printf 'Usage on macOS: bash %s install|uninstall\n' "$0" >&2
    exit 2
  fi
  configure_login "$1"
fi
