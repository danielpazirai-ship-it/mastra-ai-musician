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

export type TranscriptionParams = {
  onsetThresh: number;
  frameThresh: number;
  minNoteLen: number;
  minFreq: number;
  maxFreq: number;
  amplitudeFloor: number;
};

export const DEFAULT_TRANSCRIPTION_PARAMS: TranscriptionParams = {
  onsetThresh: 0.45,
  frameThresh: 0.27,
  minNoteLen: 10,
  minFreq: 30,
  maxFreq: 600,
  amplitudeFloor: 0.1,
};

export type RawTranscription = {
  frames: number[][];
  onsets: number[][];
  contours: number[][];
  /** The mono Float32Array fed into Basic Pitch, exactly what was analyzed (post-trim). */
  audioData: Float32Array;
  sampleRate: number;
  originalDurationSeconds: number;
  analyzedDurationSeconds: number;
  wasTrimmed: boolean;
};

export type TranscriptionResult = {
  notes: NoteEventTime[];
  raw: RawTranscription;
  params: TranscriptionParams;
  originalDurationSeconds: number;
  analyzedDurationSeconds: number;
  wasTrimmed: boolean;
};

export type TranscriptionStats = {
  noteCount: number;
  durationSeconds: number;
  notesPerSecond: number;
  pitchRange: { minMidi: number; maxMidi: number };
  amplitudeStats: { min: number; max: number; mean: number; median: number };
  shortNoteCount: number;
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

export async function runBasicPitch(
  file: File | Blob,
  onProgress: ProgressCallback,
): Promise<RawTranscription> {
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

  return {
    frames,
    onsets,
    contours,
    audioData,
    sampleRate: TARGET_SAMPLE_RATE,
    originalDurationSeconds,
    analyzedDurationSeconds,
    wasTrimmed: trimmed,
  };
}

export function extractNotesFromRaw(
  raw: RawTranscription,
  params: TranscriptionParams,
): NoteEventTime[] {
  const rawNotes = outputToNotesPoly(
    raw.frames,
    raw.onsets,
    params.onsetThresh,
    params.frameThresh,
    params.minNoteLen,
    true,
    params.maxFreq,
    params.minFreq,
  );
  const withPitchBends = addPitchBendsToNoteEvents(raw.contours, rawNotes);
  const allNotes = noteFramesToTime(withPitchBends);
  return allNotes.filter((n) => n.amplitude >= params.amplitudeFloor);
}

export function computeStats(
  notes: NoteEventTime[],
  durationSeconds: number,
): TranscriptionStats {
  if (notes.length === 0) {
    return {
      noteCount: 0,
      durationSeconds,
      notesPerSecond: 0,
      pitchRange: { minMidi: 0, maxMidi: 0 },
      amplitudeStats: { min: 0, max: 0, mean: 0, median: 0 },
      shortNoteCount: 0,
    };
  }
  const pitches = notes.map((n) => n.pitchMidi);
  const amplitudes = notes.map((n) => n.amplitude).sort((a, b) => a - b);
  const amplitudeMean = amplitudes.reduce((s, v) => s + v, 0) / amplitudes.length;
  const median = amplitudes[Math.floor(amplitudes.length / 2)];
  const shortNoteCount = notes.filter((n) => n.durationSeconds < 0.08).length;
  return {
    noteCount: notes.length,
    durationSeconds,
    notesPerSecond: Number((notes.length / Math.max(durationSeconds, 0.01)).toFixed(2)),
    pitchRange: { minMidi: Math.min(...pitches), maxMidi: Math.max(...pitches) },
    amplitudeStats: {
      min: Number(amplitudes[0].toFixed(3)),
      max: Number(amplitudes[amplitudes.length - 1].toFixed(3)),
      mean: Number(amplitudeMean.toFixed(3)),
      median: Number(median.toFixed(3)),
    },
    shortNoteCount,
  };
}

export async function transcribeAudio(
  file: File | Blob,
  onProgress: ProgressCallback,
  params: TranscriptionParams = DEFAULT_TRANSCRIPTION_PARAMS,
): Promise<TranscriptionResult> {
  const raw = await runBasicPitch(file, onProgress);
  onProgress("Extracting note events", 92);
  const notes = extractNotesFromRaw(raw, params);
  onProgress("Done", 100);
  return {
    notes,
    raw,
    params,
    originalDurationSeconds: raw.originalDurationSeconds,
    analyzedDurationSeconds: raw.analyzedDurationSeconds,
    wasTrimmed: raw.wasTrimmed,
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
