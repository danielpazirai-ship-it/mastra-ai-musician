import type { NoteEventTime } from "@spotify/basic-pitch";
import { encodeWav, bytesToBase64 } from "./wav-encoder";

const ENDPOINT = "/api/tools/verifyWithGemini/execute";

export type VerificationResult = {
  correctedNotes: NoteEventTime[];
  counts: {
    kept: number;
    dropped: number;
    octaveDown: number;
    octaveUp: number;
    missedEstimate: number;
  };
  summary: string;
};

export async function verifyTranscriptionWithGemini(
  audioData: Float32Array,
  sampleRate: number,
  notes: NoteEventTime[],
  durationSeconds: number,
): Promise<VerificationResult> {
  const wavBytes = encodeWav(audioData, sampleRate);
  const audioBase64 = bytesToBase64(wavBytes);

  const serializedNotes = notes.map((n) => ({
    pitchMidi: n.pitchMidi,
    startTimeSeconds: Number(n.startTimeSeconds.toFixed(4)),
    durationSeconds: Number(n.durationSeconds.toFixed(4)),
    amplitude: Number(n.amplitude.toFixed(3)),
  }));

  const res = await fetch(ENDPOINT, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      data: {
        audioBase64,
        audioMediaType: "audio/wav",
        notes: serializedNotes,
        durationSeconds,
      },
    }),
  });

  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Gemini verification failed (${res.status}): ${text}`);
  }

  const data = (await res.json()) as {
    correctedNotes: Array<{
      pitchMidi: number;
      startTimeSeconds: number;
      durationSeconds?: number;
      amplitude?: number;
    }>;
    counts: VerificationResult["counts"];
    summary: string;
  };

  // Re-shape back to NoteEventTime so downstream code can use it as-is.
  const corrected: NoteEventTime[] = data.correctedNotes.map((n) => ({
    pitchMidi: n.pitchMidi,
    startTimeSeconds: n.startTimeSeconds,
    durationSeconds: n.durationSeconds ?? 0,
    amplitude: n.amplitude ?? 0.5,
  }));

  return {
    correctedNotes: corrected,
    counts: data.counts,
    summary: data.summary,
  };
}
