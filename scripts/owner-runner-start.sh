#!/bin/bash
# Install a reviewed copy outside both the checkout and runner application.
# Defense in depth for the two owner runners. This is not a sandbox.
set -eu
deny() {
  echo "::error::The owner Mac accepts only approved protected master jobs."
  exit 1
}
[[ ${GITHUB_REPOSITORY:-} == puritysb/AgentDeck &&
   ${GITHUB_REF:-} == refs/heads/master &&
   ${GITHUB_REF_PROTECTED:-} == true ]] || deny
case "${AGENTDECK_RUNNER_ROLE:-}:${GITHUB_WORKFLOW_REF:-}:${GITHUB_EVENT_NAME:-}:${GITHUB_JOB:-}" in
  deploy:puritysb/AgentDeck/.github/workflows/local-deploy.yml@refs/heads/master:push:deploy|\
  deploy:puritysb/AgentDeck/.github/workflows/local-deploy.yml@refs/heads/master:workflow_dispatch:deploy) ;;
  macos-tests:puritysb/AgentDeck/.github/workflows/apple-test.yml@refs/heads/master:push:test-macos)
    [[ ${GITHUB_RUN_ATTEMPT:-} == 1 ]] || deny ;;
  *) deny ;;
esac
