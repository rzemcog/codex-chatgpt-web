import languages from "../electron/languages.json";
import type { LimitsSnapshot } from "./limits-types";

export type Language = keyof typeof languages;
export type LauncherProfile = "production" | "development";
export type BrowserInteractionMode = "automatic" | "manual";
export type Surface = "browser" | "setup" | "mcp" | "activity" | "limits" | "settings";
export type ManualTurnKind = "initial" | "compaction" | "post-compaction" | "retained";
export type ManualAlertSoundPreset = "chime" | "double-beep" | "bell" | "pulse" | "custom";
export type ManualAlertEventKey =
  | "initial"
  | "retained"
  | "compaction"
  | "post-compaction"
  | "connect-warning"
  | "unfinalized";
export type ManualAlertEventSoundPreset = "default" | ManualAlertSoundPreset;
export interface ManualAlertEventSound {
  preset: ManualAlertEventSoundPreset;
  customSoundPath: string | null;
}
export type ManualAlertMode = "once" | "repeat" | "continuous";

export interface ManualAlertState {
  active: boolean;
  activeEvent: ManualAlertEventKey | null;
  tabs: Array<{
    tabId: string;
    title: string;
    turnKind: ManualTurnKind;
    connectWarning: boolean;
    unfinalized?: boolean;
  }>;
}

export type BuiltInPromptProfileId = "standard" | "compact";
export type PromptProfileContextPreset = "inherit" | "instant" | "thinking" | "pro" | "custom";

export interface PromptProfile {
  id: string;
  name: string;
  baseProfile: BuiltInPromptProfileId;
  exposeAsModel: boolean;
  slimResumePrompt: boolean;
  slimCompactionPrompt: boolean;
  contextPreset?: PromptProfileContextPreset;
  contextWindow?: number;
  autoCompactTokenLimit?: number;
  deduplicateContext?: boolean;
  compactRetainedUserChars?: number;
  maxToolResultChars?: number;
  thinContextRetrieval?: boolean;
  sharedContract?: string;
  transportContract?: string;
  answerContract?: string;
  compactPrompt?: string;
  mcpInstructions?: string;
  builtIn?: boolean;
}

export type PromptProfileInput = Omit<PromptProfile, "builtIn">;

export interface PromptProfileBaseDefaults {
  slimResumePrompt: boolean;
  slimCompactionPrompt: boolean;
  sharedContract: string;
  transportContract: string;
  answerContract: string;
  compactPrompt: string;
  mcpInstructions: string;
}

export interface PromptProfilesSnapshot {
  filePath: string;
  defaultProfileId: string;
  profiles: PromptProfile[];
  baseDefaults: Record<BuiltInPromptProfileId, PromptProfileBaseDefaults>;
}

export interface LauncherState {
  version: 1;
  language: Language | null;
  onboardingComplete: boolean;
  githubOpened: boolean;
  xOpened: boolean;
  autoStart: boolean;
  keepRunningOnClose: boolean;
  showBrowserDuringTurns: boolean;
  maxBrowserTabs: number;
  maxActiveManualTurns: number;
  manualTabOpenCooldownSec: number;
  multiRowBrowserTabs: boolean;
  confirmCloseBrowserTab: boolean;
  autoApproveToolCalls: boolean;
  browserInteractionMode: BrowserInteractionMode;
  experimentalBiggerContext: boolean;
  biggerContextAvailable?: boolean;
  composerPredictionsEnabled: boolean;
  experimentalSkillAttachments: boolean;
  experimentalFreshConversationPerTurn: boolean;
  useTemporaryChats: boolean;
  zeroRiskProEnabled: boolean;
  manualSubmitTimerEnabled: boolean;
  manualSubmitTimeoutSec: number;
  manualCompactionSubmitTimerEnabled: boolean;
  manualCompactionSubmitTimeoutSec: number;
  autoCopyManualPrompt: boolean;
  unfinalizedDetectWebRequest: boolean;
  unfinalizedWebRequestGraceSec: number;
  unfinalizedDetectSentStream: boolean;
  unfinalizedSentStreamGraceSec: number;
  unfinalizedDetectMcpSilence: boolean;
  unfinalizedMcpSilenceSec: number;
  unfinalizedOsNotification: boolean;
  unfinalizedPlaySound: boolean;
  tabIndicatorStyle: "minimal" | "vivid";
  tabPulseOnlyWhenAwaitingUser: boolean;
  taskbarAlertBadge: boolean;
  focusWindowOnManualTurn: boolean;
  sidebarOpen: boolean;
  sidebarWidth: number;
  browserSmokePassed?: boolean;
  browserSmokeVersion?: string | null;
  coreSetupComplete?: boolean;
  codexCatalogVerified?: boolean;
  mcpSetupComplete?: boolean;
  mcpRuntimeInstalled?: boolean;
  codexRestartRequired?: boolean;
  mcpGuideStep: number;
  sessionRefreshReminderAt: string | null;
  customTabTitles: Record<string, string>;
  tabTitleTemplate: string;
  manualAlertsEnabled: boolean;
  manualAlertOnInitial: boolean;
  manualAlertOnCompaction: boolean;
  manualAlertOnPostCompaction: boolean;
  manualAlertOnRetained: boolean;
  manualAlertSoundPreset: ManualAlertSoundPreset;
  manualAlertCustomSoundPath: string | null;
  manualAlertEventSounds: Partial<Record<ManualAlertEventKey, ManualAlertEventSound>>;
  manualAlertMode: ManualAlertMode;
  manualAlertRepeatIntervalSec: number;
  manualAlertConnectTimeoutSec: number;
  manualAlertCompactionConnectTimeoutSec: number;
  manualAlertOsNotification: boolean;
  manualAlertFlashFrame: boolean;
}

export interface BrowserState {
  status: "idle" | "loading" | "signed-out" | "ready" | "testing" | "running" | "error";
  message: string;
  url: string;
  title: string;
  authenticated: boolean;
  passkeyPhase?: "opening" | "waiting" | "importing" | null;
  visible: boolean;
  surfaceActive: boolean;
  loading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  zoomFactor: number;
  activeTabId: string;
  maxTabs: number;
  tabs: BrowserTabState[];
  queuedManualTurns?: QueuedManualTurnState[];
}

export interface QueuedManualTurnState {
  traceId: string;
  position: number;
  title: string;
  turnKind: "initial" | "compaction" | "post-compaction" | "retained";
  compaction: boolean;
  waitingReason: "tabs-full" | "cooldown" | "active-limit";
  cooldownUntil: number | null;
}

export interface BrowserTabState {
  id: string;
  traceId: string | null;
  title: string;
  customTitle?: string;
  turnNumber?: number;
  status: "idle" | "loading" | "signed-out" | "ready" | "testing" | "running" | "error" | "aborted";
  loading: boolean;
  active: boolean;
  closable: boolean;
  interactionMode?: BrowserInteractionMode;
  approvalPending?: boolean;
  authenticationRequired?: boolean;
  activity?: {
    state: "preparing" | "sending" | "chatgpt" | "tools" | "approval" | "unknown";
    since: number;
    updatedAt: number;
    activeToolCalls: number;
  };
  manualState?: "awaiting-user" | "sent" | "running" | "completed" | "queued" | "timed-out" | "cancelled" | "failed";
  queuedTraceId?: string | null;
  queuedPosition?: number | null;
  queuedWaitingReason?: "tabs-full" | "cooldown" | "active-limit" | null;
  queuedCooldownUntil?: number | null;
  manualTurnKind?: ManualTurnKind;
  manualDeadlineAt?: string;
  canCopyPrompt?: boolean;
  canConfirmSent?: boolean;
  alertNeedsAttention?: boolean;
  alertConnectWarning?: boolean;
  unfinalizedSuspected?: boolean;
}

export interface LogRecord {
  at: string;
  level: "debug" | "info" | "warning" | "error";
  event: string;
  detail: Record<string, unknown>;
}

export interface DoctorCheck {
  id: string;
  status: "ok" | "warning" | "error";
  message: string;
  detail?: string;
}

export interface DoctorReport {
  ok: boolean;
  mode?: "browser-only" | "full";
  checks: DoctorCheck[];
}

export interface OperationState {
  name: string;
  status: "running" | "completed" | "failed";
  message: string;
}

export type UpdateState =
  | { status: "disabled" | "idle" | "checking" | "up-to-date" }
  | { status: "available" | "downloading" | "installing"; version: string }
  | { status: "error"; message: string; retryAt?: number };

export interface LauncherSnapshot {
  profile: LauncherProfile;
  profilePaths: {
    coreHome: string;
    codexHome: string;
    userData: string;
  };
  state: LauncherState;
  browser: BrowserState | null;
  connectorName: string;
  connectorNames: Record<BrowserInteractionMode, string>;
  mcpCredentialsConfigured: boolean;
  logs: LogRecord[];
  urls: {
    github: string;
    x: string;
    connectors: string;
    tunnels: string;
    keys: string;
  };
  platform: string;
  packaged: boolean;
  version: string;
  smokePassed: boolean;
  operation: OperationState | null;
  update: UpdateState;
  alertState?: ManualAlertState;
}

export interface LauncherApi {
  snapshot(): Promise<LauncherSnapshot>;
  getLimits(): Promise<LimitsSnapshot>;
  setupLimits(): Promise<LimitsSnapshot>;
  setLanguage(language: Language): Promise<LauncherState>;
  openSocial(target: "github" | "x"): Promise<LauncherState>;
  completeOnboarding(language: Language, browserInteractionMode: BrowserInteractionMode): Promise<LauncherState>;
  openExternal(url: string): Promise<boolean>;
  setBrowserBounds(bounds: { x: number; y: number; width: number; height: number }): Promise<boolean>;
  setBrowserSurfaceActive(active: boolean): Promise<BrowserState>;
  showBrowser(): Promise<BrowserState>;
  hideBrowser(): Promise<BrowserState>;
  navigateBrowser(action: "back" | "forward" | "reload"): Promise<BrowserState>;
  zoomBrowser(action: "in" | "out" | "reset"): Promise<BrowserState>;
  selectBrowserTab(tabId: string): Promise<BrowserState>;
  closeBrowserTab(tabId: string): Promise<BrowserState>;
  renameBrowserTab(tabId: string, title: string): Promise<BrowserState>;
  showBrowserTabMenu(anchor?: { x: number; y: number }): Promise<boolean>;
  cancelQueuedManualTurn(traceId: string): Promise<BrowserState>;
  skipManualTabCooldown(): Promise<BrowserState>;
  copyManualPrompt(tabId: string): Promise<BrowserState>;
  copyManualFinalizeNudge(tabId: string): Promise<BrowserState>;
  confirmManualSent(tabId: string): Promise<BrowserState>;
  muteManualAlert(tabId?: string): Promise<BrowserState>;
  dismissUnfinalizedWarning(tabId: string): Promise<BrowserState>;
  openLogin(): Promise<BrowserState>;
  resetEmbeddedBrowserData(): Promise<BrowserState>;
  openPasskeyLogin(): Promise<BrowserState>;
  continuePasskeyLogin(): Promise<boolean>;
  logoutChatGpt(): Promise<{ browser: BrowserState; state: LauncherState }>;
  dismissSessionReminder(): Promise<LauncherState>;
  setSessionReminderVisible(visible: boolean): Promise<void>;
  onSessionReminderLogout(listener: () => void): () => void;
  smokeTest(): Promise<{ ok: boolean; effort: string; response: string }>;
  verifyMcp(): Promise<DoctorReport>;
  doctor(): Promise<DoctorReport>;
  cancelTurns(): Promise<{ stdout: string }>;
  uninstallIntegration(): Promise<{ cancelled: true } | { cancelled: false; state: LauncherState }>;
  setupCore(): Promise<{ ok: boolean; stdout: string; restartRequired: boolean }>;
  setupMcp(input: {
    tunnelId?: string;
    runtimeKey?: string;
    replace?: boolean;
    interactionMode?: BrowserInteractionMode;
  }): Promise<{ ok: boolean; stdout: string }>;
  setConnectorNameSuffix(suffix: string): Promise<LauncherState>;
  setMcpStep(step: number): Promise<LauncherState>;
  setAutostart(enabled: boolean): Promise<{ state: LauncherState; supported: boolean; enabled: boolean }>;
  setBiggerContext(enabled: boolean): Promise<LauncherState>;
  setComposerPredictions(enabled: boolean): Promise<LauncherState>;
  setSkillAttachments(enabled: boolean): Promise<LauncherState>;
  setAutoApproveToolCalls(enabled: boolean): Promise<LauncherState>;
  setFreshConversationPerTurn(enabled: boolean): Promise<LauncherState>;
  setTemporaryChats(enabled: boolean): Promise<LauncherState>;
  setZeroRiskPro(enabled: boolean): Promise<LauncherState>;
  listPromptProfiles(): Promise<PromptProfilesSnapshot>;
  savePromptProfile(profile: PromptProfileInput): Promise<PromptProfilesSnapshot & { state: LauncherState }>;
  deletePromptProfile(id: string): Promise<PromptProfilesSnapshot & { state: LauncherState }>;
  setDefaultPromptProfile(id: string): Promise<PromptProfilesSnapshot>;
  setBrowserInteractionMode(mode: BrowserInteractionMode): Promise<{
    state: LauncherState;
    credentialsRequired: boolean;
    targetMode: BrowserInteractionMode;
  }>;
  setPreference(
    key:
      | "keepRunningOnClose"
      | "showBrowserDuringTurns"
      | "multiRowBrowserTabs"
      | "confirmCloseBrowserTab"
      | "manualSubmitTimerEnabled"
      | "manualCompactionSubmitTimerEnabled"
      | "autoCopyManualPrompt"
      | "unfinalizedDetectWebRequest"
      | "unfinalizedDetectSentStream"
      | "unfinalizedDetectMcpSilence"
      | "unfinalizedOsNotification"
      | "unfinalizedPlaySound"
      | "tabPulseOnlyWhenAwaitingUser"
      | "taskbarAlertBadge"
      | "focusWindowOnManualTurn",
    value: boolean,
  ): Promise<LauncherState>;
  setPreference(
    key:
      | "manualSubmitTimeoutSec"
      | "manualCompactionSubmitTimeoutSec"
      | "maxBrowserTabs"
      | "maxActiveManualTurns"
      | "manualTabOpenCooldownSec"
      | "unfinalizedWebRequestGraceSec"
      | "unfinalizedSentStreamGraceSec"
      | "unfinalizedMcpSilenceSec",
    value: number,
  ): Promise<LauncherState>;
  setPreference(
    key: "tabIndicatorStyle",
    value: "minimal" | "vivid",
  ): Promise<LauncherState>;
  setPreference(
    key: "tabTitleTemplate",
    value: string,
  ): Promise<LauncherState>;
  setManualAlertSettings(patch: Partial<Pick<
    LauncherState,
    | "manualAlertsEnabled"
    | "manualAlertOnInitial"
    | "manualAlertOnCompaction"
    | "manualAlertOnPostCompaction"
    | "manualAlertOnRetained"
    | "manualAlertSoundPreset"
    | "manualAlertCustomSoundPath"
    | "manualAlertEventSounds"
    | "manualAlertMode"
    | "manualAlertRepeatIntervalSec"
    | "manualAlertConnectTimeoutSec"
    | "manualAlertCompactionConnectTimeoutSec"
    | "manualAlertOsNotification"
    | "manualAlertFlashFrame"
  >>): Promise<LauncherState>;
  pickAlertSound(): Promise<string | null>;
  readAlertSound(filePath: string): Promise<{ dataBase64: string; mimeType: string } | null>;
  setSidebarState(state: { open: boolean; width: number }): Promise<LauncherState>;
  logs(limit?: number): Promise<LogRecord[]>;
  exportLogs(): Promise<string | null>;
  installUpdate(): Promise<boolean>;
  checkForUpdates(): Promise<UpdateState>;
  windowState(): Promise<{ fullScreen: boolean; maximized: boolean }>;
  windowControl(action: "close" | "minimize" | "zoom"): void;
  onWindowStateChanged(listener: (state: { fullScreen: boolean; maximized: boolean }) => void): () => void;
  onConnectorNamesChanged(listener: (names: Pick<LauncherSnapshot, "connectorName" | "connectorNames">) => void): () => void;
  onStateChanged(listener: (state: LauncherState) => void): () => void;
  onBrowserState(listener: (state: BrowserState) => void): () => void;
  onOperation(listener: (state: OperationState) => void): () => void;
  onLog(listener: (record: LogRecord) => void): () => void;
  onUpdateState(listener: (state: UpdateState) => void): () => void;
  onAlertState(listener: (state: ManualAlertState) => void): () => void;
}

declare global {
  interface Window {
    codexWebLauncher?: LauncherApi;
    codexSessionReminder?: {
      language(): Promise<Language>;
      resize(height: number): Promise<void>;
      action(action: "dismiss" | "logout"): Promise<void>;
      onLanguage(listener: (language: Language) => void): () => void;
    };
  }
}
