import { createTool } from "@mastra/core/tools";
import { z } from "zod";

const NoteSchema = z.object({
  pitchMidi: z.number().int().min(0).max(127),
  startTimeSeconds: z.number().min(0),
  durationSeconds: z.number().min(0).optional(),
  amplitude: z.number().min(0).max(1).optional(),
});

export const alignToTarget = createTool({
  id: "align-to-target",
  description:
    "Pre-process the user's drill performance to correct obvious transcription artifacts before scoring. " +
    "For each user note that falls inside the time window of a target note: if the pitch is exactly an octave off, " +
    "snap it to the target pitch (Basic Pitch frequently detects bass an octave high). " +
    "User notes that fall outside ANY target time window and are quiet (low amplitude) are dropped as likely " +
    "string buzz / fret noise / finger slides. Real played-wrong notes (non-octave pitch errors) are left untouched " +
    "so the scoring can still penalize them. " +
    "Call this BEFORE compare-performance whenever you have a drill's target + the user's transcribed performance.",
  inputSchema: z.object({
    target: z.array(NoteSchema).min(1).describe("The drill target the user was supposed to play."),
    user: z.array(NoteSchema).describe("The user's raw transcribed notes."),
    bpm: z.number().int().min(20).max(300),
    timeToleranceMs: z
      .number()
      .min(50)
      .max(500)
      .default(200)
      .describe("How close (in ms) a user note must be to a target onset to be considered aligned."),
    artifactAmplitudeFloor: z
      .number()
      .min(0)
      .max(0.5)
      .default(0.15)
      .describe("User notes outside any target window are dropped only if quieter than this amplitude."),
  }),
  outputSchema: z.object({
    cleanedUser: z.array(
      z.object({
        pitchMidi: z.number(),
        startTimeSeconds: z.number(),
        durationSeconds: z.number().optional(),
        amplitude: z.number().optional(),
      }),
    ),
    corrections: z.object({
      octaveCorrected: z.number(),
      droppedAsArtifact: z.number(),
      totalInput: z.number(),
      totalOutput: z.number(),
    }),
    summary: z.string(),
  }),
  execute: async (input) => {
    const timeWindow = (input.timeToleranceMs ?? 200) / 1000;
    const ampFloor = input.artifactAmplitudeFloor ?? 0.15;

    let octaveCorrected = 0;
    let droppedAsArtifact = 0;
    const cleaned: Array<{
      pitchMidi: number;
      startTimeSeconds: number;
      durationSeconds?: number;
      amplitude?: number;
    }> = [];

    for (const u of input.user) {
      // Find the nearest target within the time window
      let nearestTargetPitch: number | null = null;
      let nearestDistance = Infinity;
      for (const t of input.target) {
        const dt = Math.abs(u.startTimeSeconds - t.startTimeSeconds);
        if (dt < timeWindow && dt < nearestDistance) {
          nearestDistance = dt;
          nearestTargetPitch = t.pitchMidi;
        }
      }

      if (nearestTargetPitch !== null) {
        const diff = u.pitchMidi - nearestTargetPitch;
        // Snap only if octave-off (multiple of 12, not zero), preserving real pitch mistakes
        if (diff !== 0 && diff % 12 === 0) {
          cleaned.push({ ...u, pitchMidi: nearestTargetPitch });
          octaveCorrected++;
        } else {
          cleaned.push({ ...u });
        }
      } else {
        // No target in window — drop only if quiet (artifact)
        if (u.amplitude !== undefined && u.amplitude < ampFloor) {
          droppedAsArtifact++;
        } else {
          cleaned.push({ ...u });
        }
      }
    }

    return {
      cleanedUser: cleaned,
      corrections: {
        octaveCorrected,
        droppedAsArtifact,
        totalInput: input.user.length,
        totalOutput: cleaned.length,
      },
      summary: `${input.user.length} user notes → ${cleaned.length} after cleaning. Octave-corrected: ${octaveCorrected}. Dropped as artifacts: ${droppedAsArtifact}.`,
    };
  },
});
