#!/usr/bin/env bash
set -euo pipefail

cd src/android
chmod +x ./gradlew
./gradlew :app:assembleDebug --console=plain \
  -PAPI_BASE_URL=http://10.0.2.2:3195/ \
  -PWS_BASE_URL=ws://10.0.2.2:3195/ws
cd ../..

adb install -r src/android/app/build/outputs/apk/debug/app-debug.apk
adb shell am force-stop com.facetext.android
adb shell am start -n com.facetext.android/.MainActivity

app_started=false
for attempt in $(seq 1 30); do
  if adb shell pidof com.facetext.android >/dev/null 2>&1; then
    app_started=true
    break
  fi
  sleep 1
done
if [ "$app_started" != true ]; then
  echo "FaceText did not start in the Android emulator."
  adb logcat -d -t 300
  exit 1
fi

sleep 3
mkdir -p docs/screenshots
adb exec-out screencap -p > docs/screenshots/android.png
test -s docs/screenshots/android.png
