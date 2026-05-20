# Frontend (Vite + TypeScript)

Browser app. Talks to the Mastra server at `localhost:4111` via Vite's
`/api/*` proxy. No bundler other than Vite, no framework — vanilla TS plus
the Web Audio API.

## Run

```shell
npm run dev      # serves at http://localhost:5173
```

Requires the Mastra server (`npm run dev` in the repo root) to be running
for any AI features to work.

## Pipeline

### Free-form upload

```
File ─► decode (WebAudio) ─► downmix mono ─► trim ≤ 20s ─► Basic Pitch (TF.js, local)
                                                                  │
                                                                  ▼
                                                          raw frames/onsets/contours
                                                                  │
                                                                  ▼
                                                  apply default thresholds → initial notes
                                                                  │
            ┌─────────────────────────────────────────────────────┴────────────────┐
            ▼                                                                      ▼
   stats review (Anthropic)                                          audio review (Gemini)
   may re-tune thresholds                                            WAV-encodes audio,
   and re-extract notes                                              sends + corrects notes
            └──────────────────────────────┬───────────────────────────────────────┘
                                           ▼
                              corrected notes
                                           │
                                           ▼
                          Fletcher coaching (Anthropic) → tab + diagnosis + drill
```

### Drill mode

```
Click "Prescribe" ─► agent generates target tab (parsed from drill-json block)
                                                       │
                                                       ▼
                                          render tab + Fletcher intro
                                                       │
                                              click "Begin"
                                                       │
                                                       ▼
                                  count-in (4 beats) → metronome (4 bars)
                                                       │
                                                       ▼
                                               mic records
                                                       │
                                                       ▼
                                  Basic Pitch transcribes performance
                                                       │
                                                       ▼
                       send target + user notes to agent
                                                       │
                                                       ▼
                  agent → align-to-target → compare-performance → critique
```

## Key files

| File | Role |
|---|---|
| [`src/main.ts`](src/main.ts) | UI orchestration. Wires every button to its flow. |
| [`src/transcribe.ts`](src/transcribe.ts) | Audio decode (file or video), downmix, trim, Basic Pitch eval, threshold extraction. Exposes raw model output for re-tuning. |
| [`src/coach-client.ts`](src/coach-client.ts) | `fetch` wrapper around the Mastra agent's `/generate` endpoint. Supports ephemeral threads for transient turns (like the tuning review). |
| [`src/drill.ts`](src/drill.ts) | Drill prescription parsing + session orchestration (metronome + record + transcribe + submit). |
| [`src/metronome.ts`](src/metronome.ts) | Sample-accurate Web Audio metronome. Scheduled clicks, count-in support, downbeat accents. |
| [`src/audio-verifier.ts`](src/audio-verifier.ts) | Encodes the BP-fed audio as WAV, posts to `/api/tools/verifyWithGemini/execute`, returns corrected notes. |
| [`src/wav-encoder.ts`](src/wav-encoder.ts) | Pure-JS Float32Array → 16-bit PCM WAV → base64. ~50 lines. |
| [`src/tab-renderer.ts`](src/tab-renderer.ts) | Client-side mirror of the backend tab generator (so the drill card can render tab without a server hop). |
| [`src/playback.ts`](src/playback.ts) | "Play back transcription" (triangle-wave bass synth) + MIDI download. |
| [`src/transcription-tuner.ts`](src/transcription-tuner.ts) | Sends BP stats to the agent on an ephemeral thread, parses any `tuning-json` block, returns proposed params. |

## Why Basic Pitch runs in the browser

- It's TF.js. Bundling server-side adds native binding complexity.
- Audio bytes never need to be uploaded (only the resulting note JSON +
  optionally a clipped WAV for Gemini verification).
- The model is ~900 KB, served from [`public/model/`](public/model/). First
  upload loads it; subsequent uploads reuse the cached instance.

## Why a `/api` proxy

[`vite.config.ts`](vite.config.ts) proxies `/api/*` to `http://localhost:4111`
so the frontend can call the Mastra server without CORS headers. In
production you'd serve both from the same origin (or set explicit CORS).

## Caveats

- **Metronome timing assumes headphones.** Without headphones the click
  bleeds into the mic and contaminates the recording — Basic Pitch will
  transcribe the metronome clicks as notes.
- **`ScriptProcessorNode` is deprecated.** It still works in all current
  browsers; the modern replacement (AudioWorklet) is more setup and not yet
  worth it for this prototype. Used in [`src/transcribe.ts`](src/transcribe.ts)
  for video-audio capture.
- **`.mov`/`.mp4` extraction is real-time-bound.** The browser plays the
  video silently through an AudioContext to capture samples. A 20s video =
  ~20s of playback time before transcription can start.
