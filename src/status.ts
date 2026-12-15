import type { Theme } from "@earendil-works/pi-coding-agent";
import { type Component, truncateToWidth } from "@earendil-works/pi-tui";
import type { SideChatState } from "./sideChat.ts";

/**
 * What the main screen shows about the side chats while their overlays are closed: a widget above
 * the editor with one row for each side chat, and the rows of the `/side` list.
 */

export const MAX_WIDGET_ROWS = 5;

type Tone = "warning" | "accent" | "success" | "muted";

export interface StatusLabel {
  text: string;
  tone: Tone;
}

/** `unread` is set when a run ended while the side chat's overlay was closed. */
export function stateLabel(state: SideChatState, unread: boolean): StatusLabel {
  switch (state) {
    case "reviewing":
      return { text: "reviewing", tone: "warning" };
    case "starting":
      return { text: "starting", tone: "accent" };
    case "running":
      return { text: "running", tone: "accent" };
    case "handoff":
      return { text: "writing handoff", tone: "accent" };
    case "idle":
      return unread ? { text: "new reply", tone: "success" } : { text: "idle", tone: "muted" };
    case "draft":
      return { text: "empty", tone: "muted" };
  }
}

export interface StatusRow {
  title: string;
  label: StatusLabel;
}

/** The text that the widget shows, so the widget is set again only when it changes. */
export function statusKey(rows: readonly StatusRow[]): string {
  return rows.map((row) => `${row.title}\u0000${row.label.text}`).join("\u0001");
}

/**
 * One row of the `/side` list. The state keeps its color on the selected row too, because pi's
 * selector colors the row first and the state's own color comes after.
 */
export function listOption(index: number, row: StatusRow, theme: Theme): string {
  return `${index + 1}. ${row.title} ${theme.fg("dim", "·")} ${theme.fg(row.label.tone, row.label.text)}`;
}

/**
 * The widget follows the look of the Todos and Agents widgets: a heading that is lit while something
 * needs the user, and a tree of rows. A muted state is the resting one, so its row shows no label.
 */
export function widgetLines(rows: readonly StatusRow[], theme: Theme, width: number): string[] {
  const shown = rows.slice(0, MAX_WIDGET_ROWS);
  const hiddenCount = rows.length - shown.length;
  const active = rows.some((row) => row.label.tone !== "muted");
  const headingTone = active ? "accent" : "dim";
  const heading = `${theme.fg(headingTone, active ? "●" : "○")} ${theme.fg(headingTone, `Side chats (${rows.length})`)} ${theme.fg("dim", "· Ctrl+S or /side to open")}`;
  const lines = [heading];
  shown.forEach((row, index) => {
    const isLast = index === shown.length - 1 && hiddenCount === 0;
    const label = row.label.tone === "muted" ? "" : ` ${theme.fg("dim", "·")} ${theme.fg(row.label.tone, row.label.text)}`;
    lines.push(`${theme.fg("dim", isLast ? "└─" : "├─")} ${theme.fg(row.label.tone, "◆")} ${row.title}${label}`);
  });
  if (hiddenCount > 0) lines.push(theme.fg("dim", `└─ +${hiddenCount} more`));
  // pi puts no space between widgets. The Todos widget ends with a blank line, so a blank line at the
  // top too would put two blank lines under it.
  return [...lines.map((line) => truncateToWidth(line, width, "…")), ""];
}

/** The widget draws with the theme of each render, so a theme change recolors it. */
export function statusWidget(rows: readonly StatusRow[]): (tui: unknown, theme: Theme) => Component {
  return (_tui, theme) => ({
    render: (width: number) => widgetLines(rows, theme, width),
    invalidate: () => {},
  });
}
