# Turn-ending tuning (direct calls)

Goal: a turn ends promptly after the person stops talking, with no premature cuts, from the existing signals only (Silero VAD → Smart Turn → STT → chat agent → TTS) and their settings. No word lists, no ad-hoc timers (spec/07 § Fixed timings).

Method: after each real call, `patch logs --host <host> --lines 8000 > call.log; node scripts/direct-call-turns.mjs call.log [--call <id>]`, then record the numbers below and any setting change as old → new.

## Settings in force

| Setting                  | Value                                                            | Since    |
| ------------------------ | ---------------------------------------------------------------- | -------- |
| directCallVadThreshold   | 0.7                                                              | baseline |
| directCallPauseMs        | 500                                                              | baseline |
| directCallTurnComplete   | 0.5                                                              | baseline |
| directCallTurnEndQuietMs | 3000 (enabled)                                                   | baseline |
| directCallMinSpeechMs    | default (200)                                                    | baseline |
| STT                      | Deepgram nova-3 (one request per utterance, after the turn ends) | baseline |

## Baseline (two calls from before the detailed log, phone, same settings)

Read from the old log format (no transcripts, so cut-offs cannot be seen in it).

|                                         | call 923ecced (90 turns) | call eec42c6c (42 turns) |
| --------------------------------------- | ------------------------ | ------------------------ |
| ended by Smart Turn / by the 3 s quiet  | 73 / 20                  | 35 / 7                   |
| last speech → decision, median / p90    | 512 ms / 3008 ms         | 512 ms / 3008 ms         |
| transcribe, median / p90                | 1366 / 2164 ms           | 1211 / 1752 ms           |
| last speech → turn sent, median / p90   | 2086 / 4978 ms           | 1880 / 4554 ms           |
| sent → reply text, median / p90         | 2503 / 9550 ms           | 1078 / 4590 ms           |
| sent → first sound, median / p90        | 4523 / 12007 ms          | 3304 / 6966 ms           |
| last speech → first sound, median / p90 | 7211 / 16535 ms          | 7160 / 11136 ms          |

What the baseline says:

- The ending decision itself is 512 ms (the 500 ms pause setting plus the model) when Smart Turn says finished. About one turn in five instead waits the full 3 s quiet because Smart Turn scored it well under 0.5 (often 0.01–0.3) after the last word. Whether those were real mid-thought pauses or Smart Turn under-scoring needs the transcripts the new log carries.
- Transcription after the end is the next biggest fixed step (median 1.2–1.4 s): the audio is sent to Deepgram as one request only once the turn has ended. Streaming it while the person speaks is the lever for that, not a setting.
- The reply side (agent first text, first audio) dominates the total; it is not turn-ending.

## Calls

(Each entry: call id, date, numbers from the script, cut-offs found, what changed.)
