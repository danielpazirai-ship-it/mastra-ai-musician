import { Midi } from "@tonejs/midi";
import type { NoteEventTime } from "@spotify/basic-pitch";

export function downloadAsMidi(
  notes: NoteEventTime[],
  filename = "transcription.mid",
  bpm = 120,
): void {
  const midi = new Midi();
  midi.header.setTempo(bpm);
  const track = midi.addTrack();
  track.name = "Bass";

  for (const note of notes) {
    track.addNote({
      midi: note.pitchMidi,
      time: note.startTimeSeconds,
      duration: Math.max(note.durationSeconds, 0.05),
      velocity: clamp(note.amplitude ?? 0.7, 0.1, 1),
    });
  }

  const bytes = midi.toArray();
  const blob = new Blob([new Uint8Array(bytes)], { type: "audio/midi" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

let activePlayback: { stop: () => void } | null = null;

export function stopPlayback(): void {
  activePlayback?.stop();
  activePlayback = null;
}

export function isPlaying(): boolean {
  return activePlayback !== null;
}

export function playNotes(notes: NoteEventTime[], onEnd: () => void): void {
  stopPlayback();
  if (notes.length === 0) {
    onEnd();
    return;
  }

  const ctx = new AudioContext();
  const master = ctx.createGain();
  master.gain.value = 0.35;
  master.connect(ctx.destination);

  const startTime = ctx.currentTime + 0.1;
  const oscillators: OscillatorNode[] = [];
  let lastNoteEnd = 0;

  for (const note of notes) {
    const freq = 440 * Math.pow(2, (note.pitchMidi - 69) / 12);
    const osc = ctx.createOscillator();
    osc.type = "triangle";
    osc.frequency.value = freq;

    const env = ctx.createGain();
    const noteStart = startTime + note.startTimeSeconds;
    const duration = Math.max(note.durationSeconds, 0.08);
    const noteEnd = noteStart + duration;
    const attack = 0.005;
    const release = 0.08;
    const peak = clamp(note.amplitude ?? 0.7, 0.15, 1) * 0.6;

    env.gain.setValueAtTime(0, noteStart);
    env.gain.linearRampToValueAtTime(peak, noteStart + attack);
    env.gain.setValueAtTime(peak, noteEnd);
    env.gain.linearRampToValueAtTime(0, noteEnd + release);

    osc.connect(env);
    env.connect(master);
    osc.start(noteStart);
    osc.stop(noteEnd + release + 0.05);

    oscillators.push(osc);
    lastNoteEnd = Math.max(lastNoteEnd, noteEnd + release);
  }

  const totalMs = Math.max(100, (lastNoteEnd - ctx.currentTime + 0.3) * 1000);
  let finished = false;
  const cleanup = () => {
    if (finished) return;
    finished = true;
    activePlayback = null;
    onEnd();
    void ctx.close();
  };
  const timer = window.setTimeout(cleanup, totalMs);

  activePlayback = {
    stop: () => {
      window.clearTimeout(timer);
      for (const osc of oscillators) {
        try {
          osc.stop();
        } catch {
          // Ignore — node may already be stopped or never started.
        }
      }
      cleanup();
    },
  };
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}
