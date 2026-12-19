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

Settings unchanged throughout (vad 0.7, pause 500, complete 0.5, quiet 3000). The smart-turn model is already v3.2.

| Call (2026-12-19, phone unless noted) | Turns | Smart Turn / quiet timer | Clear cut-offs | Last speech → decision (median) | Smart Turn run (median)        | Transcribe (median) | Last speech → first sound (median) |
| ------------------------------------- | ----- | ------------------------ | -------------- | ------------------------------- | ------------------------------ | ------------------- | ---------------------------------- |
| fe6474ed                              | 6     | 5 / 1                    | 0              | 605 ms                          | -                              | 1032 ms             | 4.8 s                              |
| b891122a                              | 50    | 44 / 7                   | 1              | 819 ms                          | 315 ms                         | 1164 ms             | 5.8 s                              |
| 3706dcf6 (phone, then web, 129 turns) | 129   | 111 / 22                 | about 6        | 704 ms                          | 191 ms (web) to 450 ms (phone) | 1012 ms             | 8.2 s                              |

What the three calls show:

- Turns that end by Smart Turn do so about 0.6–0.8 s after the last word: the 0.5 s pause setting plus the model run. That part is already prompt.
- About one turn in six waits out the 3 s quiet timer because Smart Turn scores it under 0.5 and keeps listening. Roughly half of those were finished statements ("Alright. Blue wire is out." 0.34, "Now it works. Okay." 0.03, "Yeah." 0.04, "Definitely got a fuse in." 0.01) said by someone doing a physical task between sentences. The rest were real unfinished thoughts and were right to wait. Each wrongly held turn costs about 2.2 s.
- A smaller group are cut off: Smart Turn scored a fragment 0.89–0.98 and the sentence carried on within 2 s ("What we could do" 0.98, "The" 0.96, "Energy" 0.89, "That's what we have with" 0.63, "…she kept running off and everything. Not as" 0.50). Short fragments score confidently finished whatever follows.
- There is no threshold that separates the two groups. Held-and-continued turns scored up to 0.19; wrongly held finished statements scored 0.03–0.47; the cut-offs scored 0.50–0.98. Lowering the finish threshold to about 0.3 would send roughly a third of the slow ends sooner at no cut-off cost in this data, but it is a small gain (about 2 % of turns) and unproven, so it is not applied. Raising it trades the other way.
- The pause setting is not tuned either: pauses between 0.2 and 0.5 s have never been checked, so a lower pause cannot be judged from these logs. It would save about 0.3 s a turn and add checks.
- Transcription starts only when the turn has ended and takes about 1.0–1.3 s. Streaming the speech to the engine while the person talks would hide most of it (about 1 s of a 5–8 s wait), and an engine with its own end-of-turn model (Deepgram Flux) could replace Smart Turn's verdict on the fragments above. Both need a code change and use the paid Deepgram key; not started.
- Most of the wait is the reply: sent → first sound is a median 3–5 s, p90 8–19 s. That is the chat agent and TTS, not turn-ending.
