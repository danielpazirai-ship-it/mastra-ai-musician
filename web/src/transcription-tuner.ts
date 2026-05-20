import { streamFromCoach, findToolResult, type StreamHandlers } from "./stream-client";
import type {
  TranscriptionParams,
  TranscriptionStats,
} from "./transcribe";

export type TuningResult = {
  params: TranscriptionParams;
  reasoning: string;
};

export type TuningReview = {
  tuning: TuningResult | null;
  rawReply: string;
};

export async function requestTranscriptionTuning(
  stats: TranscriptionStats,
  currentParams: TranscriptionParams,
  streamHandlers: StreamHandlers = {},
): Promise<TuningReview> {
  const prompt =
    `Initial transcription tuning request. ` +
    `Audio duration ${stats.durationSeconds.toFixed(1)}s. ` +
    `Detected ${stats.noteCount} notes (${stats.notesPerSecond} notes/sec). ` +
    `Pitch range MIDI ${stats.pitchRange.minMidi}-${stats.pitchRange.maxMidi}. ` +
    `Amplitudes min=${stats.amplitudeStats.min}, mean=${stats.amplitudeStats.mean}, median=${stats.amplitudeStats.median}, max=${stats.amplitudeStats.max}. ` +
    `${stats.shortNoteCount} notes are shorter than 80ms (potential artifacts). ` +
    `\n\nCurrent params: ${JSON.stringify(currentParams)}\n\n` +
    `Judge if the transcription stats look reasonable for a bass recording. ` +
    `If they look fine, accept and respond with ONE short line saying so — do NOT call tune-transcription. ` +
    `If they look off, call tune-transcription with adjusted params.`;

  const ephemeralThread = `tuning-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const outcome = await streamFromCoach(
    [{ role: "user", content: prompt }],
    streamHandlers,
    ephemeralThread,
  );

  const toolResult = findToolResult(outcome.toolResults, "tuneTranscription") as
    | { params?: TranscriptionParams; reasoning?: string }
    | null;

  if (!toolResult || !toolResult.params) {
    return { tuning: null, rawReply: outcome.finalText };
  }
  const p = toolResult.params;
  return {
    tuning: {
      params: {
        onsetThresh: p.onsetThresh,
        frameThresh: p.frameThresh,
        minNoteLen: p.minNoteLen,
        minFreq: p.minFreq ?? 30,
        maxFreq: p.maxFreq ?? 600,
        amplitudeFloor: p.amplitudeFloor,
      },
      reasoning: toolResult.reasoning ?? "tuning applied",
    },
    rawReply: outcome.finalText,
  };
}
