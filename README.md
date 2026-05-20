# Mastra AI Musician — Bass Coach

A small [Mastra](https://mastra.ai/) app where the AI isn't a chatbot wrapper —
it's a **practice director**. An agent orchestrates multiple specialized tools
(transcription, tab generation, drill prescription, audio verification,
performance scoring) and uses the *right model for the right job*: Anthropic
Claude for the coaching personality, Google Gemini for actually listening to
your audio.

The coaching voice is Terence Fletcher from *Whiplash*, reskinned for bass.

## Two modes

### Drill mode (AI prescribes → you play → AI scores)

1. Hit **"Prescribe me a drill"** — Fletcher picks key/mode/pattern/BPM and
   returns a target tab.
2. Hit **"Begin"** — 4-beat count-in, then 4 bars of metronome click while
   your mic records.
3. App transcribes what you played, the agent calls `align-to-target` (fixes
   octave errors using the known target) → `compare-performance` (computes
   per-note timing offsets in ms, drag/rush, pitch accuracy, overall score).
4. Fletcher critiques the *numbers*.

### Free-form mode (you upload → AI listens → AI coaches)

1. Upload a `.mov`/`.mp4`/`.wav`/`.m4a` (or record from mic).
2. Browser-side Basic Pitch transcribes to notes.
3. **Two AI reviews** run on the transcription:
   - **Stats review** (Anthropic) — re-tunes BP thresholds if note density
     looks off.
   - **Audio review** (Gemini) — actually listens to the WAV, fixes systematic
     octave errors (BP's known bass weakness), flags artifacts.
4. Fletcher writes tab + diagnosis + drill grounded in the corrected notes.

## Setup

You need API keys from two providers (both have free or near-free starts):

- **Anthropic** — paid, billing required at [console.anthropic.com](https://console.anthropic.com). ~$0.005 per coaching turn. Drives Fletcher.
- **Google AI Studio** — free, no card, at [aistudio.google.com](https://aistudio.google.com). Drives audio verification.

Create a `.env` file at the project root:

```
ANTHROPIC_API_KEY=sk-ant-...
GEMINI_API_KEY=AIzaSy...
```

(`GEMINI_API_KEY` and `GOOGLE_GENERATIVE_AI_API_KEY` both work — the tool
accepts either name.)

Install the frontend deps (root deps install during scaffolding):

```shell
cd web && npm install && cd ..
```

## Run

Two terminals:

```shell
npm run dev              # Mastra agent server  → http://localhost:4111
cd web && npm run dev    # Frontend (Vite)      → http://localhost:5173
```

Open [localhost:5173](http://localhost:5173). The Mastra Studio playground for
raw agent/tool debugging is at [localhost:4111](http://localhost:4111).

## Architecture

```
                  ┌────────────────────────────────────────────┐
                  │  Browser (Vite, localhost:5173)            │
                  │                                            │
   .mov/.wav ───► │  Decode + Basic Pitch (TF.js, local)       │
                  │  WAV-encode raw audio                      │
                  │                                            │
                  └───────────────┬──────────────────┬─────────┘
                                  │                  │
                       /api proxy │                  │
                                  ▼                  ▼
                  ┌──────────────────────────────────────────────┐
                  │  Mastra server (localhost:4111)              │
                  │                                              │
                  │  bass-coach agent                            │
                  │   ├── generate-bass-tab    (deterministic)   │
                  │   ├── prescribe-drill      (template gen)    │
                  │   ├── compare-performance  (alignment + score) │
                  │   ├── align-to-target      (octave-snap)     │
                  │   ├── tune-transcription   (threshold gen)   │
                  │   └── verify-with-gemini   ┐                 │
                  │                            │                 │
                  │  Memory (LibSQL)           │                 │
                  └────────────────────────────┼─────────────────┘
                                               │
            Anthropic Claude (Fletcher voice)  │  Google Gemini (audio)
                  ▲                            │       ▲
                  └────────────────────────────┘       │
                                                       │
                  audio + transcription ───────────────┘
```

## File map

```
.
├── src/mastra/                  → backend agent + tools (see src/mastra/README.md)
│   ├── agents/bass-coach.ts     → Fletcher persona, toolkit registration
│   ├── tools/                   → six specialized tools
│   └── index.ts                 → Mastra config entry
│
├── web/                         → Vite + TypeScript frontend (see web/README.md)
│   ├── src/
│   │   ├── main.ts              → entry point, UI orchestration
│   │   ├── transcribe.ts        → audio decode + Basic Pitch wrapper
│   │   ├── drill.ts             → drill flow controller
│   │   ├── metronome.ts         → sample-accurate Web Audio metronome
│   │   ├── coach-client.ts      → Mastra agent HTTP client
│   │   ├── audio-verifier.ts    → WAV-encode + call verify-with-gemini tool
│   │   ├── wav-encoder.ts       → 16-bit PCM WAV encoder
│   │   ├── tab-renderer.ts      → MIDI → tab (mirrors backend logic)
│   │   ├── playback.ts          → Web Audio playback + MIDI export
│   │   ├── transcription-tuner.ts → stats-review wiring
│   │   └── style.css
│   └── public/model/            → Spotify Basic Pitch TF.js model files
│
└── .env                         → API keys (gitignored)
```

## Caveats and known limits

- **Audio quality is the ceiling.** Phone-mic recordings of bass through air
  are genuinely hard for any model. Recording a DI signal (3.5mm or USB audio
  interface from your amp's headphone-out) is night-and-day better than mic.
- **Basic Pitch's bass weakness.** BP often detects bass notes one octave
  higher than played (the fundamental is weak relative to harmonics). The
  `align-to-target` and `verify-with-gemini` tools exist specifically to fix
  this — first by snapping to known targets in drills, then by Gemini
  listening directly to free-form audio.
- **Real-time bounds.** Drill recording and video-file audio extraction are
  both wall-clock-bound. A 20s drill takes 20s + transcription time.
- **Analysis window.** Capped at 20s per upload (`MAX_ANALYSIS_SECONDS` in
  [web/src/transcribe.ts](web/src/transcribe.ts)). Longer recordings get
  trimmed.

## Why each tool exists

| Tool | Reason it's a tool (not just code) |
|---|---|
| `generate-bass-tab` | Deterministic but useful to the agent as a composable unit. |
| `prescribe-drill` | Agent reasons about parameters; tool generates the notes. |
| `compare-performance` | Heavy math (alignment, statistics) the LLM shouldn't do itself. |
| `align-to-target` | Pre-processes user notes before scoring — protects against BP errors. |
| `tune-transcription` | Lets the agent propose detection thresholds in a validated form. |
| `verify-with-gemini` | Calls a *different model* (Gemini, with audio input) — the cleanest way to use the right model for the right subtask. |

## Stack

- [Mastra](https://mastra.ai/) — agent framework, tools, memory, dev server
- [Anthropic Claude](https://www.anthropic.com/) (Sonnet 4.6) — coaching personality
- [Google Gemini](https://aistudio.google.com/) (2.5 Flash) — audio verification
- [Spotify Basic Pitch](https://github.com/spotify/basic-pitch-ts) — polyphonic transcription (TF.js, in-browser)
- [Vite](https://vitejs.dev/) + TypeScript — frontend
- [Web Audio API](https://developer.mozilla.org/en-US/docs/Web/API/Web_Audio_API) — metronome, playback, audio routing
- [@tonejs/midi](https://github.com/Tonejs/Midi) — MIDI export
- [Zod](https://zod.dev/) — schema validation across tools
