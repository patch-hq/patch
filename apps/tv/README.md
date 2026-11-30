# Patch TV

The native Android TV app for a TV running Google TV or Android TV (spec/16 § TV). It is a Patch device: it holds the control socket, runs the TV tools' commands, draws the display page, keeps the bedtime and the PIN lock, and updates itself.

Build: `ANDROID_HOME=… ./gradlew :app:assembleDebug`. Unit tests: `./gradlew :app:testDebugUnitTest`. Release builds come from CI (`scripts/build-tv-apk.mjs`).

Set a TV up from Settings → Devices → TV, which shows the commands. Try it without a TV on an Android TV emulator image (`system-images;android-34;google-tv;arm64-v8a`).
