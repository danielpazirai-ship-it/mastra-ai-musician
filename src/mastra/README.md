# Backend (Mastra)

Server-side Mastra app. Exposes:

- One agent (`bass-coach`) at `POST /api/agents/bass-coach/generate`
- Six tools at `POST /api/tools/:toolId/execute` (also callable by the agent)
- LibSQL-backed persistent memory for conversation threads

Run with `npm run dev` from the repo root. The Mastra Studio playground is at
[http://localhost:4111](http://localhost:4111) for interactive debugging.

## The agent

[`agents/bass-coach.ts`](agents/bass-coach.ts) — single agent, Anthropic Claude
Sonnet 4.6 model, Fletcher-from-Whiplash personality. Its system prompt
defines five "flows" mapping user inputs to tool combinations:

1. **Free-form coaching.** User uploaded a riff → call `generate-bass-tab` →
   write tab + diagnosis + critique + drill.
2. **Drill prescription.** User asked for a drill → call `prescribe-drill` →
   wrap with Fletcher intro and emit JSON block for the frontend to parse.
3. **Drill scoring.** User submitted a drill performance → call
   `align-to-target` first (cleans BP artifacts) → then `compare-performance`
   on the cleaned notes → critique the numbers.
4. **Threshold tuning.** Frontend sends transcription stats → judge whether
   defaults look right → if not, call `tune-transcription` with adjusted
   params and emit a JSON block.
5. **Free chat.** Stay in character, answer theory/gear/technique questions.

Brevity is enforced in the prompt — Fletcher's responses are capped at ~6
lines.

## Tools

Each tool is a single-purpose Mastra tool with Zod input/output schemas.
The agent picks which to call; the frontend can also invoke any directly via
`POST /api/tools/:toolId/execute`.

| Tool | File | Purpose |
|---|---|---|
| `generate-bass-tab` | [tools/generate-bass-tab.ts](tools/generate-bass-tab.ts) | Notes → 4-string bass tab + key/tempo analysis. Deterministic. |
| `prescribe-drill` | [tools/prescribe-drill.ts](tools/prescribe-drill.ts) | Template-based exercise generator. Walking / scale / root-fifth / arpeggio patterns. |
| `compare-performance` | [tools/compare-performance.ts](tools/compare-performance.ts) | Target vs played alignment, ms-level timing offsets, overall 0–100 score. |
| `align-to-target` | [tools/align-to-target.ts](tools/align-to-target.ts) | Pre-score cleanup: octave-snap, artifact drop. Called before compare-performance in drill flow. |
| `tune-transcription` | [tools/tune-transcription.ts](tools/tune-transcription.ts) | Validates agent-proposed Basic Pitch thresholds and returns them in a format the frontend re-applies. |
| `verify-with-gemini` | [tools/verify-with-gemini.ts](tools/verify-with-gemini.ts) | Sends WAV audio + BP transcription to Gemini 2.5 Flash; Gemini listens and returns octave-offset + drop list. |

## Multi-provider AI

We use two LLM providers, picked per task:

- **Anthropic Claude (Sonnet 4.6)** drives the `bass-coach` agent — chosen for
  personality consistency and tool-use reliability.
- **Google Gemini (2.5 Flash)** is used *inside* the `verify-with-gemini`
  tool — chosen because Anthropic's API doesn't accept audio input yet, and
  Gemini does.

This is intentional architecture, not a workaround. The agent is in
Mastra; the audio-perception step is encapsulated in a tool that happens to
call Gemini internally.

## Memory

[`agents/bass-coach.ts`](agents/bass-coach.ts) initializes `@mastra/memory`
backed by `@mastra/libsql` (`file:./mastra.db`). Each frontend session gets
its own thread ID; thread state persists across hot reloads but resets when
the browser tab is reloaded (no journal yet — that's a planned elevation).

## Adding a tool

1. Create `tools/your-tool.ts` exporting a `createTool({ ... })` instance.
2. Import and register in [`agents/bass-coach.ts`](agents/bass-coach.ts) under
   the agent's `tools: { ... }` block.
3. Update the system prompt's "you have a toolkit" list with one line on when
   to call it.
4. Mastra dev hot-reloads on save — no restart needed unless `.env` changes.
