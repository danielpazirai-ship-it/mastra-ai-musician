// Client-side tab renderer — mirror of src/mastra/tools/generate-bass-tab.ts
// so we can display the drill tab without a server round-trip.

const STANDARD_BASS = [
  { name: "G", midi: 43 },
  { name: "D", midi: 38 },
  { name: "A", midi: 33 },
  { name: "E", midi: 28 },
];

const MAX_FRETS = 24;

type Pos = { stringIdx: number; fret: number };

function candidates(midi: number): Pos[] {
  const out: Pos[] = [];
  STANDARD_BASS.forEach((s, i) => {
    const fret = midi - s.midi;
    if (fret >= 0 && fret <= MAX_FRETS) out.push({ stringIdx: i, fret });
  });
  return out;
}

function pickPos(midi: number, prev: Pos | null): Pos | null {
  const cands = candidates(midi);
  if (cands.length === 0) return null;
  return cands
    .slice()
    .sort((a, b) => {
      const sPenA = prev ? Math.abs(a.stringIdx - prev.stringIdx) : 0;
      const sPenB = prev ? Math.abs(b.stringIdx - prev.stringIdx) : 0;
      const fJumpA = prev ? Math.abs(a.fret - prev.fret) : a.fret;
      const fJumpB = prev ? Math.abs(b.fret - prev.fret) : b.fret;
      return (
        a.fret + 2 * sPenA + 0.5 * fJumpA - (b.fret + 2 * sPenB + 0.5 * fJumpB)
      );
    })[0];
}

export function renderTab(
  notes: { pitchMidi: number; startTimeSeconds: number }[],
): string {
  const sorted = [...notes].sort((a, b) => a.startTimeSeconds - b.startTimeSeconds);
  const labels = ["G", "D", "A", "E"];
  const lines = labels.map((l) => `${l}|`);
  const cellWidth = 4;
  let prev: Pos | null = null;
  for (const note of sorted) {
    const pos = pickPos(note.pitchMidi, prev);
    if (!pos) continue;
    for (let i = 0; i < 4; i++) {
      if (i === pos.stringIdx) {
        lines[i] += String(pos.fret).padEnd(cellWidth, "-");
      } else {
        lines[i] += "-".repeat(cellWidth);
      }
    }
    prev = pos;
  }
  for (let i = 0; i < 4; i++) lines[i] += "|";
  return lines.join("\n");
}
