#!/usr/bin/env bash
# API 33/34 discovery fixtures and the API 35 default. Update the checksums
# when changing Robolectric's instrumentation version or the SDK matrix.
set -euo pipefail
manifest="$(dirname "$0")/robolectric-sdks.sha256"
dir="${1:?Expected an SDK cache directory}"
mkdir -p "$dir"
verified() {
    printf '%s  %s\n' "$1" "$2" | shasum -a 256 -c - >/dev/null 2>&1
}
while read -r checksum jar; do
    [[ "$checksum" =~ ^[0-9a-f]{64}$ && "$jar" =~ ^android-all-instrumented-([0-9]+-robolectric-[0-9]+-i[0-9]+)\.jar$ ]]
    version="${BASH_REMATCH[1]}"
    target="$dir/$jar"
    if [[ -f "$target" ]] && verified "$checksum" "$target"; then continue; fi
    # One serial download per missing SDK, outside the test JVM. A cold
    # runner can use the Central mirror even when repo1 is rate limited.
    temp=$(mktemp "$dir/.sdk.XXXXXXXX")
    trap 'rm -f "$temp"' EXIT
    for repo in https://maven-central.storage-download.googleapis.com/maven2 https://repo.maven.apache.org/maven2; do
        if curl --fail --silent --show-error --proto '=https' --connect-timeout 10 \
            --max-time 180 --retry 1 --retry-max-time 90 --output "$temp" \
            "$repo/org/robolectric/android-all-instrumented/$version/$jar" &&
            verified "$checksum" "$temp"; then
            mv "$temp" "$target"
            break
        fi
    done
    if [[ -e "$temp" ]]; then echo "No verified download for $jar" >&2; exit 1; fi
    trap - EXIT
done < "$manifest"
