const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const {
  SESSION_REFRESH_REMINDER_INTERVAL_MS,
  createStateStore,
  nextSessionRefreshReminderAt,
  validateManualAlertSettingsPatch,
  validateSidebarState,
} = require("../electron/state.cjs");

test("predictions and Temporary Chat start on and preserve an explicit opt-out after reopening", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "codex-prediction-state-"));
  const file = path.join(root, "state.json");
  try {
    const store = createStateStore(file);
    assert.equal(store.read().composerPredictionsEnabled, true);
    assert.equal(store.read().useTemporaryChats, true);
    store.update({ composerPredictionsEnabled: false, useTemporaryChats: false });
    assert.equal(createStateStore(file).read().composerPredictionsEnabled, false);
    assert.equal(createStateStore(file).read().useTemporaryChats, false);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("retired saved-chat settings are discarded while other launcher settings survive", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "codex-saved-chat-state-"));
  const file = path.join(root, "state.json");
  try {
    const original = { ...createStateStore(file).read(), language: "ja", composerPredictionsEnabled: false,
      experimentalFreshConversationPerTurn: true, autoStart: false };
    assert.equal(Object.hasOwn(original, "useSavedChats"), false);
    for (const useSavedChats of [undefined, false, true, "retired-value"]) {
      fs.writeFileSync(file, JSON.stringify({ ...original, useSavedChats }));
      const store = createStateStore(file);
      assert.deepEqual(store.read(), original);
      store.update({});
      assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), original);
    }
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("UTF-8 settings keep explicit choices with or without a byte order mark", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "codex-utf8-state-"));
  const file = path.join(root, "state.json");
  try {
    const expected = createStateStore(file).update({
      coreSetupComplete: true,
      autoStart: false,
      useTemporaryChats: false,
      browserInteractionMode: "manual",
      browserSmokeVersion: "6.1.14\uFEFF-test",
    });
    for (const prefix of ["", "\uFEFF"]) {
      const contents = prefix + JSON.stringify(expected);
      fs.writeFileSync(file, contents);
      assert.deepEqual(createStateStore(file).read(), expected);
      assert.equal(fs.readFileSync(file, "utf8"), contents);
    }
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("launcher state persists onboarding, language, and autostart atomically", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "codex-web-gpt-launcher-state-"));
  const file = path.join(root, "state.json");
  try {
    const store = createStateStore(file);
    assert.deepEqual(store.read(), {
      version: 1,
      language: null,
      onboardingComplete: false,
      githubOpened: false,
      xOpened: false,
      autoStart: true,
      keepRunningOnClose: true,
      showBrowserDuringTurns: true,
      maxBrowserTabs: 5,
      maxActiveManualTurns: 0,
      manualTabOpenCooldownSec: 0,
      multiRowBrowserTabs: false,
      confirmCloseBrowserTab: true,
      autoApproveToolCalls: false,
      browserInteractionMode: "automatic",
      experimentalBiggerContext: false,
      composerPredictionsEnabled: true,
      experimentalSkillAttachments: false,
      experimentalFreshConversationPerTurn: false,
      useTemporaryChats: true,
      zeroRiskProEnabled: false,
      manualSubmitTimerEnabled: true,
      manualSubmitTimeoutSec: 60,
      manualCompactionSubmitTimerEnabled: true,
      manualCompactionSubmitTimeoutSec: 120,
      autoCopyManualPrompt: true,
      unfinalizedDetectWebRequest: false,
      unfinalizedWebRequestGraceSec: 5,
      unfinalizedDetectSentStream: false,
      unfinalizedSentStreamGraceSec: 5,
      unfinalizedDetectMcpSilence: false,
      unfinalizedMcpSilenceSec: 90,
      unfinalizedOsNotification: true,
      unfinalizedPlaySound: false,
      tabIndicatorStyle: "vivid",
      tabPulseOnlyWhenAwaitingUser: true,
      taskbarAlertBadge: true,
      focusWindowOnManualTurn: true,
      browserSmokePassed: false,
      browserSmokeVersion: null,
      sidebarOpen: true,
      sidebarWidth: 252,
      mcpGuideStep: 0,
      sessionRefreshReminderAt: null,
      customTabTitles: {},
      tabTitleTemplate: "{project}: {prompt}",
      manualAlertsEnabled: false,
      manualAlertOnInitial: false,
      manualAlertOnCompaction: true,
      manualAlertOnPostCompaction: true,
      manualAlertOnRetained: true,
      manualAlertSoundPreset: "chime",
      manualAlertCustomSoundPath: null,
      manualAlertEventSounds: {},
      manualAlertMode: "repeat",
      manualAlertRepeatIntervalSec: 10,
      manualAlertConnectTimeoutSec: 60,
      manualAlertCompactionConnectTimeoutSec: 180,
      manualAlertOsNotification: true,
      manualAlertFlashFrame: false,
    });
    store.update({
      language: "zh-CN",
      onboardingComplete: true,
      keepRunningOnClose: false,
      browserSmokePassed: true,
      browserSmokeVersion: "0.2.0",
    });
    assert.deepEqual(createStateStore(file).read(), {
      version: 1,
      language: "zh-CN",
      onboardingComplete: true,
      githubOpened: false,
      xOpened: false,
      autoStart: true,
      keepRunningOnClose: false,
      showBrowserDuringTurns: true,
      maxBrowserTabs: 5,
      maxActiveManualTurns: 0,
      manualTabOpenCooldownSec: 0,
      multiRowBrowserTabs: false,
      confirmCloseBrowserTab: true,
      autoApproveToolCalls: false,
      browserInteractionMode: "automatic",
      experimentalBiggerContext: false,
      composerPredictionsEnabled: true,
      experimentalSkillAttachments: false,
      experimentalFreshConversationPerTurn: false,
      useTemporaryChats: true,
      zeroRiskProEnabled: false,
      manualSubmitTimerEnabled: true,
      manualSubmitTimeoutSec: 60,
      manualCompactionSubmitTimerEnabled: true,
      manualCompactionSubmitTimeoutSec: 120,
      autoCopyManualPrompt: true,
      unfinalizedDetectWebRequest: false,
      unfinalizedWebRequestGraceSec: 5,
      unfinalizedDetectSentStream: false,
      unfinalizedSentStreamGraceSec: 5,
      unfinalizedDetectMcpSilence: false,
      unfinalizedMcpSilenceSec: 90,
      unfinalizedOsNotification: true,
      unfinalizedPlaySound: false,
      tabIndicatorStyle: "vivid",
      tabPulseOnlyWhenAwaitingUser: true,
      taskbarAlertBadge: true,
      focusWindowOnManualTurn: true,
      browserSmokePassed: true,
      browserSmokeVersion: "0.2.0",
      sidebarOpen: true,
      sidebarWidth: 252,
      mcpGuideStep: 0,
      sessionRefreshReminderAt: null,
      customTabTitles: {},
      tabTitleTemplate: "{project}: {prompt}",
      manualAlertsEnabled: false,
      manualAlertOnInitial: false,
      manualAlertOnCompaction: true,
      manualAlertOnPostCompaction: true,
      manualAlertOnRetained: true,
      manualAlertSoundPreset: "chime",
      manualAlertCustomSoundPath: null,
      manualAlertEventSounds: {},
      manualAlertMode: "repeat",
      manualAlertRepeatIntervalSec: 10,
      manualAlertConnectTimeoutSec: 60,
      manualAlertCompactionConnectTimeoutSec: 180,
      manualAlertOsNotification: true,
      manualAlertFlashFrame: false,
    });
    if (process.platform !== "win32") assert.equal(fs.statSync(file).mode & 0o077, 0);
    assert.equal(fs.readdirSync(root).some(name => name.includes(".tmp-")), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("sidebar state accepts only bounded native shell dimensions", () => {
  assert.deepEqual(validateSidebarState({ open: false, width: 300.4 }), {
    sidebarOpen: false,
    sidebarWidth: 300,
  });
  assert.throws(() => validateSidebarState({ open: "yes", width: 300 }), /invalid/);
  assert.throws(() => validateSidebarState({ open: true, width: 100 }), /between 240 and 420/);
  assert.throws(() => validateSidebarState({ open: true, width: 900 }), /between 240 and 420/);
});

test("every supported launcher language survives a state update and reload", () => {
  const languages = require("../electron/languages.json");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "codex-web-gpt-locale-state-"));
  const file = path.join(root, "state.json");
  try {
    for (const language of Object.keys(languages)) {
      const store = createStateStore(file);
      store.update({ language, onboardingComplete: true });
      assert.equal(createStateStore(file).read().language, language);
      assert.equal(createStateStore(file).read().onboardingComplete, true);
    }
    for (const language of ["__proto__", "constructor", "unknown", [], {}]) {
      fs.writeFileSync(file, JSON.stringify({ version: 1, language, onboardingComplete: true }));
      const state = createStateStore(file).read();
      assert.equal(state.language, null);
      assert.equal(state.onboardingComplete, true);
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("persisted sidebar corruption is repaired without changing the rest of launcher state", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "codex-web-gpt-sidebar-state-"));
  const file = path.join(root, "state.json");
  try {
    fs.writeFileSync(file, JSON.stringify({
      version: 1,
      language: "zh-CN",
      onboardingComplete: "yes",
      autoStart: "yes",
      experimentalFreshConversationPerTurn: "true",
      bridgeEnabled: false,
      browserSmokePassed: "yes",
      browserSmokeVersion: { invalid: true },
      sidebarOpen: "yes",
      sidebarWidth: 900,
      mcpGuideStep: 99,
      sessionRefreshReminderAt: "not-a-date",
      coreSetupComplete: "yes",
    }));
    assert.deepEqual(createStateStore(file).read(), {
      version: 1,
      language: "zh-CN",
      onboardingComplete: false,
      githubOpened: false,
      xOpened: false,
      autoStart: true,
      keepRunningOnClose: true,
      showBrowserDuringTurns: true,
      maxBrowserTabs: 5,
      maxActiveManualTurns: 0,
      manualTabOpenCooldownSec: 0,
      multiRowBrowserTabs: false,
      confirmCloseBrowserTab: true,
      autoApproveToolCalls: false,
      browserInteractionMode: "automatic",
      experimentalBiggerContext: false,
      composerPredictionsEnabled: true,
      experimentalSkillAttachments: false,
      experimentalFreshConversationPerTurn: false,
      useTemporaryChats: true,
      zeroRiskProEnabled: false,
      manualSubmitTimerEnabled: true,
      manualSubmitTimeoutSec: 60,
      manualCompactionSubmitTimerEnabled: true,
      manualCompactionSubmitTimeoutSec: 120,
      autoCopyManualPrompt: true,
      unfinalizedDetectWebRequest: false,
      unfinalizedWebRequestGraceSec: 5,
      unfinalizedDetectSentStream: false,
      unfinalizedSentStreamGraceSec: 5,
      unfinalizedDetectMcpSilence: false,
      unfinalizedMcpSilenceSec: 90,
      unfinalizedOsNotification: true,
      unfinalizedPlaySound: false,
      tabIndicatorStyle: "vivid",
      tabPulseOnlyWhenAwaitingUser: true,
      taskbarAlertBadge: true,
      focusWindowOnManualTurn: true,
      browserSmokePassed: false,
      browserSmokeVersion: null,
      sidebarOpen: true,
      sidebarWidth: 252,
      mcpGuideStep: 0,
      sessionRefreshReminderAt: null,
      customTabTitles: {},
      tabTitleTemplate: "{project}: {prompt}",
      manualAlertsEnabled: false,
      manualAlertOnInitial: false,
      manualAlertOnCompaction: true,
      manualAlertOnPostCompaction: true,
      manualAlertOnRetained: true,
      manualAlertSoundPreset: "chime",
      manualAlertCustomSoundPath: null,
      manualAlertEventSounds: {},
      manualAlertMode: "repeat",
      manualAlertRepeatIntervalSec: 10,
      manualAlertConnectTimeoutSec: 60,
      manualAlertCompactionConnectTimeoutSec: 180,
      manualAlertOsNotification: true,
      manualAlertFlashFrame: false,
    });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("browser interaction defaults to Automatic and preserves a completed onboarding choice", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "codex-web-gpt-interaction-state-"));
  const file = path.join(root, "state.json");
  try {
    const store = createStateStore(file);
    assert.equal(store.read().browserInteractionMode, "automatic");
    store.update({ browserInteractionMode: "manual", onboardingComplete: true });
    assert.equal(createStateStore(file).read().browserInteractionMode, "manual");
    assert.equal(createStateStore(file).read().zeroRiskProEnabled, false);
    store.update({ coreSetupComplete: true, zeroRiskProEnabled: true, experimentalFreshConversationPerTurn: true });
    assert.equal(createStateStore(file).read().zeroRiskProEnabled, true);
    assert.equal(createStateStore(file).read().experimentalFreshConversationPerTurn, true);
    store.update({ browserInteractionMode: "automatic" });
    assert.equal(createStateStore(file).read().experimentalFreshConversationPerTurn, true);
    fs.writeFileSync(file, JSON.stringify({
      version: 1,
      browserInteractionMode: "manual",
      zeroRiskProEnabled: true,
    }));
    assert.equal(createStateStore(file).read().browserInteractionMode, "automatic");
    assert.equal(createStateStore(file).read().zeroRiskProEnabled, false);
    fs.writeFileSync(file, JSON.stringify({
      version: 1,
      onboardingComplete: true,
      browserInteractionMode: "manual",
    }));
    assert.equal(createStateStore(file).read().browserInteractionMode, "manual");
    fs.writeFileSync(file, JSON.stringify({ version: 1, browserInteractionMode: "unsafe" }));
    assert.equal(createStateStore(file).read().browserInteractionMode, "automatic");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("unfinalized turn detection settings validate booleans and clamp integer timeouts", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "codex-unfinalized-state-"));
  const file = path.join(root, "state.json");
  try {
    const defaults = createStateStore(file).read();
    assert.equal(defaults.unfinalizedDetectWebRequest, false);
    assert.equal(defaults.unfinalizedWebRequestGraceSec, 5);
    assert.equal(defaults.unfinalizedDetectMcpSilence, false);
    assert.equal(defaults.unfinalizedMcpSilenceSec, 90);
    assert.equal(defaults.unfinalizedOsNotification, true);
    assert.equal(defaults.unfinalizedPlaySound, false);

    fs.writeFileSync(file, JSON.stringify({
      ...defaults,
      unfinalizedDetectWebRequest: "yes",
      unfinalizedWebRequestGraceSec: 0,
      unfinalizedDetectMcpSilence: 1,
      unfinalizedMcpSilenceSec: 9999,
      unfinalizedOsNotification: null,
    }));
    const clamped = createStateStore(file).read();
    assert.equal(clamped.unfinalizedDetectWebRequest, false);
    assert.equal(clamped.unfinalizedWebRequestGraceSec, 1);
    assert.equal(clamped.unfinalizedDetectMcpSilence, false);
    assert.equal(clamped.unfinalizedMcpSilenceSec, 1800);
    assert.equal(clamped.unfinalizedOsNotification, true);

    fs.writeFileSync(file, JSON.stringify({
      ...defaults,
      unfinalizedWebRequestGraceSec: 999,
      unfinalizedMcpSilenceSec: 2,
    }));
    const bounded = createStateStore(file).read();
    assert.equal(bounded.unfinalizedWebRequestGraceSec, 120);
    assert.equal(bounded.unfinalizedMcpSilenceSec, 15);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("session refresh reminders are deferred by exactly 48 hours", () => {
  const now = Date.UTC(2026, 7, 5, 12, 0, 0);
  assert.equal(SESSION_REFRESH_REMINDER_INTERVAL_MS, 48 * 60 * 60 * 1000);
  assert.equal(nextSessionRefreshReminderAt(now), "2026-08-07T12:00:00.000Z");
  assert.throws(() => nextSessionRefreshReminderAt(Number.NaN), /must be finite/);
});

test("manual timer and auto-copy settings validate, clamp, and persist across reloads", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "codex-manual-timer-state-"));
  const file = path.join(root, "state.json");
  try {
    const store = createStateStore(file);
    assert.equal(store.read().manualSubmitTimerEnabled, true);
    assert.equal(store.read().manualSubmitTimeoutSec, 60);
    assert.equal(store.read().manualCompactionSubmitTimerEnabled, true);
    assert.equal(store.read().manualCompactionSubmitTimeoutSec, 120);
    assert.equal(store.read().autoCopyManualPrompt, true);

    store.update({
      manualSubmitTimerEnabled: false,
      manualSubmitTimeoutSec: 90,
      manualCompactionSubmitTimerEnabled: false,
      manualCompactionSubmitTimeoutSec: 300,
      autoCopyManualPrompt: false,
    });
    const reloaded = createStateStore(file).read();
    assert.equal(reloaded.manualSubmitTimerEnabled, false);
    assert.equal(reloaded.manualSubmitTimeoutSec, 90);
    assert.equal(reloaded.manualCompactionSubmitTimerEnabled, false);
    assert.equal(reloaded.manualCompactionSubmitTimeoutSec, 300);
    assert.equal(reloaded.autoCopyManualPrompt, false);

    fs.writeFileSync(file, JSON.stringify({
      version: 1,
      manualSubmitTimerEnabled: "yes",
      manualSubmitTimeoutSec: 1,
      manualCompactionSubmitTimerEnabled: 0,
      manualCompactionSubmitTimeoutSec: 9999.6,
      autoCopyManualPrompt: null,
    }));
    const clamped = createStateStore(file).read();
    assert.equal(clamped.manualSubmitTimerEnabled, true);
    assert.equal(clamped.manualSubmitTimeoutSec, 5);
    assert.equal(clamped.manualCompactionSubmitTimerEnabled, true);
    assert.equal(clamped.manualCompactionSubmitTimeoutSec, 3600);
    assert.equal(clamped.autoCopyManualPrompt, true);

    fs.writeFileSync(file, JSON.stringify({
      version: 1,
      manualSubmitTimeoutSec: "fast",
      manualCompactionSubmitTimeoutSec: null,
    }));
    const fallback = createStateStore(file).read();
    assert.equal(fallback.manualSubmitTimeoutSec, 60);
    assert.equal(fallback.manualCompactionSubmitTimeoutSec, 120);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("maxBrowserTabs defaults to 5 and clamps persisted values to 1..20", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "codex-max-tabs-state-"));
  const file = path.join(root, "state.json");
  try {
    assert.equal(createStateStore(file).read().maxBrowserTabs, 5);
    for (const [raw, expected] of [
      [0, 1],
      [-4, 1],
      [1, 1],
      [7, 7],
      [20, 20],
      [99, 20],
      [3.6, 4],
      ["invalid", 5],
      [null, 5],
    ]) {
      fs.writeFileSync(file, JSON.stringify({ version: 1, maxBrowserTabs: raw }));
      assert.equal(createStateStore(file).read().maxBrowserTabs, expected);
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("maxActiveManualTurns defaults to 0 and clamps persisted values to 0..12", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "codex-max-active-manual-state-"));
  const file = path.join(root, "state.json");
  try {
    assert.equal(createStateStore(file).read().maxActiveManualTurns, 0);
    for (const [raw, expected] of [
      [-3, 0],
      [0, 0],
      [1, 1],
      [6, 6],
      [12, 12],
      [99, 12],
      [3.6, 4],
      ["invalid", 0],
      [null, 0],
    ]) {
      fs.writeFileSync(file, JSON.stringify({ version: 1, maxActiveManualTurns: raw }));
      assert.equal(createStateStore(file).read().maxActiveManualTurns, expected);
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("custom tab titles are trimmed, bounded to 100 chars, and pruned to 200 entries", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "codex-web-gpt-custom-titles-"));
  const file = path.join(root, "state.json");
  try {
    fs.writeFileSync(file, JSON.stringify({
      version: 1,
      customTabTitles: ["not-an-object"],
    }));
    assert.deepEqual(createStateStore(file).read().customTabTitles, {});

    const many = {};
    for (let index = 0; index < 205; index += 1) {
      many[`conv-${index}`] = `  Thread ${index}  `;
    }
    many.empty = "   ";
    many.nonString = 42;
    many.long = `  ${"x".repeat(120)}  `;

    const store = createStateStore(file);
    const updated = store.update({ customTabTitles: many });
    const keys = Object.keys(updated.customTabTitles);
    assert.equal(keys.length, 200);
    assert.equal(Object.hasOwn(updated.customTabTitles, "empty"), false);
    assert.equal(Object.hasOwn(updated.customTabTitles, "nonString"), false);
    assert.equal(Object.hasOwn(updated.customTabTitles, "conv-0"), false);
    assert.equal(Object.hasOwn(updated.customTabTitles, "conv-6"), true);
    assert.equal(updated.customTabTitles["conv-6"], "Thread 6");
    assert.equal(updated.customTabTitles.long, "x".repeat(100));
    assert.deepEqual(createStateStore(file).read().customTabTitles, updated.customTabTitles);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("manual alert settings default, clamp bounds, and repair invalid persisted values", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "codex-web-gpt-alert-state-"));
  const file = path.join(root, "state.json");
  try {
    const store = createStateStore(file);
    const initial = store.read();
    assert.equal(initial.manualAlertsEnabled, false);
    assert.equal(initial.manualAlertOnInitial, false);
    assert.equal(initial.manualAlertOnCompaction, true);
    assert.equal(initial.manualAlertOnPostCompaction, true);
    assert.equal(initial.manualAlertOnRetained, true);
    assert.equal(initial.manualAlertSoundPreset, "chime");
    assert.equal(initial.manualAlertCustomSoundPath, null);
    assert.equal(initial.manualAlertMode, "repeat");
    assert.equal(initial.manualAlertRepeatIntervalSec, 10);
    assert.equal(initial.manualAlertConnectTimeoutSec, 60);
    assert.equal(initial.manualAlertOsNotification, true);
    assert.equal(initial.manualAlertFlashFrame, false);
    assert.deepEqual(initial.manualAlertEventSounds, {});

    const validated = validateManualAlertSettingsPatch({
      manualAlertsEnabled: true,
      manualAlertOnInitial: true,
      manualAlertSoundPreset: "bell",
      manualAlertMode: "continuous",
      manualAlertRepeatIntervalSec: 1,
      manualAlertConnectTimeoutSec: 999,
      manualAlertFlashFrame: true,
      manualAlertEventSounds: {
        unfinalized: { preset: "pulse", customSoundPath: null },
        initial: { preset: "default", customSoundPath: null },
      },
    });
    assert.deepEqual(validated, {
      manualAlertsEnabled: true,
      manualAlertOnInitial: true,
      manualAlertSoundPreset: "bell",
      manualAlertMode: "continuous",
      manualAlertRepeatIntervalSec: 2,
      manualAlertConnectTimeoutSec: 300,
      manualAlertFlashFrame: true,
      manualAlertEventSounds: {
        unfinalized: { preset: "pulse", customSoundPath: null },
      },
    });
    assert.throws(() => validateManualAlertSettingsPatch({
      manualAlertEventSounds: { bogus: { preset: "bell", customSoundPath: null } },
    }), /Invalid manual alert event key/);
    store.update(validated);
    const reloaded = createStateStore(file).read();
    assert.equal(reloaded.manualAlertsEnabled, true);
    assert.equal(reloaded.manualAlertRepeatIntervalSec, 2);
    assert.equal(reloaded.manualAlertConnectTimeoutSec, 300);
    assert.equal(reloaded.manualAlertSoundPreset, "bell");

    assert.throws(() => validateManualAlertSettingsPatch({ manualAlertSoundPreset: "invalid" }), /preset/i);
    assert.throws(() => validateManualAlertSettingsPatch({ manualAlertMode: "forever" }), /mode/i);
    assert.throws(() => validateManualAlertSettingsPatch({ manualAlertsEnabled: "yes" }), /boolean/i);

    fs.writeFileSync(file, JSON.stringify({
      version: 1,
      manualAlertsEnabled: "yes",
      manualAlertSoundPreset: "nope",
      manualAlertCustomSoundPath: "",
      manualAlertMode: "bad",
      manualAlertRepeatIntervalSec: 999,
      manualAlertConnectTimeoutSec: 1,
    }));
    const repaired = createStateStore(file).read();
    assert.equal(repaired.manualAlertsEnabled, false);
    assert.equal(repaired.manualAlertSoundPreset, "chime");
    assert.equal(repaired.manualAlertCustomSoundPath, null);
    assert.equal(repaired.manualAlertMode, "repeat");
    assert.equal(repaired.manualAlertRepeatIntervalSec, 300);
    assert.equal(repaired.manualAlertConnectTimeoutSec, 5);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("compaction connect timeout, sent-stream detection, phase indicator, badge, and focus settings default and clamp", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "codex-web-gpt-new-settings-"));
  const file = path.join(root, "state.json");
  try {
    const store = createStateStore(file);
    const initial = store.read();
    assert.equal(initial.manualAlertCompactionConnectTimeoutSec, 180);
    assert.equal(initial.unfinalizedDetectSentStream, false);
    assert.equal(initial.unfinalizedSentStreamGraceSec, 5);
    assert.equal(initial.tabIndicatorStyle, "vivid");
    assert.equal(initial.tabPulseOnlyWhenAwaitingUser, true);
    assert.equal(initial.taskbarAlertBadge, true);
    assert.equal(initial.focusWindowOnManualTurn, true);

    const validated = validateManualAlertSettingsPatch({
      manualAlertCompactionConnectTimeoutSec: 999,
    });
    assert.deepEqual(validated, { manualAlertCompactionConnectTimeoutSec: 600 });
    assert.throws(
      () => validateManualAlertSettingsPatch({ manualAlertCompactionConnectTimeoutSec: Number.NaN }),
      /Invalid manual alert compaction connect timeout/,
    );

    fs.writeFileSync(file, JSON.stringify({
      version: 1,
      manualAlertCompactionConnectTimeoutSec: 2,
      unfinalizedDetectSentStream: "yes",
      unfinalizedSentStreamGraceSec: 999,
      tabIndicatorStyle: "neon",
      tabPulseOnlyWhenAwaitingUser: 0,
      taskbarAlertBadge: "no",
      focusWindowOnManualTurn: null,
    }));
    const repaired = createStateStore(file).read();
    assert.equal(repaired.manualAlertCompactionConnectTimeoutSec, 5);
    assert.equal(repaired.unfinalizedDetectSentStream, false);
    assert.equal(repaired.unfinalizedSentStreamGraceSec, 120);
    assert.equal(repaired.tabIndicatorStyle, "vivid");
    assert.equal(repaired.tabPulseOnlyWhenAwaitingUser, true);
    assert.equal(repaired.taskbarAlertBadge, true);
    assert.equal(repaired.focusWindowOnManualTurn, true);

    store.update({
      tabIndicatorStyle: "minimal",
      tabPulseOnlyWhenAwaitingUser: false,
      taskbarAlertBadge: false,
      focusWindowOnManualTurn: false,
      unfinalizedDetectSentStream: true,
      unfinalizedSentStreamGraceSec: 12,
      manualAlertCompactionConnectTimeoutSec: 240,
    });
    const reloaded = createStateStore(file).read();
    assert.equal(reloaded.tabIndicatorStyle, "minimal");
    assert.equal(reloaded.tabPulseOnlyWhenAwaitingUser, false);
    assert.equal(reloaded.taskbarAlertBadge, false);
    assert.equal(reloaded.focusWindowOnManualTurn, false);
    assert.equal(reloaded.unfinalizedDetectSentStream, true);
    assert.equal(reloaded.unfinalizedSentStreamGraceSec, 12);
    assert.equal(reloaded.manualAlertCompactionConnectTimeoutSec, 240);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("multiRowBrowserTabs defaults to false, persists boolean updates, and repairs invalid values", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "codex-web-gpt-multirow-"));
  const file = path.join(root, "state.json");
  try {
    const store = createStateStore(file);
    assert.equal(store.read().multiRowBrowserTabs, false);
    assert.equal(store.update({ multiRowBrowserTabs: true }).multiRowBrowserTabs, true);
    assert.equal(createStateStore(file).read().multiRowBrowserTabs, true);

    fs.writeFileSync(file, JSON.stringify({ version: 1, multiRowBrowserTabs: "yes" }));
    assert.equal(createStateStore(file).read().multiRowBrowserTabs, false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("tabTitleTemplate defaults, trims to 120 chars, allows empty string, and repairs non-strings", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "codex-web-gpt-title-template-"));
  const file = path.join(root, "state.json");
  try {
    const store = createStateStore(file);
    assert.equal(store.read().tabTitleTemplate, "{project}: {prompt}");

    const longTemplate = `  ${"x".repeat(150)}  `;
    const updated = store.update({ tabTitleTemplate: longTemplate });
    assert.equal(updated.tabTitleTemplate, "x".repeat(120));
    assert.equal(createStateStore(file).read().tabTitleTemplate, "x".repeat(120));

    store.update({ tabTitleTemplate: "   " });
    assert.equal(createStateStore(file).read().tabTitleTemplate, "");

    fs.writeFileSync(file, JSON.stringify({ version: 1, tabTitleTemplate: 42 }));
    assert.equal(createStateStore(file).read().tabTitleTemplate, "{project}: {prompt}");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("manualTabOpenCooldownSec defaults to 0 and clamps persisted values to 0..120", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "codex-manual-cooldown-state-"));
  const file = path.join(root, "state.json");
  try {
    assert.equal(createStateStore(file).read().manualTabOpenCooldownSec, 0);
    for (const [raw, expected] of [
      [-5, 0],
      [0, 0],
      [15, 15],
      [120, 120],
      [999, 120],
      [4.6, 5],
      ["invalid", 0],
      [null, 0],
    ]) {
      fs.writeFileSync(file, JSON.stringify({ version: 1, manualTabOpenCooldownSec: raw }));
      assert.equal(createStateStore(file).read().manualTabOpenCooldownSec, expected);
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("confirmCloseBrowserTab defaults to true, persists false, and repairs non-booleans", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "codex-web-gpt-confirm-close-"));
  const file = path.join(root, "state.json");
  try {
    const store = createStateStore(file);
    assert.equal(store.read().confirmCloseBrowserTab, true);
    assert.equal(store.update({ confirmCloseBrowserTab: false }).confirmCloseBrowserTab, false);
    assert.equal(createStateStore(file).read().confirmCloseBrowserTab, false);

    fs.writeFileSync(file, JSON.stringify({ version: 1, confirmCloseBrowserTab: "no" }));
    assert.equal(createStateStore(file).read().confirmCloseBrowserTab, true);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
