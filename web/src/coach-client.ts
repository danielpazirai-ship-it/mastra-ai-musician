export type ChatMessage = { role: "user" | "assistant"; content: string };

const AGENT_ID = "bass-coach";
const ENDPOINT = `/api/agents/${AGENT_ID}/generate`;

const THREAD_ID = `web-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const RESOURCE_ID = "web-user";

type GenerateResponse = {
  text?: string;
  response?: { text?: string };
  output?: string;
  content?: string;
  error?: string;
};

export async function sendToCoach(
  messages: ChatMessage[],
  threadOverride?: string,
): Promise<string> {
  const res = await fetch(ENDPOINT, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      messages,
      memory: { thread: threadOverride ?? THREAD_ID, resource: RESOURCE_ID },
    }),
  });

  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Agent request failed (${res.status}): ${text}`);
  }

  const data = (await res.json()) as GenerateResponse;
  const text = data.text ?? data.response?.text ?? data.output ?? data.content;
  if (!text) {
    throw new Error(`Agent returned no text. Raw: ${JSON.stringify(data).slice(0, 300)}`);
  }
  return text;
}
