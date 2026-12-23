#!/usr/bin/env bash
# fetch-models.sh — the model files a source checkout runs voice with: Kokoro (TTS),
# faster-whisper medium.en (local STT), Silero VAD and the speaker-embedding model.
#
#   ./scripts/fetch-models.sh            # fetch whatever is missing
#   ./scripts/fetch-models.sh --check    # report present/missing, download nothing
#   ./scripts/fetch-models.sh --force    # re-download even if present
#
# Every file is the one packages/auth/src/pins.json fixes, checked by the same step the
# installed host uses. Needs `pnpm --filter @patch/auth build` first.
set -euo pipefail
exec node "$(dirname "$0")/fetch-models.mjs" "$@"
