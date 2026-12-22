import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, rmdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { parseSessionEntries, type SessionEntry, type SessionHeader, SessionManager } from "@earendil-works/pi-coding-agent";

/**
 * Side chats on disk.
 *
 * Each side chat is a file in pi's session format under `<agent dir>/side-chats/<main session id>/`.
 * It holds a header that names the main session file, then the marker, then the side chat's own
 * entries. The marker's parent is the main entry where the side chat forked, so the inherited part
 * comes from the main session in memory and is not copied to disk. The file is written when the
 * first message goes out, so a side chat that never got one leaves nothing behind.
 */

export const SIDE_CHATS_DIR_NAME = "side-chats";
/** The custom entry that ends the inherited part of a side chat session. */
export const SIDE_CHAT_ENTRY_TYPE = "side-chat";
/**
 * Pi writes a new session file only after the first reply, so a side chat may briefly name a
 * main session file that does not exist yet. An orphan must be older than this to go.
 */
export const ORPHAN_GRACE_MS = 60 * 60 * 1_000;
/** A header line is short. A file whose first line is longer than this is not a side chat. */
const HEADER_MAX_BYTES = 64 * 1_024;

export interface SideChatMarker {
  id: string;
  title: string;
  /** The newest main entry that the side chat inherited. Null when it inherited nothing. */
  forkLeafId: string | null;
}

/** The model and thinking level that pi reads from a session, as `buildSessionContext` does. */
export interface SessionSettings {
  model: { provider: string; modelId: string } | undefined;
  thinkingLevel: string | undefined;
}

export interface StoredSideChat extends SessionSettings {
  path: string;
  marker: SideChatMarker;
  /** The main session file that the header names. */
  parentSession: string | undefined;
  /** The marker entry and the side chat's own entries after it. */
  entries: SessionEntry[];
}

export function sideChatsRoot(agentDir: string): string {
  return join(agentDir, SIDE_CHATS_DIR_NAME);
}

export function sideChatsDirFor(agentDir: string, mainSessionId: string): string {
  return join(sideChatsRoot(agentDir), mainSessionId);
}

export function sideChatPath(dir: string, sideChatId: string): string {
  return join(dir, `${sideChatId}.jsonl`);
}

export function isMarkerEntry(entry: SessionEntry): boolean {
  return entry.type === "custom" && entry.customType === SIDE_CHAT_ENTRY_TYPE;
}

function markerOf(entry: SessionEntry): SideChatMarker | undefined {
  if (entry.type !== "custom") return undefined;
  const data = entry.data as Partial<SideChatMarker> | undefined;
  if (typeof data?.id !== "string" || typeof data.title !== "string") return undefined;
  return { id: data.id, title: data.title, forkLeafId: typeof data.forkLeafId === "string" ? data.forkLeafId : null };
}

/** The newest model and thinking level in `entries`, read in order as pi reads a session path. */
export function sessionSettings(entries: readonly SessionEntry[]): SessionSettings {
  const settings: SessionSettings = { model: undefined, thinkingLevel: undefined };
  for (const entry of entries) {
    if (entry.type === "thinking_level_change") settings.thinkingLevel = entry.thinkingLevel;
    else if (entry.type === "model_change") settings.model = { provider: entry.provider, modelId: entry.modelId };
    else if (entry.type === "message" && entry.message.role === "assistant") {
      settings.model = { provider: entry.message.provider, modelId: entry.message.model };
    }
  }
  return settings;
}

/** Writes a new side chat file with its header and first entries. Throws when the file exists. */
export function createSideChatFile(path: string, header: SessionHeader, entries: readonly SessionEntry[]): void {
  mkdirSync(dirname(path), { recursive: true });
  const lines = [header, ...entries].map((entry) => JSON.stringify(entry));
  // A side chat holds what the user and the tools said, so only the user can read it, as with pi's own session files.
  writeFileSync(path, `${lines.join("\n")}\n`, { flag: "wx", mode: 0o600 });
}

/**
 * Makes an in-memory session append each new entry to `path`.
 *
 * Pi calls `_persist` for every entry that it appends, and an in-memory session writes nothing.
 * So the file gets only the side chat's own entries, while the session in memory also holds the
 * inherited main entries, which it shares with the main session instead of copying them.
 */
export function persistTo(manager: SessionManager, path: string): SessionManager {
  manager._persist = (entry: SessionEntry) => appendFileSync(path, `${JSON.stringify(entry)}\n`);
  return manager;
}

/** What names a side chat session: its working directory, its id, and the main session file. */
export interface SideChatIdentity {
  cwd: string;
  id: string;
  parentSession: string | undefined;
}

function inMemorySession(identity: SideChatIdentity, entries: readonly SessionEntry[]): SessionManager {
  const options = { id: identity.id, ...(identity.parentSession ? { parentSession: identity.parentSession } : {}) };
  // Pi keeps the entries themselves, so a side chat shares the inherited main entries instead of copying them.
  return SessionManager.inMemory(identity.cwd, options, [...entries]);
}

export interface SideChatSeed extends SideChatIdentity {
  /** The main entries from the root to the fork point. */
  inherited: readonly SessionEntry[];
  marker: SideChatMarker;
  model: { provider: string; id: string } | undefined;
  thinkingLevel: string | undefined;
  /** The side chat file. Undefined keeps the side chat in memory only. */
  path: string | undefined;
}

/**
 * The session that a new side chat starts from: the inherited entries, the marker, the session
 * name, and the model and thinking level. The file gets everything but the inherited entries.
 */
export function seedSideChatSession(seed: SideChatSeed): SessionManager {
  const manager = inMemorySession(seed, seed.inherited);
  manager.appendCustomEntry(SIDE_CHAT_ENTRY_TYPE, seed.marker);
  // The session name makes the file readable in pi's own session tools, instead of the main session's name.
  manager.appendSessionInfo(seed.marker.title);
  // The file holds no inherited entries, so a restored side chat reads its model and thinking level from these.
  if (seed.model) manager.appendModelChange(seed.model.provider, seed.model.id);
  if (seed.thinkingLevel) manager.appendThinkingLevelChange(seed.thinkingLevel);
  if (!seed.path) return manager;
  const header = manager.getHeader();
  if (!header) throw new Error("The side chat session has no header.");
  createSideChatFile(seed.path, header, manager.getEntries().slice(seed.inherited.length));
  return persistTo(manager, seed.path);
}

/** A saved side chat's session, with only its own entries until `addInheritedEntries`. */
export function openStoredSideChat(identity: SideChatIdentity, stored: StoredSideChat): SessionManager {
  return persistTo(inMemorySession(identity, stored.entries), stored.path);
}

/** The session with the inherited main entries before the side chat's own entries. */
export function addInheritedEntries(
  identity: SideChatIdentity,
  inherited: readonly SessionEntry[],
  own: SessionManager,
  path: string | undefined,
): SessionManager {
  const manager = inMemorySession(identity, [...inherited, ...own.getEntries()]);
  return path ? persistTo(manager, path) : manager;
}

/** Reads a side chat file. Undefined when the file is not a side chat. */
export function readSideChatFile(path: string): StoredSideChat | undefined {
  const fileEntries = parseSessionEntries(readFileSync(path, "utf8"));
  const header = fileEntries[0];
  if (header?.type !== "session") return undefined;
  const entries = fileEntries.slice(1) as SessionEntry[];
  const markerIndex = entries.findIndex(isMarkerEntry);
  const markerEntry = entries[markerIndex];
  const marker = markerEntry ? markerOf(markerEntry) : undefined;
  if (!marker) return undefined;
  // Files from 0.5 and earlier also hold a copy of the inherited part. Only the side chat's own part stays in memory.
  return {
    path,
    marker,
    parentSession: header.parentSession,
    entries: entries.slice(markerIndex),
    ...sessionSettings(entries),
  };
}

/** The side chats of one main session, oldest first. A file that is not a side chat is skipped. */
export function loadStoredSideChats(dir: string): StoredSideChat[] {
  if (!existsSync(dir)) return [];
  const stored: Array<StoredSideChat & { birthtime: number }> = [];
  for (const name of readdirSync(dir)) {
    if (!name.endsWith(".jsonl")) continue;
    const path = join(dir, name);
    try {
      const sideChat = readSideChatFile(path);
      if (sideChat) stored.push({ ...sideChat, birthtime: statSync(path).birthtimeMs });
    } catch {
      // A file that cannot be read is not ours to fix.
    }
  }
  return stored.sort((left, right) => left.birthtime - right.birthtime).map(({ birthtime: _birthtime, ...rest }) => rest);
}

export function deleteStoredSideChat(path: string): void {
  rmSync(path, { force: true });
  removeIfEmpty(join(path, ".."));
}

function removeIfEmpty(dir: string): void {
  try {
    if (readdirSync(dir).length === 0) rmdirSync(dir);
  } catch {
    // Gone already, or not empty after all.
  }
}

/** The first line of a file, read without reading the rest. Undefined when it is too long or missing. */
function readFirstLine(path: string): string | undefined {
  const fd = openSync(path, "r");
  try {
    const buffer = Buffer.alloc(HEADER_MAX_BYTES);
    let length = 0;
    while (length < buffer.length) {
      const bytesRead = readSync(fd, buffer, length, buffer.length - length, null);
      if (bytesRead === 0) break;
      const newline = buffer.indexOf(0x0a, length);
      length += bytesRead;
      if (newline >= 0 && newline < length) return buffer.toString("utf8", 0, newline);
    }
    return length < buffer.length ? buffer.toString("utf8", 0, length) : undefined;
  } finally {
    closeSync(fd);
  }
}

/** The main session file that a side chat file names in its header, or undefined. */
export function parentSessionOf(path: string): string | undefined {
  try {
    const header = JSON.parse(readFirstLine(path) ?? "") as { type?: string; parentSession?: unknown };
    return header.type === "session" && typeof header.parentSession === "string" ? header.parentSession : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Deletes the side chat files whose main session file is gone, and the folders that end up empty.
 * Returns the deleted files.
 */
export function removeOrphans(root: string, now: number = Date.now()): string[] {
  if (!existsSync(root)) return [];
  const removed: string[] = [];
  for (const dirName of readdirSync(root)) {
    const dir = join(root, dirName);
    if (!statSync(dir).isDirectory()) continue;
    for (const name of readdirSync(dir)) {
      if (!name.endsWith(".jsonl")) continue;
      const path = join(dir, name);
      const parent = parentSessionOf(path);
      if (parent === undefined || existsSync(parent)) continue;
      if (now - statSync(path).mtimeMs < ORPHAN_GRACE_MS) continue;
      rmSync(path, { force: true });
      removed.push(path);
    }
    removeIfEmpty(dir);
  }
  return removed;
}
