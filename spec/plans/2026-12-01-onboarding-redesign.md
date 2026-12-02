# Onboarding redesign (agreed 1 Dec 2026)

The first-run flow on desktop and phone, the first chat, Getting started, and first use of anything that needs setting up. Approved from the Pad at `design/onboarding-redesign/` (one HTML file per screen; `pad.json` lists them, `build.py` builds them). Each screen there is the target; the numbered spec files are updated to match as each part lands.

## Design principles (all onboarding and first-use surfaces)

- No helper text unless the screen is genuinely unclear without it. Labels over sentences. No line on which plans work, no "you can do this later", no future features ("iPhone isn't available yet" goes).
- Each step is one card centred in the window: logo top left, the progress dots top right, title, content, a hairline above the footer. Back on the left; the way forward on the right. A quiet way out is a real bordered button labelled `Later` (never grey text like "Skip for now" or "No phone, skip").
- Generous, consistent spacing: card padding 32/36px, 20px between blocks, 14px minimum text.
- Nothing is boxed into a scrolling region inside the card; the page scrolls.
- A copy button always answers (`Copied`).
- An error says what to do in words. Never a bare code or schema message ("invalid body").
- Long work never holds a person on a screen: it moves to the background and shows in the notification bell (below).

## Desktop first run

1. **Welcome to Patch**: two choices with icons. `Set up Patch` (Start fresh on this device) and `Add to my Patch` (I already use Patch on another device). No "where should agents run" question here.
2. **Name this device**: one field, prefilled with the computer's name. Used on both paths.
3. Fresh path:
   - **Setting up** (screen 5): full window, centred logo, title `Setting up Patch`, a progress bar and four plain steps: Start Patch, Create your account, Set up this device, Connect. No explanatory note. The work runs asynchronously; the window never freezes.
   - **Where should agents run?** This device is listed, marked `Always`. Below it a dashed row `Add a computer or server` (Optional). Continue.
   - **Add a computer or server**: 1 `Run this on it` with the one-line command and a Copy button. The command carries a single-use join code (valid 15 minutes): `curl -fsSL <install.sh> | sh -s -- --join <code>`. 2 `It appears here`, waiting. The machine connects back through the relay by itself; the code in the command is the authorisation, so there is no paste and no approve step. While it installs, its row shows the stages it reports (Connected → Download Patch with MB → Start agents), with `Continue in background` (progress then lives in the bell). Done: back on the list with `Connected`. Nothing about the machine being "always on" is assumed or said.
   - The account stays on this device (decision 1 Dec): when it is off, the phone and added machines cannot reach Patch. No offer to move it.
4. Join path (**Add to my Patch**):
   - Numbered: 1 On a device already using Patch, open **Settings → Linked devices → Link a device**. 2 Type the code it shows: six characters in boxes, `XXX–XXX`. Connect.
   - Link a device on the other device gains a `Phone | Computer` switch; Computer shows the short code large, `Waiting · expires in m:ss`. The short code resolves through the relay to the pairing session, so this works from any network. No LAN discovery, no "check the codes match" approval (a typed code proves possession of both devices).
   - `Paste a full pairing code instead` link: the existing `patch-pair://` paste, as fallback, with the same numbered instructions.
   - Joining always makes this device a host too (no checkbox).
   - A failure says why in words and Try again returns to the same form with what was typed.
   - Older releases are served, never refused (PR #1399): no "your other Patch is older" message.
5. The app's own steps (WelcomeRoute), same card layout:
   - **Connect a provider**: cards titled by company, `Anthropic` and `OpenAI`; buttons name what you sign into: `Sign in with Claude`, `Sign in with ChatGPT`, and `Add API key`. No plans note, no skip warning. `Later` + Continue (disabled until one is connected). The Claude Code install line stays (short "Claude Code installed").
   - **Default model**: model names only, no hand-written one-liners and no `Recommended` tag; the default (newest Sonnet, else top of the list) is simply preselected. With only ChatGPT connected, OpenAI's models. Every model reachable (no clipped list); `More models` reveals the rest.
   - **Notifications**: `Turn on` / `Later`; once asked it reads `Set up` (remembered when going back).
   - **Keep Patch running**: two switches, `Open at login`, `Stay awake when plugged in`. No paragraph.
   - **Get the phone app**: the APK QR beside a `Download for Android` button (direct APK link, kept for now), `Scan with your phone's camera, or`. `Later` / `I have the app`.
   - **Pair your phone**: QR beside 1 Open Patch on your phone 2 Point it at this code, and `Waiting for your phone`.
6. Naming, everywhere in the app: providers are the companies (Anthropic, OpenAI); sign-in and accounts are the products (Claude, ChatGPT); Claude Code and Codex are the agent tools. API keys: `Anthropic API key`, `OpenAI API key`.

## First chat

- With no folder, the new-chat area asks `Which folder should we work in?` with `Choose a folder` (opens the picker) and `Home folder`. Sending without a folder opens the picker, never an error. The composer placeholder reads `Choose a folder to start`.
- Sidebar empty state: a quiet icon and `No chats yet`; grouping/sort controls are hidden while there are no chats.
- Usage meter: a connected account with nothing reported yet reads `Not used yet`, not `not reported`.

## Getting started

- Replaces the intro on the new-chat screen and the Getting started modal. A compact card in the sidebar under search: `Getting started`, `n of m`, a thin bar, and `×`. Clicking opens a panel listing the steps, each with its action button (`Pair`, `Set up`, `Add`, `Start`) and its own `×` to drop a step the person does not want. `Hide for good` on the panel. The card disappears when every step is done or dismissed. Dismissals sync across devices (as `introDismissed` does today).
- Steps: Connect a provider, Start a chat in a folder, Pair your phone, Set up dictation, Add a computer or server.

## Background work in the bell

- One shared mechanism for long work (model downloads, component installs, adding a machine, Claude Code install): each task is a row at the top of the notification bell panel with its label and a progress bar and figure; the bell button shows a spinning ring while any task runs. A finished task becomes an ordinary notification ("Dictation is ready") and posts a system notification that deep-links to where it is used. Existing inline progress (Settings → Dictation, Hosts → Components, the meeting speech setup) reads from the same task source.

## First use of anything that needs setting up

- Using a feature that is not ready opens a small setup window instead of an error: what it is, the real choices with what each costs, and one primary action. Starting the work closes the window; progress goes to the bell; the feature is ready when the bell says so. Permissions (microphone etc.) are asked at the moment of first real use.
- **Dictation** (now out of Experimental for everyone): `Set up dictation`, choices are the engines Patch has: `Parakeet on this computer` (590 MB speech model, private, works offline), `Whisper on <host>` (1.5 GB to that host), `Deepgram` (API key), `ElevenLabs Scribe` (API key), `Groq` (API key; added after this plan, PR #1432). `Later` / `Download`.
- The same pattern covers voice calls, read aloud (Kokoro, replacing the developer-facing "start the kokoro-sidecar" toast), the voice component (replacing "voice component missing"), and any other component-gated feature. No `voice_component_missing`-style error reaches a person who simply has not set something up.

## Phone app first run

- First screen: logo, `Patch`, `AI agents that run on your computer. Follow and answer them from here.`, then 1 Install Patch on your computer (patchhq.dev) 2 Pair this phone (Scan the code your computer shows). `Scan code` (primary) and `Share the link` (Android share sheet with patchhq.dev). The camera opens only from Scan code.
- Scanner: camera with a frame, and a sheet: `On your computer` / `Settings → Linked devices → Link a device`, `Paste a code instead`.

## Website

- Download sizes counted in 2^20 bytes (PR #1399).
