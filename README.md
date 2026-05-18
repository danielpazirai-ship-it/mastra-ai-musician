# Mastra AI Musician — Bass Coach

A small [Mastra](https://mastra.ai/) app that listens to a short bass clip, transcribes
it to notes with [Spotify Basic Pitch](https://github.com/spotify/basic-pitch-ts),
generates 4-string bass tab, and coaches you on the riff (key, technique tips, drills).

```
.
├── src/mastra/          # Mastra agent + tool
│   ├── agents/bass-coach.ts
│   ├── tools/generate-bass-tab.ts
│   └── index.ts
└── web/                 # Vite frontend (audio upload + browser-side transcription)
    └── src/
```

## Setup

1. Add your Anthropic API key:

   ```shell
   echo "ANTHROPIC_API_KEY=sk-ant-..." > .env
   ```

2. Install frontend deps (root deps are already installed):

   ```shell
   cd web && npm install && cd ..
   ```

## Run

In two terminals:

```shell
npm run dev              # Mastra agent server  → http://localhost:4111
cd web && npm run dev    # Frontend (Vite)      → http://localhost:5173
```

Open [http://localhost:5173](http://localhost:5173), upload (or record) a short
bass clip — single instrument, isolated bass only, ~5–15 s works best — and the coach
will respond with tab + analysis + drills.

For raw API testing or agent debugging, the Mastra Studio playground is at
[http://localhost:4111](http://localhost:4111).

## How it works

- The browser decodes the audio, downmixes to mono at 22.05 kHz, and runs Basic Pitch
  client-side. The model files are served from `web/public/model/`.
- The detected note events (pitch + timing) are POSTed to the `bass-coach` Mastra agent.
- The agent calls the `generate-bass-tab` tool — a deterministic mapper from MIDI notes
  to fret positions on a standard-tuned 4-string bass, plus a Krumhansl-style key
  estimate and a median-IOI tempo estimate.
- The agent then writes natural-language coaching grounded in the tool output.

Basic Pitch works best on a single instrument. Mixed recordings will produce noisy
transcriptions — record the bass DI or use an isolated stem.
