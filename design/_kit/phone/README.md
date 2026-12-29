# Phone screens

The Android app runs on a headless emulator against the local test stack, with
test data and no real account. From the repo root:

1. Start the stack on its own ports and data folder:
   `docker compose -p patch-phone -f docker-compose.test.yml -f design/_kit/phone/compose.override.yml up -d --build`
   and check `curl localhost:23000/api/healthz`.
2. Build the APK from your tree with
   `node scripts/build-apk-local.mjs --version <v> --sha <sha> --built-at <iso>`,
   then start the emulator on a port adb scans (5554–5584):
   `$ANDROID_HOME/emulator/emulator -avd patch-smoke -no-window -no-audio -port 5580 &`.
   Address it as `adb -s emulator-5580` throughout, so no phone plugged in is touched.
3. `adb -s emulator-5580 install -r <apk>`, `pm clear dev.patchhq.app`, then get a pairing code
   (`uri`; good for ten minutes, once):
   `docker compose -p patch-phone -f docker-compose.test.yml -f design/_kit/phone/compose.override.yml exec server node dist/scripts/pair.js --json --url http://10.0.2.2:23000`
4. Open the app, tap Scan code, and without allowing the camera tap the paste field, type the code
   with `adb -s emulator-5580 shell "input text '<uri>'"` and tap Pair. It lands on Chats.
5. Drive with `adb shell input`, find things with `uiautomator dump`, capture with `screencap`.
6. Tear down: `docker compose -p patch-phone -f docker-compose.test.yml -f design/_kit/phone/compose.override.yml down -v`
   and `adb -s emulator-5580 emu kill`.

Known gap: the test server does not serve app updates, so the emulator runs the
APK's built-in code. Settings → Updates says which bundle the phone runs.

`reference/` holds captures to check phone mockups against.
