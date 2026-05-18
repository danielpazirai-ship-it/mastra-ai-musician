import { transcribeAudio, notesToSerializable, MAX_ANALYSIS_SECONDS } from "./transcribe";
import type { ProgressCallback } from "./transcribe";
import { sendToCoach } from "./coach-client";
import type { ChatMessage } from "./coach-client";
import { downloadAsMidi, playNotes, stopPlayback, isPlaying } from "./playback";
import type { NoteEventTime } from "@spotify/basic-pitch";
import {
  requestDrillPrescription,
  startDrillSession,
  submitPerformanceForCritique,
  type Drill,
} from "./drill";
import { renderTab } from "./tab-renderer";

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

    const result = await transcribeAudio(file, updateProgress);
    const serialized = notesToSerializable(result.notes);

    lastNotes = result.notes;
    notesSummary.innerHTML = summarizeNotes(serialized, result);
    transcriptionSection.hidden = false;
    const hasNotes = result.notes.length > 0;
    playButton.disabled = !hasNotes;
    downloadMidiButton.disabled = !hasNotes;
    hideProgress();

    if (serialized.length === 0) {
      setStatus("No notes were detected. Try a louder or cleaner recording.", "error");
      return;
    }

    appendBubble("user", `(uploaded a ${serialized.length}-note bass clip)`);

    const thinking = appendBubble("assistant", "Coach is listening…", { thinking: true });
    const prompt =
      `Here is a bass riff I just recorded, transcribed via Basic Pitch. ` +
      `Please call generate-bass-tab with these notes and coach me on it.\n\n` +
      `Notes JSON:\n\`\`\`json\n${JSON.stringify(serialized)}\n\`\`\``;

    history.push({ role: "user", content: prompt });

    try {
      const reply = await sendToCoach(history);
      history.push({ role: "assistant", content: reply });
      thinking.classList.remove("thinking");
      thinking.innerHTML = renderMarkdown(reply);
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
  try {
    const { drill, intro } = await requestDrillPrescription(history);
    appendBubble("user", "(asked Fletcher for a drill)");
    if (intro.trim()) {
      const bubble = appendBubble("assistant", intro);
      bubble.dataset.kind = "drill-intro";
    }
    showDrillCard(drill, intro);
  } catch (err) {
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
      const reply = await submitPerformanceForCritique(drill, userNotes, history);
      thinking.classList.remove("thinking");
      thinking.innerHTML = renderMarkdown(reply);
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
    const reply = await sendToCoach(history);
    history.push({ role: "assistant", content: reply });
    thinking.classList.remove("thinking");
    thinking.innerHTML = renderMarkdown(reply);
  } catch (err) {
    thinking.remove();
    setStatus((err as Error).message ?? "Something went wrong.", "error");
  }
});
