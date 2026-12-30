#!/bin/bash
# Install a reviewed copy outside both the checkout and runner application.
# Defense in depth for the existing owner runner. This is not a sandbox.
set -eu
deny() {
  echo "::error::The owner Mac accepts only approved protected master jobs."
  exit 1
}
[[ ${GITHUB_REPOSITORY:-} == puritysb/AgentDeck &&
   ${GITHUB_REF:-} == refs/heads/master &&
   ${GITHUB_REF_PROTECTED:-} == true ]] || deny
case "${GITHUB_WORKFLOW_REF:-}:${GITHUB_EVENT_NAME:-}:${GITHUB_JOB:-}" in
  puritysb/AgentDeck/.github/workflows/local-deploy.yml@refs/heads/master:push:deploy|\
  puritysb/AgentDeck/.github/workflows/local-deploy.yml@refs/heads/master:workflow_dispatch:deploy|\
  puritysb/AgentDeck/.github/workflows/apple-test.yml@refs/heads/master:push:test-macos) ;;
  *) deny ;;
esac
