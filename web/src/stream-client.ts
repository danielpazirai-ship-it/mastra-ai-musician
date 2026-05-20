// Streaming client for Mastra's /stream endpoint. Parses SSE-style "data: <json>" lines
// and dispatches typed events to the caller's handlers.

import type { ChatMessage } from "./coach-client";

const AGENT_ID = "bass-coach";
const ENDPOINT = `/api/agents/${AGENT_ID}/stream`;

const THREAD_ID = `web-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const RESOURCE_ID = "web-user";

export type ToolCall = {
  toolCallId: string;
  toolName: string;
  args: unknown;
};

export type ToolResult = {
  toolCallId: string;
  toolName: string;
  args: unknown;
  result: unknown;
};

export type StreamHandlers = {
  onTextStart?: () => void;
  onTextDelta?: (text: string) => void;
  onTextEnd?: () => void;
  onToolCall?: (event: ToolCall) => void;
  onToolResult?: (event: ToolResult) => void;
};

export type StreamOutcome = {
  finalText: string;
  toolCalls: ToolCall[];
  toolResults: ToolResult[];
};

export async function streamFromCoach(
  messages: ChatMessage[],
  handlers: StreamHandlers = {},
  threadOverride?: string,
): Promise<StreamOutcome> {
  const res = await fetch(ENDPOINT, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      messages,
      memory: { thread: threadOverride ?? THREAD_ID, resource: RESOURCE_ID },
    }),
  });

  if (!res.ok || !res.body) {
    const text = res.body ? await res.text() : "(no body)";
    throw new Error(`Stream request failed (${res.status}): ${text}`);
  }

  let finalText = "";
  const toolCalls: ToolCall[] = [];
  const toolResults: ToolResult[] = [];

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      // Process complete lines in the buffer
      let newlineIdx: number;
      while ((newlineIdx = buffer.indexOf("\n")) !== -1) {
        const line = buffer.slice(0, newlineIdx);
        buffer = buffer.slice(newlineIdx + 1);
        handleLine(line);
      }
    }
    if (buffer.length > 0) handleLine(buffer);
  } finally {
    reader.releaseLock();
  }

  return { finalText, toolCalls, toolResults };

  function handleLine(rawLine: string): void {
    const line = rawLine.trim();
    if (!line.startsWith("data:")) return;
    const payload = line.slice(5).trim();
    if (payload === "[DONE]" || payload.length === 0) return;

    let event: { type?: string; payload?: Record<string, unknown> };
    try {
      event = JSON.parse(payload);
    } catch {
      return;
    }
    if (!event.type || !event.payload) return;

    switch (event.type) {
      case "text-start":
        handlers.onTextStart?.();
        break;
      case "text-delta": {
        const t = (event.payload as { text?: string }).text ?? "";
        finalText += t;
        handlers.onTextDelta?.(t);
        break;
      }
      case "text-end":
        handlers.onTextEnd?.();
        break;
      case "tool-call": {
        const p = event.payload as { toolCallId: string; toolName: string; args: unknown };
        const tc: ToolCall = { toolCallId: p.toolCallId, toolName: p.toolName, args: p.args };
        toolCalls.push(tc);
        handlers.onToolCall?.(tc);
        break;
      }
      case "tool-result": {
        const p = event.payload as {
          toolCallId: string;
          toolName: string;
          args: unknown;
          result: unknown;
        };
        const tr: ToolResult = {
          toolCallId: p.toolCallId,
          toolName: p.toolName,
          args: p.args,
          result: p.result,
        };
        toolResults.push(tr);
        handlers.onToolResult?.(tr);
        break;
      }
      default:
        break;
    }
  }
}

export function findToolResult(
  results: ToolResult[],
  toolName: string,
): unknown | null {
  for (let i = results.length - 1; i >= 0; i--) {
    if (results[i].toolName === toolName) return results[i].result;
  }
  return null;
}
