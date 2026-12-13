const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const {
  deleteCustomPromptProfile,
  loadPromptProfilesSnapshot,
  saveCustomPromptProfile,
  setDefaultPromptProfile,
} = require("../electron/prompt-profiles.cjs");

const launcherRoot = path.resolve(__dirname, "..");
const read = (...parts) => fs.readFileSync(path.join(launcherRoot, ...parts), "utf8");

function makeTempCoreHome() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "launcher-prompt-profiles-"));
}

test("prompt-profiles store lists built-ins and persists custom profiles atomically", () => {
  const coreHome = makeTempCoreHome();
  try {
    const initial = loadPromptProfilesSnapshot(coreHome);
    assert.equal(initial.defaultProfileId, "standard");
    assert.deepEqual(initial.profiles.map(p => p.id), ["standard", "compact"]);

    const saved = saveCustomPromptProfile(coreHome, {
      id: "minimal-ops",
      name: "Minimal Ops",
      baseProfile: "compact",
      exposeAsModel: true,
      slimResumePrompt: true,
      slimCompactionPrompt: true,
      sharedContract: "Custom shared",
      mcpInstructions: "Custom MCP",
    });
    assert.equal(saved.catalogChanged, true);
    assert.deepEqual(saved.snapshot.profiles.map(p => p.id), ["standard", "compact", "minimal-ops"]);

    const defaulted = setDefaultPromptProfile(coreHome, "minimal-ops");
    assert.equal(defaulted.defaultProfileId, "minimal-ops");

    // Updating non-model text does not require catalog restart
    const textUpdate = saveCustomPromptProfile(coreHome, {
      id: "minimal-ops",
      name: "Minimal Ops",
      baseProfile: "compact",
      exposeAsModel: true,
      slimResumePrompt: true,
      slimCompactionPrompt: true,
      sharedContract: "Custom shared v2",
    });
    assert.equal(textUpdate.catalogChanged, false);

    // Deleting an exposed profile triggers catalogChanged and resets default to standard
    const deleted = deleteCustomPromptProfile(coreHome, "minimal-ops");
    assert.equal(deleted.catalogChanged, true);
    assert.equal(deleted.snapshot.defaultProfileId, "standard");
    assert.deepEqual(deleted.snapshot.profiles.map(p => p.id), ["standard", "compact"]);
  } finally {
    fs.rmSync(coreHome, { recursive: true, force: true });
  }
});

test("prompt-profiles store validates ids and protects built-in profiles", () => {
  const coreHome = makeTempCoreHome();
  try {
    assert.throws(() => saveCustomPromptProfile(coreHome, { id: "Bad_ID", name: "Bad" }), /\[a-z0-9-\]/);
    assert.throws(() => saveCustomPromptProfile(coreHome, { id: "standard", name: "Std" }), /cannot be overwritten/);
    assert.throws(() => deleteCustomPromptProfile(coreHome, "compact"), /cannot be deleted/);
    assert.throws(() => setDefaultPromptProfile(coreHome, "missing"), /Unknown prompt profile/);
  } finally {
    fs.rmSync(coreHome, { recursive: true, force: true });
  }
});

test("prompt profiles IPC channels and Settings UI are wired across preload, main, and App", () => {
  const mainSource = read("electron", "main.cjs");
  const preloadSource = read("electron", "preload.cjs");
  const appSource = read("src", "App.tsx");
  const i18nSource = read("src", "i18n.ts");

  for (const channel of [
    "launcher:prompt-profiles-list",
    "launcher:prompt-profiles-save",
    "launcher:prompt-profiles-delete",
    "launcher:prompt-profiles-set-default",
  ]) {
    assert.match(mainSource, new RegExp(channel));
    assert.match(preloadSource, new RegExp(channel));
  }
  assert.match(appSource, /PromptProfilesSection/);
  assert.match(appSource, /listPromptProfiles/);
  assert.match(appSource, /savePromptProfile/);
  assert.match(appSource, /deletePromptProfile/);
  assert.match(appSource, /setDefaultPromptProfile/);
  assert.equal((i18nSource.match(/promptProfiles:/g) || []).length, 5);
});
