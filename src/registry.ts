import { clampThinkingLevel } from "@earendil-works/pi-ai";
import {
  type BeforeAgentStartEvent,
  type BeforeAgentStartEventResult,
  type ExtensionAPI,
  type ExtensionContext,
  getAgentDir,
  type InputEvent,
  type InputEventResult,
  type ToolCallEvent,
  type ToolCallEventResult,
  type ToolResultEvent,
} from "@earendil-works/pi-coding-agent";
import {
  BRING_BACK_MESSAGE_TYPE,
  bringBackBlockedReason,
  hasFinishedReply,
  instructionMessage,
  type PendingBringBack,
  waitingNote,
} from "./bringBack.ts";
import {
  CHANGE_TOOL_NAMES,
  CHANGES_MESSAGE_TYPE,
  ChangeTracker,
  changeNotification,
  displayPath,
  resolveToolPath,
  staleFileReason,
} from "./changes.ts";
import type { ThinkingLevel } from "./child.ts";
import { ConfirmDialog } from "./confirmDialog.ts";
import { chooseForkPoint } from "./fork.ts";
import { ModelPicker, type ModelPickerResult, modelKey, nextThinkingLevel } from "./modelPicker.ts";
import { mcpSourceOf } from "./mcpSource.ts";
import { type OverlayNotice, SideChatOverlay } from "./overlay.ts";
import { OverlayLayer } from "./overlayLayer.ts";
import { DEFAULT_REVIEW_EFFORT, loadReviewConfig, type ReviewConfig, saveReviewConfig } from "./reviewConfig.ts";
import {
  BUSY_SETTING_MESSAGE,
  type MainThread,
  type ReviewSettingsProvider,
  SideChat,
  type SideChatHooks,
} from "./sideChat.ts";
import { listOption, type StatusRow, stateLabel, statusKey, statusWidget } from "./status.ts";
import {
  deleteStoredSideChat,
  loadStoredSideChats,
  removeOrphans,
  type StoredSideChat,
  sideChatsDirFor,
  sideChatsRoot,
} from "./store.ts";

const WIDGET_KEY = "side-chat";
const BRING_BACK_STATUS_KEY = "side-chat-bring-back";
const NEW_SIDE_CHAT_OPTION = "New side chat";

/**
 * The side chats of the main session, the commands and shortcut that open them, and what the main
 * session learns from them.
 *
 * It follows the main session: the leaf of the last settled run is where a new side chat forks
 * while the main agent runs, and a session switch or reload ends every side chat.
 */
export class SideChatRegistry {
  private readonly sideChats: SideChat[] = [];
  private readonly changes = new ChangeTracker();
  private readonly stopWatching = new Map<string, () => void>();
  /** Side chats whose run ended while their overlay was closed. */
  private readonly unread = new Set<string>();
  private readonly wasBusy = new Map<string, boolean>();
  private stableLeafId: string | null = null;
  private mainContext: ExtensionContext | undefined;
  private pendingBringBack: PendingBringBack | undefined;
  private openSideChatId: string | undefined;
  private shownStatus: string | undefined;
  /** Where the side chats of the main session are saved. Undefined when the main session is not saved. */
  private storeDir: string | undefined;
  private agentDir: string | undefined;
  private reviewConfig: ReviewConfig = { effort: DEFAULT_REVIEW_EFFORT };

  constructor(private readonly pi: ExtensionAPI) {}

  /**
   * The main session started, or the extension runtime was replaced. Its leaf is settled now.
   * Its saved side chats come back, reviewer preferences load, and orphan files are cleaned up.
   */
  onSessionStart(ctx: ExtensionContext): void {
    this.mainContext = ctx;
    this.stableLeafId = ctx.sessionManager.getLeafId();
    const agentDir = getAgentDir();
    this.agentDir = agentDir;
    this.reviewConfig = loadReviewConfig(agentDir);
    this.storeDir = ctx.sessionManager.getSessionFile() ? sideChatsDirFor(agentDir, ctx.sessionManager.getSessionId()) : undefined;
    try {
      removeOrphans(sideChatsRoot(agentDir));
      if (this.storeDir) for (const stored of loadStoredSideChats(this.storeDir)) this.add(this.restoreSideChat(stored, ctx));
    } catch (error) {
      if (ctx.hasUI) ctx.ui.notify(`Side chats: ${error instanceof Error ? error.message : String(error)}`, "warning");
    }
    this.refreshStatus();
  }

  onMainSettled(ctx: ExtensionContext): void {
    this.mainContext = ctx;
    this.stableLeafId = ctx.sessionManager.getLeafId();
  }

  onSessionShutdown(ctx: ExtensionContext): void {
    // Saved side chats stay on disk; the next start of this main session brings them back.
    for (const sideChat of [...this.sideChats]) this.forget(sideChat);
    this.pendingBringBack = undefined;
    if (ctx.hasUI) {
      ctx.ui.setWidget(WIDGET_KEY, undefined);
      ctx.ui.setStatus(BRING_BACK_STATUS_KEY, undefined);
    }
    this.shownStatus = undefined;
    this.mainContext = undefined;
  }

  /** A side chat that the user brought back goes with the next message that the user sends. */
  onBeforeAgentStart(event: BeforeAgentStartEvent, ctx: ExtensionContext): BeforeAgentStartEventResult | undefined {
    const pending = this.pendingBringBack;
    if (event.messageType !== "user" || pending === undefined) return undefined;
    this.pendingBringBack = undefined;
    if (ctx.hasUI) ctx.ui.setStatus(BRING_BACK_STATUS_KEY, undefined);
    return {
      message: {
        customType: BRING_BACK_MESSAGE_TYPE,
        content: pending.text,
        display: true,
        details: { sideChatId: pending.sideChatId, title: pending.title },
      },
    };
  }

  /**
   * Holds back a message that the user types in the main thread while a handoff note is written.
   * The note goes with the next message or steers the run, so a message sent now would miss it.
   * Extension commands such as `/side` run before this event, so they still work.
   */
  onMainInput(event: InputEvent, ctx: ExtensionContext): InputEventResult {
    if (event.source !== "interactive") return { action: "continue" };
    const writing = this.sideChats.find((sideChat) => sideChat.writingHandoff);
    if (!writing) return { action: "continue" };
    if (ctx.hasUI) {
      // Pi cleared the editor before this event, so the text goes back for the user to send later.
      ctx.ui.setEditorText(event.text);
      ctx.ui.notify(`Side chat "${writing.title}" is writing its handoff note. Send your message when it is done.`, "warning");
    }
    return { action: "handled" };
  }

  /** Stops the main agent's first `edit` or `write` of a file that a side chat changed since the agent read it. */
  onMainToolCall(event: ToolCallEvent, ctx: ExtensionContext): ToolCallEventResult | undefined {
    if (!CHANGE_TOOL_NAMES.has(event.toolName) || this.changes.size === 0) return undefined;
    const path = resolveToolPath(ctx.cwd, event.input);
    const source = path === undefined ? undefined : this.changes.take(path);
    if (path === undefined || source === undefined) return undefined;
    return { block: true, reason: staleFileReason(displayPath(ctx.cwd, path), source) };
  }

  onMainToolResult(event: ToolResultEvent, ctx: ExtensionContext): void {
    if (event.toolName !== "read" || event.isError || this.changes.size === 0) return;
    const path = resolveToolPath(ctx.cwd, event.input);
    if (path !== undefined) this.changes.clear(path);
  }

  /** `/side <question>` starts a new side chat. `/side` alone lists the side chats, or starts an empty one. */
  async runCommand(args: string, ctx: ExtensionContext): Promise<void> {
    this.mainContext = ctx;
    if (ctx.mode !== "tui") {
      if (ctx.hasUI) ctx.ui.notify("Side chats need the interactive terminal.", "warning");
      return;
    }
    const question = args.trim();
    if (question.length > 0) {
      const sideChat = this.add(this.createSideChat(ctx));
      await sideChat.send(question);
      await this.openOverlay(sideChat, ctx);
      return;
    }
    const chosen = await this.chooseSideChat(ctx);
    if (chosen === "cancelled") return;
    const sideChat = chosen ?? this.add(this.createSideChat(ctx));
    await this.openOverlay(sideChat, ctx);
  }

  /**
   * `Ctrl+S` on the main screen works like `/side`. Pi runs extension shortcuts only from the main
   * editor, so inside the overlay the overlay itself closes on `Ctrl+S`.
   */
  async openFromShortcut(ctx: ExtensionContext): Promise<void> {
    await this.runCommand("", ctx);
  }

  /** The side chat that the user picks, undefined for a new one. */
  private async chooseSideChat(ctx: ExtensionContext): Promise<SideChat | undefined | "cancelled"> {
    const listed = this.listedSideChats();
    if (listed.length === 0) return undefined;
    const options = listed.map((sideChat, index) =>
      listOption(index, { title: sideChat.title, label: this.labelOf(sideChat) }, ctx.ui.theme),
    );
    const choice = await ctx.ui.select("Side chats", [NEW_SIDE_CHAT_OPTION, ...options]);
    if (choice === undefined) return "cancelled";
    if (choice === NEW_SIDE_CHAT_OPTION) return undefined;
    return listed[options.indexOf(choice)] ?? "cancelled";
  }

  private readonly hooks: SideChatHooks = {
    fileChanged: (sideChat, absolutePath) => {
      this.changes.record(absolutePath, { sideChatId: sideChat.id, title: sideChat.title });
    },
    runChangedFiles: (sideChat, absolutePaths) => {
      const ctx = this.mainContext;
      if (!ctx) return;
      const paths = absolutePaths.map((path) => displayPath(ctx.cwd, path));
      // A running main agent reads it before its next model call; an idle one gets it with the next message.
      void this.pi.sendMessage(
        {
          customType: CHANGES_MESSAGE_TYPE,
          content: changeNotification(sideChat.title, paths),
          display: true,
          details: { sideChatId: sideChat.id, paths },
        },
        { deliverAs: ctx.isIdle() ? "nextTurn" : "steer" },
      );
    },
  };

  private readonly reviewSettings: ReviewSettingsProvider = {
    config: () => this.reviewConfig,
    resolve: (sideChatModel) => {
      const chosen = this.reviewConfig.model;
      if (!chosen) return { model: sideChatModel };
      const registry = this.mainContext?.modelRegistry;
      const model = registry?.find(chosen.provider, chosen.id);
      if (model && registry?.hasConfiguredAuth(model)) return { model };
      return { model: sideChatModel, unavailable: `${chosen.provider}/${chosen.id}` };
    },
  };

  /** Applies the reviewer settings at once, and saves them. Returns why the file was not written, if it was not. */
  private saveReviewSettings(next: ReviewConfig): string | undefined {
    this.reviewConfig = next;
    for (const sideChat of this.sideChats) sideChat.notifySettingsChanged();
    try {
      saveReviewConfig(this.agentDir ?? getAgentDir(), next);
      return undefined;
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }
  }

  private savedNotice(text: string, saveError: string | undefined): OverlayNotice {
    return saveError === undefined
      ? { text: `${text} (saved).`, tone: "success" }
      : { text: `${text} (not saved: ${saveError}).`, tone: "warning" };
  }

  private mainThread(ctx: ExtensionContext): MainThread {
    return {
      cwd: ctx.cwd,
      sessionFile: ctx.sessionManager.getSessionFile(),
      modelRegistry: ctx.modelRegistry,
      branch: () => ctx.sessionManager.getBranch(),
      branchTo: (leafId) => (ctx.sessionManager.getEntry(leafId) ? ctx.sessionManager.getBranch(leafId) : []),
      isIdle: () => ctx.isIdle(),
      systemPrompt: () => ctx.getSystemPrompt(),
      mcpSource: () => mcpSourceOf(this.pi.getCommands()),
      isProjectTrusted: () => ctx.isProjectTrusted(),
    };
  }

  private createSideChat(ctx: ExtensionContext): SideChat {
    return new SideChat({
      fork: chooseForkPoint(ctx.sessionManager.getBranch(), this.stableLeafId, ctx.isIdle()),
      ...(this.storeDir ? { storeDir: this.storeDir } : {}),
      main: this.mainThread(ctx),
      model: ctx.model,
      thinkingLevel: this.pi.getThinkingLevel(),
      hooks: this.hooks,
      review: this.reviewSettings,
    });
  }

  /** A saved side chat, with the model and thinking level of its last run. */
  private restoreSideChat(stored: StoredSideChat, ctx: ExtensionContext): SideChat {
    const model = stored.model ? ctx.modelRegistry.find(stored.model.provider, stored.model.modelId) : undefined;
    return new SideChat({
      fork: { leafId: stored.marker.forkLeafId, inherited: [] },
      stored,
      main: this.mainThread(ctx),
      model: model ?? ctx.model,
      thinkingLevel: (stored.thinkingLevel ?? this.pi.getThinkingLevel()) as ThinkingLevel,
      hooks: this.hooks,
      review: this.reviewSettings,
    });
  }

  private add(sideChat: SideChat): SideChat {
    this.sideChats.push(sideChat);
    this.stopWatching.set(
      sideChat.id,
      sideChat.onChange(() => this.onSideChatChange(sideChat)),
    );
    return sideChat;
  }

  /** Deletes a side chat, with its file. */
  private remove(sideChat: SideChat): void {
    const path = sideChat.path;
    this.forget(sideChat);
    if (path) deleteStoredSideChat(path);
  }

  /** Lets go of a side chat in this process. Its file stays. */
  private forget(sideChat: SideChat): void {
    const index = this.sideChats.indexOf(sideChat);
    if (index >= 0) this.sideChats.splice(index, 1);
    this.stopWatching.get(sideChat.id)?.();
    this.stopWatching.delete(sideChat.id);
    this.unread.delete(sideChat.id);
    this.wasBusy.delete(sideChat.id);
    this.changes.forgetSideChat(sideChat.id);
    sideChat.dispose();
    this.refreshStatus();
  }

  private onSideChatChange(sideChat: SideChat): void {
    const busy = sideChat.busy;
    if (this.wasBusy.get(sideChat.id) === true && !busy && this.openSideChatId !== sideChat.id) this.unread.add(sideChat.id);
    this.wasBusy.set(sideChat.id, busy);
    this.refreshStatus();
  }

  private labelOf(sideChat: SideChat) {
    return stateLabel(sideChat.state, this.unread.has(sideChat.id));
  }

  /**
   * The side chats that the widget and the `/side` list show, newest first, so the one that the user
   * started last is at the top and the oldest fold into `+N more`.
   */
  private listedSideChats(): SideChat[] {
    return this.sideChats.filter((sideChat) => sideChat.hasMessages).reverse();
  }

  /** Redraws the widget when what it shows changed. */
  private refreshStatus(): void {
    const ctx = this.mainContext;
    if (!ctx?.hasUI) return;
    const rows: StatusRow[] = this.listedSideChats().map((sideChat) => ({ title: sideChat.title, label: this.labelOf(sideChat) }));
    const key = statusKey(rows);
    if (key === this.shownStatus) return;
    this.shownStatus = key;
    ctx.ui.setWidget(WIDGET_KEY, rows.length === 0 ? undefined : statusWidget(rows));
  }

  private async openOverlay(sideChat: SideChat, ctx: ExtensionContext): Promise<void> {
    this.openSideChatId = sideChat.id;
    this.unread.delete(sideChat.id);
    this.refreshStatus();
    // A bring back ends after the model call, when the user may have closed this overlay already.
    let open = true;
    const layer = new OverlayLayer();
    try {
      await ctx.ui.custom<void>(
        (tui, theme, keybindings, done) =>
          new SideChatOverlay({
            tui,
            theme,
            keybindings,
            layer,
            sideChat,
            actions: {
              close: () => done(),
              delete: () => this.confirmDelete(sideChat, ctx, layer, done),
              bringBack: async (instruction) => {
                const result = await this.bringBack(sideChat, ctx, instruction);
                if (!open) {
                  ctx.ui.notify(result.text, result.tone === "success" ? "info" : "warning");
                  return undefined;
                }
                if (result.tone === "success") {
                  done();
                  return undefined;
                }
                return result;
              },
              pickModel: () => this.pickModel(sideChat, ctx, layer),
              cycleReviewerEffort: () => this.cycleReviewerEffort(sideChat),
              pickReviewerModel: () => this.pickReviewerModel(sideChat, ctx, layer),
            },
          }),
        { overlay: true, overlayOptions: { width: "80%", minWidth: 40, anchor: "center" } },
      );
    } finally {
      open = false;
      this.openSideChatId = undefined;
    }
    // A side chat that never got a message is not worth keeping.
    if (!sideChat.hasMessages) this.remove(sideChat);
    else this.refreshStatus();
  }

  private async confirmDelete(sideChat: SideChat, ctx: ExtensionContext, layer: OverlayLayer, close: () => void): Promise<void> {
    if (sideChat.hasMessages) {
      const confirmed = await ctx.ui.custom<boolean>(
        (_tui, theme, _keybindings, done) =>
          new ConfirmDialog({
            theme,
            layer,
            title: "Delete this side chat?",
            message: `"${sideChat.title}" and its conversation will be gone. Its changes to files stay.`,
            done,
          }),
        { overlay: true, overlayOptions: { width: "60%", minWidth: 40, anchor: "center" } },
      );
      if (!confirmed) return;
    }
    this.remove(sideChat);
    close();
  }

  private async pickModel(sideChat: SideChat, ctx: ExtensionContext, layer: OverlayLayer): Promise<OverlayNotice | undefined> {
    if (sideChat.busy) return { text: BUSY_SETTING_MESSAGE, tone: "warning" };
    const result = await ctx.ui.custom<ModelPickerResult>(
      (_tui, theme, keybindings, done) =>
        new ModelPicker({ theme, keybindings, layer, models: ctx.modelRegistry.getAvailable(), current: sideChat.model, done }),
      { overlay: true, overlayOptions: { width: "60%", minWidth: 40, anchor: "center" } },
    );
    if (!result || result === "follow") return undefined;
    try {
      await sideChat.setModel(result);
      return { text: `Model: ${modelKey(result)}, thinking ${sideChat.thinkingLevel ?? "off"}, from the next run on.`, tone: "success" };
    } catch (error) {
      return { text: error instanceof Error ? error.message : String(error), tone: "error" };
    }
  }

  private cycleReviewerEffort(sideChat: SideChat): OverlayNotice {
    const reviewer = sideChat.reviewer;
    if (!reviewer.model) return { text: "Choose a model first.", tone: "warning" };
    const next = nextThinkingLevel(reviewer.model, reviewer.effort);
    return this.savedNotice(`Reviewer effort: ${next}`, this.saveReviewSettings({ ...this.reviewConfig, effort: next }));
  }

  private async pickReviewerModel(sideChat: SideChat, ctx: ExtensionContext, layer: OverlayLayer): Promise<OverlayNotice | undefined> {
    const current = sideChat.reviewer.model;
    const result = await ctx.ui.custom<ModelPickerResult>(
      (_tui, theme, keybindings, done) =>
        new ModelPicker({
          theme,
          keybindings,
          layer,
          models: ctx.modelRegistry.getAvailable(),
          current,
          title: "High-risk reviewer model",
          followOption: {
            label: "Same as side chat",
            description: sideChat.model ? `Follows ${modelKey(sideChat.model)}` : "Follows the side chat's current model",
            selected: this.reviewConfig.model === undefined,
          },
          done,
        }),
      { overlay: true, overlayOptions: { width: "60%", minWidth: 40, anchor: "center" } },
    );
    if (result === undefined) return undefined;
    if (result === "follow") {
      const saveError = this.saveReviewSettings({ effort: this.reviewConfig.effort });
      return this.savedNotice(`Reviewer model: same as side chat, effort ${sideChat.reviewer.effort}`, saveError);
    }
    const keptEffort = clampThinkingLevel(result, this.reviewConfig.effort) as ThinkingLevel;
    const saveError = this.saveReviewSettings({ model: { provider: result.provider, id: result.id }, effort: keptEffort });
    return this.savedNotice(`Reviewer model: ${modelKey(result)}, effort ${keptEffort}`, saveError);
  }

  /**
   * Writes the handoff note, then sends it with the instruction at once, or lets it wait for the
   * next main message when there is no instruction. A success closes the overlay.
   */
  private async bringBack(sideChat: SideChat, ctx: ExtensionContext, instruction: string): Promise<OverlayNotice> {
    const trimmed = instruction.trim();
    const blocked = bringBackBlockedReason({
      sideChatId: sideChat.id,
      hasInstruction: trimmed.length > 0,
      mainIsIdle: ctx.isIdle(),
      mainHasQueuedMessages: ctx.hasPendingMessages(),
      sideChatBusy: sideChat.busy,
      hasFinishedReply: hasFinishedReply(sideChat.ownEntries()),
      writingHandoff: sideChat.writingHandoff,
      pending: this.pendingBringBack,
    });
    if (blocked !== null) return { text: blocked, tone: "warning" };

    const handoff = await sideChat.writeHandoff(trimmed);
    if (!handoff.ok) {
      return handoff.aborted
        ? { text: "Stopped the handoff note. Nothing went to the main thread.", tone: "warning" }
        : { text: `The handoff note failed: ${handoff.error}`, tone: "error" };
    }

    if (trimmed.length === 0) {
      this.pendingBringBack = { sideChatId: sideChat.id, title: sideChat.title, text: waitingNote(sideChat.title, handoff.note) };
      ctx.ui.setStatus(BRING_BACK_STATUS_KEY, ctx.ui.theme.fg("accent", `Bring back waits: ${sideChat.title}`));
      sideChat.recordBringBack("Brought back to the main thread. It goes with your next message there.");
      return { text: `Brought back "${sideChat.title}". It goes with your next message in the main thread.`, tone: "success" };
    }

    // A newer note from the same side chat replaces the one that waits.
    if (this.pendingBringBack?.sideChatId === sideChat.id) {
      this.pendingBringBack = undefined;
      ctx.ui.setStatus(BRING_BACK_STATUS_KEY, undefined);
    }
    const running = !ctx.isIdle();
    // `steer` starts a run when the main agent is idle, and joins the run before its next model call when it is not.
    // Pi reports a failed send as an extension error.
    this.pi.sendUserMessage(instructionMessage(trimmed, sideChat.title, handoff.note), { deliverAs: "steer" });
    sideChat.recordBringBack(running ? "Sent to the running main thread with your instruction." : "Sent to the main thread with your instruction.");
    return {
      text: running
        ? `Sent to the running main thread with the handoff from "${sideChat.title}".`
        : `Sent to the main thread with the handoff from "${sideChat.title}".`,
      tone: "success",
    };
  }
}
