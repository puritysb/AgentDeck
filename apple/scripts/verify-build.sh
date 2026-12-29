#!/bin/bash
# Unsigned local verification of the same configurations checked by Apple CI.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
PLATFORM="${1:?macOS, iOS or watchOS required}"
CONFIGURATION="${2:?build configuration required}"
SCHEME="AgentDeck_$PLATFORM"
set --
case "$CONFIGURATION" in
    Debug|Release) DOT_MODE=excluded ;;
    CloudKitPoCDebug) DOT_MODE=excluded; SCHEME="AgentDeck_CloudKitPoC_$PLATFORM" ;;
    DotPreviewDebug|DotPreviewRelease) DOT_MODE=preview ;;
    *) echo "Unknown configuration: $CONFIGURATION" >&2; exit 2 ;;
esac
DERIVED="${AGENTDECK_APPLE_DERIVED_DATA:-$ROOT/apple/build/verification/DerivedData}"
case "$PLATFORM" in
    macOS)
        ACTION=test
        if [ "$CONFIGURATION" = Release ]; then ACTION=build; fi
        DESTINATION='platform=macOS'; PRODUCTS="$CONFIGURATION"
        if [ "$CONFIGURATION" = CloudKitPoCDebug ]; then
            set -- -only-testing:AgentDeckTests_macOS/CloudKitProbeTests \
                   -only-testing:AgentDeckTests_macOS/RemoteObservationProjectionTests \
                   -only-testing:AgentDeckTests_macOS/RemoteObservationPersistenceTests \
                   -only-testing:AgentDeckTests_macOS/WatchGlanceTests \
                   -only-testing:AgentDeckTests_macOS/WatchObservationModelTests \
                   -only-testing:AgentDeckTests_macOS/RemoteObservationProductTests \
                   -only-testing:AgentDeckTests_macOS/RemoteObservationCloudStoreTests
        elif [ "$ACTION" = test ] && [ "${AGENTDECK_SKIP_SOAK:-}" = 1 ]; then
            # Holds one socket for 125 s, 44% of the suite. verify:changed sets
            # this only when the diff leaves the connection code alone.
            set -- -skip-testing:AgentDeckTests_macOS/BridgeConnectionLifetimeTests
        fi
        ;;
    iOS) ACTION=build; DESTINATION='generic/platform=iOS Simulator'; PRODUCTS="$CONFIGURATION-iphonesimulator" ;;
    watchOS)
        case "$CONFIGURATION" in Debug|Release) ;; *) echo "Watch verification uses Debug or Release" >&2; exit 2 ;; esac
        ACTION=build; DESTINATION='generic/platform=watchOS Simulator'; PRODUCTS="$CONFIGURATION-watchsimulator"
        ;;
    *) echo "Unknown platform: $PLATFORM" >&2; exit 2 ;;
esac
# XcodeGen derives group IDs from the checkout folder's name, so each worktree
# rewrote the tracked project and every later run saw changed build settings.
# Generate through a link with the repository's own name.
LINK_DIR="$(mktemp -d)"
ln -s "$ROOT" "$LINK_DIR/AgentDeck"
xcodegen generate --spec "$LINK_DIR/AgentDeck/apple/project.yml"
rm "$LINK_DIR/AgentDeck"
rmdir "$LINK_DIR"
xcodebuild "$ACTION" -project "$ROOT/apple/AgentDeck.xcodeproj" \
    -scheme "$SCHEME" -configuration "$CONFIGURATION" \
    -destination "$DESTINATION" -derivedDataPath "$DERIVED" CODE_SIGNING_ALLOWED=NO "$@"
if [ "$PLATFORM" != watchOS ]; then
    python3 "$ROOT/apple/scripts/verify-dot-build.py" "$DERIVED/Build/Products/$PRODUCTS/AgentDeck.app" "$DOT_MODE"
    python3 "$ROOT/apple/scripts/verify-remote-observation.py" --self-test
    python3 "$ROOT/apple/scripts/verify-remote-observation.py" "$DERIVED/Build/Products/$PRODUCTS/AgentDeck.app" --unsigned
fi

if [ "$PLATFORM" = watchOS ]; then
    test -f "$DERIVED/Build/Products/$PRODUCTS/AgentDeck.app/PlugIns/AgentDeckWatchWidgets.appex/AgentDeckWatchWidgets"
fi
