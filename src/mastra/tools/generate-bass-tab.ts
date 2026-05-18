import { createTool } from "@mastra/core/tools";
import { z } from "zod";

const NoteEventSchema = z.object({
  pitchMidi: z.number().int().min(0).max(127),
  startTimeSeconds: z.number().min(0),
  durationSeconds: z.number().min(0),
  amplitude: z.number().min(0).max(1).optional(),
});

type NoteEvent = z.infer<typeof NoteEventSchema>;

const STANDARD_BASS_TUNING = [
  { name: "G", midi: 43 },
  { name: "D", midi: 38 },
  { name: "A", midi: 33 },
  { name: "E", midi: 28 },
] as const;

const MAX_FRETS = 24;

const PITCH_CLASSES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];

function midiToNoteName(midi: number): string {
  const pc = PITCH_CLASSES[midi % 12];
  const octave = Math.floor(midi / 12) - 1;
  return `${pc}${octave}`;
}

type Position = { stringIdx: number; fret: number };

function candidatePositions(midi: number): Position[] {
  const out: Position[] = [];
  STANDARD_BASS_TUNING.forEach((s, i) => {
    const fret = midi - s.midi;
    if (fret >= 0 && fret <= MAX_FRETS) out.push({ stringIdx: i, fret });
  });
  return out;
}

function pickBestPosition(midi: number, prev: Position | null): Position | null {
  const candidates = candidatePositions(midi);
  if (candidates.length === 0) return null;
  return candidates
    .slice()
    .sort((a, b) => {
      const stringPenaltyA = prev ? Math.abs(a.stringIdx - prev.stringIdx) : 0;
      const stringPenaltyB = prev ? Math.abs(b.stringIdx - prev.stringIdx) : 0;
      const fretPenaltyA = prev ? Math.abs(a.fret - prev.fret) : a.fret;
      const fretPenaltyB = prev ? Math.abs(b.fret - prev.fret) : b.fret;
      const scoreA = a.fret + 2 * stringPenaltyA + 0.5 * fretPenaltyA;
      const scoreB = b.fret + 2 * stringPenaltyB + 0.5 * fretPenaltyB;
      return scoreA - scoreB;
    })[0];
}

function detectKey(notes: NoteEvent[]): { tonic: string; mode: "major" | "minor" } | null {
  if (notes.length === 0) return null;
  const histogram = new Array(12).fill(0);
  for (const n of notes) histogram[n.pitchMidi % 12] += Math.max(n.durationSeconds, 0.05);

  const majorProfile = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
  const minorProfile = [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];

  const profiles: { mode: "major" | "minor"; profile: number[] }[] = [
    { mode: "major", profile: majorProfile },
    { mode: "minor", profile: minorProfile },
  ];

  let best: { tonic: string; mode: "major" | "minor"; score: number } = {
    tonic: "C",
    mode: "major",
    score: -Infinity,
  };
  for (let tonic = 0; tonic < 12; tonic++) {
    for (const { mode, profile } of profiles) {
      let score = 0;
      for (let i = 0; i < 12; i++) score += histogram[(i + tonic) % 12] * profile[i];
      if (score > best.score) best = { tonic: PITCH_CLASSES[tonic], mode, score };
    }
  }
  return { tonic: best.tonic, mode: best.mode };
}

function estimateTempoBpm(notes: NoteEvent[]): number | null {
  if (notes.length < 4) return null;
  const sorted = notes.slice().sort((a, b) => a.startTimeSeconds - b.startTimeSeconds);
  const iois: number[] = [];
  for (let i = 1; i < sorted.length; i++) {
    const d = sorted[i].startTimeSeconds - sorted[i - 1].startTimeSeconds;
    if (d > 0.05 && d < 2.0) iois.push(d);
  }
  if (iois.length === 0) return null;
  iois.sort((a, b) => a - b);
  const median = iois[Math.floor(iois.length / 2)];
  let bpm = 60 / median;
  while (bpm < 60) bpm *= 2;
  while (bpm > 200) bpm /= 2;
  return Math.round(bpm);
}

function renderTab(positions: { pos: Position; label: string; rest?: boolean }[]): string {
  const stringLabels = ["G", "D", "A", "E"];
  const cellWidth = 4;
  const lines = stringLabels.map((label) => `${label}|`);

  for (const step of positions) {
    if (step.rest) {
      for (let i = 0; i < 4; i++) lines[i] += "-".repeat(cellWidth);
      continue;
    }
    for (let i = 0; i < 4; i++) {
      if (i === step.pos.stringIdx) {
        const fretStr = String(step.pos.fret);
        lines[i] += fretStr.padEnd(cellWidth, "-");
      } else {
        lines[i] += "-".repeat(cellWidth);
      }
    }
  }

  for (let i = 0; i < 4; i++) lines[i] += "|";
  return lines.join("\n");
}

export const generateBassTab = createTool({
  id: "generate-bass-tab",
  description:
    "Turn an array of transcribed notes (pitch + timing) into 4-string bass tablature and a brief musical analysis (estimated key, tempo, pitch range, lowest/highest fret). Call this whenever the user shares notes from a riff and wants tab.",
  inputSchema: z.object({
    notes: z.array(NoteEventSchema).min(1).describe("Transcribed note events, typically from Spotify Basic Pitch"),
  }),
  outputSchema: z.object({
    tab: z.string(),
    analysis: z.object({
      noteCount: z.number(),
      durationSeconds: z.number(),
      lowestNote: z.string(),
      highestNote: z.string(),
      lowestFret: z.number(),
      highestFret: z.number(),
      stringsUsed: z.array(z.string()),
      estimatedKey: z.string().nullable(),
      estimatedTempoBpm: z.number().nullable(),
      outOfRangeCount: z.number(),
    }),
  }),
  execute: async ({ notes }) => {
    const sorted = notes
      .slice()
      .sort((a: NoteEvent, b: NoteEvent) => a.startTimeSeconds - b.startTimeSeconds);

    let prev: Position | null = null;
    const steps: { pos: Position; label: string; rest?: boolean }[] = [];
    let outOfRangeCount = 0;
    const stringsUsed = new Set<string>();
    let lowestFret = Infinity;
    let highestFret = -Infinity;

    for (const note of sorted) {
      const pos = pickBestPosition(note.pitchMidi, prev);
      if (!pos) {
        outOfRangeCount++;
        continue;
      }
      steps.push({ pos, label: midiToNoteName(note.pitchMidi) });
      stringsUsed.add(STANDARD_BASS_TUNING[pos.stringIdx].name);
      lowestFret = Math.min(lowestFret, pos.fret);
      highestFret = Math.max(highestFret, pos.fret);
      prev = pos;
    }

    const pitches = sorted.map((n: NoteEvent) => n.pitchMidi);
    const lowestMidi = Math.min(...pitches);
    const highestMidi = Math.max(...pitches);
    const totalDuration = Math.max(
      ...sorted.map((n: NoteEvent) => n.startTimeSeconds + n.durationSeconds),
    );

    const key = detectKey(sorted);
    const bpm = estimateTempoBpm(sorted);

    return {
      tab: renderTab(steps),
      analysis: {
        noteCount: sorted.length,
        durationSeconds: Number(totalDuration.toFixed(2)),
        lowestNote: midiToNoteName(lowestMidi),
        highestNote: midiToNoteName(highestMidi),
        lowestFret: Number.isFinite(lowestFret) ? lowestFret : 0,
        highestFret: Number.isFinite(highestFret) ? highestFret : 0,
        stringsUsed: Array.from(stringsUsed),
        estimatedKey: key ? `${key.tonic} ${key.mode}` : null,
        estimatedTempoBpm: bpm,
        outOfRangeCount,
      },
    };
  },
});
