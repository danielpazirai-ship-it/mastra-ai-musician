import { createTool } from "@mastra/core/tools";
import { z } from "zod";
import { recent, loadAll } from "../journal";

export const recallProgress = createTool({
  id: "recall-progress",
  description:
    "Query the practice journal for the user's recent drill sessions. " +
    "Use this BEFORE prescribing a new drill — the past entries inform what to prescribe next " +
    "(if they dragged on a recent timing drill, prescribe a lower-BPM subdivision drill targeting that; " +
    "if they crushed the last one, ramp up). " +
    "Also use this when the user asks 'how am I doing' or wants a progress update.",
  inputSchema: z.object({
    resourceId: z
      .string()
      .default("web-user")
      .describe("Identifier for the user."),
    limit: z
      .number()
      .int()
      .min(1)
      .max(50)
      .default(5)
      .describe("How many recent sessions to return."),
  }),
  outputSchema: z.object({
    sessions: z.array(
      z.object({
        id: z.number(),
        timestamp: z.string(),
        drillKey: z.string(),
        drillBpm: z.number(),
        drillPattern: z.string(),
        overallScore: z.number(),
        pitchAccuracy: z.number(),
        avgOffsetMs: z.number(),
        offsetStdDevMs: z.number(),
        dragOrRush: z.string(),
        primaryWeakness: z.string(),
      }),
    ),
    totalSessionsForUser: z.number(),
    weaknessFrequency: z
      .record(z.string(), z.number())
      .describe("Map of weakness label → count across all journaled sessions for this user."),
    avgScore: z.number().nullable(),
    bestScore: z.number().nullable(),
  }),
  execute: async (input) => {
    const resourceId = input.resourceId ?? "web-user";
    const limit = input.limit ?? 5;
    const sessions = await recent({ limit, resourceId });
    const allForUser = (await loadAll()).filter((e) => e.resourceId === resourceId);

    const weaknessFrequency: Record<string, number> = {};
    for (const e of allForUser) {
      weaknessFrequency[e.primaryWeakness] =
        (weaknessFrequency[e.primaryWeakness] ?? 0) + 1;
    }

    const scores = allForUser.map((e) => e.overallScore);
    const avgScore = scores.length
      ? Number((scores.reduce((s, v) => s + v, 0) / scores.length).toFixed(1))
      : null;
    const bestScore = scores.length ? Math.max(...scores) : null;

    return {
      sessions: sessions.map((s) => ({
        id: s.id,
        timestamp: s.timestamp,
        drillKey: s.drillKey,
        drillBpm: s.drillBpm,
        drillPattern: s.drillPattern,
        overallScore: s.overallScore,
        pitchAccuracy: s.pitchAccuracy,
        avgOffsetMs: s.avgOffsetMs,
        offsetStdDevMs: s.offsetStdDevMs,
        dragOrRush: s.dragOrRush,
        primaryWeakness: s.primaryWeakness,
      })),
      totalSessionsForUser: allForUser.length,
      weaknessFrequency,
      avgScore,
      bestScore,
    };
  },
});
