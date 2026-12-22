import { randomUUID } from "node:crypto";
import { type Api, clampThinkingLevel, type Model } from "@earendil-works/pi-ai";
import {
  type AgentSession,
  type ExtensionFactory,
  type ModelRegistry,
  type SessionEntry,
  type SessionManager,
} from "@earendil-works/pi-coding-agent";
import { BRING_BACK_ENTRY_TYPE, renderSideChatDelta } from "./bringBack.ts";
import { CHANGE_TOOL_NAMES, resolveToolPath } from "./changes.ts";
import { createChildSession, shutdownChildSession, type ThinkingLevel } from "./child.ts";
import { buildSideChatContext } from "./context.ts";
import { activitySince, type ForkPoint } from "./fork.ts";
import { type HandoffRequest, type HandoffResult, writeHandoff } from "./handoff.ts";
import { createMainThreadReadTool, type MainThreadSnapshot, renderMainThreadState } from "./mainThreadRead.ts";
import type { McpSource } from "./mcpSource.ts";
import { modelKey, nextThinkingLevel } from "./modelPicker.ts";
import { DEFAULT_REVIEW_EFFORT, type ReviewConfig } from "./reviewConfig.ts";
import { type ReviewDecision, type ReviewRequest, reviewHighRiskCall } from "./reviewer.ts";
import {
  addInheritedEntries,
  isMarkerEntry,
  openStoredSideChat,
  seedSideChatSession,
  type SideChatIdentity,
  sideChatPath,
  type StoredSideChat,
} from "./store.ts";
import { type ActiveReview, gateToolCall, type ReviewerChoice, type ToolGateDeps } from "./toolGate.ts";
import { streamingText, type TranscriptItem, transcriptFromEntries } from "./transcript.ts";

/**
 * One side chat: its agent session, model settings, and automatic high-risk tool call review.
 *
 * The agent session starts with the first message, so a side chat that the user opens and closes
 * without a message costs nothing. Normal tool calls run automatically; calls that match the
 * high-risk list are checked by the reviewer model before executing.
 */

/** The custom message that carries the side chat context with the first question. */
export const SIDE_CHAT_CONTEXT_TYPE = "side-chat-context";
export const DEFAULT_TITLE = "Side chat";
export const BUSY_SETTING_MESSAGE = "Wait for this run to end, or press Ctrl+C to stop it.";
const TITLE_MAX_CHARS = 60;
/** How much of the main thread's activity the reviewer reads. */
const REVIEW_MAIN_STATE_MAX_CHARS = 3_000;

/** What a side chat reads from the main session. */
export interface MainThread {
  readonly cwd: string;
  /** The main session file, which a stored side chat names. Undefined when the main session is not saved. */
  readonly sessionFile: string | undefined;
  readonly modelRegistry: ModelRegistry;
  branch(): SessionEntry[];
  /** The main entries from the root to `leafId`, shared with the main session. Empty when it holds no such entry. */
  branchTo(leafId: string): SessionEntry[];
  isIdle(): boolean;
  systemPrompt(): string;
  /** The main session's MCP support, which the side chat loads too. Undefined when MCP is off. */
  mcpSource(): McpSource | undefined;
  isProjectTrusted(): boolean;
}

export type SideChatState = "draft" | "starting" | "running" | "reviewing" | "handoff" | "idle";

/** Which model reviews: the chosen reviewer model, or the side chat's own model. */
export interface ReviewerResolution {
  model: Model<Api> | undefined;
  /** The chosen reviewer model, when it has no key or login and the side chat's model stands in. */
  unavailable?: string;
}

export interface ReviewSettingsProvider {
  config(): ReviewConfig;
  resolve(sideChatModel: Model<Api> | undefined): ReviewerResolution;
}

/** The reviewer as the overlay shows it. */
export interface ReviewerStatus extends ReviewerResolution {
  /** Clamped to what the reviewer model supports. */
  effort: ThinkingLevel;
  /** True when the user chose a reviewer model instead of following the side chat's model. */
  custom: boolean;
}

/** What the extension learns from a side chat as it runs. */
export interface SideChatHooks {
  /** A side chat `edit` or `write` succeeded. */
  fileChanged(sideChat: SideChat, absolutePath: string): void;
  /** A run ended that changed these files. */
  runChangedFiles(sideChat: SideChat, absolutePaths: string[]): void;
}

export interface SideChatOptions {
  fork: ForkPoint;
  /** Set for a side chat read back from disk; `fork` then holds no inherited entries. */
  stored?: StoredSideChat;
  /** Where to save the side chat when its first message goes out. Undefined keeps it in memory. */
  storeDir?: string;
  main: MainThread;
  model: Model<Api> | undefined;
  thinkingLevel: ThinkingLevel | undefined;
  hooks: SideChatHooks;
  review?: ReviewSettingsProvider;
  /** Injectable reviewer call for testing. Defaults to `reviewHighRiskCall`. */
  reviewCall?: (request: ReviewRequest) => Promise<ReviewDecision>;
  /** Injectable handoff call for testing. Defaults to `writeHandoff`. */
  handoffCall?: (request: HandoffRequest) => Promise<HandoffResult>;
}

/** `handoff`: the handoff note is being written, so the message would be left out of it. */
export type SendResult = "sent" | "queued" | "busy" | "handoff" | "empty";

/** The first line of the first question, short enough for a title bar. */
export function titleFromQuestion(question: string): string {
  const line = question.trim().split("\n")[0]?.replace(/\s+/g, " ") ?? "";
  if (line.length === 0) return DEFAULT_TITLE;
  return line.length <= TITLE_MAX_CHARS ? line : `${line.slice(0, TITLE_MAX_CHARS - 1)}…`;
}

const DEFAULT_REVIEW_PROVIDER: ReviewSettingsProvider = {
  config: () => ({ effort: DEFAULT_REVIEW_EFFORT }),
  resolve: (sideChatModel) => ({ model: sideChatModel }),
};

export class SideChat {
  readonly id: string;
  title = DEFAULT_TITLE;
  /** Set when the last attempt to start or run the side chat failed. */
  error: string | undefined;
  readonly activeReviews: ActiveReview[] = [];
  private readonly fork: ForkPoint;
  private readonly main: MainThread;
  private readonly hooks: SideChatHooks;
  private readonly review: ReviewSettingsProvider;
  private readonly reviewCall: (request: ReviewRequest) => Promise<ReviewDecision>;
  private readonly handoffCall: (request: HandoffRequest) => Promise<HandoffResult>;
  /** Set while the handoff note is written. */
  private handoffAbort: AbortController | undefined;
  /** Files that the current run changed, in the order of their first change. */
  private readonly runChanges = new Set<string>();
  private readonly storeDir: string | undefined;
  /** The side chat file. Undefined while the side chat is in memory only. */
  private filePath: string | undefined;
  /**
   * True while the session holds only the side chat's own entries, as read from its file. The
   * inherited main entries join them when the agent session starts.
   */
  private lacksInherited = false;
  private draftModel: Model<Api> | undefined;
  private draftThinkingLevel: ThinkingLevel | undefined;
  private sessionManager: SessionManager | undefined;
  private session: AgentSession | undefined;
  private sessionStart: Promise<AgentSession> | undefined;
  private contextDelivered = false;
  /** True from a send until the run settles. */
  private runActive = false;
  private streamingMessage: unknown;
  private disposed = false;
  private readonly listeners = new Set<() => void>();
  private transcriptCache: { version: number; items: TranscriptItem[] } | undefined;
  private version = 0;
  private unsubscribe: (() => void) | undefined;

  constructor(options: SideChatOptions) {
    this.id = options.stored?.marker.id ?? randomUUID();
    this.fork = options.fork;
    this.storeDir = options.storeDir;
    this.main = options.main;
    if (options.stored) {
      this.title = options.stored.marker.title;
      this.filePath = options.stored.path;
      this.sessionManager = openStoredSideChat(this.identity(), options.stored);
      this.lacksInherited = true;
      this.contextDelivered = true;
    }
    this.hooks = options.hooks;
    this.review = options.review ?? DEFAULT_REVIEW_PROVIDER;
    this.reviewCall = options.reviewCall ?? reviewHighRiskCall;
    this.handoffCall = options.handoffCall ?? writeHandoff;
    this.draftModel = options.model;
    this.draftThinkingLevel = options.thinkingLevel;
  }

  /** Called on every change that the overlay draws. Returns the function that stops it. */
  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  get state(): SideChatState {
    if (this.activeReviews.length > 0) return "reviewing";
    if (this.writingHandoff) return "handoff";
    if (this.runActive) return this.session ? "running" : "starting";
    return this.sessionManager ? "idle" : "draft";
  }

  get busy(): boolean {
    return this.runActive;
  }

  get model(): Model<Api> | undefined {
    return this.session?.model ?? this.draftModel;
  }

  get thinkingLevel(): ThinkingLevel | undefined {
    return this.session?.thinkingLevel ?? this.draftThinkingLevel;
  }

  /** The model and effort that check this side chat's high-risk calls. */
  get reviewer(): ReviewerStatus {
    const config = this.review.config();
    const resolution = this.review.resolve(this.model);
    const effort = resolution.model ? (clampThinkingLevel(resolution.model, config.effort) as ThinkingLevel) : config.effort;
    return { ...resolution, effort, custom: config.model !== undefined };
  }

  get writingHandoff(): boolean {
    return this.handoffAbort !== undefined;
  }

  /** True once the user sent a message. A side chat without one is dropped when it closes. */
  get hasMessages(): boolean {
    return this.runActive || this.transcript().some((item) => item.kind === "user");
  }

  /** The text of the reply that the model writes now. Empty when it writes none. */
  get streamingText(): string {
    return streamingText(this.streamingMessage);
  }

  transcript(): TranscriptItem[] {
    if (this.transcriptCache?.version !== this.version) {
      this.transcriptCache = { version: this.version, items: transcriptFromEntries(this.ownEntries(), this.runActive) };
    }
    return this.transcriptCache.items;
  }

  /** The file of a saved side chat. Undefined while it is in memory only. */
  get path(): string | undefined {
    return this.filePath;
  }

  /** The entries after the marker that ends the inherited part, found from the leaf back. */
  ownEntries(): SessionEntry[] {
    const manager = this.sessionManager;
    if (!manager) return [];
    const entries: SessionEntry[] = [];
    let entry = manager.getLeafEntry();
    while (entry && !isMarkerEntry(entry)) {
      entries.push(entry);
      entry = entry.parentId === null ? undefined : manager.getEntry(entry.parentId);
    }
    return entries.reverse();
  }

  /**
   * Changes the model from the next run on. The thinking level stays, or becomes the nearest level
   * that the new model supports. Throws when the side chat runs or the model has no key or login.
   */
  async setModel(model: Model<Api>): Promise<void> {
    if (this.runActive) throw new Error(BUSY_SETTING_MESSAGE);
    const level = this.thinkingLevel;
    const keptLevel = level === undefined ? undefined : (clampThinkingLevel(model, level) as ThinkingLevel);
    if (this.session) {
      await this.session.setModel(model);
      if (keptLevel !== undefined) this.session.setThinkingLevel(keptLevel);
    } else {
      if (!this.main.modelRegistry.hasConfiguredAuth(model)) throw new Error(`No API key or login for ${modelKey(model)}.`);
      this.draftModel = model;
      this.draftThinkingLevel = keptLevel;
    }
    this.changed();
  }

  /** Steps to the next thinking level that the model supports, from the next run on. */
  cycleThinkingLevel(): ThinkingLevel {
    if (this.runActive) throw new Error(BUSY_SETTING_MESSAGE);
    const model = this.model;
    if (!model) throw new Error("Choose a model first.");
    const next = nextThinkingLevel(model, this.thinkingLevel);
    if (this.session) this.session.setThinkingLevel(next);
    else this.draftThinkingLevel = next;
    this.changed();
    return next;
  }

  /** Notifies listeners after a shared setting (such as reviewer effort/model) changes. */
  notifySettingsChanged(): void {
    this.notify();
  }

  /** Sends a message. While the side chat runs, the message waits for the run to end. */
  async send(text: string): Promise<SendResult> {
    const message = text.trim();
    if (message.length === 0) return "empty";
    if (this.writingHandoff) return "handoff";
    if (this.runActive) {
      if (!this.session?.isStreaming) return "busy";
      await this.session.prompt(message, { streamingBehavior: "followUp" });
      return "queued";
    }
    if (this.title === DEFAULT_TITLE) this.title = titleFromQuestion(message);
    this.error = undefined;
    this.runActive = true;
    this.changed();
    void this.run(message);
    return "sent";
  }

  private async run(message: string): Promise<void> {
    try {
      const session = await this.ensureSession();
      if (!this.contextDelivered) {
        this.contextDelivered = true;
        // The context rides with the question as a hidden message, so the question stays the user's own text.
        await session.sendCustomMessage(
          {
            customType: SIDE_CHAT_CONTEXT_TYPE,
            content: buildSideChatContext({
              activity: activitySince(this.main.branch(), this.fork.leafId),
              toolNames: session.getActiveToolNames(),
            }),
            display: false,
          },
          { deliverAs: "nextTurn" },
        );
      }
      await session.prompt(message);
    } catch (error) {
      if (!this.disposed) this.error = error instanceof Error ? error.message : String(error);
    } finally {
      // A failed start never settles, so the run ends here too.
      if (!this.session?.isStreaming) this.endRun();
    }
  }

  /** The side chat model's handoff note for the main agent, focused on `instruction` when there is one. */
  async writeHandoff(instruction: string): Promise<HandoffResult> {
    const model = this.model;
    if (!model) return { ok: false, aborted: false, error: "Choose a model first." };
    if (this.handoffAbort) return { ok: false, aborted: false, error: "The handoff note is being written." };
    const abort = new AbortController();
    this.handoffAbort = abort;
    this.changed();
    try {
      return await this.handoffCall({
        modelRegistry: this.main.modelRegistry,
        model,
        title: this.title,
        delta: renderSideChatDelta(this.ownEntries()),
        ...(instruction.trim().length > 0 ? { instruction } : {}),
        signal: abort.signal,
      });
    } finally {
      this.handoffAbort = undefined;
      this.changed();
    }
  }

  /** Adds a one-line hint to the transcript after a bring back. The model never sees it. */
  recordBringBack(text: string): void {
    this.sessionManager?.appendCustomEntry(BRING_BACK_ENTRY_TYPE, { text });
    this.changed();
  }

  stopHandoff(): void {
    this.handoffAbort?.abort();
  }

  /**
   * The messages that wait for the current run to end, oldest first. Pi keeps them out of the
   * session until the run takes them.
   */
  get queuedMessages(): readonly string[] {
    return this.session?.getFollowUpMessages() ?? [];
  }

  /**
   * Stops the run and cancels any in-flight high-risk review. Returns the queued messages, which no
   * longer go out, so that the caller can give them back to the user.
   */
  async abort(): Promise<string[]> {
    this.abortReviews();
    const session = this.session;
    if (!session) return [];
    await session.abort();
    return session.clearQueue().followUp;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.abortReviews();
    this.stopHandoff();
    this.unsubscribe?.();
    const session = this.session;
    this.session = undefined;
    if (session) void shutdownChildSession(session);
    this.listeners.clear();
  }

  private abortReviews(): void {
    for (const review of this.activeReviews.splice(0)) review.abort.abort();
  }

  private ensureSession(): Promise<AgentSession> {
    // A failed start is tried again with the next message, instead of failing every message after it.
    this.sessionStart ??= this.startSession().catch((error: unknown) => {
      this.sessionStart = undefined;
      throw error;
    });
    return this.sessionStart;
  }

  private async startSession(): Promise<AgentSession> {
    const sessionManager = this.sessionManager ? this.withInherited(this.sessionManager) : this.seedSessionManager();
    this.sessionManager = sessionManager;
    const session = await createChildSession({
      cwd: this.main.cwd,
      systemPrompt: this.main.systemPrompt(),
      sessionManager,
      model: this.draftModel,
      thinkingLevel: this.draftThinkingLevel,
      modelRegistry: this.main.modelRegistry,
      mcp: this.main.mcpSource(),
      projectTrusted: this.main.isProjectTrusted(),
      gate: this.gate,
      customTools: [
        createMainThreadReadTool(() => this.mainThreadSnapshot()),
      ],
    });
    if (this.disposed) {
      await shutdownChildSession(session);
      throw new Error("The side chat was closed.");
    }
    this.session = session;
    this.unsubscribe = session.subscribe((event) => {
      switch (event.type) {
        case "message_update":
          if (event.message.role === "assistant") this.streamingMessage = event.message;
          this.notify();
          break;
        case "message_end":
          this.streamingMessage = undefined;
          this.changed();
          break;
        case "entry_appended":
        case "tool_execution_start":
        case "tool_execution_end":
          this.changed();
          break;
        case "queue_update":
          this.notify();
          break;
        case "agent_settled":
          this.endRun();
          break;
      }
    });
    return session;
  }

  private identity(): SideChatIdentity {
    return { cwd: this.main.cwd, id: this.id, parentSession: this.main.sessionFile };
  }

  private seedSessionManager(): SessionManager {
    const path = this.storeDir ? sideChatPath(this.storeDir, this.id) : undefined;
    const manager = seedSideChatSession({
      ...this.identity(),
      inherited: this.fork.inherited,
      marker: { id: this.id, title: this.title, forkLeafId: this.fork.leafId },
      model: this.draftModel,
      thinkingLevel: this.draftThinkingLevel,
      path,
    });
    this.filePath = path;
    return manager;
  }

  /** A restored side chat gets the main entries up to its fork point when its agent session starts. */
  private withInherited(manager: SessionManager): SessionManager {
    if (!this.lacksInherited) return manager;
    const leafId = this.fork.leafId;
    const inherited = leafId === null ? [] : this.main.branchTo(leafId);
    if (leafId !== null && inherited.length === 0) {
      throw new Error("The main session no longer holds the point where this side chat started.");
    }
    const full = addInheritedEntries(this.identity(), inherited, manager, this.filePath);
    this.lacksInherited = false;
    return full;
  }

  private endRun(): void {
    this.runActive = false;
    this.streamingMessage = undefined;
    this.abortReviews();
    if (this.runChanges.size > 0) {
      const paths = [...this.runChanges];
      this.runChanges.clear();
      this.hooks.runChangedFiles(this, paths);
    }
    this.changed();
  }

  private mainThreadSnapshot(): MainThreadSnapshot {
    return { running: !this.main.isIdle(), activity: activitySince(this.main.branch(), this.fork.leafId) };
  }

  private gateDeps(): ToolGateDeps {
    return {
      cwd: this.main.cwd,
      modelRegistry: this.main.modelRegistry,
      isClosed: () => this.disposed,
      reviewer: (): ReviewerChoice | undefined => {
        const { model, effort, unavailable } = this.reviewer;
        return model ? { model, effort, ...(unavailable ? { unavailable } : {}) } : undefined;
      },
      // The session holds the user message before the model calls a tool, so the transcript has it.
      userMessages: () => this.transcript().flatMap((item) => (item.kind === "user" ? [item.text] : [])),
      mainThreadState: () => renderMainThreadState(this.mainThreadSnapshot(), REVIEW_MAIN_STATE_MAX_CHARS),
      review: (request) => this.reviewCall(request),
      startReview: (active) => {
        this.activeReviews.push(active);
        this.changed();
        return () => {
          const index = this.activeReviews.indexOf(active);
          if (index >= 0) this.activeReviews.splice(index, 1);
          this.changed();
        };
      },
    };
  }

  /** The side chat's own extension: high-risk calls go to the reviewer, and changed files are recorded. */
  private readonly gate: ExtensionFactory = (childPi) => {
    childPi.on("tool_call", (event) => gateToolCall(event.toolName, event.input, this.gateDeps()));

    childPi.on("tool_result", async (event) => {
      if (event.isError || !CHANGE_TOOL_NAMES.has(event.toolName)) return undefined;
      const path = resolveToolPath(this.main.cwd, event.input);
      if (path === undefined) return undefined;
      this.runChanges.add(path);
      this.hooks.fileChanged(this, path);
      return undefined;
    });
  };

  /** A change to the entries or the state: the transcript is built again. */
  private changed(): void {
    this.version++;
    this.notify();
  }

  private notify(): void {
    for (const listener of this.listeners) listener();
  }
}
