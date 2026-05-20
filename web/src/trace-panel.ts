// Renders the live "AI orchestration" trace — one row per tool call as it
// happens. Updated in place when the matching tool-result event arrives.

type TraceItem = {
  toolName: string;
  status: "running" | "done";
  element: HTMLElement;
};

const items = new Map<string, TraceItem>();
let listEl: HTMLElement | null = null;
let sectionEl: HTMLElement | null = null;

export function initTracePanel(section: HTMLElement, list: HTMLElement): void {
  sectionEl = section;
  listEl = list;
}

export function clearTrace(): void {
  if (listEl) listEl.innerHTML = "";
  if (sectionEl) sectionEl.hidden = true;
  items.clear();
}

export function appendToolCall(
  toolCallId: string,
  toolName: string,
  args: unknown,
): void {
  if (!listEl || !sectionEl) return;
  sectionEl.hidden = false;

  const row = document.createElement("div");
  row.className = "trace-item";
  row.dataset.status = "running";

  const head = document.createElement("div");
  head.className = "trace-head";

  const arrow = document.createElement("span");
  arrow.className = "trace-arrow";
  arrow.textContent = "↳";

  const name = document.createElement("code");
  name.className = "trace-tool";
  name.textContent = toolName;

  const status = document.createElement("span");
  status.className = "trace-status";
  status.textContent = "calling…";

  head.appendChild(arrow);
  head.appendChild(name);
  head.appendChild(status);

  const argsLine = document.createElement("div");
  argsLine.className = "trace-args";
  argsLine.textContent = `args: ${summarizeArgs(toolName, args)}`;

  const resultLine = document.createElement("div");
  resultLine.className = "trace-result";
  resultLine.textContent = "→ running…";

  row.appendChild(head);
  row.appendChild(argsLine);
  row.appendChild(resultLine);
  listEl.appendChild(row);

  items.set(toolCallId, { toolName, status: "running", element: row });
}

export function markToolResult(
  toolCallId: string,
  toolName: string,
  result: unknown,
): void {
  const item = items.get(toolCallId);
  if (!item) return;
  item.status = "done";
  item.element.dataset.status = "done";

  const statusEl = item.element.querySelector(".trace-status") as HTMLSpanElement | null;
  if (statusEl) statusEl.textContent = "✓";

  const resultEl = item.element.querySelector(".trace-result") as HTMLDivElement | null;
  if (resultEl) resultEl.textContent = `→ ${summarizeResult(toolName, result)}`;
}

function summarizeArgs(toolName: string, args: unknown): string {
  if (!args || typeof args !== "object") return String(args);
  const a = args as Record<string, unknown>;
  switch (toolName) {
    case "prescribeDrill":
    case "prescribe-drill":
      return `root=${a.root} mode=${a.mode} pattern=${a.pattern} bpm=${a.bpm} bars=${a.bars}`;
    case "generateBassTab":
    case "generate-bass-tab":
      return `${Array.isArray(a.notes) ? (a.notes as unknown[]).length : "?"} notes`;
    case "comparePerformance":
    case "compare-performance":
      return `target=${Array.isArray(a.target) ? (a.target as unknown[]).length : "?"} user=${Array.isArray(a.user) ? (a.user as unknown[]).length : "?"} bpm=${a.bpm}`;
    case "alignToTarget":
    case "align-to-target":
      return `target=${Array.isArray(a.target) ? (a.target as unknown[]).length : "?"} user=${Array.isArray(a.user) ? (a.user as unknown[]).length : "?"}`;
    case "tuneTranscription":
    case "tune-transcription": {
      const p = a.proposedParams as Record<string, unknown> | undefined;
      return p
        ? `onset=${p.onsetThresh} frame=${p.frameThresh} minLen=${p.minNoteLen} amp=${p.amplitudeFloor}`
        : truncate(JSON.stringify(a), 120);
    }
    case "verifyWithGemini":
    case "verify-with-gemini":
      return `audio=${a.audioMediaType ?? "audio/wav"} notes=${Array.isArray(a.notes) ? (a.notes as unknown[]).length : "?"} dur=${typeof a.durationSeconds === "number" ? (a.durationSeconds as number).toFixed(1) + "s" : "?"}`;
    case "logSession":
    case "log-session":
      return `drill=${a.drillKey ?? "?"} score=${a.score ?? "?"} weakness=${a.primaryWeakness ?? "?"}`;
    case "recallProgress":
    case "recall-progress":
      return a.limit ? `limit=${a.limit}` : "(recent sessions)";
    default:
      return truncate(JSON.stringify(a), 120);
  }
}

function summarizeResult(toolName: string, result: unknown): string {
  if (result == null) return "(no result)";
  if (typeof result !== "object") return String(result);
  const r = result as Record<string, unknown>;
  switch (toolName) {
    case "prescribeDrill":
    case "prescribe-drill":
      return `${r.title ?? "drill"} (${Array.isArray(r.notes) ? (r.notes as unknown[]).length : "?"} notes, ${r.bpm ?? "?"} BPM)`;
    case "generateBassTab":
    case "generate-bass-tab": {
      const an = r.analysis as Record<string, unknown> | undefined;
      return an
        ? `${an.estimatedKey ?? "?"}, ~${an.estimatedTempoBpm ?? "?"} BPM, ${an.noteCount ?? "?"} notes`
        : "tab generated";
    }
    case "comparePerformance":
    case "compare-performance": {
      const ag = r.aggregate as Record<string, unknown> | undefined;
      return ag
        ? `score=${ag.overallScore}, ${ag.dragOrRush} avg ${ag.avgOffsetMs}ms, pitch=${(((ag.pitchAccuracy as number) ?? 0) * 100).toFixed(0)}%`
        : "scored";
    }
    case "alignToTarget":
    case "align-to-target": {
      const c = r.corrections as Record<string, unknown> | undefined;
      return c
        ? `${c.totalInput}→${c.totalOutput} (oct-fixed ${c.octaveCorrected}, dropped ${c.droppedAsArtifact})`
        : "aligned";
    }
    case "tuneTranscription":
    case "tune-transcription": {
      const p = r.params as Record<string, unknown> | undefined;
      return p
        ? `tuned: onset=${p.onsetThresh} frame=${p.frameThresh}`
        : "tuned";
    }
    case "verifyWithGemini":
    case "verify-with-gemini": {
      const c = r.counts as Record<string, unknown> | undefined;
      return c
        ? `kept=${c.kept} dropped=${c.dropped} oct↓${c.octaveDown} oct↑${c.octaveUp}`
        : "verified";
    }
    case "logSession":
    case "log-session":
      return `logged session #${r.sessionId ?? r.id ?? "?"}`;
    case "recallProgress":
    case "recall-progress":
      return `${Array.isArray(r.sessions) ? (r.sessions as unknown[]).length : "?"} prior sessions`;
    default:
      return truncate(JSON.stringify(r), 200);
  }
}

function truncate(s: string, n: number): string {
  return s.length <= n ? s : s.slice(0, n - 1) + "…";
}
