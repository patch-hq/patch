# Voice provider benchmark

`scripts/voice-bench.mjs` places short scripted calls against each voice agent
provider (Gemini, OpenAI, ElevenLabs, Local) through Patch's own host audio path, and
records for every call:

- time from the end of the caller's speech to the first audio back;
- the call's cost, as the host's call line in the chat reports it;
- the provider's context size at each turn, where the host logs it (Gemini and
  OpenAI; ElevenLabs Agents reports none).

## What a call is

Each call is one session of three spoken turns: a short question, a follow-up
question, and a request to hand off to the chat. The speech is synthesised with
macOS `say` (so the script runs on a Mac), and streamed as 16 kHz mic frames in
real time, as a surface does, with a quiet room on the mic between words. The
next turn starts after the previous reply has been played out, not when the host
reports it finished generating, so nothing is a barge-in.

The call itself is the shared call line (`@patch/wire/call-line`) and the wire
codec (`@patch/wire/audio`) that web, desktop and Android use, so a change to
the wire protocol breaks the script's own tests (`scripts/voice-bench-call.test.mjs`)
rather than its next run. Like a surface, it ends the call through the server.

Calls are made in one hidden throwaway chat in a temporary folder. Afterwards the
chat is archived and the folder deleted, and the folder is a system scratch
path, which Patch keeps out of Recent projects. The account's settings are
only read, never written: each call asks the server for the voice agent setup it
runs (a per-session override signed into the call's voice token, which the
server only gives a credential labelled `test-...`), so a bench that is killed
leaves nothing to put back and never changes how anyone else's calls run. A run
stops before a call that could take the total past `--budget`.

## Running it

Calls bill the account's real provider keys. Check the budget first: a call is
about $0.03 on Gemini or OpenAI and about $0.07 on ElevenLabs.

```
node scripts/voice-bench.mjs --server <server url> --host <host name> \
  --credential <file> [--providers gemini,openai,elevenlabs,local] [--calls 10] \
  [--budget 5] [--max-call 0.25] [--out results.json] [--trace]
```

- `--host` is the host that runs the chat; its log is read for context sizes.
- `--credential` is a surface credential for the account, issued on the server
  with `patch-server credential --label test-voice-bench --out <file>` (the
  `test-` label is what lets its calls carry their own setup). Keep it out of
  the repo and revoke it afterwards (`POST /api/auth/revoke`).
- `--max-call` is the most one call can cost; a run stops before a call that
  could take the total past `--budget`. Set it near the provider's real price.
- `--providers local` runs the Local voice agent (the host's own speech to text,
  text model and text to speech). `--local-stt`, `--local-model <provider>:<id>`
  (for example `openai:gpt-6-luna`), `--local-tts` and `--local-voice` set its
  choices for the run; any left out is the account's own Local setup. Pick engines
  the call line can price (Groq or on-host speech to text; a Scribe call has no
  price and the run stops on it), so the cost is real.
- `--chat <id> --chat-title <title>` calls into an existing chat (its title must match exactly) instead of a
  throwaway one, and does not archive it.
- `--trace` prints every event of every call, for working out a failure.

It prints the table below, and `--out` keeps every call's raw numbers.

Dollars are what the host's call line reports. ElevenLabs reports credits and
no dollars when its key cannot read the plan (the key needs the `user_read`
permission); the script then prices credits at the Starter plan's $5 for 30,000.

## Results

Gemini and OpenAI: 28 November 2026, Patch server 1.1.2256. ElevenLabs:
29 November 2026, release 1.1.2279. Local: 30 November 2026, release 1.1.2380,
on the Mac host (five calls). One Mac host, ten calls of three turns per
provider, speech by macOS `say`. The tool list the voice carried was the
account's own, so the start context includes it.

| Provider   | Model                                                | Calls ok | First audio, median | First audio, p90 | Cost per call | Context at first turn (tokens) | Context growth over a call (tokens) |
| ---------- | ---------------------------------------------------- | -------- | ------------------- | ---------------- | ------------- | ------------------------------ | ----------------------------------- |
| Gemini     | models/gemini-2.5-flash-native-audio-preview-12-2025 | 10/10    | 4.2 s               | 5.5 s            | $0.030        | 17,773                         | +637                                |
| OpenAI     | gpt-realtime-2.1-mini                                | 9/10     | 1.5 s               | 1.8 s            | $0.028        | 9,523                          | +433                                |
| ElevenLabs | claude-sonnet-5-5 (agent default speech model)       | 9/10     | 1.5 s               | 5.8 s            | $0.086        | not reported                   | not reported                        |
| Local      | gpt-6-luna (Whisper on the host → OpenAI speech)     | 5/5      | 6.6 s               | 8.8 s            | $0.002        | 4,880                          | +170                                |

Notes:

- The OpenAI call that did not count failed reading the chat's history back
  after the call (the server was being restarted), not in the call.
- The ElevenLabs call that did not count failed to start: the agent did not
  begin within 12 s. The other nine opened. Each call was priced from its
  credits (4,638 over the nine, $0.77), as the account's key cannot read the plan.
- First audio on ElevenLabs is quick on the first two turns (about 1.1 to 2.8 s)
  and slow on the hand-off turn (2.5 to 7 s).
- On every ElevenLabs call the host left out two Home Assistant tools
  (`media_player__HassMediaPlayerMute` and `Unmute`) as ElevenLabs cannot take
  them, and said so as a notice; the calls went on without them.
- The cost of a call is driven by the start context (instructions and tools)
  that the provider bills again on every turn, not by the calls growing: a
  call's context grew by about 400 to 650 tokens over three turns, from a start
  of 9,500 to 17,800.
- First audio on the hand-off turn is the voice's spoken acknowledgement, not the
  chat's answer.
- Local is the host's own Whisper (on its CPU) reading the speech, `gpt-6-luna`
  answering, and OpenAI text to speech saying it; no ElevenLabs credits are used.
  It is about four times slower to first audio than OpenAI's realtime model and
  about a twelfth of the price per call ($0.002 against $0.028), because a
  realtime provider bills the audio and Local bills only the text model and the
  speech it makes.
- Most of Local's first audio is Whisper: 2.4 to 2.8 s to read each sentence,
  then about 3 s for the text model and the first speech. The first sentence of
  the first call took 24.6 s because the sidecar was cold (28 s to first audio);
  a Local call now warms the engine as it opens.
- A Local call whose engine cannot run fails when it opens, or at the first
  sentence, with the reason (for example a missing OpenAI voice, which needs
  `--local-voice marin`, or a Whisper sidecar that cannot start); it never waits
  in silence.

### Local on a Claude subscription

1 December 2026, release 1.1.2551, Mac host, speech to text on Groq, speech by Kokoro, two calls of three turns
each, throwaway chat.

| Model                            | First audio, median | First audio, p90 | Cost per call | Context at first turn (tokens) |
| -------------------------------- | ------------------- | ---------------- | ------------- | ------------------------------ |
| claude-haiku-5-5 (subscription)  | 7.2 s               | 9.9 s            | $0.0003       | 9,573                          |
| claude-sonnet-5-5 (subscription) | 7.7 s               | 32.4 s           | $0.0003       | 9,624                          |

- The cost is the speech alone; the model's tokens are subscription usage.
- No API model could be run alongside it on the same setup: the account's OpenAI key had no credits, Gemini's
  speech was at its daily free limit and its model refused the request, there is no Anthropic key, and Groq's
  free tier (8,000 tokens a minute) rejects a call's 4,500-token start context. The reference is the Local row
  above: `gpt-6-luna` with a 2.4 to 2.8 s Whisper read, about 4 s of model and speech, so about 3 s without
  Whisper's wait. The subscription is roughly twice as long to first audio, because every reply starts a Claude
  Code process. The picker says "Slower to start".
- On the Netcup host Kokoro takes about 35 s a sentence, which hides any model difference; run the bench on a
  host with a quick speech engine.
