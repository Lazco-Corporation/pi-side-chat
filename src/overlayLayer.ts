/**
 * The side chat overlay and the pickers and dialogs that it opens over itself draw as one layer.
 *
 * Pi shows a dialog of the main session, such as a tool approval from another extension, in the
 * editor slot under the overlays, and moves the focus to it. While the focus is outside the layer,
 * every member draws nothing, so the dialog is not hidden and keys do not answer it unseen. When
 * the dialog closes, pi gives the focus back to the member that had it, and the layer draws again.
 */
export class OverlayLayer {
  private readonly focusedMembers = new Set<object>();

  setFocused(member: object, focused: boolean): void {
    if (focused) this.focusedMembers.add(member);
    else this.focusedMembers.delete(member);
  }

  get hasFocus(): boolean {
    return this.focusedMembers.size > 0;
  }
}
