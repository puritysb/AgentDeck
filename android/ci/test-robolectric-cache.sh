#!/usr/bin/env bash
# Exercise the actual downloader with a tiny fixture and no network access.
set -euo pipefail
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
cp "$(dirname "$0")/prepare-robolectric.sh" "$work/"
cd "$work"
jar=android-all-instrumented-13-robolectric-9030017-i7.jar
printf 'valid' > "$jar"
shasum -a 256 "$jar" > robolectric-sdks.sha256
cat > curl <<'MOCK'
#!/usr/bin/env bash
set -eu
while [[ "$1" != --output ]]; do shift; done
echo "$3" >> requests
case "$3" in
    https://maven-central.storage-download.googleapis.com/*) exit 22 ;;
    https://repo.maven.apache.org/*) printf '%s' "${RESPONSE-valid}" > "$2" ;;
    *) exit 1 ;;
esac
MOCK
chmod +x curl
export PATH="$work:$PATH"
bash prepare-robolectric.sh cache
cmp "$jar" "cache/$jar"
test "$(wc -l < requests)" -eq 2
bash prepare-robolectric.sh cache
test "$(wc -l < requests)" -eq 2
printf 'corrupt' > "cache/$jar"
if RESPONSE=wrong bash prepare-robolectric.sh cache 2>failure; then exit 1; fi
grep -q 'No verified download' failure
bash prepare-robolectric.sh cache
cmp "$jar" "cache/$jar"
