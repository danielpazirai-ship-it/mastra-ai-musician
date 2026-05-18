import { createTool } from "@mastra/core/tools";
import { z } from "zod";

const RootSchema = z.enum([
  "C",
  "C#",
  "D",
  "D#",
  "E",
  "F",
  "F#",
  "G",
  "G#",
  "A",
  "A#",
  "B",
]);

const ModeSchema = z.enum([
  "major",
  "minor",
  "minor-pentatonic",
  "major-pentatonic",
  "dorian",
]);

const PatternSchema = z.enum([
  "walking",
  "scale",
  "root-fifth",
  "arpeggio",
]);

const SCALE_INTERVALS: Record<z.infer<typeof ModeSchema>, number[]> = {
  major: [0, 2, 4, 5, 7, 9, 11],
  minor: [0, 2, 3, 5, 7, 8, 10],
  "minor-pentatonic": [0, 3, 5, 7, 10],
  "major-pentatonic": [0, 2, 4, 7, 9],
  dorian: [0, 2, 3, 5, 7, 9, 10],
};

const PITCH_CLASS: Record<string, number> = {
  C: 0,
  "C#": 1,
  D: 2,
  "D#": 3,
  E: 4,
  F: 5,
  "F#": 6,
  G: 7,
  "G#": 8,
  A: 9,
  "A#": 10,
  B: 11,
};

function bassRootMidi(root: string): number {
  const pc = PITCH_CLASS[root];
  if (pc === undefined) throw new Error(`Unknown root: ${root}`);
  let midi = 24 + pc;
  while (midi < 28) midi += 12;
  return midi;
}

function safeInterval(intervals: number[], index: number): number {
  if (intervals.length === 0) return 0;
  return intervals[index % intervals.length];
}

function buildSequence(
  pattern: z.infer<typeof PatternSchema>,
  rootMidi: number,
  intervals: number[],
  bars: number,
): number[] {
  const beats = bars * 4;
  const sequence: number[] = [];

  switch (pattern) {
    case "walking": {
      // 1-2-3-5 pattern per bar (scale-degree indices)
      const degreeCycle = [0, 1, 2, 4];
      for (let i = 0; i < beats; i++) {
        const degree = degreeCycle[i % degreeCycle.length];
        sequence.push(rootMidi + safeInterval(intervals, degree));
      }
      break;
    }
    case "scale": {
      const ascending: number[] = [];
      for (const interval of intervals) ascending.push(rootMidi + interval);
      ascending.push(rootMidi + 12);
      const descending = [...ascending].slice(0, -1).reverse();
      const fullScale = [...ascending, ...descending];
      for (let i = 0; i < beats; i++) sequence.push(fullScale[i % fullScale.length]);
      break;
    }
    case "root-fifth": {
      const fifth = rootMidi + 7;
      for (let i = 0; i < beats; i++) sequence.push(i % 2 === 0 ? rootMidi : fifth);
      break;
    }
    case "arpeggio": {
      const third = safeInterval(intervals, 2);
      const arp = [0, third, 7, 12, 7, third, 0, third];
      for (let i = 0; i < beats; i++) sequence.push(rootMidi + arp[i % arp.length]);
      break;
    }
  }
  return sequence;
}

const PATTERN_TITLES: Record<z.infer<typeof PatternSchema>, string> = {
  walking: "walking quarters",
  scale: "scale up & down",
  "root-fifth": "root–fifth alternating",
  arpeggio: "1-3-5-8 arpeggio",
};

export const prescribeDrill = createTool({
  id: "prescribe-drill",
  description:
    "Generate a short, focused bass drill the user should play to a metronome. " +
    "Pick the root, mode, pattern, tempo, and bar count based on what the user wants to work on " +
    "(or based on their past performance in memory). " +
    "Use this whenever the user asks for a drill, exercise, or practice routine, " +
    "or when you want to prescribe targeted work based on a weakness you diagnosed. " +
    "Returns the drill as structured note data the UI uses to render tab + metronome.",
  inputSchema: z.object({
    root: RootSchema.describe("Tonic of the drill, e.g. 'E', 'A', 'G'."),
    mode: ModeSchema.describe(
      "Mode/scale: major, minor, minor-pentatonic, major-pentatonic, or dorian.",
    ),
    pattern: PatternSchema.describe(
      "Exercise pattern. 'walking' = 1-2-3-5 quarters. 'scale' = scale up and down. " +
        "'root-fifth' = alternating root and fifth. 'arpeggio' = 1-3-5-8 chord tones.",
    ),
    bpm: z
      .number()
      .int()
      .min(40)
      .max(180)
      .describe("Target tempo. Beginner: 50-70. Intermediate: 80-110. Hard: 120+."),
    bars: z
      .number()
      .int()
      .min(2)
      .max(8)
      .default(4)
      .describe("How many 4/4 bars the drill spans. Default 4."),
    focus: z
      .string()
      .max(140)
      .optional()
      .describe(
        "Optional one-line note for the user describing what to focus on, e.g. 'lock the and-of-2 to the click'.",
      ),
  }),
  outputSchema: z.object({
    title: z.string(),
    key: z.string(),
    bpm: z.number(),
    barCount: z.number(),
    beatsPerBar: z.number(),
    focus: z.string().nullable(),
    notes: z.array(
      z.object({
        pitchMidi: z.number(),
        startTimeSeconds: z.number(),
        durationSeconds: z.number(),
      }),
    ),
  }),
  execute: async (input) => {
    const bars = input.bars ?? 4;
    const rootMidi = bassRootMidi(input.root);
    const intervals = SCALE_INTERVALS[input.mode];
    const beatDuration = 60 / input.bpm;
    const sequence = buildSequence(input.pattern, rootMidi, intervals, bars);

    const notes = sequence.map((pitchMidi, i) => ({
      pitchMidi,
      startTimeSeconds: Number((i * beatDuration).toFixed(4)),
      durationSeconds: Number((beatDuration * 0.9).toFixed(4)),
    }));

    return {
      title: `${input.root} ${input.mode} — ${PATTERN_TITLES[input.pattern]}`,
      key: `${input.root} ${input.mode}`,
      bpm: input.bpm,
      barCount: bars,
      beatsPerBar: 4,
      focus: input.focus ?? null,
      notes,
    };
  },
});
