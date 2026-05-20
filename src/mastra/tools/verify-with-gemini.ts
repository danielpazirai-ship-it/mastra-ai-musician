import { createTool } from "@mastra/core/tools";
import { generateText } from "ai";
import { createGoogleGenerativeAI } from "@ai-sdk/google";
import { z } from "zod";

// Accept either env var name. Google AI Studio labels the key "Gemini API key"
// in its UI, so users commonly save it as GEMINI_API_KEY, while the AI SDK
// looks for GOOGLE_GENERATIVE_AI_API_KEY.
const google = createGoogleGenerativeAI({
  apiKey:
    process.env.GOOGLE_GENERATIVE_AI_API_KEY ??
    process.env.GEMINI_API_KEY,
});

const NoteSchema = z.object({
  pitchMidi: z.number().int().min(0).max(127),
  startTimeSeconds: z.number().min(0),
  durationSeconds: z.number().min(0).optional(),
  amplitude: z.number().min(0).max(1).optional(),
});

// Lenient response schema — Gemini sometimes shifts field names or types slightly,
// so we accept anything coercible and validate ourselves after parse.
const GeminiResponseSchema = z
  .object({
    overallOctaveOffset: z.number().int().min(-2).max(2).default(0),
    dropIndices: z.array(z.number().int().min(0)).default([]),
    missedNotesEstimate: z.number().int().min(0).default(0),
    summary: z.string().default(""),
  })
  .passthrough();

export const verifyWithGemini = createTool({
  id: "verify-with-gemini",
  description:
    "Send the original audio AND Basic Pitch's transcription to Gemini, which actually listens to the recording. " +
    "Gemini compares what it hears to BP's note list and proposes corrections per note: keep, drop (artifact), " +
    "octave-down (BP detected an overtone), or octave-up (BP detected a sub-harmonic). " +
    "Returns the corrected note list. Use this on uploaded riffs to fix BP's known bass weaknesses.",
  inputSchema: z.object({
    audioBase64: z.string().describe("Base64-encoded WAV audio (mono, 16-bit PCM)."),
    audioMediaType: z.string().default("audio/wav"),
    notes: z.array(NoteSchema).describe("Basic Pitch's transcription, indexed in order."),
    durationSeconds: z.number().min(0),
  }),
  outputSchema: z.object({
    correctedNotes: z.array(
      z.object({
        pitchMidi: z.number().int(),
        startTimeSeconds: z.number(),
        durationSeconds: z.number().optional(),
        amplitude: z.number().optional(),
      }),
    ),
    counts: z.object({
      kept: z.number(),
      dropped: z.number(),
      octaveDown: z.number(),
      octaveUp: z.number(),
      missedEstimate: z.number(),
    }),
    summary: z.string(),
  }),
  execute: async (input) => {
    const notes = input.notes;

    const noteTable = notes
      .map(
        (n, i) =>
          `${i}: pitch=${n.pitchMidi} (MIDI) at t=${n.startTimeSeconds.toFixed(3)}s${n.amplitude !== undefined ? `, amp=${n.amplitude.toFixed(2)}` : ""}`,
      )
      .join("\n");

    const prompt =
      `You are auditing a bass guitar audio transcription. The audio is the user's recorded bass playing (single instrument). ` +
      `Spotify Basic Pitch produced the note list below. BP has ONE known systematic weakness with bass: it often detects ALL notes ` +
      `one octave HIGHER than played (because bass fundamentals are weak relative to harmonics). That's the main thing to fix.\n\n` +
      `Your main job is the OCTAVE OFFSET. The drop list is secondary — be VERY conservative on drops.\n\n` +
      `LISTEN to the audio. Then respond with ONLY a JSON object — no prose, no markdown fences. Schema:\n` +
      `{\n` +
      `  "overallOctaveOffset": <integer in -2..2>, // How many octaves to shift ALL notes uniformly. -1 = shift everything down an octave (typical BP bass error). 0 = no shift. +1 = shift up.\n` +
      `  "dropIndices": <array of integers>, // ONLY include indices where you are CERTAIN no bass note exists at that time. If you're unsure, KEEP the note. Empty array is fine — and is the right answer most of the time.\n` +
      `  "missedNotesEstimate": <integer >= 0>, // Roughly how many notes BP completely missed.\n` +
      `  "summary": <string, max 200 chars> // One-line plain-English description of what you heard.\n` +
      `}\n\n` +
      `DROP RULES — read carefully:\n` +
      `- It is much better to keep a real note than to drop one incorrectly. False drops destroy the transcription.\n` +
      `- Most BP detections — even quiet ones (amplitude 0.2-0.5) — are real played notes. Phone recordings are quiet. Quietness alone is NOT a reason to drop.\n` +
      `- Drop ONLY if you can clearly hear there is silence at that time, or it's obvious string-buzz / fret-noise (very short, very chunky timbre).\n` +
      `- Typical recordings should have ZERO drops or just 1-2 drops at most. If you're considering dropping more than 10% of the notes, you are being too aggressive — back off.\n\n` +
      `Audio duration: ${input.durationSeconds.toFixed(2)}s. Notes detected: ${notes.length}.\n\n` +
      `BP transcription:\n${noteTable}\n\n` +
      `Return ONLY the JSON object. No code fences. No commentary.`;

    const result = await generateText({
      model: google("gemini-2.5-flash"),
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: prompt },
            {
              type: "file",
              data: input.audioBase64,
              mediaType: input.audioMediaType ?? "audio/wav",
            },
          ],
        },
      ],
    });

    // Extract the JSON object from the response. Gemini sometimes wraps it in
    // ```json ... ``` even when told not to.
    let jsonText = result.text.trim();
    const fenceMatch = /```(?:json)?\s*([\s\S]*?)```/i.exec(jsonText);
    if (fenceMatch) jsonText = fenceMatch[1].trim();

    let parsed: z.infer<typeof GeminiResponseSchema>;
    try {
      const obj = JSON.parse(jsonText);
      parsed = GeminiResponseSchema.parse(obj);
    } catch (err) {
      console.error("[verify-with-gemini] Failed to parse Gemini response:", err);
      console.error("[verify-with-gemini] Raw text:", result.text);
      throw new Error(`Gemini returned malformed response: ${(err as Error).message}`);
    }

    // Safety cap: Gemini sometimes over-aggressively flags real notes as artifacts.
    // If it wants to drop more than 15% of notes, ignore the drop list entirely
    // and keep all notes (still applying any octave shift). Better to keep junk than lose real playing.
    const dropCap = Math.floor(notes.length * 0.15);
    let effectiveDropIndices = parsed.dropIndices;
    if (effectiveDropIndices.length > dropCap) {
      console.warn(
        `[verify-with-gemini] Gemini suggested ${effectiveDropIndices.length} drops out of ${notes.length} notes; exceeds 15% safety cap — ignoring drops.`,
      );
      effectiveDropIndices = [];
    }
    const dropSet = new Set(effectiveDropIndices);
    const shift = parsed.overallOctaveOffset * 12;

    let kept = 0;
    let dropped = 0;
    let octaveDown = 0;
    let octaveUp = 0;
    const correctedNotes: Array<{
      pitchMidi: number;
      startTimeSeconds: number;
      durationSeconds?: number;
      amplitude?: number;
    }> = [];

    for (let i = 0; i < notes.length; i++) {
      if (dropSet.has(i)) {
        dropped++;
        continue;
      }
      const note = notes[i];
      if (shift === 0) {
        kept++;
        correctedNotes.push({ ...note });
      } else {
        if (shift < 0) octaveDown++;
        else octaveUp++;
        const newPitch = Math.max(0, Math.min(127, note.pitchMidi + shift));
        correctedNotes.push({ ...note, pitchMidi: newPitch });
      }
    }

    return {
      correctedNotes,
      counts: {
        kept,
        dropped,
        octaveDown,
        octaveUp,
        missedEstimate: parsed.missedNotesEstimate,
      },
      summary:
        parsed.summary ||
        `Octave offset ${parsed.overallOctaveOffset}, ${parsed.dropIndices.length} dropped.`,
    };
  },
});
