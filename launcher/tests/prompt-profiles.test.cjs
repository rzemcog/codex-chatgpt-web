const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const {
  BASE_PROFILE_DEFAULTS,
  COMPACT_PROFILE,
  PROMPT_PROFILE_AUTO_COMPACT_HEADROOM,
  PROMPT_PROFILE_AUTO_COMPACT_MIN,
  PROMPT_PROFILE_COMPACT_RETAINED_USER_CHARS_MAX,
  PROMPT_PROFILE_COMPACT_RETAINED_USER_CHARS_MIN,
  PROMPT_PROFILE_CONTEXT_PRESET_LIMITS,
  PROMPT_PROFILE_CONTEXT_WINDOW_MAX,
  PROMPT_PROFILE_CONTEXT_WINDOW_MIN,
  PROMPT_PROFILE_MAX_TOOL_RESULT_CHARS_MAX,
  PROMPT_PROFILE_MAX_TOOL_RESULT_CHARS_MIN,
  STANDARD_PROFILE,
  deleteCustomPromptProfile,
  getPromptProfilesFilePath,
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
    assert.equal(STANDARD_PROFILE.exposeAsModel, false);
    assert.equal(COMPACT_PROFILE.exposeAsModel, false);
    assert.deepEqual(initial.baseDefaults, BASE_PROFILE_DEFAULTS);
    for (const baseId of ["standard", "compact"]) {
      const defaults = initial.baseDefaults[baseId];
      assert.ok(defaults, `missing baseDefaults.${baseId}`);
      assert.equal(defaults.slimResumePrompt, baseId === "compact");
      assert.equal(defaults.slimCompactionPrompt, baseId === "compact");
      for (const field of ["sharedContract", "transportContract", "answerContract", "compactPrompt", "mcpInstructions"]) {
        assert.equal(typeof defaults[field], "string");
        assert.ok(defaults[field].trim().length > 0, `expected non-empty ${baseId}.${field}`);
      }
      assert.match(defaults.sharedContract, /Codex Zero Risk/);
      assert.match(defaults.compactPrompt, /CONTEXT CHECKPOINT COMPACTION/);
      assert.match(defaults.mcpInstructions, /codex_turn_start/);
    }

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
    assert.deepEqual(saved.snapshot.baseDefaults, BASE_PROFILE_DEFAULTS);

    const defaulted = setDefaultPromptProfile(coreHome, "minimal-ops");
    assert.equal(defaulted.defaultProfileId, "minimal-ops");
    assert.deepEqual(defaulted.baseDefaults, BASE_PROFILE_DEFAULTS);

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
    assert.deepEqual(deleted.snapshot.baseDefaults, BASE_PROFILE_DEFAULTS);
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
  assert.match(appSource, /PromptExpertPreview/);
  assert.match(appSource, /promptProfileShowExpertView/);
  assert.match(appSource, /promptProfileFillFromBase/);
  assert.match(appSource, /promptProfileResetToBase/);
  assert.match(appSource, /promptProfileFieldCustomOverride/);
  assert.match(appSource, /promptProfileContextPreset/);
  assert.match(appSource, /PROMPT_OVERRIDE_FIELDS/);
  assert.match(appSource, /slimFlagsDirty/);
  assert.match(appSource, /listPromptProfiles/);
  assert.match(appSource, /savePromptProfile/);
  assert.match(appSource, /deletePromptProfile/);
  assert.match(appSource, /setDefaultPromptProfile/);
  assert.equal((i18nSource.match(/promptProfiles:/g) || []).length, 5);
  assert.equal((i18nSource.match(/promptProfileContextPreset:/g) || []).length, 5);
  assert.equal((i18nSource.match(/promptProfileFieldCustomOverride:/g) || []).length, 5);
  assert.equal((i18nSource.match(/promptProfileContextOptimization:/g) || []).length, 5);
  assert.equal((i18nSource.match(/promptProfileDeduplicateContext:/g) || []).length, 5);
  assert.equal((i18nSource.match(/promptProfileThinContextRetrieval:/g) || []).length, 5);
  assert.equal((i18nSource.match(/promptProfileCompactRetainedUserChars:/g) || []).length, 5);
  assert.equal((i18nSource.match(/promptProfileMaxToolResultChars:/g) || []).length, 5);
  assert.match(appSource, /promptProfileContextOptimization/);
  assert.match(appSource, /deduplicateContext/);
  assert.match(appSource, /thinContextRetrieval/);
  assert.match(appSource, /compactRetainedUserChars/);
  assert.match(appSource, /maxToolResultChars/);
  assert.match(appSource, /resolveProfileOptimizationBadges/);
});

test("prompt-profiles store validates and persists context presets and custom bounds", () => {
  const coreHome = makeTempCoreHome();
  try {
    assert.deepEqual(PROMPT_PROFILE_CONTEXT_PRESET_LIMITS.instant, { contextWindow: 41_000, autoCompactTokenLimit: 32_000 });
    assert.deepEqual(PROMPT_PROFILE_CONTEXT_PRESET_LIMITS.thinking, { contextWindow: 90_000, autoCompactTokenLimit: 80_000 });
    assert.deepEqual(PROMPT_PROFILE_CONTEXT_PRESET_LIMITS.pro, { contextWindow: 336_579, autoCompactTokenLimit: 285_000 });
    assert.equal(PROMPT_PROFILE_CONTEXT_WINDOW_MIN, 16_000);
    assert.equal(PROMPT_PROFILE_CONTEXT_WINDOW_MAX, 1_050_000);
    assert.equal(PROMPT_PROFILE_AUTO_COMPACT_MIN, 8_000);
    assert.equal(PROMPT_PROFILE_AUTO_COMPACT_HEADROOM, 1_000);

    const instantSaved = saveCustomPromptProfile(coreHome, {
      id: "instant-ops",
      name: "Instant Ops",
      baseProfile: "compact",
      exposeAsModel: true,
      contextPreset: "instant",
    });
    const instantProfile = instantSaved.snapshot.profiles.find(p => p.id === "instant-ops");
    assert.equal(instantProfile.contextPreset, "instant");
    assert.equal(instantProfile.contextWindow, undefined);

    const customSaved = saveCustomPromptProfile(coreHome, {
      id: "instant-ops",
      name: "Instant Ops",
      baseProfile: "compact",
      exposeAsModel: true,
      contextPreset: "custom",
      contextWindow: 200_000,
    });
    assert.equal(customSaved.catalogChanged, true);
    const customProfile = customSaved.snapshot.profiles.find(p => p.id === "instant-ops");
    assert.equal(customProfile.contextPreset, "custom");
    assert.equal(customProfile.contextWindow, 200_000);
    assert.equal(customProfile.autoCompactTokenLimit, 170_000);

    const inheritSaved = saveCustomPromptProfile(coreHome, {
      id: "instant-ops",
      name: "Instant Ops",
      baseProfile: "compact",
      exposeAsModel: true,
      contextPreset: "inherit",
    });
    assert.equal(inheritSaved.catalogChanged, true);
    const inheritProfile = inheritSaved.snapshot.profiles.find(p => p.id === "instant-ops");
    assert.equal(inheritProfile.contextPreset, undefined);

    assert.throws(() => saveCustomPromptProfile(coreHome, {
      id: "bad-cw-low",
      name: "Bad",
      contextPreset: "custom",
      contextWindow: 10_000,
    }), /16000/);
    assert.throws(() => saveCustomPromptProfile(coreHome, {
      id: "bad-ac-high",
      name: "Bad",
      contextPreset: "custom",
      contextWindow: 50_000,
      autoCompactTokenLimit: 49_500,
    }), /49000/);
  } finally {
    fs.rmSync(coreHome, { recursive: true, force: true });
  }
});

test("prompt-profiles store validates, clamps, reads, and clears context optimization fields", () => {
  const coreHome = makeTempCoreHome();
  try {
    assert.equal(PROMPT_PROFILE_COMPACT_RETAINED_USER_CHARS_MIN, 0);
    assert.equal(PROMPT_PROFILE_COMPACT_RETAINED_USER_CHARS_MAX, 80_000);
    assert.equal(PROMPT_PROFILE_MAX_TOOL_RESULT_CHARS_MIN, 0);
    assert.equal(PROMPT_PROFILE_MAX_TOOL_RESULT_CHARS_MAX, 200_000);

    // Built-in profiles remain backward-compatible without optimization fields
    const initial = loadPromptProfilesSnapshot(coreHome);
    for (const builtIn of initial.profiles) {
      assert.equal(builtIn.deduplicateContext, undefined);
      assert.equal(builtIn.compactRetainedUserChars, undefined);
      assert.equal(builtIn.maxToolResultChars, undefined);
      assert.equal(builtIn.thinContextRetrieval, undefined);
    }

    // Saving valid values persists and does not trigger catalogChanged
    const saved = saveCustomPromptProfile(coreHome, {
      id: "opt-ops",
      name: "Opt Ops",
      baseProfile: "compact",
      exposeAsModel: true,
      deduplicateContext: true,
      compactRetainedUserChars: 16_000,
      maxToolResultChars: 24_000,
      thinContextRetrieval: true,
    });
    assert.equal(saved.catalogChanged, true);
    let profile = saved.snapshot.profiles.find(p => p.id === "opt-ops");
    assert.equal(profile.deduplicateContext, true);
    assert.equal(profile.compactRetainedUserChars, 16_000);
    assert.equal(profile.maxToolResultChars, 24_000);
    assert.equal(profile.thinContextRetrieval, true);

    // Updating only optimization fields does not require Codex catalog restart
    const clampedSave = saveCustomPromptProfile(coreHome, {
      id: "opt-ops",
      name: "Opt Ops",
      baseProfile: "compact",
      exposeAsModel: true,
      deduplicateContext: true,
      compactRetainedUserChars: 999_999,
      maxToolResultChars: -50,
      thinContextRetrieval: false,
    });
    assert.equal(clampedSave.catalogChanged, false);
    profile = clampedSave.snapshot.profiles.find(p => p.id === "opt-ops");
    assert.equal(profile.deduplicateContext, true);
    assert.equal(profile.compactRetainedUserChars, 80_000);
    assert.equal(profile.maxToolResultChars, 0);
    assert.equal(profile.thinContextRetrieval, undefined);

    // Clearing fields drops undefined / null / empty strings
    const clearedSave = saveCustomPromptProfile(coreHome, {
      id: "opt-ops",
      name: "Opt Ops",
      baseProfile: "compact",
      exposeAsModel: true,
      deduplicateContext: false,
      compactRetainedUserChars: "",
      maxToolResultChars: null,
      thinContextRetrieval: undefined,
    });
    profile = clearedSave.snapshot.profiles.find(p => p.id === "opt-ops");
    assert.equal("deduplicateContext" in profile, false);
    assert.equal("compactRetainedUserChars" in profile, false);
    assert.equal("maxToolResultChars" in profile, false);
    assert.equal("thinContextRetrieval" in profile, false);

    // Direct JSON edits on disk are sanitized and clamped on read
    const filePath = getPromptProfilesFilePath(coreHome);
    fs.writeFileSync(filePath, JSON.stringify({
      version: 1,
      defaultProfileId: "opt-ops",
      profiles: [
        {
          id: "opt-ops",
          name: "Opt Ops",
          baseProfile: "compact",
          exposeAsModel: true,
          deduplicateContext: "yes",
          compactRetainedUserChars: -10,
          maxToolResultChars: 500_000,
          thinContextRetrieval: true,
        },
        {
          id: "opt-empty",
          name: "Opt Empty",
          baseProfile: "standard",
          exposeAsModel: false,
          deduplicateContext: null,
          compactRetainedUserChars: "",
          maxToolResultChars: null,
          thinContextRetrieval: false,
        },
      ],
    }, null, 2), "utf8");

    const reloaded = loadPromptProfilesSnapshot(coreHome);
    const reloadedOps = reloaded.profiles.find(p => p.id === "opt-ops");
    assert.equal(reloadedOps.deduplicateContext, undefined);
    assert.equal(reloadedOps.compactRetainedUserChars, 0);
    assert.equal(reloadedOps.maxToolResultChars, 200_000);
    assert.equal(reloadedOps.thinContextRetrieval, true);

    const reloadedEmpty = reloaded.profiles.find(p => p.id === "opt-empty");
    assert.equal("deduplicateContext" in reloadedEmpty, false);
    assert.equal("compactRetainedUserChars" in reloadedEmpty, false);
    assert.equal("maxToolResultChars" in reloadedEmpty, false);
    assert.equal("thinContextRetrieval" in reloadedEmpty, false);
  } finally {
    fs.rmSync(coreHome, { recursive: true, force: true });
  }
});
