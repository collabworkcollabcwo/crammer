#!/bin/bash
# Builds and signs Crammer.apk with the plain Android SDK tools (no Gradle needed).
# Usage: ./build.sh            → Crammer.apk (next to this script)
set -euo pipefail
cd "$(dirname "$0")"

SDK="${ANDROID_SDK_ROOT:-/opt/homebrew/share/android-commandlinetools}"
BT="$SDK/build-tools/35.0.0"
PLATFORM="$SDK/platforms/android-34/android.jar"
# bump both for every release, or phones won't take the update (the app compares VERSION_NAME with the GitHub tag)
VERSION_CODE="${VERSION_CODE:-4}"
VERSION_NAME="${VERSION_NAME:-1.3}"
OUT="${OUT:-Crammer.apk}"
B="$(mktemp -d)"

# TEST=1 adds a test-only screen (test-android/) that hosts the widget on an emulator. Never release that build.
MANIFEST="AndroidManifest.xml"
SOURCES="src"
if [ "${TEST:-0}" = "1" ]; then
  MANIFEST="$B/AndroidManifest.xml"
  sed 's#</application>#    <activity android:name=".WidgetTestHost" android:exported="true" />\
    </application>#' AndroidManifest.xml > "$MANIFEST"
  SOURCES="src test-android"
  OUT="${TEST_OUT:-$B/Crammer-test.apk}"
  echo "TEST BUILD -> $OUT"
fi

echo "1/6 resources"
"$BT/aapt2" compile --dir res -o "$B/res.zip"
"$BT/aapt2" link -o "$B/base.apk" -I "$PLATFORM" --manifest "$MANIFEST" --java "$B/gen" \
  --min-sdk-version 26 --target-sdk-version 34 --version-code "$VERSION_CODE" --version-name "$VERSION_NAME" "$B/res.zip"

echo "2/6 compile"
mkdir -p "$B/classes"
# core-lambda-stubs.jar lets javac compile lambdas against android.jar; d8 then rewrites them for Android
javac -nowarn -Xlint:-options -source 8 -target 8 -bootclasspath "$PLATFORM:$BT/core-lambda-stubs.jar" -classpath "$PLATFORM" -d "$B/classes" \
  $(find $SOURCES "$B/gen" -name '*.java')

echo "3/6 dex"
mkdir -p "$B/dex"
"$BT/d8" --release --min-api 26 --lib "$PLATFORM" --output "$B/dex" $(find "$B/classes" -name '*.class')

echo "4/6 package"
(cd "$B/dex" && zip -q -j "$B/base.apk" classes.dex)
"$BT/zipalign" -f -p 4 "$B/base.apk" "$B/aligned.apk"

echo "5/6 sign"
# One signing key, kept beside this script and never published. Android only installs an update
# over an existing app if it is signed with the same key, so keep these two files.
KS="crammer-release.keystore"
PASS_FILE="signing.pass"
if [ ! -f "$KS" ]; then
  openssl rand -hex 24 > "$PASS_FILE"
  chmod 600 "$PASS_FILE"
  keytool -genkeypair -keystore "$KS" -storepass:file "$PASS_FILE" -keypass:file "$PASS_FILE" -alias crammer \
    -keyalg RSA -keysize 2048 -validity 10000 -dname "CN=Crammer" >/dev/null 2>&1
fi
# (the key uses the keystore's password, so only --ks-pass is given)
"$BT/apksigner" sign --ks "$KS" --ks-key-alias crammer --ks-pass "file:$PASS_FILE" --out "$OUT" "$B/aligned.apk"

echo "6/6 verify"
"$BT/apksigner" verify --verbose "$OUT" | head -4
"$BT/aapt2" dump badging "$OUT" | grep -E "^package:|^sdkVersion|^targetSdkVersion|^application-label:|launchable-activity"
ls -la "$OUT" | awk '{print "built: " $NF " (" $5 " bytes)"}'
