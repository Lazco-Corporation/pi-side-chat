import assert from "node:assert/strict";
import { test } from "node:test";
import { SettingsManager } from "@earendil-works/pi-coding-agent";
import { withoutCacheWarming } from "../src/child.ts";

test("a side chat never warms its cache, also after its settings reload", () => {
  const settings = SettingsManager.inMemory({ cacheWarming: "idle" });
  assert.equal(settings.getCacheWarmingMode(), "idle");
  withoutCacheWarming(settings);
  assert.equal(settings.getCacheWarmingMode(), "off");
  settings.applyOverrides({ cacheWarming: "streaming" });
  settings.reload();
  assert.equal(settings.getCacheWarmingMode(), "off");
});
