# Tools

Each file in this directory exports a single Mastra `createTool({ ... })`
instance. The bass-coach agent's prompt tells it when to call each. The
frontend can also invoke any of them directly via
`POST /api/tools/:toolId/execute` with body `{ "data": { ...input } }`.

| File | Tool ID | Why |
|---|---|---|
| [`generate-bass-tab.ts`](generate-bass-tab.ts) | `generate-bass-tab` | Deterministic MIDI → 4-string bass tab. Picks fret positions with a preference for lower frets + staying near the previous note's string. Estimates key (Krumhansl correlation) and tempo (median inter-onset interval). |
| [`prescribe-drill.ts`](prescribe-drill.ts) | `prescribe-drill` | Generates a target drill given root + mode + pattern + BPM + bar count. Template-based for reliability (LLM-composed drills are a planned upgrade). |
| [`compare-performance.ts`](compare-performance.ts) | `compare-performance` | Nearest-neighbor alignment of user notes against target. Computes per-note ms offsets, pitch accuracy (with optional octave-off tolerance), drag/rush tendency, std deviation, worst-beat callout, and a composite 0–100 score. |
| [`align-to-target.ts`](align-to-target.ts) | `align-to-target` | Pre-processes user notes before scoring. Snaps notes that are an exact octave off the nearest target onto the target pitch (fixes BP's bass-octave error). Drops quiet notes that don't sit near any target onset (artifacts). Real pitch mistakes (non-octave errors) are preserved so scoring still penalizes them. |
| [`tune-transcription.ts`](tune-transcription.ts) | `tune-transcription` | Pass-through validator for agent-proposed Basic Pitch thresholds. The reasoning is in the LLM; the tool just constrains the params to valid ranges and echoes them back in a frontend-parseable shape. |
| [`verify-with-gemini.ts`](verify-with-gemini.ts) | `verify-with-gemini` | The audio-aware step. Receives base64 WAV + the BP transcription, sends both to Google Gemini 2.5 Flash, parses the structured response (uniform octave offset + drop indices), returns corrected notes. Has a 15% drop safety cap. |

## When to add a new tool vs. extend an existing one

**Add new:** the operation has a distinct schema or calls a different model
(see `verify-with-gemini` — separate model, separate concerns).

**Extend existing:** the operation is a parameter variation. E.g. adding a
"jazz mode" to `prescribe-drill` is a parameter, not a new tool.

## Anatomy of a Mastra tool

```ts
import { createTool } from "@mastra/core/tools";
import { z } from "zod";

export const myTool = createTool({
  id: "kebab-case-id",                                  // public ID
  description: "...",                                   // shown to the LLM, drives when it calls
  inputSchema:  z.object({ ... }),                      // Zod, validated before execute
  outputSchema: z.object({ ... }),                      // Zod, validated after execute
  execute: async (input) => {
    // input is typed from inputSchema; no { context } wrapper in current Mastra.
    return { ... };
  },
});
```

The `description` is the most leveraged field — it determines whether and
when the agent calls the tool. Mention concrete trigger phrases, mention
when NOT to call it.
