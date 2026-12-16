const languages = require("./languages.json");
const fs = require("node:fs");
const { writePrivateFileAtomic } = require("./atomic-file.cjs");
const SIDEBAR_MIN_WIDTH = 240;
const SIDEBAR_MAX_WIDTH = 420;
const MANUAL_TIMEOUT_MIN_SEC = 5;
const MANUAL_TIMEOUT_MAX_SEC = 3600;
const MIN_BROWSER_TABS = 1;
const MAX_BROWSER_TABS = 20;
const DEFAULT_MAX_BROWSER_TABS = 5;
const MIN_ACTIVE_MANUAL_TURNS = 0;
const MAX_ACTIVE_MANUAL_TURNS = 12;
const DEFAULT_MAX_ACTIVE_MANUAL_TURNS = 0;
const MANUAL_TAB_OPEN_COOLDOWN_MIN_SEC = 0;
const MANUAL_TAB_OPEN_COOLDOWN_MAX_SEC = 120;
const DEFAULT_MANUAL_TAB_OPEN_COOLDOWN_SEC = 0;
const MAX_CUSTOM_TAB_TITLE_LENGTH = 100;
const MAX_CUSTOM_TAB_TITLES = 200;
const DEFAULT_TAB_TITLE_TEMPLATE = "{project}: {prompt}";
const MAX_TAB_TITLE_TEMPLATE_LENGTH = 120;
const SESSION_REFRESH_REMINDER_INTERVAL_MS = 48 * 60 * 60 * 1000;
const MANUAL_ALERT_SOUND_PRESETS = new Set(["chime", "double-beep", "bell", "pulse", "custom"]);
const MANUAL_ALERT_EVENT_KEYS = new Set([
  "initial",
  "retained",
  "compaction",
  "post-compaction",
  "connect-warning",
  "unfinalized",
]);
const MANUAL_ALERT_EVENT_SOUND_PRESETS = new Set(["default", ...MANUAL_ALERT_SOUND_PRESETS]);
const MANUAL_ALERT_MODES = new Set(["once", "repeat", "continuous"]);
const MANUAL_ALERT_REPEAT_MIN_SEC = 2;
const MANUAL_ALERT_REPEAT_MAX_SEC = 300;
const MANUAL_ALERT_CONNECT_TIMEOUT_MIN_SEC = 5;
const MANUAL_ALERT_CONNECT_TIMEOUT_MAX_SEC = 300;
const MANUAL_ALERT_COMPACTION_CONNECT_TIMEOUT_MIN_SEC = 5;
const MANUAL_ALERT_COMPACTION_CONNECT_TIMEOUT_MAX_SEC = 600;
const UNFINALIZED_WEB_REQUEST_GRACE_MIN_SEC = 1;
const UNFINALIZED_WEB_REQUEST_GRACE_MAX_SEC = 120;
const UNFINALIZED_SENT_STREAM_GRACE_MIN_SEC = 1;
const UNFINALIZED_SENT_STREAM_GRACE_MAX_SEC = 120;
const UNFINALIZED_MCP_SILENCE_MIN_SEC = 15;
const UNFINALIZED_MCP_SILENCE_MAX_SEC = 1800;
const TAB_INDICATOR_STYLES = new Set(["minimal", "vivid"]);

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
  maxActiveManualTurns: DEFAULT_MAX_ACTIVE_MANUAL_TURNS,
  manualTabOpenCooldownSec: DEFAULT_MANUAL_TAB_OPEN_COOLDOWN_SEC,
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
  customTabTitles: Object.freeze({}),
  tabTitleTemplate: DEFAULT_TAB_TITLE_TEMPLATE,
  manualAlertsEnabled: false,
  manualAlertOnInitial: false,
  manualAlertOnCompaction: true,
  manualAlertOnPostCompaction: true,
  manualAlertOnRetained: true,
  manualAlertSoundPreset: "chime",
  manualAlertCustomSoundPath: null,
  manualAlertEventSounds: Object.freeze({}),
  manualAlertMode: "repeat",
  manualAlertRepeatIntervalSec: 10,
  manualAlertConnectTimeoutSec: 60,
  manualAlertCompactionConnectTimeoutSec: 180,
  manualAlertOsNotification: true,
  manualAlertFlashFrame: false,
});

function sanitizeManualAlertEventSounds(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const result = {};
  for (const [eventKey, entry] of Object.entries(raw)) {
    if (!MANUAL_ALERT_EVENT_KEYS.has(eventKey)) continue;
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const preset = MANUAL_ALERT_EVENT_SOUND_PRESETS.has(entry.preset) ? entry.preset : "default";
    const customSoundPath = typeof entry.customSoundPath === "string"
      && entry.customSoundPath.length > 0
      && entry.customSoundPath.length <= 2048
      ? entry.customSoundPath
      : null;
    if (preset === "default" && customSoundPath === null) continue;
    result[eventKey] = { preset, customSoundPath };
  }
  return result;
}

function normalizeMaxBrowserTabs(value) {
  if (typeof value !== "number" || !Number.isFinite(value)) return DEFAULT_MAX_BROWSER_TABS;
  return Math.min(MAX_BROWSER_TABS, Math.max(MIN_BROWSER_TABS, Math.round(value)));
}

function normalizeMaxActiveManualTurns(value) {
  if (typeof value !== "number" || !Number.isFinite(value)) return DEFAULT_MAX_ACTIVE_MANUAL_TURNS;
  return Math.min(MAX_ACTIVE_MANUAL_TURNS, Math.max(MIN_ACTIVE_MANUAL_TURNS, Math.round(value)));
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

function sanitizeTabTitleTemplate(value) {
  if (typeof value !== "string") return DEFAULT_TAB_TITLE_TEMPLATE;
  return value.trim().slice(0, MAX_TAB_TITLE_TEMPLATE_LENGTH).trim();
}

function clampInteger(value, min, max, fallback) {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.round(value)));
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
      "multiRowBrowserTabs",
      "confirmCloseBrowserTab",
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
      "unfinalizedDetectWebRequest",
      "unfinalizedDetectSentStream",
      "unfinalizedDetectMcpSilence",
      "unfinalizedOsNotification",
      "unfinalizedPlaySound",
      "tabPulseOnlyWhenAwaitingUser",
      "taskbarAlertBadge",
      "focusWindowOnManualTurn",
      "browserSmokePassed",
      "sidebarOpen",
      "manualAlertsEnabled",
      "manualAlertOnInitial",
      "manualAlertOnCompaction",
      "manualAlertOnPostCompaction",
      "manualAlertOnRetained",
      "manualAlertOsNotification",
      "manualAlertFlashFrame",
    ]) {
      if (typeof state[key] !== "boolean") state[key] = DEFAULT_STATE[key];
    }
    for (const key of ["manualSubmitTimeoutSec", "manualCompactionSubmitTimeoutSec"]) {
      state[key] = typeof state[key] === "number" && Number.isFinite(state[key])
        ? clampManualTimeoutSec(state[key])
        : DEFAULT_STATE[key];
    }
    state.unfinalizedWebRequestGraceSec = clampInteger(
      state.unfinalizedWebRequestGraceSec,
      UNFINALIZED_WEB_REQUEST_GRACE_MIN_SEC,
      UNFINALIZED_WEB_REQUEST_GRACE_MAX_SEC,
      DEFAULT_STATE.unfinalizedWebRequestGraceSec,
    );
    state.unfinalizedSentStreamGraceSec = clampInteger(
      state.unfinalizedSentStreamGraceSec,
      UNFINALIZED_SENT_STREAM_GRACE_MIN_SEC,
      UNFINALIZED_SENT_STREAM_GRACE_MAX_SEC,
      DEFAULT_STATE.unfinalizedSentStreamGraceSec,
    );
    state.unfinalizedMcpSilenceSec = clampInteger(
      state.unfinalizedMcpSilenceSec,
      UNFINALIZED_MCP_SILENCE_MIN_SEC,
      UNFINALIZED_MCP_SILENCE_MAX_SEC,
      DEFAULT_STATE.unfinalizedMcpSilenceSec,
    );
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
    state.maxActiveManualTurns = normalizeMaxActiveManualTurns(state.maxActiveManualTurns);
    state.manualTabOpenCooldownSec = clampInteger(
      state.manualTabOpenCooldownSec,
      MANUAL_TAB_OPEN_COOLDOWN_MIN_SEC,
      MANUAL_TAB_OPEN_COOLDOWN_MAX_SEC,
      DEFAULT_STATE.manualTabOpenCooldownSec,
    );
    if (state.sessionRefreshReminderAt !== null
      && (typeof state.sessionRefreshReminderAt !== "string"
        || !Number.isFinite(Date.parse(state.sessionRefreshReminderAt)))) {
      state.sessionRefreshReminderAt = DEFAULT_STATE.sessionRefreshReminderAt;
    }
    if (!MANUAL_ALERT_SOUND_PRESETS.has(state.manualAlertSoundPreset)) {
      state.manualAlertSoundPreset = DEFAULT_STATE.manualAlertSoundPreset;
    }
    if (state.manualAlertCustomSoundPath !== null
      && (typeof state.manualAlertCustomSoundPath !== "string"
        || state.manualAlertCustomSoundPath.length === 0
        || state.manualAlertCustomSoundPath.length > 2048)) {
      state.manualAlertCustomSoundPath = DEFAULT_STATE.manualAlertCustomSoundPath;
    }
    if (!MANUAL_ALERT_MODES.has(state.manualAlertMode)) {
      state.manualAlertMode = DEFAULT_STATE.manualAlertMode;
    }
    state.manualAlertRepeatIntervalSec = clampInt(
      state.manualAlertRepeatIntervalSec,
      MANUAL_ALERT_REPEAT_MIN_SEC,
      MANUAL_ALERT_REPEAT_MAX_SEC,
      DEFAULT_STATE.manualAlertRepeatIntervalSec,
    );
    state.manualAlertConnectTimeoutSec = clampInt(
      state.manualAlertConnectTimeoutSec,
      MANUAL_ALERT_CONNECT_TIMEOUT_MIN_SEC,
      MANUAL_ALERT_CONNECT_TIMEOUT_MAX_SEC,
      DEFAULT_STATE.manualAlertConnectTimeoutSec,
    );
    state.manualAlertCompactionConnectTimeoutSec = clampInt(
      state.manualAlertCompactionConnectTimeoutSec,
      MANUAL_ALERT_COMPACTION_CONNECT_TIMEOUT_MIN_SEC,
      MANUAL_ALERT_COMPACTION_CONNECT_TIMEOUT_MAX_SEC,
      DEFAULT_STATE.manualAlertCompactionConnectTimeoutSec,
    );
    if (!TAB_INDICATOR_STYLES.has(state.tabIndicatorStyle)) {
      state.tabIndicatorStyle = DEFAULT_STATE.tabIndicatorStyle;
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
    state.tabTitleTemplate = sanitizeTabTitleTemplate(state.tabTitleTemplate);
    state.manualAlertEventSounds = sanitizeManualAlertEventSounds(state.manualAlertEventSounds);
    return state;
  } catch {
    return { ...DEFAULT_STATE, customTabTitles: {}, manualAlertEventSounds: {} };
  }
}

function writeState(filePath, state) {
  writePrivateFileAtomic(filePath, `${JSON.stringify(state, null, 2)}\n`);
}

function clampInt(value, min, max, fallback) {
  if (!Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.round(value)));
}

function validateManualAlertSettingsPatch(patch) {
  if (!patch || typeof patch !== "object" || Array.isArray(patch)) {
    throw new Error("Manual alert settings patch is invalid");
  }
  const next = {};
  for (const key of [
    "manualAlertsEnabled",
    "manualAlertOnInitial",
    "manualAlertOnCompaction",
    "manualAlertOnPostCompaction",
    "manualAlertOnRetained",
    "manualAlertOsNotification",
    "manualAlertFlashFrame",
  ]) {
    if (Object.hasOwn(patch, key)) {
      if (typeof patch[key] !== "boolean") throw new Error(`${key} must be a boolean`);
      next[key] = patch[key];
    }
  }
  if (Object.hasOwn(patch, "manualAlertSoundPreset")) {
    if (!MANUAL_ALERT_SOUND_PRESETS.has(patch.manualAlertSoundPreset)) {
      throw new Error("Invalid manual alert sound preset");
    }
    next.manualAlertSoundPreset = patch.manualAlertSoundPreset;
  }
  if (Object.hasOwn(patch, "manualAlertCustomSoundPath")) {
    const p = patch.manualAlertCustomSoundPath;
    if (p !== null && (typeof p !== "string" || p.length === 0 || p.length > 2048)) {
      throw new Error("Invalid manual alert custom sound path");
    }
    next.manualAlertCustomSoundPath = p;
  }
  if (Object.hasOwn(patch, "manualAlertEventSounds")) {
    const rawMap = patch.manualAlertEventSounds;
    if (!rawMap || typeof rawMap !== "object" || Array.isArray(rawMap)) {
      throw new Error("Invalid manual alert event sounds map");
    }
    const sanitized = {};
    for (const [eventKey, entry] of Object.entries(rawMap)) {
      if (!MANUAL_ALERT_EVENT_KEYS.has(eventKey)) {
        throw new Error(`Invalid manual alert event key: ${eventKey}`);
      }
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
        throw new Error(`Invalid manual alert event sound entry for ${eventKey}`);
      }
      const preset = Object.hasOwn(entry, "preset") ? entry.preset : "default";
      if (!MANUAL_ALERT_EVENT_SOUND_PRESETS.has(preset)) {
        throw new Error(`Invalid manual alert event sound preset for ${eventKey}`);
      }
      const customSoundPath = Object.hasOwn(entry, "customSoundPath") ? entry.customSoundPath : null;
      if (customSoundPath !== null && (typeof customSoundPath !== "string" || customSoundPath.length === 0 || customSoundPath.length > 2048)) {
        throw new Error(`Invalid manual alert event custom sound path for ${eventKey}`);
      }
      if (preset === "default" && customSoundPath === null) continue;
      sanitized[eventKey] = { preset, customSoundPath };
    }
    next.manualAlertEventSounds = sanitized;
  }
  if (Object.hasOwn(patch, "manualAlertMode")) {
    if (!MANUAL_ALERT_MODES.has(patch.manualAlertMode)) {
      throw new Error("Invalid manual alert mode");
    }
    next.manualAlertMode = patch.manualAlertMode;
  }
  if (Object.hasOwn(patch, "manualAlertRepeatIntervalSec")) {
    if (!Number.isFinite(patch.manualAlertRepeatIntervalSec)) {
      throw new Error("Invalid manual alert repeat interval");
    }
    next.manualAlertRepeatIntervalSec = clampInt(
      patch.manualAlertRepeatIntervalSec,
      MANUAL_ALERT_REPEAT_MIN_SEC,
      MANUAL_ALERT_REPEAT_MAX_SEC,
      DEFAULT_STATE.manualAlertRepeatIntervalSec,
    );
  }
  if (Object.hasOwn(patch, "manualAlertConnectTimeoutSec")) {
    if (!Number.isFinite(patch.manualAlertConnectTimeoutSec)) {
      throw new Error("Invalid manual alert connect timeout");
    }
    next.manualAlertConnectTimeoutSec = clampInt(
      patch.manualAlertConnectTimeoutSec,
      MANUAL_ALERT_CONNECT_TIMEOUT_MIN_SEC,
      MANUAL_ALERT_CONNECT_TIMEOUT_MAX_SEC,
      DEFAULT_STATE.manualAlertConnectTimeoutSec,
    );
  }
  if (Object.hasOwn(patch, "manualAlertCompactionConnectTimeoutSec")) {
    if (!Number.isFinite(patch.manualAlertCompactionConnectTimeoutSec)) {
      throw new Error("Invalid manual alert compaction connect timeout");
    }
    next.manualAlertCompactionConnectTimeoutSec = clampInt(
      patch.manualAlertCompactionConnectTimeoutSec,
      MANUAL_ALERT_COMPACTION_CONNECT_TIMEOUT_MIN_SEC,
      MANUAL_ALERT_COMPACTION_CONNECT_TIMEOUT_MAX_SEC,
      DEFAULT_STATE.manualAlertCompactionConnectTimeoutSec,
    );
  }
  return next;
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
      if (patch && Object.hasOwn(patch, "tabTitleTemplate")) {
        next.tabTitleTemplate = sanitizeTabTitleTemplate(patch.tabTitleTemplate);
      }
      writeState(filePath, next);
      state = next;
      return structuredClone(next);
    },
  };
}

module.exports = {
  DEFAULT_MAX_ACTIVE_MANUAL_TURNS,
  DEFAULT_MAX_BROWSER_TABS,
  DEFAULT_MANUAL_TAB_OPEN_COOLDOWN_SEC,
  DEFAULT_TAB_TITLE_TEMPLATE,
  MANUAL_TAB_OPEN_COOLDOWN_MAX_SEC,
  MANUAL_TAB_OPEN_COOLDOWN_MIN_SEC,
  MANUAL_ALERT_COMPACTION_CONNECT_TIMEOUT_MAX_SEC,
  MANUAL_ALERT_COMPACTION_CONNECT_TIMEOUT_MIN_SEC,
  MAX_TAB_TITLE_TEMPLATE_LENGTH,
  MANUAL_ALERT_CONNECT_TIMEOUT_MAX_SEC,
  MANUAL_ALERT_CONNECT_TIMEOUT_MIN_SEC,
  MANUAL_ALERT_REPEAT_MAX_SEC,
  MANUAL_ALERT_REPEAT_MIN_SEC,
  MANUAL_TIMEOUT_MAX_SEC,
  MANUAL_TIMEOUT_MIN_SEC,
  MAX_ACTIVE_MANUAL_TURNS,
  MAX_BROWSER_TABS,
  MIN_ACTIVE_MANUAL_TURNS,
  MIN_BROWSER_TABS,
  SESSION_REFRESH_REMINDER_INTERVAL_MS,
  SIDEBAR_MAX_WIDTH,
  SIDEBAR_MIN_WIDTH,
  UNFINALIZED_MCP_SILENCE_MAX_SEC,
  UNFINALIZED_MCP_SILENCE_MIN_SEC,
  UNFINALIZED_SENT_STREAM_GRACE_MAX_SEC,
  UNFINALIZED_SENT_STREAM_GRACE_MIN_SEC,
  UNFINALIZED_WEB_REQUEST_GRACE_MAX_SEC,
  UNFINALIZED_WEB_REQUEST_GRACE_MIN_SEC,
  clampInteger,
  clampManualTimeoutSec,
  createStateStore,
  nextSessionRefreshReminderAt,
  normalizeMaxActiveManualTurns,
  normalizeMaxBrowserTabs,
  validateManualAlertSettingsPatch,
  validateSidebarState,
};
