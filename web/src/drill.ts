import type { NoteEventTime } from "@spotify/basic-pitch";
import { transcribeAudio, notesToSerializable, type ProgressCallback } from "./transcribe";
import { sendToCoach, type ChatMessage } from "./coach-client";
import { createMetronome, type ClickEvent } from "./metronome";

export type DrillNote = {
  pitchMidi: number;
  startTimeSeconds: number;
  durationSeconds: number;
};

export type Drill = {
  title: string;
  key: string;
  bpm: number;
  barCount: number;
  beatsPerBar: number;
  focus: string | null;
  notes: DrillNote[];
};

const COUNT_IN_BEATS = 4;

export function parseDrillFromResponse(text: string): { drill: Drill | null; intro: string } {
  const fenceRegex = /```drill-json\s*\n([\s\S]*?)```/i;
  const match = fenceRegex.exec(text);
  if (!match) return { drill: null, intro: text.trim() };

  const jsonStr = match[1].trim();
  let drill: Drill;
  try {
    drill = JSON.parse(jsonStr) as Drill;
  } catch (err) {
    console.error("Failed to parse drill JSON:", err);
    return { drill: null, intro: text };
  }
  const before = text.slice(0, match.index);
  const after = text.slice(match.index + match[0].length);
  return { drill, intro: `${before}${after}`.trim() };
}

export async function requestDrillPrescription(
  history: ChatMessage[],
): Promise<{ drill: Drill; intro: string; raw: string }> {
  history.push({
    role: "user",
    content:
      "Prescribe a drill for me to practice. Pick the parameters yourself based on what's appropriate — if you have memory of past sessions, factor that in.",
  });
  const reply = await sendToCoach(history);
  history.push({ role: "assistant", content: reply });
  const { drill, intro } = parseDrillFromResponse(reply);
  if (!drill) {
    throw new Error(
      "The coach didn't return a parseable drill — try again or check the agent prompt.",
    );
  }
  return { drill, intro, raw: reply };
}

export type DrillSession = {
  start: () => Promise<void>;
  cancel: () => void;
  result: Promise<{ userNotes: NoteEventTime[]; cancelled: boolean }>;
};

export function startDrillSession(
  drill: Drill,
  onClick: (event: ClickEvent) => void,
  onRecordingStarted: () => void,
  onTranscribeProgress: ProgressCallback,
): DrillSession {
  let cancelled = false;
  let cleanup: () => void = () => {};
  let resolveResult: (value: { userNotes: NoteEventTime[]; cancelled: boolean }) => void;
  let rejectResult: (err: Error) => void;
  const result = new Promise<{ userNotes: NoteEventTime[]; cancelled: boolean }>((resolve, reject) => {
    resolveResult = resolve;
    rejectResult = reject;
  });

  const handle = {
    start: async () => {
      let ctx: AudioContext | null = null;
      let stream: MediaStream | null = null;
      let recorder: MediaRecorder | null = null;
      const chunks: Blob[] = [];

      cleanup = () => {
        try {
          recorder?.state === "recording" && recorder.stop();
        } catch {
          // Ignore — recorder may not be in a stoppable state.
        }
        stream?.getTracks().forEach((t) => t.stop());
        void ctx?.close();
      };

      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        recorder = new MediaRecorder(stream);
        recorder.ondataavailable = (e) => {
          if (e.data.size > 0) chunks.push(e.data);
        };

        ctx = new AudioContext();
        const metronome = createMetronome({
          ctx,
          bpm: drill.bpm,
          beatsPerBar: drill.beatsPerBar,
          bars: drill.barCount,
          countInBeats: COUNT_IN_BEATS,
          onClick,
          onRecordingStart: () => {
            try {
              recorder?.start();
              onRecordingStarted();
            } catch (err) {
              console.error("Recorder start failed:", err);
            }
          },
          onComplete: () => {
            try {
              recorder?.stop();
            } catch {
              // Ignore — recorder may already be stopped.
            }
          },
        });

        const recordingDone = new Promise<Blob>((resolve) => {
          recorder!.onstop = () => {
            resolve(new Blob(chunks, { type: chunks[0]?.type || "audio/webm" }));
          };
        });

        await metronome.start();
        const blob = await recordingDone;

        if (cancelled) {
          resolveResult({ userNotes: [], cancelled: true });
          return;
        }

        const transcription = await transcribeAudio(blob, onTranscribeProgress);
        resolveResult({ userNotes: transcription.notes, cancelled: false });
      } catch (err) {
        rejectResult(err instanceof Error ? err : new Error(String(err)));
      } finally {
        cleanup();
      }
    },
    cancel: () => {
      cancelled = true;
      cleanup();
    },
    result,
  };

  return handle;
}

export async function submitPerformanceForCritique(
  drill: Drill,
  userNotes: NoteEventTime[],
  history: ChatMessage[],
): Promise<string> {
  const userSerialized = notesToSerializable(userNotes);
  const targetSerialized = drill.notes.map((n) => ({
    pitchMidi: n.pitchMidi,
    startTimeSeconds: n.startTimeSeconds,
    durationSeconds: n.durationSeconds,
  }));

  const prompt =
    `I just played the drill you prescribed (${drill.title}, ${drill.bpm} BPM). ` +
    `Compare my performance against the target with compare-performance, then critique me.\n\n` +
    `Target notes:\n\`\`\`json\n${JSON.stringify(targetSerialized)}\n\`\`\`\n\n` +
    `My played notes:\n\`\`\`json\n${JSON.stringify(userSerialized)}\n\`\`\``;

  history.push({ role: "user", content: prompt });
  const reply = await sendToCoach(history);
  history.push({ role: "assistant", content: reply });
  return reply;
}
