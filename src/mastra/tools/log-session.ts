import { createTool } from "@mastra/core/tools";
import { z } from "zod";
import { appendEntry, loadAll } from "../journal";

export const logSession = createTool({
  id: "log-session",
  description:
    "Persist a completed drill session to the practice journal. Call this AFTER compare-performance returns " +
    "in the drill-scoring flow. YOU decide what to name primaryWeakness based on the metrics — e.g. 'drag-on-and-of-2', " +
    "'inconsistent-timing', 'pitch-mistakes', 'rushing', 'sloppy-string-crossing'. Use short kebab-case labels so the same " +
    "weakness across sessions can be recognized by recall-progress.",
  inputSchema: z.object({
    resourceId: z
      .string()
      .default("web-user")
      .describe("Identifier for the user. Default is fine in single-user mode."),
    drillKey: z.string().describe("Key/mode of the drill, e.g. 'E minor-pentatonic'."),
    drillBpm: z.number().int().min(20).max(300),
    drillPattern: z.string().describe("Pattern name: walking, scale, root-fifth, arpeggio."),
    drillTitle: z.string(),
    overallScore: z.number().min(0).max(100),
    pitchAccuracy: z.number().min(0).max(1),
    avgOffsetMs: z.number(),
    offsetStdDevMs: z.number().min(0),
    dragOrRush: z.enum(["drag", "rush", "on"]),
    primaryWeakness: z
      .string()
      .max(60)
      .describe(
        "Short kebab-case label of the most important thing the user got wrong this run. Reuse labels across sessions for the same problem.",
      ),
    noteCount: z.number().int().min(0),
  }),
  outputSchema: z.object({
    sessionId: z.number(),
    totalSessionsForUser: z.number(),
  }),
  execute: async (input) => {
    const entry = await appendEntry({
      timestamp: new Date().toISOString(),
      resourceId: input.resourceId ?? "web-user",
      drillKey: input.drillKey,
      drillBpm: input.drillBpm,
      drillPattern: input.drillPattern,
      drillTitle: input.drillTitle,
      overallScore: input.overallScore,
      pitchAccuracy: input.pitchAccuracy,
      avgOffsetMs: input.avgOffsetMs,
      offsetStdDevMs: input.offsetStdDevMs,
      dragOrRush: input.dragOrRush,
      primaryWeakness: input.primaryWeakness,
      noteCount: input.noteCount,
    });
    const all = await loadAll();
    const totalForUser = all.filter((e) => e.resourceId === entry.resourceId).length;
    return { sessionId: entry.id, totalSessionsForUser: totalForUser };
  },
});
