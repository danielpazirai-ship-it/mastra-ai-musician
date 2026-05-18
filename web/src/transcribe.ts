import {
  BasicPitch,
  noteFramesToTime,
  outputToNotesPoly,
  addPitchBendsToNoteEvents,
} from "@spotify/basic-pitch";
import type { NoteEventTime } from "@spotify/basic-pitch";

const MODEL_URL = "/model/model.json";
const TARGET_SAMPLE_RATE = 22050;
export const MAX_ANALYSIS_SECONDS = 20;

export type ProgressCallback = (stage: string, percent: number) => void;

export type TranscriptionResult = {
  notes: NoteEventTime[];
  originalDurationSeconds: number;
  analyzedDurationSeconds: number;
  wasTrimmed: boolean;
};

let basicPitchInstance: BasicPitch | null = null;
function getBasicPitch(): BasicPitch {
  if (!basicPitchInstance) basicPitchInstance = new BasicPitch(MODEL_URL);
  return basicPitchInstance;
}

const VIDEO_EXTENSIONS = [".mov", ".mp4", ".m4v", ".webm", ".mkv", ".avi", ".qt"];

function looksLikeVideo(file: File | Blob): boolean {
  if ((file.type || "").startsWith("video/")) return true;
  if (file instanceof File) {
    const name = file.name.toLowerCase();
    return VIDEO_EXTENSIONS.some((ext) => name.endsWith(ext));
  }
  return false;
}

async function decodeAudioFile(file: File | Blob): Promise<AudioBuffer> {
  const arrayBuffer = await file.arrayBuffer();
  const ctx = new AudioContext({ sampleRate: TARGET_SAMPLE_RATE });
  try {
    return await ctx.decodeAudioData(arrayBuffer);
  } finally {
    void ctx.close();
  }
}

async function decodeViaPlayback(
  file: File | Blob,
  onProgress: ProgressCallback,
): Promise<AudioBuffer> {
  const url = URL.createObjectURL(file);
  const video = document.createElement("video");
  video.src = url;
  video.preload = "auto";
  video.playsInline = true;

  try {
    await new Promise<void>((resolve, reject) => {
      const cleanup = () => {
        video.removeEventListener("loadedmetadata", onLoad);
        video.removeEventListener("error", onError);
      };
      const onLoad = () => {
        cleanup();
        resolve();
      };
      const onError = () => {
        cleanup();
        reject(new Error("Browser cannot read this file. Try a different format."));
      };
      video.addEventListener("loadedmetadata", onLoad);
      video.addEventListener("error", onError);
    });

    const ctx = new AudioContext({ sampleRate: TARGET_SAMPLE_RATE });
    const source = ctx.createMediaElementSource(video);

    const bufferSize = 4096;
    const processor = ctx.createScriptProcessor(bufferSize, 1, 1);

    const maxSamples = Math.ceil(MAX_ANALYSIS_SECONDS * TARGET_SAMPLE_RATE);
    const chunks: Float32Array[] = [];
    let collected = 0;

    const capture = new Promise<void>((resolve) => {
      const finish = () => {
        video.pause();
        resolve();
      };

      processor.onaudioprocess = (event) => {
        if (collected >= maxSamples) return;
        const channel = event.inputBuffer.getChannelData(0);
        const remaining = maxSamples - collected;
        const toCopy = Math.min(channel.length, remaining);
        chunks.push(channel.slice(0, toCopy));
        collected += toCopy;
        const pct = 5 + Math.round((collected / maxSamples) * 85);
        onProgress("Extracting audio from video (real-time)", Math.min(90, pct));
        if (collected >= maxSamples) finish();
      };

      video.addEventListener("ended", finish, { once: true });
    });

    const silentGain = ctx.createGain();
    silentGain.gain.value = 0;
    source.connect(processor);
    processor.connect(silentGain);
    silentGain.connect(ctx.destination);

    await video.play();
    await capture;

    processor.disconnect();
    source.disconnect();
    silentGain.disconnect();

    const total = chunks.reduce((sum, c) => sum + c.length, 0);
    const merged = new Float32Array(total);
    let offset = 0;
    for (const c of chunks) {
      merged.set(c, offset);
      offset += c.length;
    }

    const buffer = ctx.createBuffer(1, merged.length || 1, TARGET_SAMPLE_RATE);
    if (merged.length > 0) buffer.getChannelData(0).set(merged);
    void ctx.close();
    return buffer;
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function decodeToMonoBuffer(
  file: File | Blob,
  onProgress: ProgressCallback,
): Promise<AudioBuffer> {
  if (looksLikeVideo(file)) {
    onProgress("Extracting audio from video (real-time)", 5);
    return decodeViaPlayback(file, onProgress);
  }
  onProgress("Decoding audio", 5);
  try {
    return await decodeAudioFile(file);
  } catch {
    onProgress("Falling back to real-time extraction", 5);
    return decodeViaPlayback(file, onProgress);
  }
}

function downmixToMono(buffer: AudioBuffer): Float32Array {
  if (buffer.numberOfChannels === 1) return buffer.getChannelData(0);
  const length = buffer.length;
  const mono = new Float32Array(length);
  for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
    const data = buffer.getChannelData(ch);
    for (let i = 0; i < length; i++) mono[i] += data[i];
  }
  for (let i = 0; i < length; i++) mono[i] /= buffer.numberOfChannels;
  return mono;
}

function trimToMaxDuration(
  audioData: Float32Array,
  sampleRate: number,
  maxSeconds: number,
): { data: Float32Array; trimmed: boolean } {
  const maxSamples = Math.floor(maxSeconds * sampleRate);
  if (audioData.length <= maxSamples) return { data: audioData, trimmed: false };
  return { data: audioData.slice(0, maxSamples), trimmed: true };
}

export async function transcribeAudio(
  file: File | Blob,
  onProgress: ProgressCallback,
): Promise<TranscriptionResult> {
  const audioBuffer = await decodeToMonoBuffer(file, onProgress);
  const fullMono = downmixToMono(audioBuffer);
  const originalDurationSeconds = fullMono.length / TARGET_SAMPLE_RATE;
  const { data: audioData, trimmed } = trimToMaxDuration(
    fullMono,
    TARGET_SAMPLE_RATE,
    MAX_ANALYSIS_SECONDS,
  );
  const analyzedDurationSeconds = audioData.length / TARGET_SAMPLE_RATE;

  onProgress("Loading transcription model", 15);
  const basicPitch = getBasicPitch();

  const frames: number[][] = [];
  const onsets: number[][] = [];
  const contours: number[][] = [];

  onProgress("Transcribing notes", 20);
  await basicPitch.evaluateModel(
    audioData,
    (f, o, c) => {
      frames.push(...f);
      onsets.push(...o);
      contours.push(...c);
    },
    (percent) => onProgress("Transcribing notes", 20 + Math.round(percent * 70)),
  );

  onProgress("Extracting note events", 92);
  // Tunable knobs — see README for what each one does:
  //   onsetThresh  = how confident BP must be before declaring a new note starts (0–1). Higher = fewer false note onsets.
  //   frameThresh  = how confident BP must be each frame to keep the note going (0–1). Higher = shorter, fewer notes.
  //   minNoteLen   = minimum length in frames (~11.6ms each). Higher = strips short artifacts.
  //   minFreq/maxFreq = pitch search range in Hz. Bass = roughly 30–600 Hz. Narrower = fewer false high-pitch detections.
  //   amplitudeFloor = post-filter; drops notes quieter than this 0–1 value (string buzz, fret noise).
  const onsetThresh = 0.45;
  const frameThresh = 0.27;
  const minNoteLen = 10;
  const minFreq = 30;
  const maxFreq = 600;
  const amplitudeFloor = 0.1;

  const rawNotes = outputToNotesPoly(
    frames,
    onsets,
    onsetThresh,
    frameThresh,
    minNoteLen,
    true,
    maxFreq,
    minFreq,
  );
  const withPitchBends = addPitchBendsToNoteEvents(contours, rawNotes);
  const allNotes = noteFramesToTime(withPitchBends);
  const notes = allNotes.filter((n) => n.amplitude >= amplitudeFloor);

  onProgress("Done", 100);
  return {
    notes,
    originalDurationSeconds,
    analyzedDurationSeconds,
    wasTrimmed: trimmed,
  };
}

export function notesToSerializable(notes: NoteEventTime[]) {
  return notes.map((n) => ({
    pitchMidi: n.pitchMidi,
    startTimeSeconds: Number(n.startTimeSeconds.toFixed(4)),
    durationSeconds: Number(n.durationSeconds.toFixed(4)),
    amplitude: Number(n.amplitude.toFixed(3)),
  }));
}
