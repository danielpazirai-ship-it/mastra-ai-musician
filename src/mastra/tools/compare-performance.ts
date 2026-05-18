import { createTool } from "@mastra/core/tools";
import { z } from "zod";

const NoteSchema = z.object({
  pitchMidi: z.number().int().min(0).max(127),
  startTimeSeconds: z.number().min(0),
  durationSeconds: z.number().min(0).optional(),
});

type Note = z.infer<typeof NoteSchema>;

export const comparePerformance = createTool({
  id: "compare-performance",
  description:
    "Compare a user's transcribed performance against a target drill. " +
    "Aligns each target note to the closest user note within a tempo-adjusted time window, " +
    "scores pitch accuracy (exact match or one-octave-off), " +
    "and reports per-note timing offsets in milliseconds (positive = late/drag, negative = early/rush) " +
    "plus aggregate stats: match rate, pitch accuracy, mean/median/std-dev offset, drag-or-rush tendency, " +
    "worst beat, and a composite 0-100 overall score. " +
    "Use this whenever the user has played along to a prescribed drill and you have both the target and the user notes.",
  inputSchema: z.object({
    target: z.array(NoteSchema).min(1).describe("The drill target the user was supposed to play."),
    user: z.array(NoteSchema).describe("The user's actual transcribed performance."),
    bpm: z.number().int().min(20).max(300),
    allowOctaveOffMatch: z
      .boolean()
      .default(true)
      .describe(
        "Treat user notes that are exactly an octave off the target as a partial match (Basic Pitch frequently detects bass an octave high).",
      ),
  }),
  outputSchema: z.object({
    matches: z.array(
      z.object({
        targetIdx: z.number(),
        userIdx: z.number(),
        targetPitchMidi: z.number(),
        userPitchMidi: z.number(),
        pitchExact: z.boolean(),
        octaveOff: z.boolean(),
        offsetMs: z.number(),
      }),
    ),
    missed: z.array(z.number()).describe("Indices of target notes with no user match."),
    extra: z.array(z.number()).describe("Indices of user notes that didn't match any target."),
    aggregate: z.object({
      matchRate: z.number(),
      pitchAccuracy: z.number(),
      avgOffsetMs: z.number(),
      medianOffsetMs: z.number(),
      offsetStdDevMs: z.number(),
      dragOrRush: z.enum(["drag", "rush", "on"]),
      worstOffsetMs: z.number(),
      worstTargetIdx: z.number().nullable(),
      overallScore: z.number(),
    }),
  }),
  execute: async (input) => {
    const allowOctaveOffMatch = input.allowOctaveOffMatch ?? true;
    const beatDuration = 60 / input.bpm;
    const toleranceSec = Math.min(0.25, beatDuration * 0.5);

    const target = input.target;
    const user = input.user;
    const userUsed = new Array<boolean>(user.length).fill(false);

    type Match = {
      targetIdx: number;
      userIdx: number;
      targetPitchMidi: number;
      userPitchMidi: number;
      pitchExact: boolean;
      octaveOff: boolean;
      offsetMs: number;
    };
    const matches: Match[] = [];
    const missed: number[] = [];

    for (let ti = 0; ti < target.length; ti++) {
      const t = target[ti];
      let bestIdx = -1;
      let bestScore = Infinity;
      let bestPitchExact = false;
      let bestOctaveOff = false;
      let bestOffsetMs = 0;
      let bestUserPitch = 0;

      for (let ui = 0; ui < user.length; ui++) {
        if (userUsed[ui]) continue;
        const u = user[ui];
        const offsetSec = u.startTimeSeconds - t.startTimeSeconds;
        if (Math.abs(offsetSec) > toleranceSec) continue;

        const diff = u.pitchMidi - t.pitchMidi;
        const pitchExact = diff === 0;
        const octaveOff = !pitchExact && allowOctaveOffMatch && diff !== 0 && diff % 12 === 0;
        const pitchPenalty = pitchExact ? 0 : octaveOff ? 0.05 : 0.4;
        const timePenalty = Math.abs(offsetSec);
        const score = pitchPenalty + timePenalty;

        if (score < bestScore) {
          bestScore = score;
          bestIdx = ui;
          bestPitchExact = pitchExact;
          bestOctaveOff = octaveOff;
          bestOffsetMs = offsetSec * 1000;
          bestUserPitch = u.pitchMidi;
        }
      }

      if (bestIdx >= 0) {
        userUsed[bestIdx] = true;
        matches.push({
          targetIdx: ti,
          userIdx: bestIdx,
          targetPitchMidi: t.pitchMidi,
          userPitchMidi: bestUserPitch,
          pitchExact: bestPitchExact,
          octaveOff: bestOctaveOff,
          offsetMs: Math.round(bestOffsetMs),
        });
      } else {
        missed.push(ti);
      }
    }

    const extra = userUsed
      .map((used, i) => (used ? -1 : i))
      .filter((i) => i >= 0);

    const matchRate = target.length > 0 ? matches.length / target.length : 0;
    const pitchAccuracy =
      matches.length > 0
        ? matches.filter((m) => m.pitchExact).length / matches.length
        : 0;

    const offsets = matches.map((m) => m.offsetMs);
    const avgOffsetMs = offsets.length > 0 ? offsets.reduce((s, v) => s + v, 0) / offsets.length : 0;
    const sortedOffsets = [...offsets].sort((a, b) => a - b);
    const medianOffsetMs =
      sortedOffsets.length > 0 ? sortedOffsets[Math.floor(sortedOffsets.length / 2)] : 0;
    const variance =
      offsets.length > 0
        ? offsets.reduce((s, v) => s + (v - avgOffsetMs) ** 2, 0) / offsets.length
        : 0;
    const offsetStdDevMs = Math.sqrt(variance);

    const dragOrRush: "drag" | "rush" | "on" =
      avgOffsetMs > 15 ? "drag" : avgOffsetMs < -15 ? "rush" : "on";

    let worstOffsetMs = 0;
    let worstTargetIdx: number | null = null;
    for (const m of matches) {
      if (Math.abs(m.offsetMs) > Math.abs(worstOffsetMs)) {
        worstOffsetMs = m.offsetMs;
        worstTargetIdx = m.targetIdx;
      }
    }

    // Composite score: 40 pts match rate, 30 pts pitch accuracy, 30 pts timing tightness
    const tightnessPenalty = Math.min(1, offsetStdDevMs / 80);
    const overallScore = Math.round(
      40 * matchRate + 30 * pitchAccuracy + 30 * (1 - tightnessPenalty),
    );

    return {
      matches,
      missed,
      extra,
      aggregate: {
        matchRate: Number(matchRate.toFixed(3)),
        pitchAccuracy: Number(pitchAccuracy.toFixed(3)),
        avgOffsetMs: Math.round(avgOffsetMs),
        medianOffsetMs: Math.round(medianOffsetMs),
        offsetStdDevMs: Math.round(offsetStdDevMs),
        dragOrRush,
        worstOffsetMs: Math.round(worstOffsetMs),
        worstTargetIdx,
        overallScore,
      },
    };
  },
});
