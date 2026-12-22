import type { KeybindingsManager, Theme } from "@earendil-works/pi-coding-agent";
import { copyToClipboard, getMarkdownTheme, getSelectListTheme } from "@earendil-works/pi-coding-agent";
import {
  type Component,
  CURSOR_MARKER,
  Editor,
  type Focusable,
  Markdown,
  matchesKey,
  renderFakeCursor,
  type TUI,
  type TuiMouseEvent,
  type TuiMouseEventResult,
  truncateToWidth,
  visibleWidth,
  wrapTextWithAnsi,
} from "@earendil-works/pi-tui";
import { addEmphasisMarkers, removeEmphasisMarkers } from "./emphasis.ts";
import type { OverlayLayer } from "./overlayLayer.ts";
import { highlightSelection, isEmptySelection, type Selection, type SelectionPoint, selectionText } from "./selection.ts";
import type { SideChat } from "./sideChat.ts";
import { lastAssistantText, type TranscriptItem } from "./transcript.ts";

/**
 * The side chat overlay: the transcript, an always-ready multi-line editor, mouse selection
 * across both transcript and editor, and unified keyboard shortcuts.
 *
 * Esc and Ctrl+S always close the overlay while leaving any running side chat active in the
 * background. There is no browse/input mode toggle: users can type immediately upon opening.
 */

/** Share of the terminal height the overlay may take. Matches the `80%` overlay width. */
const HEIGHT_RATIO = 0.8;
/** Top border, top pad, bottom pad, editor top separator, editor bottom separator, footer, bottom border. */
const CHROME_ROWS = 7;
const MIN_BODY_ROWS = 3;
const SPINNER_FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
const SPINNER_INTERVAL_MS = 80;
const NOTICE_DURATION_MS = 2_500;
const USER_MARKER = "› ";
const BODY_TOP_ROW = 2;
const BODY_LEFT_COLUMN = 2;
const EDITOR_PLACEHOLDER = "Ask the side chat · Enter send · Shift+Enter newline";

/** A short message in the footer. */
export interface OverlayNotice {
  text: string;
  tone: "success" | "error" | "warning";
}

/** What the overlay asks the extension to do. */
export interface SideChatOverlayActions {
  close: () => void;
  /** Asks first when the side chat has messages. */
  delete: () => Promise<void>;
  /**
   * Writes the handoff note and sends it with `instruction` at once, or lets it wait for the next
   * main message when `instruction` is empty. A success closes the overlay; otherwise it says why.
   */
  bringBack: (instruction: string) => Promise<OverlayNotice | undefined>;
  /** Opens the side chat model picker over the overlay. */
  pickModel: () => Promise<OverlayNotice | undefined>;
  /** Cycles the high-risk reviewer thinking effort and persists it. */
  cycleReviewerEffort: () => OverlayNotice;
  /** Opens the reviewer model picker over the overlay and persists it. */
  pickReviewerModel: () => Promise<OverlayNotice | undefined>;
}

export interface SideChatOverlayOptions {
  tui: TUI;
  theme: Theme;
  keybindings: KeybindingsManager;
  layer: OverlayLayer;
  sideChat: SideChat;
  actions: SideChatOverlayActions;
}

type SelectionTarget = "body" | "editor";

export class SideChatOverlay implements Component, Focusable {
  private readonly tui: TUI;
  private readonly theme: Theme;
  private readonly keybindings: KeybindingsManager;
  private readonly layer: OverlayLayer;
  private readonly sideChat: SideChat;
  private readonly actions: SideChatOverlayActions;
  private readonly editor: Editor;
  private readonly markdownCache = new Map<string, { text: string; markdown: Markdown }>();
  private readonly streamingMarkdown: Markdown;
  private readonly stopListening: () => void;
  private hasFocus = false;
  private spinnerFrame = 0;
  private spinnerTimer: ReturnType<typeof setInterval> | undefined;
  private scrollTop = 0;
  /** True while the view follows the newest line. A scroll up by the user ends it. */
  private followBottom = true;
  private viewportHeight = 0;
  private contentHeight = 0;
  private bodyLines: string[] = [];
  private editorLines: string[] = [];
  private editorTopBorderRow = 0;
  private editorContentTopRow = 0;
  private editorRenderedHeight = 0;
  private innerWidth = 1;
  private selection: Selection | undefined;
  private selectionTarget: SelectionTarget | undefined;
  private selecting = false;
  private notice: { text: string; tone: "success" | "error" | "warning" } | undefined;
  private noticeTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(options: SideChatOverlayOptions) {
    this.tui = options.tui;
    this.theme = options.theme;
    this.keybindings = options.keybindings;
    this.layer = options.layer;
    this.sideChat = options.sideChat;
    this.actions = options.actions;
    this.editor = new Editor(
      this.tui,
      {
        borderColor: (text) => this.theme.fg("border", text),
        selectList: getSelectListTheme(),
      },
      { paddingX: 0 },
    );
    this.editor.onSubmit = (value) => void this.submit(value);
    this.streamingMarkdown = new Markdown("", 0, 0, getMarkdownTheme(), undefined, { transform: addEmphasisMarkers });
    this.stopListening = this.sideChat.onChange(() => this.onSideChatChange());
    this.onSideChatChange();
  }

  get focused(): boolean {
    return this.hasFocus;
  }

  set focused(value: boolean) {
    this.hasFocus = value;
    this.editor.focused = value;
    this.layer.setFocused(this, value);
  }

  /** Shows a short message in the footer, for example why a shortcut did nothing. */
  showNotice(text: string, tone: "success" | "error" | "warning"): void {
    if (this.noticeTimer !== undefined) clearTimeout(this.noticeTimer);
    this.notice = { text, tone };
    this.noticeTimer = setTimeout(() => {
      this.notice = undefined;
      this.noticeTimer = undefined;
      this.tui.requestRender();
    }, NOTICE_DURATION_MS);
    this.tui.requestRender();
  }

  private onSideChatChange(): void {
    if (this.sideChat.busy || this.sideChat.writingHandoff) this.startSpinner();
    else this.stopSpinner();
    this.tui.requestRender();
  }

  handleInput(data: string): void {
    if (!this.selecting) {
      this.selection = undefined;
      this.selectionTarget = undefined;
    }

    // Unified close: Esc or Ctrl+S always closes the overlay (background run continues).
    if (matchesKey(data, "escape") || matchesKey(data, "ctrl+s")) {
      this.actions.close();
      return;
    }

    // Ctrl+C clears non-empty input; when input is empty, stops a running side chat.
    if (matchesKey(data, "ctrl+c")) {
      if (this.sideChat.writingHandoff) {
        this.sideChat.stopHandoff();
      } else if (this.editor.getText().length > 0) {
        this.editor.setText("");
        this.tui.requestRender();
      } else if (this.sideChat.busy) {
        void this.stop();
        this.showNotice("Stopping the side chat…", "warning");
      }
      return;
    }

    // Ctrl+D deletes the side chat when the editor is empty; otherwise forward-deletes in the editor.
    if (matchesKey(data, "ctrl+d") && this.editor.getText().length === 0) {
      void this.actions.delete();
      return;
    }

    // Model & thinking shortcuts matching Pi's main screen.
    if (matchesKey(data, "ctrl+l")) {
      void this.actions.pickModel().then((notice) => {
        if (notice) this.showNotice(notice.text, notice.tone);
      });
      return;
    }
    if (matchesKey(data, "shift+tab")) {
      try {
        const level = this.sideChat.cycleThinkingLevel();
        this.showNotice(`Thinking: ${level}, from the next run on.`, "success");
      } catch (error) {
        this.showNotice(error instanceof Error ? error.message : String(error), "warning");
      }
      return;
    }

    // Reviewer effort & model shortcuts.
    if (matchesKey(data, "ctrl+r")) {
      const notice = this.actions.cycleReviewerEffort();
      this.showNotice(notice.text, notice.tone);
      return;
    }
    if (matchesKey(data, "alt+r") || matchesKey(data, "ctrl+shift+r")) {
      void this.actions.pickReviewerModel().then((notice) => {
        if (notice) this.showNotice(notice.text, notice.tone);
      });
      return;
    }

    // Bring back & copy newest reply.
    if (matchesKey(data, "ctrl+b")) {
      // The editor shows a large paste as a marker, so the main thread needs the expanded text.
      void this.actions.bringBack(this.editor.getExpandedText()).then((notice) => {
        if (notice) this.showNotice(notice.text, notice.tone);
      });
      return;
    }
    if (matchesKey(data, "ctrl+x")) {
      const text = lastAssistantText(this.sideChat.transcript());
      if (text !== undefined) void this.copy(text);
      else this.showNotice("No reply to copy yet.", "warning");
      return;
    }

    // Transcript scrolling shortcuts.
    const pageSize = Math.max(1, this.viewportHeight - 1);
    if (this.keybindings.matches(data, "tui.select.pageUp") || matchesKey(data, "pageUp")) {
      this.scrollByUser(-pageSize);
      return;
    }
    if (this.keybindings.matches(data, "tui.select.pageDown") || matchesKey(data, "pageDown")) {
      this.scrollByUser(pageSize);
      return;
    }
    if (matchesKey(data, "ctrl+up")) {
      this.scrollByUser(-3);
      return;
    }
    if (matchesKey(data, "ctrl+down")) {
      this.scrollByUser(3);
      return;
    }
    if (matchesKey(data, "ctrl+home")) {
      this.scrollByUser(-this.contentHeight);
      return;
    }
    if (matchesKey(data, "ctrl+end")) {
      this.scrollByUser(this.contentHeight);
      return;
    }

    // Everything else goes straight to the always-active multi-line editor.
    this.editor.handleInput(data);
    this.tui.requestRender();
  }

  /**
   * Mouse events arrive in fullscreen mode (in regular mode the terminal selects text itself).
   * Supports wheel scrolling, drag-to-select & copy in BOTH the transcript body and the typing
   * area, and click-to-position cursor in the typing area.
   */
  handleMouse(event: TuiMouseEvent): TuiMouseEventResult {
    if (event.type === "wheel") {
      this.scrollByUser(event.wheelDelta ?? 0);
      return { handled: true };
    }
    if (event.type === "press" && event.button === "left") {
      if (this.isInBody(event)) {
        const point = this.bodyPoint(event);
        this.selectionTarget = "body";
        this.selection = { anchor: point, focus: point };
        this.selecting = true;
        return { capture: true };
      }
      if (this.isInEditor(event)) {
        const point = this.editorPoint(event);
        this.selectionTarget = "editor";
        this.selection = { anchor: point, focus: point };
        this.selecting = true;
        return { capture: true };
      }
      this.selection = undefined;
      this.selectionTarget = undefined;
      return { handled: true };
    }
    if (event.type === "drag" && this.selecting && this.selection) {
      if (this.selectionTarget === "body") {
        if (event.y < BODY_TOP_ROW) this.scrollByUser(-1);
        else if (event.y >= BODY_TOP_ROW + this.viewportHeight) this.scrollByUser(1);
        this.selection.focus = this.bodyPoint(event);
        return { handled: true, render: true };
      }
      if (this.selectionTarget === "editor") {
        this.selection.focus = this.editorPoint(event);
        return { handled: true, render: true };
      }
    }
    if (event.type === "release" && this.selecting) {
      this.selecting = false;
      const selection = this.selection;
      const target = this.selectionTarget;
      if (!selection || isEmptySelection(selection)) {
        this.selection = undefined;
        this.selectionTarget = undefined;
      } else {
        const lines = target === "editor" ? this.editorLines : this.bodyLines;
        const text = selectionText(lines, selection);
        if (text.length > 0) void this.copy(text, "Copied the selection.");
      }
      return { handled: true, render: true };
    }
    if (event.type === "click" && event.button === "left") {
      if (this.isInEditor(event)) {
        this.editor.handleMouse({
          ...event,
          x: event.x - BODY_LEFT_COLUMN,
          y: event.y - this.editorTopBorderRow,
          width: this.innerWidth,
          height: this.editorRenderedHeight,
        });
        this.tui.requestRender();
        return { handled: true, render: true };
      }
      return { handled: true };
    }
    return { handled: true };
  }

  invalidate(): void {
    for (const cached of this.markdownCache.values()) cached.markdown.invalidate();
    this.streamingMarkdown.invalidate();
    this.editor.invalidate();
  }

  dispose(): void {
    this.stopListening();
    this.stopSpinner();
    if (this.noticeTimer !== undefined) clearTimeout(this.noticeTimer);
  }

  /** Stops the run. Queued messages no longer go out, so they come back to the editor. */
  private async stop(): Promise<void> {
    const restored = await this.sideChat.abort();
    if (restored.length === 0) return;
    // `setText` drops the stored pastes, so their markers must be expanded first.
    const draft = this.editor.getExpandedText();
    this.editor.setText([...restored, ...(draft.length > 0 ? [draft] : [])].join("\n\n"));
    this.showNotice("Stopped. The queued messages are back in the editor.", "warning");
  }

  private async submit(value: string): Promise<void> {
    const result = await this.sideChat.send(value);
    if (result === "busy" || result === "handoff") {
      this.editor.setText(value);
      const text =
        result === "busy"
          ? "The side chat is starting. Send again in a moment."
          : "The handoff note is being written. Send again when it is done, or press Ctrl+C to stop it.";
      this.showNotice(text, "warning");
      return;
    }
    if (result === "empty") return;
    this.editor.addToHistory(value);
    this.followBottom = true;
    if (result === "queued") this.showNotice("Queued. It goes to the side chat after this run.", "success");
    this.tui.requestRender();
  }

  private isInBody(event: TuiMouseEvent): boolean {
    return (
      event.y >= BODY_TOP_ROW &&
      event.y < BODY_TOP_ROW + this.viewportHeight &&
      event.x >= BODY_LEFT_COLUMN &&
      event.x < BODY_LEFT_COLUMN + this.innerWidth
    );
  }

  private isInEditor(event: TuiMouseEvent): boolean {
    return (
      this.editorLines.length > 0 &&
      event.y >= this.editorContentTopRow &&
      event.y < this.editorContentTopRow + this.editorLines.length &&
      event.x >= BODY_LEFT_COLUMN &&
      event.x < BODY_LEFT_COLUMN + this.innerWidth
    );
  }

  private bodyPoint(event: TuiMouseEvent): SelectionPoint {
    const viewRow = clamp(event.y - BODY_TOP_ROW, 0, this.viewportHeight - 1);
    return { row: this.scrollTop + viewRow, col: clamp(event.x - BODY_LEFT_COLUMN, 0, this.innerWidth - 1) };
  }

  private editorPoint(event: TuiMouseEvent): SelectionPoint {
    const row = clamp(event.y - this.editorContentTopRow, 0, Math.max(0, this.editorLines.length - 1));
    return { row, col: clamp(event.x - BODY_LEFT_COLUMN, 0, this.innerWidth - 1) };
  }

  render(width: number): string[] {
    if (!this.layer.hasFocus) return [];
    const theme = this.theme;
    const border = (text: string) => theme.fg("border", text);
    const innerWidth = Math.max(1, width - 4);
    const frameLine = (content: string, rightEdge = border("│")) =>
      `${border("│")} ${truncateToWidth(content, innerWidth, "", true)} ${rightEdge}`;
    const dividerLine = (middle: string) =>
      `${border("├─")}${truncateToWidth(middle, innerWidth, "", true)}${border("─┤")}`;

    const body = this.renderBody(innerWidth);
    const editorRendered = this.editor.render(innerWidth);
    const editorTopBorder = editorRendered[0] ?? border("─".repeat(innerWidth));
    const editorBottomBorder = editorRendered.at(-1) ?? border("─".repeat(innerWidth));
    const rawEditorLines = editorRendered.length >= 3 ? editorRendered.slice(1, -1) : [""];

    const chromeRows = CHROME_ROWS + rawEditorLines.length;
    const maxBodyRows = Math.max(MIN_BODY_ROWS, Math.floor(this.tui.terminal.rows * HEIGHT_RATIO) - chromeRows);
    this.bodyLines = body;
    this.editorLines = rawEditorLines;
    this.editorRenderedHeight = editorRendered.length;
    this.innerWidth = innerWidth;
    this.contentHeight = body.length;
    this.viewportHeight = Math.min(body.length, maxBodyRows);
    const maxScrollTop = Math.max(0, this.contentHeight - this.viewportHeight);
    if (this.followBottom) this.scrollTop = maxScrollTop;
    this.scrollTop = clamp(this.scrollTop, 0, maxScrollTop);
    const visible = body.slice(this.scrollTop, this.scrollTop + this.viewportHeight);
    const thumb = this.scrollThumb();

    const lines = [this.renderTopBorder(width), frameLine("")];
    visible.forEach((line, row) => {
      const onThumb = thumb !== undefined && row >= thumb.start && row < thumb.start + thumb.size;
      const shown =
        this.selection && this.selectionTarget === "body"
          ? highlightSelection(line, this.scrollTop + row, this.selection)
          : line;
      lines.push(frameLine(shown, onThumb ? theme.fg("accent", "┃") : border("│")));
    });
    lines.push(frameLine(""));

    this.editorTopBorderRow = lines.length;
    lines.push(dividerLine(editorTopBorder));
    this.editorContentTopRow = lines.length;

    const isEmpty = this.editor.getText().length === 0;
    rawEditorLines.forEach((line, row) => {
      let shown = line;
      if (isEmpty && row === 0) {
        shown = this.renderEmptyEditorLine(line, innerWidth);
      } else if (this.selection && this.selectionTarget === "editor") {
        shown = highlightSelection(line, row, this.selection);
      }
      lines.push(frameLine(shown));
    });

    lines.push(dividerLine(editorBottomBorder));
    lines.push(frameLine(this.renderFooter(innerWidth)));
    lines.push(border(`╰${"─".repeat(Math.max(0, width - 2))}╯`));
    return lines;
  }

  /** Shows a subtle placeholder with the hardware/fake cursor when the editor is empty. */
  private renderEmptyEditorLine(_rawLine: string, innerWidth: number): string {
    const placeholder = truncateToWidth(EDITOR_PLACEHOLDER, innerWidth, "…");
    if (!this.hasFocus) return this.theme.fg("dim", placeholder);
    const first = placeholder[0] ?? " ";
    const rest = placeholder.slice(1);
    return `${CURSOR_MARKER}${renderFakeCursor(this.theme.fg("dim", first))}${this.theme.fg("dim", rest)}`;
  }

  private renderBody(innerWidth: number): string[] {
    const theme = this.theme;
    const items = this.sideChat.transcript();
    const lines: string[] = [];
    if (items.length === 0 && !this.sideChat.busy) {
      lines.push(theme.fg("dim", "Ask a question beside the main thread. The main thread keeps working while you ask."));
    }
    for (const item of items) {
      if (item.kind === "user" && lines.length > 0) lines.push("", theme.fg("borderMuted", "─".repeat(innerWidth)), "");
      else if (item.kind === "assistant" && lines.length > 0) lines.push("");
      lines.push(...this.renderItem(item, innerWidth));
    }
    const streaming = this.sideChat.streamingText;
    if (streaming.trim().length > 0) {
      if (lines.length > 0) lines.push("");
      this.streamingMarkdown.setText(streaming);
      lines.push(...this.streamingMarkdown.render(innerWidth).map(removeEmphasisMarkers));
    }
    if (this.sideChat.busy) {
      const spinner = theme.fg("accent", SPINNER_FRAMES[this.spinnerFrame] ?? "");
      const review = this.sideChat.activeReviews[0];
      if (review) {
        const label = `Reviewing high-risk ${review.toolName} (${review.riskLabels.join(", ")})…`;
        lines.push("", `${spinner} ${theme.fg("warning", truncateToWidth(label, Math.max(1, innerWidth - 2), "…"))}`);
      } else {
        const label = this.sideChat.state === "starting" ? "Starting the side chat…" : "Working…";
        lines.push("", `${spinner} ${theme.fg("muted", label)}`);
      }
    }
    const queued = this.sideChat.queuedMessages;
    if (queued.length > 0) {
      lines.push("", theme.fg("dim", "Queued, goes after this run:"));
      for (const message of queued) lines.push(...this.renderQueued(message, innerWidth));
    }
    if (this.sideChat.error) lines.push("", ...wrapTextWithAnsi(theme.fg("error", this.sideChat.error), innerWidth));
    return lines;
  }

  /** A queued message in the user's marker, but dim, because it has not gone out yet. */
  private renderQueued(message: string, innerWidth: number): string[] {
    const theme = this.theme;
    return wrapTextWithAnsi(message, Math.max(1, innerWidth - USER_MARKER.length)).map((line, index) => {
      const lead = index === 0 ? USER_MARKER : " ".repeat(USER_MARKER.length);
      return theme.fg("muted", `${lead}${line}`);
    });
  }

  private renderItem(item: TranscriptItem, innerWidth: number): string[] {
    const theme = this.theme;
    switch (item.kind) {
      case "user":
        return wrapTextWithAnsi(item.text, Math.max(1, innerWidth - USER_MARKER.length)).map((line, index) => {
          const lead = index === 0 ? theme.fg("accent", USER_MARKER) : " ".repeat(USER_MARKER.length);
          return `${lead}${theme.fg("accent", theme.bold(line))}`;
        });
      case "assistant":
        return this.markdownFor(item.key, item.text).render(innerWidth).map(removeEmphasisMarkers);
      case "tool": {
        const glyph = {
          running: theme.fg("accent", "●"),
          done: theme.fg("success", "✓"),
          error: theme.fg("error", "✗"),
          blocked: theme.fg("warning", "⊘"),
          interrupted: theme.fg("muted", "◌"),
        }[item.status];
        const status = item.status === "blocked" ? theme.fg("warning", " blocked") : item.status === "interrupted" ? theme.fg("muted", " stopped") : "";
        const head = `${glyph} ${theme.bold(item.toolName)} ${theme.fg("muted", item.summary)}`;
        const lines = [truncateToWidth(`${head}${status}`, innerWidth, "…")];
        const detailLine = item.error?.split("\n").find((line) => line.trim().length > 0);
        if (item.status === "error" && detailLine) {
          lines.push(truncateToWidth(`  ${theme.fg("error", detailLine)}`, innerWidth, "…"));
        } else if (item.status === "blocked" && detailLine) {
          lines.push(truncateToWidth(`  ${theme.fg("warning", detailLine)}`, innerWidth, "…"));
        }
        return lines;
      }
      case "error":
        return wrapTextWithAnsi(theme.fg("error", item.text), innerWidth);
      case "stopped":
        return [theme.fg("muted", "Stopped.")];
      case "note":
        return [truncateToWidth(theme.fg("muted", item.text), innerWidth, "…")];
    }
  }

  private markdownFor(key: string, text: string): Markdown {
    const cached = this.markdownCache.get(key);
    if (cached && cached.text === text) return cached.markdown;
    const markdown = new Markdown(text, 0, 0, getMarkdownTheme(), undefined, { transform: addEmphasisMarkers });
    this.markdownCache.set(key, { text, markdown });
    return markdown;
  }

  private renderTopBorder(width: number): string {
    const theme = this.theme;
    const title = theme.fg("accent", theme.bold(` ${this.sideChat.title} `));
    const model = this.sideChat.model?.id ?? "no model";
    const thinking = this.sideChat.thinkingLevel ?? "off";
    const reviewer = this.sideChat.reviewer;
    const reviewPart = !reviewer.custom
      ? `review:${reviewer.effort}`
      : reviewer.unavailable
        ? `review:${reviewer.model?.id ?? "none"}@${reviewer.effort} (fallback)`
        : `review:${reviewer.model?.id ?? "none"}@${reviewer.effort}`;
    const subtitle = theme.fg("muted", ` ${model} · ${thinking} · ${reviewPart} `);
    const fixedWidth = 4 + visibleWidth(title);
    const showSubtitle = fixedWidth + visibleWidth(subtitle) + 1 <= width;
    const fill = Math.max(0, width - fixedWidth - (showSubtitle ? visibleWidth(subtitle) : 0));
    const border = (text: string) => theme.fg("border", text);
    return truncateToWidth(`${border("╭─")}${title}${border("─".repeat(fill))}${showSubtitle ? subtitle : ""}${border("─╮")}`, width, "");
  }

  private renderFooter(innerWidth: number): string {
    const theme = this.theme;
    const hint = (keys: string, action: string) => `${theme.fg("dim", keys)} ${theme.fg("muted", action)}`;
    const separator = theme.fg("dim", " · ");
    if (this.notice) return theme.fg(this.notice.tone, truncateToWidth(this.notice.text, innerWidth, "…"));
    if (this.sideChat.writingHandoff) {
      const spinner = theme.fg("accent", SPINNER_FRAMES[this.spinnerFrame] ?? "");
      return truncateToWidth(`${spinner} ${theme.fg("muted", "Writing the handoff note…")}${separator}${hint("^c", "stop")}`, innerWidth, "…");
    }

    const scrollable = this.contentHeight > this.viewportHeight;
    const position = scrollable
      ? theme.fg("dim", `${this.scrollTop + 1}-${this.scrollTop + this.viewportHeight}/${this.contentHeight}`)
      : "";
    const close = hint("esc", "close");
    const stop = this.sideChat.busy ? [hint("^c", "stop")] : [];
    const bringBackAction = this.editor.getText().trim().length > 0 ? "send to main" : "bring back";
    const bringBack = this.sideChat.busy || lastAssistantText(this.sideChat.transcript()) === undefined ? [] : [hint("^b", bringBackAction)];
    const model = this.sideChat.busy ? [] : [hint("^l", "model"), hint("⇧tab", "toggle thinking")];
    const review = [hint("^r", "toggle review effort"), hint("alt+r", "review model")];
    const copy = lastAssistantText(this.sideChat.transcript()) !== undefined ? [hint("^x", "copy")] : [];
    const remove = hint("^d", "delete");

    const candidates = [
      [close, ...stop, ...bringBack, ...model, ...review, ...copy, remove],
      [close, ...stop, ...bringBack, ...model, hint("^r", "toggle review"), ...copy, remove],
      [close, ...stop, ...bringBack, ...model, hint("^r", "toggle review")],
      [close, ...stop, ...bringBack, hint("^l", "model")],
      [close, ...stop, ...bringBack],
      [close, ...stop],
    ];
    for (const candidate of candidates) {
      const hints = candidate.join(separator);
      const gap = innerWidth - visibleWidth(hints) - visibleWidth(position);
      if (gap >= 2) return position.length > 0 ? `${hints}${" ".repeat(gap)}${position}` : hints;
    }
    return truncateToWidth(close, innerWidth, "…");
  }

  private scrollThumb(): { start: number; size: number } | undefined {
    if (this.contentHeight <= this.viewportHeight || this.viewportHeight === 0) return undefined;
    const size = Math.max(1, Math.round((this.viewportHeight * this.viewportHeight) / this.contentHeight));
    const maxScrollTop = this.contentHeight - this.viewportHeight;
    const start = Math.round((this.scrollTop / maxScrollTop) * (this.viewportHeight - size));
    return { start, size };
  }

  private scrollByUser(lines: number): void {
    const maxScrollTop = Math.max(0, this.contentHeight - this.viewportHeight);
    const next = clamp(this.scrollTop + lines, 0, maxScrollTop);
    this.followBottom = next >= maxScrollTop;
    if (next === this.scrollTop) return;
    this.scrollTop = next;
    this.tui.requestRender();
  }

  private async copy(text: string, successMessage = "Copied to the clipboard."): Promise<void> {
    try {
      await copyToClipboard(text);
      this.showNotice(successMessage, "success");
    } catch (error) {
      this.showNotice(`Copy failed: ${error instanceof Error ? error.message : String(error)}`, "error");
    }
  }

  private startSpinner(): void {
    if (this.spinnerTimer !== undefined) return;
    this.spinnerTimer = setInterval(() => {
      this.spinnerFrame = (this.spinnerFrame + 1) % SPINNER_FRAMES.length;
      this.tui.requestRender();
    }, SPINNER_INTERVAL_MS);
  }

  private stopSpinner(): void {
    if (this.spinnerTimer === undefined) return;
    clearInterval(this.spinnerTimer);
    this.spinnerTimer = undefined;
  }
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(Math.max(min, max), value));
}
