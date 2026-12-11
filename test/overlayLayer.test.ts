import assert from "node:assert/strict";
import { test } from "node:test";
import { OverlayLayer } from "../src/overlayLayer.ts";

test("the layer has the focus while any member has it", () => {
  const layer = new OverlayLayer();
  const sideChat = {};
  const picker = {};
  assert.equal(layer.hasFocus, false);
  layer.setFocused(sideChat, true);
  assert.equal(layer.hasFocus, true);
  // pi moves the focus to the picker: the side chat loses it first, then the picker gets it.
  layer.setFocused(sideChat, false);
  layer.setFocused(picker, true);
  assert.equal(layer.hasFocus, true);
});

test("the layer loses the focus when a main dialog takes it, and gets it back after", () => {
  const layer = new OverlayLayer();
  const sideChat = {};
  layer.setFocused(sideChat, true);
  layer.setFocused(sideChat, false);
  assert.equal(layer.hasFocus, false);
  layer.setFocused(sideChat, true);
  assert.equal(layer.hasFocus, true);
});
