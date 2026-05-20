// Practice journal — append-only JSONL file at the repo root.
// One line per completed drill session. Read by recall-progress, written by log-session.

import fs from "node:fs/promises";
import path from "node:path";

const JOURNAL_PATH = path.join(process.cwd(), "practice-journal.jsonl");

export type JournalEntry = {
  id: number;
  timestamp: string;
  resourceId: string;
  drillKey: string;
  drillBpm: number;
  drillPattern: string;
  drillTitle: string;
  overallScore: number;
  pitchAccuracy: number;
  avgOffsetMs: number;
  offsetStdDevMs: number;
  dragOrRush: "drag" | "rush" | "on";
  primaryWeakness: string;
  noteCount: number;
};

export type NewJournalEntry = Omit<JournalEntry, "id">;

export async function loadAll(): Promise<JournalEntry[]> {
  try {
    const text = await fs.readFile(JOURNAL_PATH, "utf-8");
    return text
      .split("\n")
      .filter((line) => line.trim().length > 0)
      .map((line) => JSON.parse(line) as JournalEntry);
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === "ENOENT") return [];
    throw err;
  }
}

export async function appendEntry(entry: NewJournalEntry): Promise<JournalEntry> {
  const existing = await loadAll();
  const nextId = (existing.at(-1)?.id ?? 0) + 1;
  const full: JournalEntry = { ...entry, id: nextId };
  await fs.appendFile(JOURNAL_PATH, JSON.stringify(full) + "\n", "utf-8");
  return full;
}

export async function recent(opts: {
  limit?: number;
  resourceId?: string;
}): Promise<JournalEntry[]> {
  const all = await loadAll();
  const filtered = opts.resourceId
    ? all.filter((e) => e.resourceId === opts.resourceId)
    : all;
  const limit = opts.limit ?? 10;
  return filtered.slice(-limit);
}
