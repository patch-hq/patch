# Updater real-cycle check

Manual check that the Mac updater really stages, restarts and hands over, run against a signed test copy with its own bundle id, so it never touches an installed Patch.

Usage: `UT_SIGN_IDENTITY="<keychain identity>" testing/updater-real-cycle/run.sh build`, then `run.sh cycle` or `run.sh handover a|b`; state is kept in `$UT_WORK` (default `/tmp/patch-updater-cycle`). Re-run after any change to `packages/desktop/src/updater*.ts` or `shipit.ts`.
The hand-over run uses a fake `osascript`, so no dialog appears on screen.
