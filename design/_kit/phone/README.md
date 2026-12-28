# Phone screens

The Android app runs on a headless emulator against the local test stack, with
test data and no real account. From the repo root:

1. Start the stack on its own ports and data folder:
   `docker compose -p patch-phone -f docker-compose.test.yml -f design/_kit/phone/compose.override.yml up -d --build`
   and check `curl localhost:23000/api/healthz`.
2. Mint a phone login (valid one hour), then restart the server (it reads logins at start):
   `docker compose -p patch-phone -f docker-compose.test.yml -f design/_kit/phone/compose.override.yml run --rm --no-deps --entrypoint node seed dist/scripts/mint-surface-jwt.js --account patch-test --surface emu-phone --kind mobile --data-dir /data --keypair /fixtures/user-keypair.json`
   `docker compose -p patch-phone -f docker-compose.test.yml -f design/_kit/phone/compose.override.yml restart server`
3. Build the APK from your tree with
   `node scripts/build-apk-local.mjs --test-links --version <v> --sha <sha> --built-at <iso>`
   (a release's APK does not take the pairing link in step 4), then start the emulator on a port adb scans (5554–5584):
   `$ANDROID_HOME/emulator/emulator -avd patch-smoke -no-window -no-audio -port 5580 &`.
   Address it as `adb -s emulator-5580` throughout, so no phone plugged in is touched.
4. `adb -s emulator-5580 install -r <apk>`, `pm clear dev.patchhq.app`, then pair by opening
   `patch://pair?credential=<credential>&server=http%3A%2F%2F10.0.2.2%3A23000`
   with `am start -a android.intent.action.VIEW -d '<link>' dev.patchhq.app`. One open pairs
   and lands on Chats.
5. Drive with `adb shell input`, find things with `uiautomator dump`, capture with `screencap`.
6. Tear down: `docker compose -p patch-phone -f docker-compose.test.yml -f design/_kit/phone/compose.override.yml down -v`
   and `adb -s emulator-5580 emu kill`.

Known gap: the test server does not serve app updates, so the emulator runs the
APK's built-in code. Settings → Updates says which bundle the phone runs.

`reference/` holds captures to check phone mockups against.
