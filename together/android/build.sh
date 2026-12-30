#!/usr/bin/env bash
# Builds Together.apk with only the Android SDK's own tools (no Gradle, no libraries).
#   ANDROID_HOME=/path/to/sdk android/build.sh [https://watch.example.com]
# With an address, the app opens straight to it. Without one, it asks the first time.
set -euo pipefail
cd "$(dirname "$0")"
: "${ANDROID_HOME:?Set ANDROID_HOME to your Android SDK folder}"
SERVER="${1:-}"; SERVER="${SERVER%/}"
[[ -z "$SERVER" || "$SERVER" =~ ^https://[A-Za-z0-9.-]+(:[0-9]+)?$ ]] || { echo "The address must look like https://watch.example.com" >&2; exit 1; }
CODE="${VERSION_CODE:-1}"; VERSION="1.$CODE"
TOOLS="$(ls -d "$ANDROID_HOME"/build-tools/[0-9]* | sort -V | tail -1)"
JAR="$ANDROID_HOME/platforms/android-35/android.jar"
[[ -f "$JAR" ]] || { echo "Install the platform first: sdkmanager 'platforms;android-35'" >&2; exit 1; }
rm -rf out; mkdir -p out/gen/app/together out/classes out/dex
cat > out/gen/app/together/BuildInfo.java <<J
package app.together;
final class BuildInfo { static final String SERVER = "$SERVER", VERSION = "$VERSION"; }
J
"$TOOLS/aapt2" compile --dir res -o out/res.zip
"$TOOLS/aapt2" link out/res.zip -I "$JAR" --manifest AndroidManifest.xml --java out/gen --min-sdk-version 26 --target-sdk-version 35 --version-code "$CODE" --version-name "$VERSION" -o out/base.apk
find src out/gen -name '*.java' > out/sources.txt
javac -nowarn -source 11 -target 11 -encoding UTF-8 -XDstringConcat=inline -classpath "$JAR" -d out/classes @out/sources.txt
find out/classes -name '*.class' > out/classes.txt
"$TOOLS/d8" --release --min-api 26 --lib "$JAR" --output out/dex @out/classes.txt
(cd out/dex && zip -q ../base.apk classes.dex)
"$TOOLS/zipalign" -f -p 4 out/base.apk out/aligned.apk
"$TOOLS/apksigner" sign --ks signing/together.p12 --ks-type PKCS12 --ks-pass file:signing/password.txt --out out/Together.apk out/aligned.apk
"$TOOLS/apksigner" verify --verbose out/Together.apk | head -4
echo "Built android/out/Together.apk"
