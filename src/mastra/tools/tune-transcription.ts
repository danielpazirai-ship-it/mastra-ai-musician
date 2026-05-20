import { createTool } from "@mastra/core/tools";
import { z } from "zod";

export const tuneTranscription = createTool({
  id: "tune-transcription",
  description:
    "When the initial Basic Pitch transcription looks suboptimal for what the audio probably is, " +
    "propose adjusted detection thresholds and return them in a format the frontend can re-apply. " +
    "Examples of when to tune: too many short tightly-packed notes (likely artifacts) → raise onsetThresh and amplitudeFloor; " +
    "very few notes for a busy-sounding duration → lower onsetThresh and frameThresh; " +
    "tons of sub-50ms notes → raise minNoteLen. " +
    "Don't tune just for the sake of it — only when the stats look genuinely off. " +
    "The tool itself just validates and echoes your proposal; the reasoning comes from you.",
  inputSchema: z.object({
    proposedParams: z.object({
      onsetThresh: z
        .number()
        .min(0.15)
        .max(0.85)
        .describe("How confident BP must be to declare a new note onset (0-1). Default 0.45."),
      frameThresh: z
        .number()
        .min(0.1)
        .max(0.65)
        .describe("Per-frame confidence threshold to keep a note alive (0-1). Default 0.27."),
      minNoteLen: z
        .number()
        .int()
        .min(3)
        .max(30)
        .describe("Minimum note length in frames (~11.6ms each). Default 10 (~115ms)."),
      amplitudeFloor: z
        .number()
        .min(0)
        .max(0.5)
        .describe("Drop notes below this amplitude (0-1). Higher = strips fret buzz/artifacts. Default 0.1."),
    }),
    reasoning: z
      .string()
      .max(280)
      .describe(
        "One sentence: what you observed in the stats and why these params should improve things.",
      ),
  }),
  outputSchema: z.object({
    params: z.object({
      onsetThresh: z.number(),
      frameThresh: z.number(),
      minNoteLen: z.number(),
      amplitudeFloor: z.number(),
    }),
    reasoning: z.string(),
  }),
  execute: async (input) => ({
    params: input.proposedParams,
    reasoning: input.reasoning,
  }),
});
