const languages = require("./languages.json");
const fs = require("node:fs");
const { writePrivateFileAtomic } = require("./atomic-file.cjs");
const SIDEBAR_MIN_WIDTH = 240;
const SIDEBAR_MAX_WIDTH = 420;
const MANUAL_TIMEOUT_MIN_SEC = 5;
const MANUAL_TIMEOUT_MAX_SEC = 3600;
const MIN_BROWSER_TABS = 1;
const MAX_BROWSER_TABS = 12;
const DEFAULT_MAX_BROWSER_TABS = 5;
const MAX_CUSTOM_TAB_TITLE_LENGTH = 100;
const MAX_CUSTOM_TAB_TITLES = 200;
const SESSION_REFRESH_REMINDER_INTERVAL_MS = 48 * 60 * 60 * 1000;

function clampManualTimeoutSec(value) {
  return Math.min(MANUAL_TIMEOUT_MAX_SEC, Math.max(MANUAL_TIMEOUT_MIN_SEC, Math.round(value)));
}

const DEFAULT_STATE = Object.freeze({
  version: 1,
  language: null,
  onboardingComplete: false,
  githubOpened: false,
  xOpened: false,
  autoStart: true,
  keepRunningOnClose: true,
  showBrowserDuringTurns: true,
  maxBrowserTabs: DEFAULT_MAX_BROWSER_TABS,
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
  browserSmokePassed: false,
  browserSmokeVersion: null,
  sidebarOpen: true,
  sidebarWidth: 252,
  mcpGuideStep: 0,
  sessionRefreshReminderAt: null,
  customTabTitles: Object.freeze({}),
});

function normalizeMaxBrowserTabs(value) {
  if (typeof value !== "number" || !Number.isFinite(value)) return DEFAULT_MAX_BROWSER_TABS;
  return Math.min(MAX_BROWSER_TABS, Math.max(MIN_BROWSER_TABS, Math.round(value)));
}

function sanitizeCustomTabTitles(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const entries = [];
  for (const [key, value] of Object.entries(raw)) {
    if (typeof key !== "string" || !key || typeof value !== "string") continue;
    const trimmed = value.trim().slice(0, MAX_CUSTOM_TAB_TITLE_LENGTH).trim();
    if (!trimmed) continue;
    entries.push([key, trimmed]);
  }
  if (entries.length > MAX_CUSTOM_TAB_TITLES) {
    return Object.fromEntries(entries.slice(-MAX_CUSTOM_TAB_TITLES));
  }
  return Object.fromEntries(entries);
}

function nextSessionRefreshReminderAt(now = Date.now()) {
  if (!Number.isFinite(now)) throw new Error("Session refresh reminder time must be finite");
  return new Date(now + SESSION_REFRESH_REMINDER_INTERVAL_MS).toISOString();
}

function readState(filePath) {
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, "utf8").replace(/^\uFEFF/, ""));
    if (!parsed || parsed.version !== 1) return { ...DEFAULT_STATE, customTabTitles: {} };
    const state = { ...DEFAULT_STATE, ...parsed };
    delete state.bridgeEnabled;
    delete state.useSavedChats;
    if (state.language !== null && (typeof state.language !== "string" || !Object.hasOwn(languages, state.language))) {
      state.language = DEFAULT_STATE.language;
    }
    for (const key of [
      "onboardingComplete",
      "githubOpened",
      "xOpened",
      "autoStart",
      "keepRunningOnClose",
      "showBrowserDuringTurns",
      "autoApproveToolCalls",
      "experimentalBiggerContext",
      "composerPredictionsEnabled",
      "experimentalSkillAttachments",
      "experimentalFreshConversationPerTurn",
      "useTemporaryChats",
      "zeroRiskProEnabled",
      "manualSubmitTimerEnabled",
      "manualCompactionSubmitTimerEnabled",
      "autoCopyManualPrompt",
      "browserSmokePassed",
      "sidebarOpen",
    ]) {
      if (typeof state[key] !== "boolean") state[key] = DEFAULT_STATE[key];
    }
    for (const key of ["manualSubmitTimeoutSec", "manualCompactionSubmitTimeoutSec"]) {
      state[key] = typeof state[key] === "number" && Number.isFinite(state[key])
        ? clampManualTimeoutSec(state[key])
        : DEFAULT_STATE[key];
    }
    if (state.browserInteractionMode !== "automatic" && state.browserInteractionMode !== "manual") {
      state.browserInteractionMode = DEFAULT_STATE.browserInteractionMode;
    }
    if (state.coreSetupComplete !== true) {
      if (state.onboardingComplete !== true) state.browserInteractionMode = "automatic";
      state.zeroRiskProEnabled = false;
    }
    if (state.browserSmokeVersion !== null
      && (typeof state.browserSmokeVersion !== "string" || state.browserSmokeVersion.length > 128)) {
      state.browserSmokeVersion = DEFAULT_STATE.browserSmokeVersion;
    }
    if (!Number.isFinite(state.sidebarWidth)
      || state.sidebarWidth < SIDEBAR_MIN_WIDTH
      || state.sidebarWidth > SIDEBAR_MAX_WIDTH) {
      state.sidebarWidth = DEFAULT_STATE.sidebarWidth;
    }
    if (!Number.isInteger(state.mcpGuideStep) || state.mcpGuideStep < 0 || state.mcpGuideStep > 2) {
      state.mcpGuideStep = DEFAULT_STATE.mcpGuideStep;
    }
    state.maxBrowserTabs = normalizeMaxBrowserTabs(state.maxBrowserTabs);
    if (state.sessionRefreshReminderAt !== null
      && (typeof state.sessionRefreshReminderAt !== "string"
        || !Number.isFinite(Date.parse(state.sessionRefreshReminderAt)))) {
      state.sessionRefreshReminderAt = DEFAULT_STATE.sessionRefreshReminderAt;
    }
    for (const key of [
      "coreSetupComplete",
      "codexCatalogVerified",
      "mcpSetupComplete",
      "mcpRuntimeInstalled",
      "codexRestartRequired",
    ]) {
      if (state[key] !== undefined && typeof state[key] !== "boolean") delete state[key];
    }
    state.customTabTitles = sanitizeCustomTabTitles(state.customTabTitles);
    return state;
  } catch {
    return { ...DEFAULT_STATE, customTabTitles: {} };
  }
}

function writeState(filePath, state) {
  writePrivateFileAtomic(filePath, `${JSON.stringify(state, null, 2)}\n`);
}

function validateSidebarState(value) {
  if (!value || typeof value !== "object" || typeof value.open !== "boolean") {
    throw new Error("Sidebar state is invalid");
  }
  if (!Number.isFinite(value.width) || value.width < SIDEBAR_MIN_WIDTH || value.width > SIDEBAR_MAX_WIDTH) {
    throw new Error(`Sidebar width must be between ${SIDEBAR_MIN_WIDTH} and ${SIDEBAR_MAX_WIDTH}`);
  }
  return { sidebarOpen: value.open, sidebarWidth: Math.round(value.width) };
}

function createStateStore(filePath) {
  let state = readState(filePath);
  return {
    read() {
      return structuredClone(state);
    },
    update(patch) {
      const next = { ...state, ...patch, version: 1 };
      if (patch && Object.hasOwn(patch, "customTabTitles")) {
        next.customTabTitles = sanitizeCustomTabTitles(patch.customTabTitles);
      }
      writeState(filePath, next);
      state = next;
      return structuredClone(next);
    },
  };
}

module.exports = {
  DEFAULT_MAX_BROWSER_TABS,
  MANUAL_TIMEOUT_MAX_SEC,
  MANUAL_TIMEOUT_MIN_SEC,
  MAX_BROWSER_TABS,
  MIN_BROWSER_TABS,
  SESSION_REFRESH_REMINDER_INTERVAL_MS,
  SIDEBAR_MAX_WIDTH,
  SIDEBAR_MIN_WIDTH,
  clampManualTimeoutSec,
  createStateStore,
  nextSessionRefreshReminderAt,
  normalizeMaxBrowserTabs,
  validateSidebarState,
};
