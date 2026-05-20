import {
  runBasicPitch,
  extractNotesFromRaw,
  computeStats,
  notesToSerializable,
  DEFAULT_TRANSCRIPTION_PARAMS,
  MAX_ANALYSIS_SECONDS,
} from "./transcribe";
import type { ProgressCallback, TranscriptionParams } from "./transcribe";
import type { ChatMessage } from "./coach-client";
import { streamFromCoach, type StreamHandlers } from "./stream-client";
import { downloadAsMidi, playNotes, stopPlayback, isPlaying } from "./playback";
import type { NoteEventTime } from "@spotify/basic-pitch";
import {
  requestDrillPrescription,
  startDrillSession,
  submitPerformanceForCritique,
  type Drill,
} from "./drill";
import { renderTab } from "./tab-renderer";
import { requestTranscriptionTuning } from "./transcription-tuner";
import { verifyTranscriptionWithGemini } from "./audio-verifier";
import { initTracePanel, appendToolCall, markToolResult } from "./trace-panel";

const fileInput = document.getElementById("file") as HTMLInputElement;
const recordButton = document.getElementById("record") as HTMLButtonElement;
const statusEl = document.getElementById("status") as HTMLDivElement;
const progressEl = document.getElementById("progress") as HTMLDivElement;
const barFill = document.getElementById("bar-fill") as HTMLDivElement;
const progressLabel = document.getElementById("progress-label") as HTMLDivElement;
const transcriptionSection = document.getElementById("transcription") as HTMLElement;
const notesSummary = document.getElementById("notes-summary") as HTMLDivElement;
const playButton = document.getElementById("play-transcription") as HTMLButtonElement;
const downloadMidiButton = document.getElementById("download-midi") as HTMLButtonElement;
const conversation = document.getElementById("conversation") as HTMLElement;
const chatForm = document.getElementById("chat-form") as HTMLFormElement;
const chatInput = document.getElementById("chat-input") as HTMLInputElement;

const prescribeButton = document.getElementById("prescribe-drill") as HTMLButtonElement;
const drillIdle = document.getElementById("drill-state-idle") as HTMLDivElement;
const drillLoading = document.getElementById("drill-state-loading") as HTMLDivElement;
const drillCard = document.getElementById("drill-card") as HTMLDivElement;
const drillTitleEl = document.getElementById("drill-title") as HTMLSpanElement;
const drillKeyEl = document.getElementById("drill-key") as HTMLSpanElement;
const drillBpmEl = document.getElementById("drill-bpm") as HTMLSpanElement;
const drillFocusEl = document.getElementById("drill-focus") as HTMLDivElement;
const drillTabEl = document.getElementById("drill-tab") as HTMLPreElement;
const drillIntroEl = document.getElementById("drill-intro") as HTMLDivElement;
const drillBeginButton = document.getElementById("drill-begin") as HTMLButtonElement;
const drillCancelButton = document.getElementById("drill-cancel") as HTMLButtonElement;
const drillBeatIndicator = document.getElementById("drill-beat-indicator") as HTMLSpanElement;

const traceSection = document.getElementById("trace") as HTMLElement;
const traceList = document.getElementById("trace-list") as HTMLElement;
initTracePanel(traceSection, traceList);

const history: ChatMessage[] = [];
let lastNotes: NoteEventTime[] = [];
let currentDrill: Drill | null = null;
let currentSession: ReturnType<typeof startDrillSession> | null = null;

function setStatus(text: string, kind: "info" | "error" = "info") {
  statusEl.hidden = false;
  statusEl.textContent = text;
  statusEl.dataset.kind = kind;
}

function clearStatus() {
  statusEl.hidden = true;
  statusEl.textContent = "";
}

const updateProgress: ProgressCallback = (stage, percent) => {
  progressEl.hidden = false;
  barFill.style.width = `${percent}%`;
  progressLabel.textContent = `${stage}… ${percent}%`;
};

function hideProgress() {
  progressEl.hidden = true;
  barFill.style.width = "0%";
  progressLabel.textContent = "";
}

function renderMarkdown(text: string): string {
  const escape = (s: string) =>
    s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

  const parts: string[] = [];
  let lastIndex = 0;
  const fenceRegex = /```([\w-]*)\n([\s\S]*?)```/g;
  let match: RegExpExecArray | null;
  while ((match = fenceRegex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      parts.push(renderInline(text.slice(lastIndex, match.index), escape));
    }
    parts.push(`<pre><code>${escape(match[2])}</code></pre>`);
    lastIndex = match.index + match[0].length;
  }
  if (lastIndex < text.length) {
    parts.push(renderInline(text.slice(lastIndex), escape));
  }
  return parts.join("");
}

function renderInline(text: string, escape: (s: string) => string): string {
  let out = escape(text);
  out = out.replace(/`([^`\n]+)`/g, "<code>$1</code>");
  out = out.replace(/\*\*([^*\n]+)\*\*/g, "<strong>$1</strong>");
  out = out.replace(/(^|\n)\s*[-*]\s+(.+)/g, "$1• $2");
  return out;
}

function makeStreamHandlers(bubble: HTMLElement | null): StreamHandlers {
  let accumulated = "";
  return {
    onTextDelta: (text) => {
      accumulated += text;
      if (bubble) {
        bubble.classList.remove("thinking");
        bubble.innerHTML = renderMarkdown(accumulated);
        bubble.scrollIntoView({ behavior: "smooth", block: "end" });
      }
    },
    onToolCall: (e) => appendToolCall(e.toolCallId, e.toolName, e.args),
    onToolResult: (e) => markToolResult(e.toolCallId, e.toolName, e.result),
  };
}

function appendBubble(role: "user" | "assistant", content: string, options?: { thinking?: boolean }) {
  const div = document.createElement("div");
  div.className = `bubble ${role}${options?.thinking ? " thinking" : ""}`;
  if (role === "assistant" && !options?.thinking) {
    div.innerHTML = renderMarkdown(content);
  } else {
    div.textContent = content;
  }
  conversation.appendChild(div);
  div.scrollIntoView({ behavior: "smooth", block: "end" });
  return div;
}

function summarizeNotes(
  notes: ReturnType<typeof notesToSerializable>,
  trimInfo: { wasTrimmed: boolean; originalDurationSeconds: number; analyzedDurationSeconds: number },
): string {
  if (notes.length === 0) return "No notes detected — try a clearer or louder clip.";
  const pitches = notes.map((n) => n.pitchMidi);
  const min = Math.min(...pitches);
  const max = Math.max(...pitches);
  const duration = Math.max(...notes.map((n) => n.startTimeSeconds + n.durationSeconds));
  const trimNotice = trimInfo.wasTrimmed
    ? `<br><span style="color:var(--accent)">Clip was ${trimInfo.originalDurationSeconds.toFixed(1)}s — analyzing the first ${MAX_ANALYSIS_SECONDS}s to keep things snappy.</span>`
    : "";
  return `<strong>${notes.length}</strong> notes detected over <strong>${duration.toFixed(1)}s</strong> · pitch range MIDI ${min}–${max}${trimNotice}`;
}

async function handleAudio(file: File | Blob) {
  try {
    clearStatus();
    hideProgress();
    transcriptionSection.hidden = true;

    const raw = await runBasicPitch(file, updateProgress);
    let params: TranscriptionParams = DEFAULT_TRANSCRIPTION_PARAMS;
    updateProgress("Extracting note events", 92);
    let notes = extractNotesFromRaw(raw, params);
    let resultMeta = {
      wasTrimmed: raw.wasTrimmed,
      originalDurationSeconds: raw.originalDurationSeconds,
      analyzedDurationSeconds: raw.analyzedDurationSeconds,
    };

    let serialized = notesToSerializable(notes);
    lastNotes = notes;
    notesSummary.innerHTML = summarizeNotes(serialized, resultMeta);
    transcriptionSection.hidden = false;
    const hasNotes = notes.length > 0;
    playButton.disabled = !hasNotes;
    downloadMidiButton.disabled = !hasNotes;
    hideProgress();

    if (notes.length === 0) {
      setStatus("No notes were detected. Try a louder or cleaner recording.", "error");
      return;
    }

    // Two-pass AI review of the transcription.
    //   Pass 1: stats-only review (Anthropic) — cheap; can re-tune BP thresholds.
    //   Pass 2: audio-aware review (Gemini) — actually listens to the recording; fixes octave errors etc.
    let statsNote = "";
    try {
      setStatus("Fletcher is reviewing transcription quality…");
      const stats = computeStats(notes, resultMeta.analyzedDurationSeconds);
      const review = await requestTranscriptionTuning(stats, params);
      if (review.tuning) {
        params = review.tuning.params;
        notes = extractNotesFromRaw(raw, params);
        serialized = notesToSerializable(notes);
        lastNotes = notes;
        const before = stats.noteCount;
        const after = notes.length;
        statsNote = `<br><span style="color:var(--accent)">Stats review (Fletcher): re-tuned — ${review.tuning.reasoning} (${before} → ${after} notes)</span>`;
      } else {
        const oneLiner = review.rawReply.trim().split("\n")[0].slice(0, 140);
        statsNote = `<br><span style="color:var(--muted)">Stats review (Fletcher): kept defaults. <em>${oneLiner}</em></span>`;
      }
    } catch (err) {
      console.warn("Stats review failed (continuing):", err);
      statsNote = `<br><span style="color:var(--muted)">Stats review failed.</span>`;
    }

    let audioNote = "";
    try {
      setStatus("Gemini is listening to the audio…");
      const verification = await verifyTranscriptionWithGemini(
        raw.audioData,
        raw.sampleRate,
        notes,
        resultMeta.analyzedDurationSeconds,
      );
      const { counts } = verification;
      const changedAny = counts.dropped + counts.octaveDown + counts.octaveUp > 0;
      if (changedAny) {
        notes = verification.correctedNotes;
        serialized = notesToSerializable(notes);
        lastNotes = notes;
        audioNote = `<br><span style="color:var(--accent)">Audio review (Gemini): ${verification.summary} — kept ${counts.kept}, dropped ${counts.dropped}, octave-down ${counts.octaveDown}, octave-up ${counts.octaveUp}${counts.missedEstimate ? `, ~${counts.missedEstimate} missed by BP` : ""}.</span>`;
      } else {
        audioNote = `<br><span style="color:var(--muted)">Audio review (Gemini): no corrections needed. <em>${verification.summary}</em></span>`;
      }
    } catch (err) {
      console.warn("Gemini audio review failed:", err);
      audioNote = `<br><span style="color:var(--muted)">Audio review (Gemini) failed — using transcription as-is.</span>`;
    }

    notesSummary.innerHTML = summarizeNotes(serialized, resultMeta) + statsNote + audioNote;
    clearStatus();

    appendBubble("user", `(uploaded a ${serialized.length}-note bass clip)`);

    const thinking = appendBubble("assistant", "Coach is listening…", { thinking: true });
    const prompt =
      `Here is a bass riff I just recorded, transcribed via Basic Pitch. ` +
      `Please call generate-bass-tab with these notes and coach me on it.\n\n` +
      `Notes JSON:\n\`\`\`json\n${JSON.stringify(serialized)}\n\`\`\``;

    history.push({ role: "user", content: prompt });

    try {
      const outcome = await streamFromCoach(history, makeStreamHandlers(thinking));
      history.push({ role: "assistant", content: outcome.finalText });
    } catch (err) {
      thinking.remove();
      throw err;
    }
  } catch (err) {
    console.error(err);
    setStatus((err as Error).message ?? "Something went wrong.", "error");
    hideProgress();
  }
}

fileInput.addEventListener("change", () => {
  const file = fileInput.files?.[0];
  if (file) void handleAudio(file);
});

let mediaRecorder: MediaRecorder | null = null;
let recordedChunks: Blob[] = [];

recordButton.addEventListener("click", async () => {
  if (mediaRecorder && mediaRecorder.state === "recording") {
    mediaRecorder.stop();
    return;
  }

  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    mediaRecorder = new MediaRecorder(stream);
    recordedChunks = [];

    mediaRecorder.ondataavailable = (e) => {
      if (e.data.size > 0) recordedChunks.push(e.data);
    };

    mediaRecorder.onstop = () => {
      stream.getTracks().forEach((t) => t.stop());
      recordButton.dataset.recording = "false";
      recordButton.textContent = "Record from mic";
      const blob = new Blob(recordedChunks, { type: mediaRecorder?.mimeType || "audio/webm" });
      void handleAudio(blob);
    };

    mediaRecorder.start();
    recordButton.dataset.recording = "true";
    recordButton.textContent = "Stop recording";
    setStatus("Recording… click again to stop.");
  } catch (err) {
    setStatus("Microphone access denied or unavailable.", "error");
    console.error(err);
  }
});

playButton.addEventListener("click", () => {
  if (lastNotes.length === 0) return;
  if (isPlaying()) {
    stopPlayback();
    playButton.dataset.state = "";
    playButton.textContent = "Play back transcription";
    return;
  }
  playButton.dataset.state = "playing";
  playButton.textContent = "Stop";
  playNotes(lastNotes, () => {
    playButton.dataset.state = "";
    playButton.textContent = "Play back transcription";
  });
});

downloadMidiButton.addEventListener("click", () => {
  if (lastNotes.length === 0) return;
  downloadAsMidi(lastNotes);
});

function showDrillCard(drill: Drill, intro: string) {
  currentDrill = drill;
  drillIdle.hidden = true;
  drillLoading.hidden = true;
  drillCard.hidden = false;
  drillTitleEl.textContent = drill.title;
  drillKeyEl.textContent = drill.key;
  drillBpmEl.textContent = `${drill.bpm} BPM · ${drill.barCount} bars`;
  if (drill.focus) {
    drillFocusEl.hidden = false;
    drillFocusEl.textContent = `Focus: ${drill.focus}`;
  } else {
    drillFocusEl.hidden = true;
    drillFocusEl.textContent = "";
  }
  drillTabEl.textContent = renderTab(drill.notes);
  drillIntroEl.textContent = intro;
  drillBeginButton.disabled = false;
  drillBeginButton.textContent = "Begin";
  drillCancelButton.hidden = true;
  drillBeatIndicator.hidden = true;
}

function setBeatIndicator(text: string, kind: "count-in" | "downbeat" | "beat" = "beat") {
  drillBeatIndicator.hidden = false;
  drillBeatIndicator.textContent = text;
  drillBeatIndicator.dataset.kind = kind;
}

function clearBeatIndicator() {
  drillBeatIndicator.hidden = true;
  drillBeatIndicator.textContent = "";
  drillBeatIndicator.dataset.kind = "";
}

prescribeButton.addEventListener("click", async () => {
  prescribeButton.disabled = true;
  drillCard.hidden = true;
  drillIdle.hidden = true;
  drillLoading.hidden = false;
  appendBubble("user", "(asked Fletcher for a drill)");
  const bubble = appendBubble("assistant", "Fletcher is choosing…", { thinking: true });
  try {
    const { drill, intro } = await requestDrillPrescription(
      history,
      makeStreamHandlers(bubble),
    );
    showDrillCard(drill, intro);
  } catch (err) {
    bubble.remove();
    drillLoading.hidden = true;
    drillIdle.hidden = false;
    setStatus((err as Error).message ?? "Could not get a drill.", "error");
  } finally {
    prescribeButton.disabled = false;
  }
});

drillBeginButton.addEventListener("click", async () => {
  if (!currentDrill) return;
  const drill = currentDrill;
  drillBeginButton.disabled = true;
  drillBeginButton.textContent = "Running…";
  drillCancelButton.hidden = false;
  clearStatus();

  const onClick = (event: { isCountIn: boolean; bar: number; beatInBar: number }) => {
    if (event.isCountIn) {
      setBeatIndicator(`Count-in · ${event.beatInBar}`, "count-in");
    } else {
      const kind = event.beatInBar === 1 ? "downbeat" : "beat";
      setBeatIndicator(`Bar ${event.bar} · beat ${event.beatInBar}`, kind);
    }
  };

  const onRecordingStarted = () => {
    setStatus("Recording — play along to the click.");
  };

  const session = startDrillSession(drill, onClick, onRecordingStarted, updateProgress);
  currentSession = session;
  void session.start();

  try {
    const { userNotes, cancelled } = await session.result;
    currentSession = null;
    drillCancelButton.hidden = true;
    clearBeatIndicator();
    if (cancelled) {
      setStatus("Drill cancelled.");
      drillBeginButton.disabled = false;
      drillBeginButton.textContent = "Begin";
      hideProgress();
      return;
    }
    setStatus(`Captured ${userNotes.length} notes. Sending to Fletcher.`);

    const thinking = appendBubble("assistant", "Fletcher is scoring…", { thinking: true });
    try {
      await submitPerformanceForCritique(drill, userNotes, history, makeStreamHandlers(thinking));
      clearStatus();
    } catch (err) {
      thinking.remove();
      throw err;
    }
  } catch (err) {
    setStatus((err as Error).message ?? "Drill failed.", "error");
  } finally {
    hideProgress();
    drillBeginButton.disabled = false;
    drillBeginButton.textContent = "Begin again";
    drillCancelButton.hidden = true;
    clearBeatIndicator();
  }
});

drillCancelButton.addEventListener("click", () => {
  currentSession?.cancel();
});

chatForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  const text = chatInput.value.trim();
  if (!text) return;
  chatInput.value = "";
  appendBubble("user", text);
  history.push({ role: "user", content: text });
  const thinking = appendBubble("assistant", "…", { thinking: true });
  try {
    const outcome = await streamFromCoach(history, makeStreamHandlers(thinking));
    history.push({ role: "assistant", content: outcome.finalText });
  } catch (err) {
    thinking.remove();
    setStatus((err as Error).message ?? "Something went wrong.", "error");
  }
});
