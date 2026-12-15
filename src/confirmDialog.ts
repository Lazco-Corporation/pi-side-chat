import { getSelectListTheme, type Theme } from "@earendil-works/pi-coding-agent";
import { type Component, type Focusable, SelectList, truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import type { OverlayLayer } from "./overlayLayer.ts";

/**
 * A yes-or-no question over the side chat overlay.
 *
 * `ctx.ui.confirm()` draws in pi's editor slot, under the overlay, where the user cannot see it.
 */

const YES = "Yes";
const NO = "No";

export interface ConfirmDialogOptions {
  theme: Theme;
  layer: OverlayLayer;
  title: string;
  message: string;
  done: (confirmed: boolean) => void;
}

export class ConfirmDialog implements Component, Focusable {
  private readonly theme: Theme;
  private readonly layer: OverlayLayer;
  private readonly title: string;
  private readonly message: string;
  private readonly list: SelectList;
  private hasFocus = false;

  constructor(options: ConfirmDialogOptions) {
    this.theme = options.theme;
    this.layer = options.layer;
    this.title = options.title;
    this.message = options.message;
    this.list = new SelectList(
      [
        { value: YES, label: YES },
        { value: NO, label: NO },
      ],
      2,
      getSelectListTheme(),
    );
    // No is chosen first, so a stray Enter does not confirm a step such as a delete.
    this.list.setSelectedIndex(1);
    this.list.onSelect = (item) => options.done(item.value === YES);
    this.list.onCancel = () => options.done(false);
  }

  get focused(): boolean {
    return this.hasFocus;
  }

  set focused(value: boolean) {
    this.hasFocus = value;
    this.layer.setFocused(this, value);
  }

  handleInput(data: string): void {
    this.list.handleInput(data);
  }

  invalidate(): void {
    this.list.invalidate();
  }

  render(width: number): string[] {
    if (!this.layer.hasFocus) return [];
    const theme = this.theme;
    const border = (text: string) => theme.fg("border", text);
    const innerWidth = Math.max(1, width - 4);
    const frameLine = (content: string) => `${border("│")} ${truncateToWidth(content, innerWidth, "", true)} ${border("│")}`;
    const title = theme.fg("accent", theme.bold(` ${this.title} `));
    const top = `${border("╭─")}${title}${border("─".repeat(Math.max(0, width - 4 - visibleWidth(title))))}${border("─╮")}`;
    const hints = theme.fg("dim", "↑↓ move  ·  enter choose  ·  esc cancel");
    return [
      truncateToWidth(top, width, ""),
      frameLine(""),
      ...wrapTextWithAnsi(this.message, innerWidth).map(frameLine),
      frameLine(""),
      ...this.list.render(innerWidth).map(frameLine),
      frameLine(""),
      frameLine(hints),
      border(`╰${"─".repeat(Math.max(0, width - 2))}╯`),
    ];
  }
}
