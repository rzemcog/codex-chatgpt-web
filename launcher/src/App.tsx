import languages from "../electron/languages.json";
import { AnimatePresence, motion } from "motion/react";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { copyFor, localizeRuntimeMessage, type Copy } from "./i18n";
import { Icon, type IconName } from "./icons";
import { LimitsSurface } from "./LimitsSurface";
import { UpdateSettings } from "./UpdateSettings";
import { AlertSoundEngine, resolveAlertSoundConfig } from "./sound";
import { limitsCopyFor } from "./limits-copy";
import { useLimits } from "./useLimits";
import { describeTurnActivity } from "./turn-activity";
import type {
  BrowserInteractionMode,
  BrowserState,
  BuiltInPromptProfileId,
  DoctorReport,
  Language,
  LauncherSnapshot,
  LauncherState,
  LogRecord,
  ManualAlertEventKey,
  ManualAlertEventSoundPreset,
  ManualAlertMode,
  ManualAlertSoundPreset,
  ManualAlertState,
  OperationState,
  PromptProfile,
  PromptProfileBaseDefaults,
  PromptProfileContextPreset,
  PromptProfilesSnapshot,
  Surface,
} from "./types";

const api = window.codexWebLauncher;
const PANEL_TRANSITION = { duration: 0.3, ease: [0.16, 1, 0.3, 1] } as const;
const COMPACT_SIDEBAR_QUERY = "(max-width: 820px)";
const MCP_GUIDE_MEDIA = [
  new URL("./assets/mcp-create-tunnel.mp4", import.meta.url).href,
  new URL("./assets/mcp-connect-connector.mp4", import.meta.url).href,
  new URL("./assets/mcp-connect-connector.mp4", import.meta.url).href,
] as const;

export function App() {
  const [snapshot, setSnapshot] = useState<LauncherSnapshot | null>(null);
  const [browser, setBrowser] = useState<BrowserState | null>(null);
  const [operation, setOperation] = useState<OperationState | null>(null);
  const [logs, setLogs] = useState<LogRecord[]>([]);
  const [error, setError] = useState<string | null>(null);
  const catalogError = useRef<string | null>(null);
  const documentLanguage = snapshot?.state.language ?? "en";

  useEffect(() => {
    document.documentElement.lang = documentLanguage;
  }, [documentLanguage]);

  useEffect(() => {
    if (!api) return;
    let cancelled = false;
    void api.snapshot().then((next) => {
      if (cancelled) return;
      setSnapshot(next);
      setBrowser(next.browser);
      setLogs(next.logs);
      setOperation(next.operation);
      if (next.operation?.status === "failed" && next.operation.name !== "mcp-verification") {
        if (next.operation.name === "catalog-verification") catalogError.current = next.operation.message;
        setError(next.operation.message);
      }
    }).catch((cause) => setError(messageOf(cause)));
    const unsubscribeState = api.onStateChanged((state) => {
      setSnapshot((current) => current
        ? {
            ...current,
            state,
            smokePassed: current.smokePassed
              || (state.browserSmokePassed === true && state.browserSmokeVersion === current.version),
          }
        : current);
    });
    const unsubscribeConnectorNames = api.onConnectorNamesChanged(names => {
      setSnapshot(current => current ? { ...current, ...names } : current);
    });
    const unsubscribeBrowser = api.onBrowserState(setBrowser);
    const unsubscribeOperation = api.onOperation((next) => {
      setOperation(next);
      if (next.name === "catalog-verification") {
        if (next.status === "failed") catalogError.current = next.message;
        if (next.status === "completed") {
          const resolved = catalogError.current;
          setError(current => current === resolved ? null : current);
          catalogError.current = null;
        }
      }
      if (next.status === "failed" && next.name !== "mcp-verification") setError(next.message);
    });
    const unsubscribeLog = api.onLog((record) => setLogs((current) => [...current.slice(-299), record]));
    const unsubscribeUpdate = api.onUpdateState((update) => {
      setSnapshot((current) => current ? { ...current, update } : current);
    });
    return () => {
      cancelled = true;
      unsubscribeState();
      unsubscribeConnectorNames();
      unsubscribeBrowser();
      unsubscribeOperation();
      unsubscribeLog();
      unsubscribeUpdate();
    };
  }, []);

  const updateState = useCallback((state: LauncherState) => {
    setSnapshot((current) => current
      ? {
          ...current,
          state,
          smokePassed: current.smokePassed
            || (state.browserSmokePassed === true && state.browserSmokeVersion === current.version),
        }
      : current);
  }, []);

  if (!api) return <FatalMessage message="Launcher IPC is unavailable." />;
  if (!snapshot) return <LaunchLoading />;

  const language = snapshot.state.language ?? "en";
  const copy = copyFor(language, snapshot.connectorNames);

  return (
    <div
      className="app-root"
      data-language={language}
      data-platform={snapshot.platform}
      data-profile={snapshot.profile}
      data-theme="dark"
    >
      <AnimatePresence mode="wait">
        {!snapshot.state.onboardingComplete ? (
          <Onboarding
            key="onboarding"
            language={language}
            setError={setError}
            snapshot={snapshot}
            updateState={updateState}
          />
        ) : (
          <LauncherShell
            browser={browser}
            copy={copy}
            key="launcher"
            language={language}
            logs={logs}
            operation={operation}
            setError={setError}
            snapshot={snapshot}
            updateState={updateState}
          />
        )}
      </AnimatePresence>
      <AnimatePresence>
        {error ? <ErrorToast copy={copy} message={error} onDismiss={() => setError(null)} /> : null}
      </AnimatePresence>
    </div>
  );
}

function Onboarding({
  language,
  setError,
  snapshot,
  updateState,
}: {
  language: Language;
  setError: (error: string | null) => void;
  snapshot: LauncherSnapshot;
  updateState: (state: LauncherState) => void;
}) {
  const [stage, setStage] = useState<"language" | "interaction" | "support">(
    snapshot.state.language ? "interaction" : "language",
  );
  const [selectedLanguage, setSelectedLanguage] = useState<Language>(language);
  const [selectedInteractionMode, setSelectedInteractionMode] = useState<BrowserInteractionMode>(
    snapshot.state.browserInteractionMode,
  );
  const [busy, setBusy] = useState(false);
  const localized = copyFor(selectedLanguage);
  const isLanguage = stage === "language";
  const isInteraction = stage === "interaction";
  const stageIndex = isLanguage ? 0 : isInteraction ? 1 : 2;

  const chooseLanguage = async () => {
    setBusy(true);
    setError(null);
    try {
      updateState(await api!.setLanguage(selectedLanguage));
      setStage("interaction");
    } catch (cause) {
      setError(messageOf(cause));
    } finally {
      setBusy(false);
    }
  };

  const openSocial = async (target: "github" | "x") => {
    setBusy(true);
    setError(null);
    try {
      updateState(await api!.openSocial(target));
    } catch (cause) {
      setError(messageOf(cause));
    } finally {
      setBusy(false);
    }
  };

  const finish = async () => {
    setBusy(true);
    setError(null);
    try {
      updateState(await api!.completeOnboarding(selectedLanguage, selectedInteractionMode));
    } catch (cause) {
      setError(messageOf(cause));
    } finally {
      setBusy(false);
    }
  };

  return (
    <motion.main
      animate={{ opacity: 1 }}
      className="welcome"
      exit={{ opacity: 0 }}
      initial={{ opacity: 0 }}
      transition={{ duration: 0.22 }}
    >
      <header className="welcome-top draggable">
        <div className="welcome-brand no-drag">
          <BrandMark small />
          <span>{localized.product}</span>
          {snapshot.profile === "development" ? <em className="dev-profile-badge">{localized.devBadge}</em> : null}
        </div>
        <span className="welcome-version no-drag">v{snapshot.version}</span>
      </header>

      <AnimatePresence mode="wait">
        <motion.section
          animate={{ opacity: 1, y: 0 }}
          className="welcome-stage"
          exit={{ opacity: 0, y: -8 }}
          initial={{ opacity: 0, y: 8 }}
          key={stage}
          transition={PANEL_TRANSITION}
        >
          <span className="welcome-kicker">0{stageIndex + 1}</span>
          <h1>{isLanguage
            ? localized.chooseLanguage
            : isInteraction ? localized.interactionMode : localized.supportTitle}</h1>
          <p>{isLanguage
            ? localized.chooseLanguageHint
            : isInteraction ? localized.interactionModeOnboardingBody : localized.supportBody}</p>

          {isLanguage ? (
            <div className="welcome-options" role="radiogroup" aria-label={localized.chooseLanguage}>
              {languageOptions.map(option => (
                <WelcomeOption
                  key={option.value}
                  active={selectedLanguage === option.value}
                  detail={option.label}
                  label={option.label}
                  marker={option.marker}
                  onClick={() => setSelectedLanguage(option.value)}
                />
              ))}
            </div>
          ) : isInteraction ? (
            <InteractionModePicker
              className="welcome-interaction-mode-picker"
              copy={localized}
              disabled={busy}
              mode={selectedInteractionMode}
              onChange={setSelectedInteractionMode}
            />
          ) : (
            <div className="welcome-options">
              <WelcomeAction
                complete={snapshot.state.githubOpened}
                disabled={busy}
                icon="github"
                label={snapshot.state.githubOpened ? localized.starred : localized.star}
                onClick={() => openSocial("github")}
              />
              <WelcomeAction
                complete={snapshot.state.xOpened}
                disabled={busy}
                icon="x"
                label={snapshot.state.xOpened ? localized.followed : localized.follow}
                onClick={() => openSocial("x")}
              />
            </div>
          )}
        </motion.section>
      </AnimatePresence>

      <footer className="welcome-footer">
        <div>
          {!isLanguage ? (
            <button
              className="text-button"
              onClick={() => setStage(isInteraction ? "language" : "interaction")}
              type="button"
            >
              {localized.previous}
            </button>
          ) : null}
        </div>
        <div className="welcome-progress" aria-label={`${stageIndex + 1} / 3`}>
          {[0, 1, 2].map(index => (
            <span
              className={index < stageIndex ? "is-complete" : index === stageIndex ? "is-active" : ""}
              key={index}
            />
          ))}
        </div>
        <PrimaryButton
          disabled={busy || (stage === "support" && (!snapshot.state.githubOpened || !snapshot.state.xOpened))}
          onClick={isLanguage
            ? chooseLanguage
            : isInteraction ? () => setStage("support") : finish}
        >
          {stage === "support" ? localized.finishWelcome : localized.continue}
        </PrimaryButton>
      </footer>
    </motion.main>
  );
}

function LauncherShell({
  browser,
  copy,
  language,
  logs,
  operation,
  setError,
  snapshot,
  updateState,
}: {
  browser: BrowserState | null;
  copy: Copy;
  language: Language;
  logs: LogRecord[];
  operation: OperationState | null;
  setError: (error: string | null) => void;
  snapshot: LauncherSnapshot;
  updateState: (state: LauncherState) => void;
}) {
  const interactionSetupComplete = snapshot.state.coreSetupComplete === true;
  const firstRunZeroRiskSetup = snapshot.state.browserInteractionMode === "manual"
    && snapshot.state.coreSetupComplete !== true;
  const [surface, setSurface] = useState<Surface>(
    firstRunZeroRiskSetup ? "mcp" : interactionSetupComplete ? "browser" : "setup",
  );
  const devProfile = snapshot.profile === "development";
  const compactAtMount = useRef(window.matchMedia(COMPACT_SIDEBAR_QUERY).matches).current;
  const [sidebarOpen, setSidebarOpen] = useState(!compactAtMount);
  const [compactSidebar, setCompactSidebar] = useState(compactAtMount);
  const [browserSlot, setBrowserSlot] = useState<HTMLDivElement | null>(null);
  const [sessionReminderDue, setSessionReminderDue] = useState(false);
  const [mcpTargetMode, setMcpTargetMode] = useState<BrowserInteractionMode | null>(null);
  const [biggerContextRecommendationOpen, setBiggerContextRecommendationOpen] = useState(
    snapshot.state.browserInteractionMode === "automatic"
      && snapshot.state.coreSetupComplete === true
      && snapshot.state.biggerContextAvailable === true
      && !snapshot.state.experimentalBiggerContext,
  );
  const [biggerContextRecommendationBusy, setBiggerContextRecommendationBusy] = useState(false);
  const [alertState, setAlertState] = useState<ManualAlertState>(
    () => snapshot.alertState ?? { active: false, activeEvent: null, tabs: [] },
  );
  const soundEngineRef = useRef<AlertSoundEngine | null>(null);
  if (!soundEngineRef.current) soundEngineRef.current = new AlertSoundEngine();
  const browserSlotRef = useCallback((node: HTMLDivElement | null) => setBrowserSlot(node), []);
  const browserSurfaceActive = surface === "browser"
    && !(compactSidebar && sidebarOpen)
    && !biggerContextRecommendationOpen;
  const needsBrowser = snapshot.state.browserInteractionMode === "automatic"
    && browser?.authenticated !== true;
  const needsSetup = !needsBrowser && !interactionSetupComplete;
  const mcpOptional = snapshot.state.browserInteractionMode === "automatic"
    && snapshot.state.coreSetupComplete === true
    && snapshot.state.mcpSetupComplete !== true;
  const updateVisible = ["available", "downloading", "installing"].includes(snapshot.update.status);
  const updateBusy = snapshot.update.status === "downloading" || snapshot.update.status === "installing";
  const updateVersion = "version" in snapshot.update ? snapshot.update.version : null;
  const selectedManualTab = browser?.tabs.find(tab => tab.active && tab.interactionMode === "manual");
  const approvalTabs = browser?.tabs.filter(tab => tab.status === "running" && tab.approvalPending) ?? [];
  const limits = useLimits(api!, snapshot.state.browserInteractionMode === "manual");
  const limitsCopy = limitsCopyFor(language);

  useEffect(() => {
    if (snapshot.state.browserInteractionMode === "manual" || snapshot.state.biggerContextAvailable !== true) {
      setBiggerContextRecommendationOpen(false);
    }
  }, [snapshot.state.browserInteractionMode, snapshot.state.biggerContextAvailable]);

  useEffect(() => {
    if (!selectedManualTab) return;
    setSurface("browser");
    setSidebarOpen(false);
    setBiggerContextRecommendationOpen(false);
    void api!.setBrowserSurfaceActive(true).catch((cause) => setError(messageOf(cause)));
  }, [selectedManualTab?.id, selectedManualTab?.manualState, setError]);

  useLayoutEffect(() => {
    let cancelled = false;
    let animationFrame = 0;
    let observer: ResizeObserver | null = null;

    const measure = () => {
      if (!browserSlot) return;
      cancelAnimationFrame(animationFrame);
      animationFrame = requestAnimationFrame(() => {
        const rect = browserSlot.getBoundingClientRect();
        void api!.setBrowserBounds({
          x: rect.x,
          y: rect.y,
          width: rect.width,
          height: rect.height,
        }).catch((cause) => setError(messageOf(cause)));
      });
    };

    void api!.setBrowserSurfaceActive(browserSurfaceActive).then(() => {
      if (cancelled || !browserSurfaceActive || !browserSlot) return;
      measure();
      observer = new ResizeObserver(measure);
      observer.observe(browserSlot);
      window.addEventListener("resize", measure);
    }).catch((cause) => setError(messageOf(cause)));

    return () => {
      cancelled = true;
      cancelAnimationFrame(animationFrame);
      observer?.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [browserSlot, browserSurfaceActive, setError]);

  useEffect(() => {
    const media = window.matchMedia(COMPACT_SIDEBAR_QUERY);
    const apply = () => {
      setCompactSidebar(media.matches);
      setSidebarOpen(!media.matches);
    };
    apply();
    media.addEventListener("change", apply);
    return () => media.removeEventListener("change", apply);
  }, []);

  useEffect(() => {
    const reminderAt = snapshot.state.sessionRefreshReminderAt;
    const reminderTime = reminderAt === null ? Number.NaN : Date.parse(reminderAt);
    if (browser?.authenticated !== true || !Number.isFinite(reminderTime)) {
      setSessionReminderDue(false);
      return;
    }
    const delay = reminderTime - Date.now();
    if (delay <= 0) {
      setSessionReminderDue(true);
      return;
    }
    setSessionReminderDue(false);
    const timer = window.setTimeout(() => setSessionReminderDue(true), delay);
    return () => window.clearTimeout(timer);
  }, [browser?.authenticated, snapshot.state.sessionRefreshReminderAt]);

  useEffect(() => {
    void api!.setSessionReminderVisible(sessionReminderDue && !biggerContextRecommendationOpen)
      .catch(cause => setError(messageOf(cause)));
    return () => { void api!.setSessionReminderVisible(false).catch(cause => setError(messageOf(cause))); };
  }, [sessionReminderDue, biggerContextRecommendationOpen, language, setError]);

  useEffect(() => api!.onSessionReminderLogout(() => {
    setSurface("browser");
    if (compactSidebar) setSidebarOpen(false);
    void api!.setBrowserSurfaceActive(true).catch(cause => setError(messageOf(cause)));
  }), [compactSidebar, setError]);

  useEffect(() => api!.onAlertState((next) => {
    setAlertState(next);
  }), []);

  useEffect(() => {
    const engine = soundEngineRef.current;
    if (!engine) return;
    const unfinalizedSoundActive =
      snapshot.state.unfinalizedPlaySound && alertState.activeEvent === "unfinalized";
    engine.sync(
      (snapshot.state.manualAlertsEnabled || unfinalizedSoundActive) && alertState.active,
      resolveAlertSoundConfig(snapshot.state, alertState.activeEvent),
      (filePath) => api!.readAlertSound(filePath),
    );
  }, [
    alertState.active,
    alertState.activeEvent,
    snapshot.state.manualAlertsEnabled,
    snapshot.state.unfinalizedPlaySound,
    snapshot.state.manualAlertSoundPreset,
    snapshot.state.manualAlertCustomSoundPath,
    snapshot.state.manualAlertEventSounds,
    snapshot.state.manualAlertMode,
    snapshot.state.manualAlertRepeatIntervalSec,
  ]);

  useEffect(() => () => {
    soundEngineRef.current?.dispose();
    soundEngineRef.current = null;
  }, []);

  const activateBrowser = useCallback(async (show = false) => {
    setSurface("browser");
    await api!.setBrowserSurfaceActive(true);
    if (show) await api!.showBrowser();
  }, []);

  const toggleSidebar = () => {
    const next = !sidebarOpen;
    if (compactSidebar && next && surface === "browser") {
      void api!.setBrowserSurfaceActive(false)
        .then(() => setSidebarOpen(true))
        .catch((cause) => setError(messageOf(cause)));
      return;
    }
    setSidebarOpen(next);
  };

  const navigateSurface = (next: Surface) => {
    setSurface(next);
    if (compactSidebar) setSidebarOpen(false);
  };

  const installUpdate = async () => {
    setError(null);
    try {
      await api!.installUpdate();
    } catch (cause) {
      setError(messageOf(cause));
    }
  };

  const setRecommendedBiggerContext = async (enabled: boolean) => {
    if (biggerContextRecommendationBusy) return;
    setBiggerContextRecommendationBusy(true);
    setError(null);
    try {
      updateState(await api!.setBiggerContext(enabled));
    } catch (cause) {
      setError(messageOf(cause));
    } finally {
      setBiggerContextRecommendationBusy(false);
    }
  };

  return (
    <motion.main
      animate={{ opacity: 1 }}
      className={`app-shell${compactSidebar ? " is-compact" : ""}${sidebarOpen ? " is-sidebar-open" : ""}`}
      initial={{ opacity: 0 }}
    >
      <TitleBar
        copy={copy}
        devProfile={devProfile}
        draggable={surface !== "browser"}
        sidebarOpen={sidebarOpen}
        toggleSidebar={toggleSidebar}
      />

      {compactSidebar && sidebarOpen ? (
        <button
          aria-label={copy.hideSidebar}
          className="sidebar-backdrop"
          onClick={() => setSidebarOpen(false)}
          type="button"
        />
      ) : null}

      <motion.aside
        animate={{ width: sidebarOpen ? "var(--sidebar-width)" : 0 }}
        className="app-sidebar"
        initial={false}
        transition={{ type: "spring", duration: 0.5, bounce: 0.08 }}
      >
        <div className="sidebar-clip">
          <div className="sidebar-content">
            <div className="sidebar-brand-row">
              <div className="sidebar-brand-identity">
                <BrandMark small />
                <strong>{copy.product}</strong>
                {devProfile ? <em className="dev-profile-badge">{copy.devBadge}</em> : null}
              </div>
              <div className="sidebar-brand-actions">
                <IconButton
                  icon="github"
                  label="GitHub"
                  onClick={() => void api!.openExternal(snapshot.urls.github).catch((cause) => setError(messageOf(cause)))}
                />
                <IconButton
                  icon="x"
                  label="X"
                  onClick={() => void api!.openExternal(snapshot.urls.x).catch((cause) => setError(messageOf(cause)))}
                />
              </div>
            </div>

            <nav className="sidebar-nav" aria-label={copy.workspace}>
              <SidebarGroup label={copy.workspace}>
                <SidebarItem
                  active={surface === "browser"}
                  badge={needsBrowser
                    ? <ActionDot pulse tone="required" />
                    : browser?.status === "error"
                      ? <ActionDot tone="error" />
                      : null}
                  icon="browser"
                  label={copy.browser}
                  onClick={() => navigateSurface("browser")}
                />
              </SidebarGroup>
              <SidebarGroup label={copy.configuration}>
                <SidebarItem
                  active={surface === "setup"}
                  badge={needsSetup ? <ActionDot pulse tone="required" /> : null}
                  icon="setup"
                  label={copy.setup}
                  onClick={() => navigateSurface("setup")}
                />
                <SidebarItem
                  active={surface === "mcp"}
                  badge={mcpOptional ? <ActionDot tone="optional" /> : null}
                  icon="mcp"
                  label="MCP"
                  onClick={() => {
                    setMcpTargetMode(null);
                    navigateSurface("mcp");
                  }}
                />
              </SidebarGroup>
              <SidebarGroup label={copy.runtime}>
                <SidebarItem active={surface === "activity"} icon="activity" label={copy.activity} onClick={() => navigateSurface("activity")} />
                <SidebarItem
                  active={surface === "limits"}
                  badge={limits.needsAttention ? (
                    <span role="img" aria-label={limitsCopy.nearLimit} title={limitsCopy.nearLimit}>
                      <ActionDot tone="optional" />
                    </span>
                  ) : null}
                  icon="logs"
                  label={limitsCopy.title}
                  onClick={() => navigateSurface("limits")}
                />
              </SidebarGroup>
            </nav>

            <div className="sidebar-footer">
              {snapshot.update.status === "error" ? (
                <SidebarItem active={false} icon="update" label={copy.updateCheckFailed}
                  onClick={() => navigateSurface("settings")} />
              ) : null}
              {updateVisible ? (
                <SidebarItem
                  active={false}
                  disabled={updateBusy || operation?.status === "running" || browser?.status === "running"}
                  icon="update"
                  label={updateBusy ? copy.updating : `${copy.updateAvailable} v${updateVersion}`}
                  onClick={() => void installUpdate()}
                  tone="update"
                />
              ) : null}
              <SidebarItem
                active={surface === "settings"}
                icon="settings"
                label={copy.settings}
                onClick={() => navigateSurface("settings")}
              />
            </div>
          </div>
        </div>
      </motion.aside>

      <section className="workspace">
        {approvalTabs.map(tab => (
          <div className="tool-approval-notice" key={tab.id} role="status">
            <Icon name="alert" />
            <div>
              <strong>{copy.toolApprovalNeeded} · {browserTabTitleFromTitle(tab.title, copy)}</strong>
              <p>{copy.toolApprovalPendingBody}</p>
            </div>
            <SecondaryButton onClick={() => {
              navigateSurface("browser");
              setBiggerContextRecommendationOpen(false);
              void api!.selectBrowserTab(tab.id).then(() => activateBrowser(true))
                .catch(cause => setError(messageOf(cause)));
            }}>{copy.openChatgpt}</SecondaryButton>
          </div>
        ))}
        <AnimatePresence mode="wait" initial={false}>
          <motion.div
            animate={{ opacity: 1 }}
            className="surface-transition"
            exit={{ opacity: 0 }}
            initial={{ opacity: 0 }}
            key={surface}
            transition={{ duration: 0.16 }}
          >
            {surface === "browser" ? (
              <BrowserSurface
                autoCopyManualPrompt={snapshot.state.autoCopyManualPrompt}
                browser={browser}
                browserSlotRef={browserSlotRef}
                copy={copy}
                interactionMode={snapshot.state.browserInteractionMode}
                multiRowBrowserTabs={snapshot.state.multiRowBrowserTabs}
                operation={operation}
                platform={snapshot.platform}
                setError={setError}
                tabIndicatorStyle={snapshot.state.tabIndicatorStyle}
                tabPulseOnlyWhenAwaitingUser={snapshot.state.tabPulseOnlyWhenAwaitingUser}
              />
            ) : null}
            {surface === "setup" ? (
              <SetupSurface
                activateBrowser={activateBrowser}
                browser={browser}
                copy={copy}
                devProfile={devProfile}
                operation={operation}
                setError={setError}
                showMcp={() => {
                  setMcpTargetMode(null);
                  setSurface("mcp");
                }}
                snapshot={snapshot}
                updateState={updateState}
              />
            ) : null}
            {surface === "mcp" ? (
              <McpSurface
                copy={copy}
                devProfile={devProfile}
                interactionMode={mcpTargetMode ?? snapshot.state.browserInteractionMode}
                language={language}
                onDone={() => {
                  setMcpTargetMode(null);
                  setSurface("browser");
                }}
                operation={operation}
                setError={setError}
                snapshot={snapshot}
                updateState={updateState}
              />
            ) : null}
            {surface === "activity" ? (
              <ActivitySurface copy={copy} language={language} logs={logs} browser={browser} setError={setError}
                openTab={async id => {
                  await api!.selectBrowserTab(id);
                  navigateSurface("browser");
                  setBiggerContextRecommendationOpen(false);
                  await activateBrowser(true);
                }} />
            ) : null}
            {surface === "limits" ? (
              <LimitsSurface
                api={api!}
                tracker={limits}
                language={language}
                manualMode={snapshot.state.browserInteractionMode === "manual"}
                runtimeBusy={operation?.status === "running"
                  || browser?.status === "running" || browser?.status === "testing" || browser?.status === "loading"
                  || browser?.loading === true
                  || browser?.tabs.some((tab) => tab.status === "running" || tab.status === "testing" || tab.loading) === true}
                setError={setError}
              />
            ) : null}
            {surface === "settings" ? (
              <SettingsSurface
                configureInteractionMode={(mode) => {
                  setMcpTargetMode(mode);
                  setSurface("mcp");
                }}
                copy={copy}
                devProfile={devProfile}
                language={language}
                setError={setError}
                snapshot={snapshot}
                updateState={updateState}
              />
            ) : null}
          </motion.div>
        </AnimatePresence>
      </section>

      <AnimatePresence>
        {biggerContextRecommendationOpen ? (
          <BiggerContextRecommendation
            busy={biggerContextRecommendationBusy || operation?.status === "running"}
            checked={snapshot.state.experimentalBiggerContext}
            copy={copy}
            onChange={(enabled) => void setRecommendedBiggerContext(enabled)}
            onClose={() => setBiggerContextRecommendationOpen(false)}
          />
        ) : null}
      </AnimatePresence>
    </motion.main>
  );
}

function TitleBar({
  copy,
  devProfile,
  draggable,
  sidebarOpen,
  toggleSidebar,
}: {
  copy: Copy;
  devProfile: boolean;
  draggable: boolean;
  sidebarOpen: boolean;
  toggleSidebar: () => void;
}) {
  return (
    <header className={`app-titlebar${draggable ? " draggable" : ""}`}>
      <div className="titlebar-left no-drag">
        <IconButton
          icon="sidebar"
          label={sidebarOpen ? copy.hideSidebar : copy.showSidebar}
          onClick={toggleSidebar}
        />
        {devProfile ? <span className="titlebar-dev-profile">{copy.devBadge}</span> : null}
      </div>
    </header>
  );
}

function SidebarGroup({ children, label }: { children: ReactNode; label: string }) {
  return (
    <section className="sidebar-group">
      <h2>{label}</h2>
      <div>{children}</div>
    </section>
  );
}

function SidebarItem({
  active,
  badge,
  disabled = false,
  icon,
  label,
  onClick,
  tone,
}: {
  active: boolean;
  badge?: ReactNode;
  disabled?: boolean;
  icon: IconName;
  label: string;
  onClick: () => void;
  tone?: "update";
}) {
  return (
    <button
      aria-current={active ? "page" : undefined}
      className={`sidebar-item${active ? " is-active" : ""}${tone === "update" ? " is-update" : ""}`}
      disabled={disabled}
      onClick={onClick}
      type="button"
    >
      {icon === "mcp" ? <McpMark /> : <Icon name={icon} />}
      <span>{label}</span>
      {badge ? <i className="sidebar-item-badge">{badge}</i> : null}
    </button>
  );
}

function BrowserSurface({
  autoCopyManualPrompt = true,
  browser,
  browserSlotRef,
  copy,
  interactionMode,
  multiRowBrowserTabs = false,
  operation,
  platform,
  setError,
  tabIndicatorStyle = "vivid",
  tabPulseOnlyWhenAwaitingUser = true,
}: {
  autoCopyManualPrompt?: boolean;
  browser: BrowserState | null;
  browserSlotRef: (node: HTMLDivElement | null) => void;
  copy: Copy;
  interactionMode: BrowserInteractionMode;
  multiRowBrowserTabs?: boolean;
  operation: OperationState | null;
  platform: string;
  setError: (error: string | null) => void;
  tabIndicatorStyle?: "minimal" | "vivid";
  tabPulseOnlyWhenAwaitingUser?: boolean;
}) {
  const [passkeyStarting, setPasskeyStarting] = useState(false);
  const [passkeyContinuationRequested, setPasskeyContinuationRequested] = useState(false);
  const [editingTabId, setEditingTabId] = useState<string | null>(null);
  const [editingTitle, setEditingTitle] = useState("");
  const [nowMs, setNowMs] = useState(() => Date.now());
  const editInputRef = useRef<HTMLInputElement>(null);
  const cancelEditRef = useRef(false);
  const tabScrollRef = useRef<HTMLDivElement>(null);
  const activeTabId = browser?.tabs.find((tab) => tab.active)?.id;
  const queuedManualTurns = browser?.queuedManualTurns ?? [];
  const nextCooldownUntil = queuedManualTurns.find((item) => typeof item.cooldownUntil === "number")?.cooldownUntil ?? null;

  useEffect(() => {
    if (multiRowBrowserTabs || !activeTabId) return;
    const container = tabScrollRef.current;
    if (!container) return;
    const activeEl = container.querySelector<HTMLElement>('[aria-selected="true"]');
    activeEl?.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "smooth" });
  }, [activeTabId, multiRowBrowserTabs]);

  useEffect(() => {
    if (nextCooldownUntil === null) return;
    setNowMs(Date.now());
    const timer = window.setInterval(() => setNowMs(Date.now()), 500);
    return () => window.clearInterval(timer);
  }, [nextCooldownUntil]);

  const openTabMenu = (target?: HTMLElement | null) => {
    const rect = target?.getBoundingClientRect?.();
    const anchor = rect ? { x: rect.left, y: rect.bottom } : undefined;
    void api!.showBrowserTabMenu(anchor).catch((cause) => setError(messageOf(cause)));
  };
  const passkeyPhase = browser?.passkeyPhase;
  const passkeyActive = passkeyStarting || Boolean(passkeyPhase);
  const visible = browser?.visible === true;
  const manualInteraction = interactionMode === "manual";
  const passkeyAvailable = !manualInteraction
    && platform === "darwin"
    && (browser?.authenticated !== true || passkeyActive);
  const selectedManualTab = browser?.tabs.find(tab => tab.active && tab.interactionMode === "manual");
  const navigationLocked = passkeyActive || browser?.status === "running" || browser?.status === "testing";
  const passkeyWaiting = passkeyAvailable && passkeyPhase === "waiting";
  const passkeyImporting = passkeyPhase === "importing" || passkeyContinuationRequested;
  const passkeyBlocked = !passkeyActive && operation?.status === "running";
  const passkeyDisabled = passkeyBlocked || (passkeyActive && (!passkeyWaiting || passkeyImporting));
  const passkeyLabel = passkeyImporting ? copy.passkeyImporting
    : passkeyWaiting ? copy.passkeyContinue : passkeyActive ? copy.passkeyOpening : copy.passkeySignIn;
  const passkeyTitle = passkeyImporting ? copy.passkeyImporting
    : passkeyWaiting ? copy.passkeyWaitingTitle : copy.passkeyOpening;
  const passkeyBody = passkeyImporting ? copy.passkeyImportingBody
    : passkeyWaiting ? copy.passkeyContinueBody : copy.passkeyOpeningBody;
  useEffect(() => {
    if (!passkeyWaiting) setPasskeyContinuationRequested(false);
  }, [passkeyWaiting]);
  useEffect(() => {
    if (!editingTabId) return;
    editInputRef.current?.focus();
    editInputRef.current?.select();
  }, [editingTabId]);
  useEffect(() => {
    if (!editingTabId) return;
    const tabs = browser?.tabs ?? [];
    if (!tabs.some((tab) => tab.id === editingTabId)) {
      cancelEditRef.current = true;
      setEditingTabId(null);
    }
  }, [browser?.tabs, editingTabId]);
  const navigate = async (action: "back" | "forward" | "reload") => {
    try {
      await api!.navigateBrowser(action);
    } catch (cause) {
      setError(messageOf(cause));
    }
  };
  const zoom = async (action: "in" | "out" | "reset") => {
    try {
      await api!.zoomBrowser(action);
    } catch (cause) {
      setError(messageOf(cause));
    }
  };
  const toggle = async () => {
    try {
      if (visible) await api!.hideBrowser();
      else await api!.showBrowser();
    } catch (cause) {
      setError(messageOf(cause));
    }
  };
  const selectTab = async (tabId: string) => {
    try {
      await api!.selectBrowserTab(tabId);
    } catch (cause) {
      setError(messageOf(cause));
    }
  };
  const closeTab = async (tabId: string) => {
    try {
      await api!.closeBrowserTab(tabId);
    } catch (cause) {
      setError(messageOf(cause));
    }
  };
  const startEditingTab = (tab: BrowserState["tabs"][number]) => {
    cancelEditRef.current = false;
    setEditingTabId(tab.id);
    setEditingTitle(tab.customTitle ?? browserTabTitleFromTitle(tab.title, copy));
  };
  const cancelTabRename = () => {
    cancelEditRef.current = true;
    setEditingTabId(null);
  };
  const commitTabRename = async (tabId: string) => {
    if (cancelEditRef.current) {
      cancelEditRef.current = false;
      setEditingTabId(null);
      return;
    }
    if (editingTabId !== tabId) return;
    setEditingTabId(null);
    try {
      await api!.renameBrowserTab(tabId, editingTitle);
    } catch (cause) {
      const message = messageOf(cause);
      if (!message.includes("Browser tab does not exist")) {
        setError(message);
      }
    }
  };
  const openPasskeyLogin = async () => {
    if (passkeyActive || passkeyBlocked) return;
    setPasskeyStarting(true);
    setError(null);
    try {
      await api!.openPasskeyLogin();
    } catch (cause) {
      setError(messageOf(cause));
    } finally {
      setPasskeyStarting(false);
    }
  };
  const continuePasskeyLogin = async () => {
    if (!passkeyWaiting || passkeyContinuationRequested) return;
    setPasskeyContinuationRequested(true);
    setError(null);
    try {
      await api!.continuePasskeyLogin();
    } catch (cause) {
      setPasskeyContinuationRequested(false);
      setError(messageOf(cause));
    }
  };
  const copyManualPrompt = async (tabId: string) => {
    try {
      await api!.copyManualPrompt(tabId);
    } catch (cause) {
      setError(messageOf(cause));
    }
  };
  const copyManualFinalizeNudge = async (tabId: string) => {
    try {
      await api!.copyManualFinalizeNudge(tabId);
      return true;
    } catch (cause) {
      setError(messageOf(cause));
      return false;
    }
  };
  const confirmManualSent = async (tabId: string) => {
    try {
      await api!.confirmManualSent(tabId);
    } catch (cause) {
      setError(messageOf(cause));
    }
  };
  const cancelQueuedManualTurn = async (traceId: string) => {
    try {
      await api!.cancelQueuedManualTurn(traceId);
    } catch (cause) {
      setError(messageOf(cause));
    }
  };
  const dismissUnfinalizedWarning = async (tabId: string) => {
    try {
      await api!.dismissUnfinalizedWarning(tabId);
    } catch (cause) {
      setError(messageOf(cause));
    }
  };
  const muteManualAlert = async (tabId?: string) => {
    try {
      await api!.muteManualAlert(tabId);
    } catch (cause) {
      setError(messageOf(cause));
    }
  };
  const hasAnyTabAlert = (browser?.tabs ?? []).some(
    (tab) => tab.alertNeedsAttention === true || tab.alertConnectWarning === true || tab.unfinalizedSuspected === true,
  );

  return (
    <section className="browser-surface">
      <div
        className={`browser-tab-strip is-${tabIndicatorStyle}${multiRowBrowserTabs ? " is-multi-row" : ""}${platform === "win32" ? " is-win32" : ""}`}
        title={copy.browserTabLimit}
      >
        <div
          className="browser-tab-scroll"
          onWheel={(event) => {
            if (multiRowBrowserTabs) return;
            const container = tabScrollRef.current;
            if (!container || container.scrollWidth <= container.clientWidth) return;
            if (Math.abs(event.deltaY) > Math.abs(event.deltaX)) {
              event.preventDefault();
              container.scrollBy({ left: event.deltaY, behavior: "smooth" });
            }
          }}
          ref={tabScrollRef}
        >
        {(browser?.tabs ?? []).map((tab) => {
          const displayTitle = tab.customTitle ?? browserTabTitleFromTitle(tab.title, copy);
          const turnLabel = tab.turnNumber ? copy.tabTurn.replace("{n}", String(tab.turnNumber)) : null;
          const tabTooltip = [displayTitle, turnLabel, tab.traceId].filter(Boolean).join(" · ");
          const editing = editingTabId === tab.id;
          const phase = browserTabPhase(tab);
          const pulse = browserTabPulse(phase, tabPulseOnlyWhenAwaitingUser);
          return (
            <div
              className={`browser-tab is-phase-${phase}${tab.active ? " is-active" : ""}${tab.alertNeedsAttention ? " has-alert-attention" : ""}${tab.alertConnectWarning ? " has-alert-warning" : ""}${tab.unfinalizedSuspected ? " is-unfinalized" : ""}`}
              key={tab.id}
              onClick={() => void selectTab(tab.id)}
              role="tab"
              aria-selected={tab.active}
            >
              <BrandMark small />
              {editing ? (
                <input
                  aria-label={copy.renameTab}
                  className="browser-tab-rename-input"
                  maxLength={100}
                  onBlur={() => void commitTabRename(tab.id)}
                  onChange={(event) => setEditingTitle(event.target.value)}
                  onClick={(event) => event.stopPropagation()}
                  onDoubleClick={(event) => event.stopPropagation()}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") {
                      event.preventDefault();
                      void commitTabRename(tab.id);
                    } else if (event.key === "Escape") {
                      event.preventDefault();
                      cancelTabRename();
                    }
                  }}
                  ref={editInputRef}
                  value={editingTitle}
                />
              ) : (
                <span
                  onDoubleClick={(event) => {
                    event.stopPropagation();
                    startEditingTab(tab);
                  }}
                  title={tabTooltip}
                >
                  {displayTitle}
                </span>
              )}
              {tab.alertNeedsAttention || tab.alertConnectWarning ? (
                <span
                  className={`tab-alert-badge${tab.alertConnectWarning ? " is-warning" : ""}`}
                  title={tab.alertConnectWarning
                    ? copy.manualAlertTabConnectWarningBadge
                    : copy.manualAlertTabAttentionBadge}
                />
              ) : null}
              {tab.unfinalizedSuspected ? (
                <span className="browser-tab-badge" title={copy.manualUnfinalizedTitle}>
                  {copy.manualUnfinalizedBadge}
                </span>
              ) : null}
              {tab.loading ? <i className="tab-spinner" /> : <StateDot pulse={pulse} state={phase} />}
              {!editing ? (
                <button
                  aria-label={copy.renameTab}
                  className="browser-tab-rename-btn"
                  onClick={(event) => {
                    event.stopPropagation();
                    startEditingTab(tab);
                  }}
                  title={copy.renameTab}
                  type="button"
                >
                  <Icon name="pencil" />
                </button>
              ) : null}
              {tab.closable ? (
                <button
                  aria-label={copy.hideTab}
                  className="browser-tab-close"
                  onClick={(event) => {
                    event.stopPropagation();
                    void closeTab(tab.id);
                  }}
                  title={copy.hideTab}
                  type="button"
                >
                  <Icon name="close" />
                </button>
              ) : null}
            </div>
          );
        })}
        </div>
        {!multiRowBrowserTabs ? (
          <div className="all-tabs-menu">
            <button
              aria-haspopup="menu"
              aria-label={copy.allBrowserTabs}
              className="all-tabs-trigger"
              onClick={(event) => openTabMenu(event.currentTarget)}
              title={copy.allBrowserTabs}
              type="button"
            >
              <span aria-hidden="true">▼</span>
              <span>{(browser?.tabs ?? []).length}</span>
            </button>
          </div>
        ) : null}
        {queuedManualTurns.length > 0 ? (
          <button
            aria-haspopup="menu"
            className="browser-queue-badge"
            onClick={(event) => openTabMenu(event.currentTarget)}
            title={copy.allBrowserTabs}
            type="button"
          >
            <span>{copy.browserQueueBadge.replace("{count}", String(queuedManualTurns.length))}</span>
            {nextCooldownUntil !== null && nextCooldownUntil > nowMs ? (
              <span>{`(${Math.max(1, Math.ceil((nextCooldownUntil - nowMs) / 1000))}s)`}</span>
            ) : null}
          </button>
        ) : null}
        <div className="browser-tab-drag draggable" />
      </div>
      <div className="browser-toolbar">
        <div className="browser-history">
          <IconButton
            disabled={navigationLocked || !browser?.canGoBack}
            icon="back"
            label={copy.back}
            onClick={() => void navigate("back")}
          />
          <IconButton
            disabled={navigationLocked || !browser?.canGoForward}
            icon="forward"
            label={copy.forward}
            onClick={() => void navigate("forward")}
          />
          <IconButton disabled={navigationLocked || !visible} icon="reload" label={copy.reload} onClick={() => void navigate("reload")} />
        </div>
        <div className="browser-address" title={browser?.url || copy.browserAddress}>
          <Icon name="globe" />
          <span>{formatBrowserAddress(browser?.url, copy)}</span>
        </div>
        <div className="browser-zoom-controls">
          <IconButton icon="minus" label={copy.zoomOut} onClick={() => void zoom("out")} />
          <button
            aria-label={copy.zoomReset}
            className="browser-zoom-reset"
            onClick={() => void zoom("reset")}
            title={copy.zoomReset}
            type="button"
          >
            {Math.round((browser?.zoomFactor ?? 1) * 100)}%
          </button>
          <IconButton icon="plus" label={copy.zoomIn} onClick={() => void zoom("in")} />
        </div>
        {passkeyAvailable ? (
          <button
            className="toolbar-text-button"
            disabled={passkeyDisabled}
            title={passkeyBlocked ? operation?.message : copy.passkeyOpeningBody}
            onClick={() => void (passkeyWaiting ? continuePasskeyLogin() : openPasskeyLogin())}
            type="button"
          >
            {passkeyLabel}
          </button>
        ) : null}
        {hasAnyTabAlert ? (
          <button
            className="toolbar-text-button is-alert-mute"
            onClick={() => void muteManualAlert()}
            type="button"
          >
            {copy.muteAlert}
          </button>
        ) : null}
        <button className="toolbar-text-button" disabled={passkeyActive} onClick={() => void toggle()} type="button">
          {visible ? copy.hideBrowser : copy.openChatgpt}
        </button>
        {browser?.loading ? <i className="browser-loading-line" /> : null}
      </div>
      {passkeyActive && visible ? (
        <div className="passkey-login-guide" role="status">
          <strong>{passkeyTitle}</strong>
          <p>{passkeyBody}</p>
        </div>
      ) : null}
      {selectedManualTab
        && ["awaiting-user", "sent", "running", "queued"].includes(selectedManualTab.manualState ?? "") ? (
        <ManualTurnGuide
          autoCopyManualPrompt={autoCopyManualPrompt}
          copy={copy}
          onCancel={() => void closeTab(selectedManualTab.id)}
          onCancelQueued={selectedManualTab.queuedTraceId
            ? () => void cancelQueuedManualTurn(selectedManualTab.queuedTraceId!)
            : undefined}
          onCopy={() => void copyManualPrompt(selectedManualTab.id)}
          onCopyFinalizeNudge={() => copyManualFinalizeNudge(selectedManualTab.id)}
          onDismissUnfinalized={() => void dismissUnfinalizedWarning(selectedManualTab.id)}
          onMuteAlert={() => void muteManualAlert(selectedManualTab.id)}
          onSent={() => void confirmManualSent(selectedManualTab.id)}
          tab={selectedManualTab}
        />
      ) : null}
      <div className="browser-viewport" ref={browserSlotRef}>
        {!visible ? (
          <div className="browser-empty">
            <BrandMark />
            <h1>{passkeyActive ? passkeyTitle : manualInteraction
              ? copy.browserReady
              : browser?.authenticated ? copy.noActiveTask : copy.stepAccount}</h1>
            <p>{passkeyActive ? passkeyBody : manualInteraction
              ? copy.stepAccountBody
              : browser?.authenticated
              ? copy.noActiveTaskBody
              : copy.stepAccountBody}</p>
            <div className="browser-empty-actions">
              <PrimaryButton disabled={passkeyActive} onClick={() => void toggle()}>
                {manualInteraction || browser?.authenticated ? copy.openChatgpt : copy.signIn}
              </PrimaryButton>
              {passkeyAvailable ? (
                <SecondaryButton
                  disabled={passkeyDisabled}
                  onClick={passkeyWaiting ? continuePasskeyLogin : openPasskeyLogin}
                >
                  {passkeyLabel}
                </SecondaryButton>
              ) : null}
            </div>
          </div>
        ) : (
          <div className="browser-underlay" aria-hidden="true">
            <span>{copy.loading}</span>
          </div>
        )}
      </div>
    </section>
  );
}

function ManualTurnGuide({
  autoCopyManualPrompt = true,
  copy,
  onCancel,
  onCancelQueued,
  onCopy,
  onCopyFinalizeNudge,
  onDismissUnfinalized,
  onMuteAlert,
  onSent,
  tab,
}: {
  autoCopyManualPrompt?: boolean;
  copy: Copy;
  onCancel: () => void;
  onCancelQueued?: () => void;
  onCopy: () => void;
  onCopyFinalizeNudge: () => Promise<boolean>;
  onDismissUnfinalized: () => void;
  onMuteAlert: () => void;
  onSent: () => void;
  tab: BrowserState["tabs"][number];
}) {
  const [now, setNow] = useState(Date.now());
  const [nudgeCopied, setNudgeCopied] = useState(false);
  useEffect(() => {
    const needsAwaitingTimer = tab.manualState === "awaiting-user" && Boolean(tab.manualDeadlineAt);
    const needsQueuedCooldownTimer = tab.manualState === "queued" && typeof tab.queuedCooldownUntil === "number";
    if (!needsAwaitingTimer && !needsQueuedCooldownTimer) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 250);
    return () => window.clearInterval(timer);
  }, [tab.manualDeadlineAt, tab.manualState, tab.queuedCooldownUntil]);
  useEffect(() => {
    if (!nudgeCopied) return;
    const timer = window.setTimeout(() => setNudgeCopied(false), 2_000);
    return () => window.clearTimeout(timer);
  }, [nudgeCopied]);
  useEffect(() => {
    setNudgeCopied(false);
  }, [tab.id, tab.manualState]);
  const handleCopyFinalizeNudge = async () => {
    if (await onCopyFinalizeNudge()) {
      setNudgeCopied(true);
    }
  };
  const canCopyFinalizeNudge = tab.manualState === "sent" || tab.manualState === "running";
  const hasAlert = tab.alertNeedsAttention === true
    || tab.alertConnectWarning === true
    || tab.unfinalizedSuspected === true;
  const unfinalized = tab.manualState === "running" && tab.unfinalizedSuspected === true;
  if (unfinalized) {
    return (
      <div className="manual-turn-guide is-unfinalized" role="status">
        <div>
          <strong>{copy.manualUnfinalizedTitle}</strong>
          <p>{copy.manualUnfinalizedBody}</p>
        </div>
        <span className="manual-turn-status">{copy.manualUnfinalizedBadge}</span>
        <div className="manual-turn-actions">
          <SecondaryButton onClick={onCancel}>{copy.manualPromptCancel}</SecondaryButton>
          {hasAlert ? <SecondaryButton onClick={onMuteAlert}>{copy.muteAlert}</SecondaryButton> : null}
          <SecondaryButton onClick={() => void handleCopyFinalizeNudge()}>
            {nudgeCopied ? copy.manualFinalizeNudgeCopied : copy.manualFinalizeNudgeCopy}
          </SecondaryButton>
          <PrimaryButton onClick={onDismissUnfinalized}>{copy.dismiss}</PrimaryButton>
        </div>
      </div>
    );
  }
  if (tab.manualState === "queued") {
    const position = tab.queuedPosition ?? 1;
    const queuedStatus = tab.queuedWaitingReason === "cooldown" && typeof tab.queuedCooldownUntil === "number"
      ? copy.manualQueuedCooldownStatus.replace(
          "{seconds}",
          String(Math.max(1, Math.ceil((tab.queuedCooldownUntil - now) / 1_000))),
        )
      : tab.queuedWaitingReason === "active-limit"
        ? copy.manualQueuedActiveLimitStatus
        : tab.queuedWaitingReason === "tabs-full"
          ? copy.manualQueuedTabsFullStatus
          : null;
    return (
      <div className="manual-turn-guide is-queued" role="status">
        <div>
          <strong>{copy.manualQueuedTitle.replace("{position}", String(position))}</strong>
          <p>{copy.manualQueuedBody}</p>
        </div>
        {(tab.turnNumber || queuedStatus) ? (
          <span className="manual-turn-status">
            {[
              tab.turnNumber ? copy.tabTurn.replace("{n}", String(tab.turnNumber)) : "",
              queuedStatus,
            ].filter(Boolean).join(" · ")}
          </span>
        ) : null}
        <div className="manual-turn-actions">
          <SecondaryButton onClick={onCancelQueued ?? onCancel}>{copy.manualQueuedCancel}</SecondaryButton>
          <SecondaryButton disabled={true} onClick={onCopy}>{copy.manualPromptCopy}</SecondaryButton>
          <PrimaryButton disabled={true} onClick={onSent}>{copy.manualPromptSent}</PrimaryButton>
        </div>
      </div>
    );
  }
  const deadline = tab.manualDeadlineAt ? Date.parse(tab.manualDeadlineAt) : Number.NaN;
  const hasDeadline = Number.isFinite(deadline);
  const seconds = hasDeadline ? Math.max(0, Math.ceil((deadline - now) / 1_000)) : 0;
  const waiting = tab.manualState === "awaiting-user";
  const status = waiting
    ? (hasDeadline ? `${seconds} ${copy.manualPromptSeconds}` : null)
    : tab.manualState === "sent"
      ? copy.manualPromptSent
      : tab.manualState === "running"
        ? copy.manualPromptRunning
        : tab.manualState === "completed"
          ? copy.complete
          : copy.failed;
  return (
    <div className={`manual-turn-guide${waiting ? " is-waiting" : ""}`}>
      <div>
        <strong>{waiting ? copy.manualPromptTitle : copy.manualPromptWaiting}</strong>
        {waiting ? <p>{autoCopyManualPrompt ? copy.manualPromptInstruction : copy.manualPromptInstructionManualCopy}</p> : null}
      </div>
      {(tab.turnNumber || status) ? (
        <span className="manual-turn-status">
          {[
            tab.turnNumber ? copy.tabTurn.replace("{n}", String(tab.turnNumber)) : "",
            status,
          ].filter(Boolean).join(" · ")}
        </span>
      ) : null}
      <div className="manual-turn-actions">
        <SecondaryButton onClick={onCancel}>{copy.manualPromptCancel}</SecondaryButton>
        {hasAlert ? <SecondaryButton onClick={onMuteAlert}>{copy.muteAlert}</SecondaryButton> : null}
        {canCopyFinalizeNudge ? (
          <SecondaryButton onClick={() => void handleCopyFinalizeNudge()}>
            {nudgeCopied ? copy.manualFinalizeNudgeCopied : copy.manualFinalizeNudgeCopy}
          </SecondaryButton>
        ) : null}
        <SecondaryButton disabled={!tab.canCopyPrompt} onClick={onCopy}>{copy.manualPromptCopy}</SecondaryButton>
        <PrimaryButton disabled={!tab.canConfirmSent} onClick={onSent}>{copy.manualPromptSent}</PrimaryButton>
      </div>
    </div>
  );
}

function SetupSurface({
  activateBrowser,
  browser,
  copy,
  devProfile,
  operation,
  setError,
  showMcp,
  snapshot,
  updateState,
}: {
  activateBrowser: (show?: boolean) => Promise<void>;
  browser: BrowserState | null;
  copy: Copy;
  devProfile: boolean;
  operation: OperationState | null;
  setError: (error: string | null) => void;
  showMcp: () => void;
  snapshot: LauncherSnapshot;
  updateState: (state: LauncherState) => void;
}) {
  const [localBusy, setLocalBusy] = useState(false);
  const manualInteraction = snapshot.state.browserInteractionMode === "manual";
  const busy = localBusy
    || operation?.status === "running"
    || (!manualInteraction && (
      browser?.status === "loading"
      || browser?.status === "testing"
      || browser?.status === "running"
    ));
  const run = async (action: () => Promise<void>) => {
    if (busy) return;
    setLocalBusy(true);
    setError(null);
    try {
      await action();
    } catch (cause) {
      setError(messageOf(cause));
    } finally {
      setLocalBusy(false);
    }
  };

  const openLogin = () => run(async () => {
    await activateBrowser();
    await api!.openLogin();
  });
  const smoke = () => run(async () => {
    await activateBrowser();
    await api!.smokeTest();
    updateState((await api!.snapshot()).state);
  });
  const install = () => run(async () => {
    await api!.setupCore();
    updateState((await api!.snapshot()).state);
  });
  const setZeroRiskPro = (enabled: boolean) => run(async () => {
    updateState(await api!.setZeroRiskPro(enabled));
  });

  return (
    <ContentSurface
      eyebrow={copy.required}
      subtitle={devProfile
        ? copy.devSetupSubtitle
        : manualInteraction ? copy.manualInteractionBody : copy.setupSubtitle}
      title={devProfile ? copy.devSetupTitle : copy.setupTitle}
    >
      <SectionHeading label={devProfile ? copy.devCoreSetup : copy.coreSetup} />
      <div className="setup-list">
        {!manualInteraction ? <>
          <SetupRow
            action={browser?.authenticated
              ? copy.signedIn
              : browser?.status === "loading" ? copy.checkingSignIn : copy.signIn}
            complete={browser?.authenticated === true}
            description={copy.stepAccountBody}
            disabled={busy}
            index={1}
            onAction={openLogin}
            title={copy.stepAccount}
          />
          <SetupRow
            action={snapshot.smokePassed ? copy.smokePassed : copy.runSmoke}
            complete={snapshot.smokePassed}
            description={copy.stepSmokeBody}
            disabled={busy || !browser?.authenticated}
            index={2}
            onAction={smoke}
            title={copy.stepSmoke}
          />
        </> : null}
        <SetupRow
          action={snapshot.state.coreSetupComplete
            ? devProfile ? copy.devReinstall : copy.reinstall
            : devProfile ? copy.devInstall : copy.install}
          complete={snapshot.state.coreSetupComplete === true}
          description={devProfile ? copy.devStepInstallBody : copy.stepInstallBody}
          disabled={busy || (!snapshot.smokePassed && snapshot.state.coreSetupComplete !== true)}
          index={manualInteraction ? 1 : 3}
          onAction={install}
          repeatable
          title={devProfile ? copy.devStepInstall : copy.stepInstall}
          titleAction={manualInteraction ? (
            <ZeroRiskModelMenu
              busy={busy || snapshot.state.coreSetupComplete !== true}
              copy={copy}
              proEnabled={snapshot.state.zeroRiskProEnabled}
              onChange={(enabled) => void setZeroRiskPro(enabled)}
            />
          ) : undefined}
        />
      </div>

      {!devProfile && snapshot.state.codexRestartRequired ? (
        <NoticeRow icon="alert" tone="warning">
          {copy.restartCodex}
        </NoticeRow>
      ) : null}

      <SectionHeading label="MCP" meta={manualInteraction ? copy.required : copy.optional} spaced />
      <button
        className="next-surface-row"
        disabled={!manualInteraction && !snapshot.state.coreSetupComplete}
        onClick={showMcp}
        type="button"
      >
        <McpMark />
        <span>
          <strong>{devProfile ? copy.devMcpTitle : copy.mcpTitle}</strong>
          <small>{devProfile ? copy.devMcpBody : copy.mcpBody}</small>
        </span>
        <em>{snapshot.state.mcpSetupComplete ? copy.mcpReady : copy.configureMcp}</em>
        <Icon name="chevron" />
      </button>
    </ContentSurface>
  );
}

function McpSurface({
  copy,
  devProfile,
  interactionMode,
  language,
  onDone,
  operation,
  setError,
  snapshot,
  updateState,
}: {
  copy: Copy;
  devProfile: boolean;
  interactionMode: BrowserInteractionMode;
  language: Language;
  onDone: () => void;
  operation: OperationState | null;
  setError: (error: string | null) => void;
  snapshot: LauncherSnapshot;
  updateState: (state: LauncherState) => void;
}) {
  const configuringInactiveMode = interactionMode !== snapshot.state.browserInteractionMode;
  const [step, setStep] = useState(
    configuringInactiveMode ? 1 : Math.min(2, Math.max(0, snapshot.state.mcpGuideStep || 0)),
  );
  const [tunnelId, setTunnelId] = useState("");
  const [runtimeKey, setRuntimeKey] = useState("");
  const [credentialsConfigured, setCredentialsConfigured] = useState(
    interactionMode === snapshot.state.browserInteractionMode
      ? snapshot.mcpCredentialsConfigured
      : false,
  );
  const [replacingCredentials, setReplacingCredentials] = useState(false);
  const [localBusy, setLocalBusy] = useState(false);
  const busy = localBusy || operation?.status === "running";
  const [doctor, setDoctor] = useState<DoctorReport | null>(null);
  const verified = !configuringInactiveMode && snapshot.state.mcpSetupComplete === true;
  const manualInteraction = interactionMode === "manual";
  const steps = useMemo(() => [
    { title: copy.mcpStepOne, body: copy.mcpStepOneBody },
    { title: copy.mcpStepTwo, body: copy.mcpStepTwoBody },
    {
      title: copy.mcpStepThree,
      body: manualInteraction ? copy.manualMcpStepThreeBody : copy.mcpStepThreeBody,
    },
  ], [copy, manualInteraction]);
  const guideMedia = MCP_GUIDE_MEDIA[step];

  const move = async (next: number) => {
    setStep(next);
    updateState(await api!.setMcpStep(next));
  };
  const safeMove = async (next: number) => {
    if (busy) return;
    setError(null);
    try {
      await move(next);
    } catch (cause) {
      setError(messageOf(cause));
    }
  };
  const openExternal = async (url: string) => {
    setError(null);
    try {
      await api!.openExternal(url);
    } catch (cause) {
      setError(messageOf(cause));
    }
  };
  const install = async () => {
    if (busy) return;
    setLocalBusy(true);
    setError(null);
    try {
      await api!.setupMcp({
        interactionMode,
        ...(credentialsConfigured && !replacingCredentials
          ? { replace: false }
          : { tunnelId, runtimeKey, replace: true }),
      });
      setRuntimeKey("");
      setTunnelId("");
      setCredentialsConfigured(true);
      setReplacingCredentials(false);
      updateState((await api!.snapshot()).state);
      await move(2);
    } catch (cause) {
      setError(messageOf(cause));
    } finally {
      setLocalBusy(false);
    }
  };
  const verify = async () => {
    if (busy) return;
    setLocalBusy(true);
    setError(null);
    setDoctor(null);
    try {
      setDoctor(await api!.verifyMcp());
      updateState((await api!.snapshot()).state);
    } catch (cause) {
      setError(messageOf(cause));
    } finally {
      setLocalBusy(false);
    }
  };

  return (
    <ContentSurface
      fit
      subtitle={devProfile ? copy.devMcpSubtitle : copy.mcpSubtitle}
      title={devProfile ? copy.devMcpTitle : "MCP"}
    >
      {!manualInteraction && !configuringInactiveMode && !snapshot.state.coreSetupComplete ? (
        <NoticeRow icon="setup" tone="warning">{copy.mcpSetupRequired}</NoticeRow>
      ) : null}

      <div className="wizard-stepper" aria-label={`${step + 1} / 3`}>
        {steps.map((item, index) => (
          <button
            className={`${index === step ? "is-active" : ""}${index < step || (index === 2 && verified) ? " is-complete" : ""}`}
            disabled={busy || index > step}
            key={item.title}
            onClick={() => void safeMove(index)}
            type="button"
          >
            <span>{index < step || (index === 2 && verified) ? <Icon name="check" /> : index + 1}</span>
            <em>{item.title}</em>
          </button>
        ))}
      </div>

      <div className="mcp-stage">
        {guideMedia ? (
          <TutorialVideo
            copy={copy}
            label={`${copy.guideVideo}: ${steps[step]!.title}`}
            src={guideMedia}
          />
        ) : null}

        <AnimatePresence mode="wait" initial={false}>
          <motion.section
            animate={{ opacity: 1, x: 0 }}
            className="wizard-content"
            exit={{ opacity: 0, x: -8 }}
            initial={{ opacity: 0, x: 8 }}
            key={step}
            transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
          >
            <header>
              <span>0{step + 1}</span>
              <div>
                <h2>{steps[step]!.title}</h2>
                <p>{steps[step]!.body}</p>
              </div>
            </header>

            {step === 0 ? (
              <div className="inline-actions">
                <SecondaryButton icon="external" onClick={() => void openExternal(snapshot.urls.tunnels)}>
                  {copy.openTunnels}
                </SecondaryButton>
                <SecondaryButton icon="external" onClick={() => void openExternal(snapshot.urls.keys)}>
                  {copy.openKeys}
                </SecondaryButton>
              </div>
            ) : null}
            {step === 1 ? (
              credentialsConfigured && !replacingCredentials ? (
                <div className="saved-credentials">
                  <NoticeRow icon="check" tone="success">
                    <span>
                      <strong>{copy.credentialsConfigured}</strong>
                      <small>{copy.credentialsConfiguredBody}</small>
                    </span>
                  </NoticeRow>
                  <button
                    className="text-button"
                    disabled={busy}
                    onClick={() => setReplacingCredentials(true)}
                    type="button"
                  >
                    {copy.replaceCredentials}
                  </button>
                </div>
              ) : (
                <div className="field-list">
                  <FieldRow label={copy.tunnelId}>
                    <input
                      autoCapitalize="none"
                      autoCorrect="off"
                      onChange={(event) => setTunnelId(event.target.value)}
                      placeholder="tunnel_…"
                      spellCheck={false}
                      value={tunnelId}
                    />
                  </FieldRow>
                  <FieldRow label={copy.runtimeKey}>
                    <input
                      autoCapitalize="none"
                      autoCorrect="off"
                      onChange={(event) => setRuntimeKey(event.target.value)}
                      placeholder="sk-…"
                      spellCheck={false}
                      type="password"
                      value={runtimeKey}
                    />
                  </FieldRow>
                  {credentialsConfigured ? (
                    <button
                      className="text-button keep-credentials"
                      disabled={busy}
                      onClick={() => {
                        setTunnelId("");
                        setRuntimeKey("");
                        setReplacingCredentials(false);
                      }}
                      type="button"
                    >
                      {copy.keepCredentials}
                    </button>
                  ) : null}
                </div>
              )
            ) : null}
            {step === 1 ? (
              <p className="mcp-step-two-hint">
                {manualInteraction || configuringInactiveMode || snapshot.state.coreSetupComplete
                  ? copy.mcpStepTwoHint
                  : copy.mcpSetupRequired}
              </p>
            ) : null}
            {step === 2 ? (
              <div className="connector-actions">
                <NoticeRow icon="alert" tone="warning">
                  {manualInteraction
                    ? copy.manualConnectorNotice
                    : devProfile ? copy.devConnectorIsolationNotice : copy.connectorMigrationNotice}
                </NoticeRow>
                <div className="connector-name">
                  <span>{copy.connectorName}</span>
                  <code>{snapshot.connectorNames[interactionMode]}</code>
                </div>
                <div className="inline-actions">
                  <SecondaryButton
                    icon="external"
                    onClick={() => void (async () => {
                      setError(null);
                      try {
                        await api!.openExternal(snapshot.urls.connectors);
                      } catch (cause) {
                        setError(messageOf(cause));
                      }
                    })()}
                  >
                    {copy.openConnectors}
                  </SecondaryButton>
                </div>
                {doctor ? <DoctorSummary copy={copy} language={language} report={doctor} /> : null}
              </div>
            ) : null}
          </motion.section>
        </AnimatePresence>
      </div>

      <div className="wizard-footer">
        <button className="text-button" disabled={step === 0 || busy} onClick={() => void safeMove(step - 1)} type="button">
          {copy.previous}
        </button>
        {step === 0 ? <PrimaryButton disabled={busy} onClick={() => void safeMove(1)}>{copy.next}</PrimaryButton> : null}
        {step === 1 ? (
          <PrimaryButton
            disabled={
              busy
              || (!manualInteraction && !configuringInactiveMode && !snapshot.state.coreSetupComplete)
              || ((!credentialsConfigured || replacingCredentials) && (!tunnelId || !runtimeKey))
            }
            onClick={() => void install()}
          >
            {busy ? copy.running : credentialsConfigured && !replacingCredentials ? copy.reconnect : copy.connect}
          </PrimaryButton>
        ) : null}
        {step === 2 ? (
          <>
            {verified ? (
              <SecondaryButton disabled={busy} onClick={() => void verify()}>
                {copy.verifyRuntime}
              </SecondaryButton>
            ) : null}
            <PrimaryButton
              disabled={busy}
              onClick={() => void (verified ? onDone() : verify())}
            >
              {busy
                ? operation?.name === "mcp-verification" && operation.status === "running"
                  ? localizeRuntimeMessage(copy, operation.message, undefined, language)
                  : copy.running
                : verified ? copy.done : copy.verifyRuntime}
            </PrimaryButton>
          </>
        ) : null}
      </div>
    </ContentSurface>
  );
}

function ActivitySurface({
  copy,
  language,
  logs,
  browser,
  openTab,
  setError,
}: {
  copy: Copy;
  language: Language;
  logs: LogRecord[];
  browser: BrowserState | null;
  openTab: (id: string) => Promise<void>;
  setError: (error: string | null) => void;
}) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, []);
  const states = {
    preparing: copy.activityPreparing, sending: copy.activitySending, chatgpt: copy.activityChatgpt,
    tools: copy.activityTools, approval: copy.activityApproval, unknown: copy.activityUnknown,
    stale: copy.activityStale, "sign-in": copy.stepAccount,
  };
  const tasks = (browser?.tabs ?? []).flatMap(tab => {
    const activity = describeTurnActivity(tab, now);
    return activity ? [{ tab, activity }] : [];
  });
  const duration = (ms: number) => {
    const seconds = Math.floor(ms / 1_000);
    return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
  };
  return (
    <ContentSurface subtitle={copy.activitySubtitle} title={copy.activityTitle}>
      {tasks.length > 0 ? (
        <section className="activity-tasks" aria-label={copy.activityTasks}>
          <div className="section-heading"><span>{copy.activityTasks}</span></div>
          {tasks.map(({ tab, activity }) => (
            <article className="activity-task" key={tab.id}>
              <StateDot state={activity.state === "sign-in" ? "error" : ["unknown", "stale"].includes(activity.state) ? "idle" : "busy"} />
              <div className="activity-task-detail">
                <span className="activity-task-title">{browserTabTitleFromTitle(tab.title, copy)}</span>
                <strong>{states[activity.state]}</strong>
                <span className="activity-task-time">
                  {activity.elapsedMs !== null && activity.state !== "unknown"
                    ? copy.activityElapsed.replace("{time}", duration(activity.elapsedMs))
                    : activity.ageMs !== null ? copy.activityObserved.replace("{time}", duration(activity.ageMs)) : null}
                </span>
              </div>
              <SecondaryButton onClick={() => void openTab(tab.id).catch(cause => setError(messageOf(cause)))}>
                {copy.openChatgpt}
              </SecondaryButton>
            </article>
          ))}
        </section>
      ) : null}
      <div className="section-heading activity-heading">
        <span>{copy.recentActivity}</span>
        <SecondaryButton
          icon="external"
          onClick={() => void api!.exportLogs().catch((cause) => setError(messageOf(cause)))}
        >
          {copy.exportSafeLog}
        </SecondaryButton>
      </div>
      <div className="activity-table">
        {logs.length === 0 ? (
          <div className="surface-empty">
            <Icon name="logs" />
            <span>{copy.noLogs}</span>
          </div>
        ) : null}
        {[...logs].reverse().map((record, index) => (
          <div className="activity-row" key={`${record.at}-${record.event}-${index}`}>
            <StateDot state={record.level === "error" ? "error" : record.level === "warning" ? "busy" : "ready"} />
            <div>
              <strong>{humanEvent(record.event)}</strong>
              <span>{logDetail(record.detail)}</span>
            </div>
            <time>{formatTime(record.at, language)}</time>
          </div>
        ))}
      </div>
    </ContentSurface>
  );
}

function SettingsSurface({
  configureInteractionMode,
  copy,
  devProfile,
  language,
  setError,
  snapshot,
  updateState,
}: {
  configureInteractionMode: (mode: BrowserInteractionMode) => void;
  copy: Copy;
  devProfile: boolean;
  language: Language;
  setError: (error: string | null) => void;
  snapshot: LauncherSnapshot;
  updateState: (state: LauncherState) => void;
}) {
  const [doctor, setDoctor] = useState<DoctorReport | null>(null);
  const [busy, setBusy] = useState(false);
  const [turnsCancelled, setTurnsCancelled] = useState(false);
  const [integrationRemoved, setIntegrationRemoved] = useState(false);
  const [confirmBrowserReset, setConfirmBrowserReset] = useState(false);
  const [browserDataReset, setBrowserDataReset] = useState(false);
  const currentPluginName = snapshot.connectorNames[snapshot.state.browserInteractionMode];
  const [nameSuffix, setNameSuffix] = useState(currentPluginName.slice(6));
  const [confirmNameChange, setConfirmNameChange] = useState(false);
  const [tabTitleTemplate, setTabTitleTemplate] = useState(snapshot.state.tabTitleTemplate);
  const proposedName = `Codex ${nameSuffix.trim()}`;
  useEffect(() => {
    setNameSuffix(currentPluginName.slice(6));
    setConfirmNameChange(false);
  }, [currentPluginName]);
  useEffect(() => {
    setTabTitleTemplate(snapshot.state.tabTitleTemplate);
  }, [snapshot.state.tabTitleTemplate]);
  const changePluginName = async () => {
    setBusy(true);
    setError(null);
    try {
      updateState(await api!.setConnectorNameSuffix(nameSuffix.trim()));
      setConfirmNameChange(false);
      configureInteractionMode(snapshot.state.browserInteractionMode);
    } catch (cause) {
      setError(messageOf(cause));
    } finally {
      setBusy(false);
    }
  };

  const updateLanguage = async (next: Language) => {
    try {
      updateState(await api!.setLanguage(next));
    } catch (cause) {
      setError(messageOf(cause));
    }
  };
  const runDoctor = async () => {
    setBusy(true);
    try {
      setDoctor(await api!.doctor());
    } catch (cause) {
      setError(messageOf(cause));
    } finally {
      setBusy(false);
    }
  };
  const cancelTurns = async () => {
    setBusy(true);
    setError(null);
    try {
      await api!.cancelTurns();
      setTurnsCancelled(true);
    } catch (cause) {
      setError(messageOf(cause));
    } finally {
      setBusy(false);
    }
  };
  const setBiggerContext = async (enabled: boolean) => {
    setBusy(true);
    setError(null);
    try {
      updateState(await api!.setBiggerContext(enabled));
    } catch (cause) {
      setError(messageOf(cause));
    } finally {
      setBusy(false);
    }
  };
  const setComposerPredictions = async (enabled: boolean) => {
    setBusy(true);
    setError(null);
    try {
      updateState(await api!.setComposerPredictions(enabled));
    } catch (cause) {
      setError(messageOf(cause));
    } finally {
      setBusy(false);
    }
  };
  const setSkillAttachments = async (enabled: boolean) => {
    setBusy(true);
    setError(null);
    try {
      updateState(await api!.setSkillAttachments(enabled));
    } catch (cause) {
      setError(messageOf(cause));
    } finally {
      setBusy(false);
    }
  };
  const setAutoApproveToolCalls = async (enabled: boolean) => {
    setBusy(true);
    setError(null);
    try {
      updateState(await api!.setAutoApproveToolCalls(enabled));
    } catch (cause) {
      setError(messageOf(cause));
    } finally {
      setBusy(false);
    }
  };
  const setFreshConversationPerTurn = async (enabled: boolean) => {
    setBusy(true);
    setError(null);
    try {
      updateState(await api!.setFreshConversationPerTurn(enabled));
    } catch (cause) {
      setError(messageOf(cause));
    } finally {
      setBusy(false);
    }
  };
  const setTemporaryChats = async (enabled: boolean) => {
    setBusy(true);
    setError(null);
    try {
      updateState(await api!.setTemporaryChats(enabled));
    } catch (cause) {
      setError(messageOf(cause));
    } finally {
      setBusy(false);
    }
  };
  const resetEmbeddedBrowserData = async () => {
    setBusy(true);
    setError(null);
    try {
      await api!.resetEmbeddedBrowserData();
      setBrowserDataReset(true);
      setConfirmBrowserReset(false);
    } catch (cause) {
      setError(messageOf(cause));
    } finally {
      setBusy(false);
    }
  };
  const setInteractionMode = async (mode: BrowserInteractionMode) => {
    setBusy(true);
    setError(null);
    try {
      const result = await api!.setBrowserInteractionMode(mode);
      updateState(result.state);
      if (result.credentialsRequired) configureInteractionMode(result.targetMode);
    } catch (cause) {
      setError(messageOf(cause));
    } finally {
      setBusy(false);
    }
  };
  const uninstallIntegration = async () => {
    setBusy(true);
    setError(null);
    try {
      const result = await api!.uninstallIntegration();
      if (!result.cancelled) {
        updateState(result.state);
        setIntegrationRemoved(true);
      }
    } catch (cause) {
      setError(messageOf(cause));
    } finally {
      setBusy(false);
    }
  };

  return (
    <ContentSurface narrow title={devProfile ? copy.devSettingsTitle : copy.settingsTitle}>
      <SectionHeading label={copy.general} />
      <div className="settings-list">
        {snapshot.packaged && snapshot.update.status !== "disabled" ? (
          <UpdateSettings copy={copy} language={language} update={snapshot.update}
            version={snapshot.version} onCheck={() => api!.checkForUpdates()} setError={setError} />
        ) : null}
        {!devProfile ? <SettingRow body={copy.launchAtLoginBody} flushAfter label={copy.launchAtLogin}>
          <Switch
            checked={snapshot.state.autoStart}
            onChange={(checked) => void api!.setAutostart(checked)
              .then((result) => updateState(result.state))
              .catch((cause) => setError(messageOf(cause)))}
          />
        </SettingRow> : null}
        <InteractionModePicker
          copy={copy}
          disabled={busy}
          mode={snapshot.state.browserInteractionMode}
          onChange={(mode) => void setInteractionMode(mode)}
        />
        <div className="plugin-name-setting">
          <SettingRow body={copy.pluginNameBody} label={copy.pluginName}>
            <div className="plugin-name-input">
              <span aria-hidden="true">Codex</span>
              <input
                aria-label={copy.pluginName}
                disabled={busy || !snapshot.state.coreSetupComplete}
                maxLength={74}
                onChange={event => { setNameSuffix(event.target.value); setConfirmNameChange(false); }}
                value={nameSuffix}
              />
            </div>
          </SettingRow>
          <code>{proposedName}</code>
          {confirmNameChange ? <>
            <p>{copy.pluginNameWarning}</p>
            <div className="manual-turn-actions">
              <SecondaryButton disabled={busy} onClick={() => setConfirmNameChange(false)}>{copy.previous}</SecondaryButton>
              <PrimaryButton disabled={busy} onClick={() => void changePluginName()}>{copy.pluginNameConfirm}</PrimaryButton>
            </div>
          </> : <SecondaryButton
            disabled={busy || !snapshot.state.coreSetupComplete || !nameSuffix.trim() || proposedName === currentPluginName}
            onClick={() => setConfirmNameChange(true)}
          >{copy.pluginNameChange}</SecondaryButton>}
        </div>
        <SettingRow body={devProfile ? copy.devKeepRunningBody : copy.keepRunningOnCloseBody} label={copy.keepRunningOnClose}>
          <Switch
            checked={snapshot.state.keepRunningOnClose}
            onChange={(checked) => void api!.setPreference("keepRunningOnClose", checked)
              .then(updateState)
              .catch((cause) => setError(messageOf(cause)))}
          />
        </SettingRow>
        <SettingRow body={copy.showDuringTurnsBody} label={copy.showDuringTurns}>
          <Switch
            checked={snapshot.state.showBrowserDuringTurns}
            disabled={snapshot.state.browserInteractionMode === "manual"}
            onChange={(checked) => void api!.setPreference("showBrowserDuringTurns", checked)
              .then(updateState)
              .catch((cause) => setError(messageOf(cause)))}
          />
        </SettingRow>
        <SettingRow body={copy.manualSubmitTimerBody} label={copy.manualSubmitTimer}>
          <ManualTimerControl
            disabled={busy}
            enabled={snapshot.state.manualSubmitTimerEnabled}
            label={copy.manualSubmitTimer}
            onToggle={(checked) => void api!.setPreference("manualSubmitTimerEnabled", checked)
              .then(updateState)
              .catch((cause) => setError(messageOf(cause)))}
            onTimeoutCommit={(seconds) => void api!.setPreference("manualSubmitTimeoutSec", seconds)
              .then(updateState)
              .catch((cause) => setError(messageOf(cause)))}
            timeoutSec={snapshot.state.manualSubmitTimeoutSec}
            unit={copy.manualTimerSecondsUnit}
          />
        </SettingRow>
        <SettingRow body={copy.manualCompactionSubmitTimerBody} label={copy.manualCompactionSubmitTimer}>
          <ManualTimerControl
            disabled={busy}
            enabled={snapshot.state.manualCompactionSubmitTimerEnabled}
            label={copy.manualCompactionSubmitTimer}
            onToggle={(checked) => void api!.setPreference("manualCompactionSubmitTimerEnabled", checked)
              .then(updateState)
              .catch((cause) => setError(messageOf(cause)))}
            onTimeoutCommit={(seconds) => void api!.setPreference("manualCompactionSubmitTimeoutSec", seconds)
              .then(updateState)
              .catch((cause) => setError(messageOf(cause)))}
            timeoutSec={snapshot.state.manualCompactionSubmitTimeoutSec}
            unit={copy.manualTimerSecondsUnit}
          />
        </SettingRow>
        <SettingRow body={copy.autoCopyManualPromptBody} label={copy.autoCopyManualPrompt}>
          <Switch
            checked={snapshot.state.autoCopyManualPrompt}
            disabled={busy}
            onChange={(checked) => void api!.setPreference("autoCopyManualPrompt", checked)
              .then(updateState)
              .catch((cause) => setError(messageOf(cause)))}
          />
        </SettingRow>
        <SettingRow body={copy.focusWindowOnManualTurnBody} label={copy.focusWindowOnManualTurn}>
          <Switch
            checked={snapshot.state.focusWindowOnManualTurn}
            disabled={busy}
            onChange={(checked) => void api!.setPreference("focusWindowOnManualTurn", checked)
              .then(updateState)
              .catch((cause) => setError(messageOf(cause)))}
          />
        </SettingRow>
        <SettingRow body={copy.tabIndicatorStyleBody} label={copy.tabIndicatorStyle}>
          <select
            aria-label={copy.tabIndicatorStyle}
            className="language-menu-trigger"
            disabled={busy}
            onChange={(event) => void api!.setPreference("tabIndicatorStyle", event.target.value as "minimal" | "vivid")
              .then(updateState)
              .catch((cause) => setError(messageOf(cause)))}
            value={snapshot.state.tabIndicatorStyle}
          >
            <option value="vivid">{copy.tabIndicatorStyleVivid}</option>
            <option value="minimal">{copy.tabIndicatorStyleMinimal}</option>
          </select>
        </SettingRow>
        <SettingRow body={copy.tabPulseOnlyWhenAwaitingUserBody} label={copy.tabPulseOnlyWhenAwaitingUser}>
          <Switch
            checked={snapshot.state.tabPulseOnlyWhenAwaitingUser}
            disabled={busy}
            onChange={(checked) => void api!.setPreference("tabPulseOnlyWhenAwaitingUser", checked)
              .then(updateState)
              .catch((cause) => setError(messageOf(cause)))}
          />
        </SettingRow>
        <SettingRow body={copy.maxBrowserTabsBody} label={copy.maxBrowserTabs}>
          <select
            aria-label={copy.maxBrowserTabs}
            className="language-menu-trigger"
            disabled={busy}
            onChange={(event) => void api!.setPreference("maxBrowserTabs", Number(event.target.value))
              .then(updateState)
              .catch((cause) => setError(messageOf(cause)))}
            value={snapshot.state.maxBrowserTabs}
          >
            {Array.from({ length: 20 }, (_unused, index) => index + 1).map((count) => (
              <option key={count} value={count}>{count}</option>
            ))}
          </select>
        </SettingRow>
        <SettingRow body={copy.maxActiveManualTurnsBody} label={copy.maxActiveManualTurns}>
          <NumberPreferenceInput
            disabled={busy}
            label={copy.maxActiveManualTurns}
            max={12}
            min={0}
            onCommit={(value) => void api!.setPreference("maxActiveManualTurns", value)
              .then(updateState)
              .catch((cause) => setError(messageOf(cause)))}
            value={snapshot.state.maxActiveManualTurns}
          />
        </SettingRow>
        <SettingRow body={copy.manualTabOpenCooldownSecBody} label={copy.manualTabOpenCooldownSec}>
          <NumberPreferenceInput
            disabled={busy}
            label={copy.manualTabOpenCooldownSec}
            max={120}
            min={0}
            onCommit={(value) => void api!.setPreference("manualTabOpenCooldownSec", value)
              .then(updateState)
              .catch((cause) => setError(messageOf(cause)))}
            value={snapshot.state.manualTabOpenCooldownSec}
          />
        </SettingRow>
        <SettingRow body={copy.tabTitleTemplateBody} label={copy.tabTitleTemplate}>
          <div className="setting-input-stack">
            <input
              aria-label={copy.tabTitleTemplate}
              className="setting-text-input"
              disabled={busy}
              maxLength={120}
              onBlur={() => {
                const trimmed = tabTitleTemplate.trim().slice(0, 120).trim();
                if (trimmed !== snapshot.state.tabTitleTemplate) {
                  void api!.setPreference("tabTitleTemplate", trimmed)
                    .then(updateState)
                    .catch((cause) => setError(messageOf(cause)));
                }
              }}
              onChange={(event) => setTabTitleTemplate(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.currentTarget.blur();
                }
              }}
              placeholder="{project}: {prompt}"
              type="text"
              value={tabTitleTemplate}
            />
            <span className="setting-input-preview">
              {copy.tabTitleTemplatePreview.replace("{title}", formatTabTitlePreview(tabTitleTemplate))}
            </span>
          </div>
        </SettingRow>
        <SettingRow body={copy.multiRowBrowserTabsBody} label={copy.multiRowBrowserTabs}>
          <Switch
            checked={snapshot.state.multiRowBrowserTabs}
            disabled={busy}
            onChange={(checked) => void api!.setPreference("multiRowBrowserTabs", checked)
              .then(updateState)
              .catch((cause) => setError(messageOf(cause)))}
          />
        </SettingRow>
        <SettingRow body={copy.confirmCloseBrowserTabBody} label={copy.confirmCloseBrowserTab}>
          <Switch
            checked={snapshot.state.confirmCloseBrowserTab}
            disabled={busy}
            onChange={(checked) => void api!.setPreference("confirmCloseBrowserTab", checked)
              .then(updateState)
              .catch((cause) => setError(messageOf(cause)))}
          />
        </SettingRow>
        <SettingRow
          body={snapshot.state.browserInteractionMode === "manual"
            ? copy.manualBiggerContextUnavailable
            : copy.biggerContextBody}
          label={copy.biggerContext}
        >
          <Switch
            checked={snapshot.state.experimentalBiggerContext}
            disabled={busy
              || snapshot.state.browserInteractionMode === "manual"
              || (snapshot.state.biggerContextAvailable !== true && !snapshot.state.experimentalBiggerContext)
              || snapshot.state.coreSetupComplete !== true}
            onChange={(checked) => void setBiggerContext(checked)}
          />
        </SettingRow>
        <SettingRow body={copy.composerPredictionsBody} label={copy.composerPredictions}>
          <Switch
            checked={snapshot.state.composerPredictionsEnabled}
            disabled={busy || !snapshot.state.coreSetupComplete}
            onChange={(checked) => void setComposerPredictions(checked)}
          />
        </SettingRow>
        <SettingRow body={snapshot.state.browserInteractionMode === "manual"
          ? copy.manualSkillAttachmentsUnavailable : copy.skillAttachmentsBody} label={copy.skillAttachments}>
          <Switch
            checked={snapshot.state.experimentalSkillAttachments}
            disabled={busy || snapshot.state.browserInteractionMode === "manual" || !snapshot.state.coreSetupComplete}
            onChange={(checked) => void setSkillAttachments(checked)}
          />
        </SettingRow>
        <SettingRow body={snapshot.state.browserInteractionMode === "manual"
          ? copy.manualFreshConversationUnavailable : copy.freshConversationBody} label={copy.freshConversation}>
          <Switch
            checked={snapshot.state.experimentalFreshConversationPerTurn}
            disabled={busy || snapshot.state.browserInteractionMode === "manual" || snapshot.state.coreSetupComplete !== true}
            onChange={(checked) => void setFreshConversationPerTurn(checked)}
          />
        </SettingRow>
        <SettingRow body={snapshot.state.browserInteractionMode === "manual"
          ? copy.manualAutoApproveUnavailable : copy.autoApproveToolsBody} label={copy.autoApproveTools}>
          <Switch
            checked={snapshot.state.browserInteractionMode !== "manual" && snapshot.state.autoApproveToolCalls}
            disabled={busy || snapshot.state.browserInteractionMode === "manual" || !snapshot.state.coreSetupComplete}
            onChange={(checked) => void setAutoApproveToolCalls(checked)}
          />
        </SettingRow>
        <SettingRow body={copy.temporaryChatsBody} label={copy.temporaryChats}>
          <Switch
            checked={snapshot.state.useTemporaryChats}
            disabled={busy || snapshot.state.coreSetupComplete !== true}
            onChange={(checked) => void setTemporaryChats(checked)}
          />
        </SettingRow>
        <SettingRow
          body={confirmBrowserReset ? copy.embeddedBrowserResetConfirm
            : browserDataReset ? copy.embeddedBrowserResetSuccess : copy.embeddedBrowserResetBody}
          label={copy.embeddedBrowserReset}
        >
          {confirmBrowserReset ? (
            <div className="manual-turn-actions">
              <SecondaryButton disabled={busy} onClick={() => setConfirmBrowserReset(false)}>{copy.close}</SecondaryButton>
              <PrimaryButton disabled={busy} onClick={() => void resetEmbeddedBrowserData()}>{copy.reset}</PrimaryButton>
            </div>
          ) : (
            <SecondaryButton disabled={busy} onClick={() => { setBrowserDataReset(false); setConfirmBrowserReset(true); }}>
              {copy.reset}
            </SecondaryButton>
          )}
        </SettingRow>
        <SettingRow body={copy.embeddedBrowserLanguageHint} label={copy.language}>
          <LanguageMenu copy={copy} language={language} onChange={(next) => void updateLanguage(next)} />
        </SettingRow>
      </div>

      {!devProfile && snapshot.state.codexRestartRequired ? (
        <NoticeRow icon="alert" tone="warning">
          {copy.restartCodex}
        </NoticeRow>
      ) : null}

      <SectionHeading label={copy.zeroRiskAlertsSection} spaced />
      <div className="settings-group">
        <SettingRow body={copy.manualAlertsEnabledBody} label={copy.manualAlertsEnabled}>
          <Switch
            checked={snapshot.state.manualAlertsEnabled}
            disabled={busy}
            onChange={(checked) => void api!.setManualAlertSettings({ manualAlertsEnabled: checked })
              .then(updateState)
              .catch(cause => setError(messageOf(cause)))}
          />
        </SettingRow>
        <SettingRow body={copy.manualAlertOnInitialBody} label={copy.manualAlertOnInitial}>
          <Switch
            checked={snapshot.state.manualAlertOnInitial}
            disabled={busy || !snapshot.state.manualAlertsEnabled}
            onChange={(checked) => void api!.setManualAlertSettings({ manualAlertOnInitial: checked })
              .then(updateState)
              .catch(cause => setError(messageOf(cause)))}
          />
        </SettingRow>
        <SettingRow body={copy.manualAlertOnCompactionBody} label={copy.manualAlertOnCompaction}>
          <Switch
            checked={snapshot.state.manualAlertOnCompaction}
            disabled={busy || !snapshot.state.manualAlertsEnabled}
            onChange={(checked) => void api!.setManualAlertSettings({ manualAlertOnCompaction: checked })
              .then(updateState)
              .catch(cause => setError(messageOf(cause)))}
          />
        </SettingRow>
        <SettingRow body={copy.manualAlertOnPostCompactionBody} label={copy.manualAlertOnPostCompaction}>
          <Switch
            checked={snapshot.state.manualAlertOnPostCompaction}
            disabled={busy || !snapshot.state.manualAlertsEnabled}
            onChange={(checked) => void api!.setManualAlertSettings({ manualAlertOnPostCompaction: checked })
              .then(updateState)
              .catch(cause => setError(messageOf(cause)))}
          />
        </SettingRow>
        <SettingRow body={copy.manualAlertOnRetainedBody} label={copy.manualAlertOnRetained}>
          <Switch
            checked={snapshot.state.manualAlertOnRetained}
            disabled={busy || !snapshot.state.manualAlertsEnabled}
            onChange={(checked) => void api!.setManualAlertSettings({ manualAlertOnRetained: checked })
              .then(updateState)
              .catch(cause => setError(messageOf(cause)))}
          />
        </SettingRow>
        <SettingRow body={copy.manualAlertSoundPresetBody} label={copy.manualAlertSoundPreset}>
          <div className="manual-turn-actions">
            <select
              className="alert-select"
              disabled={busy}
              value={snapshot.state.manualAlertSoundPreset}
              onChange={(event) => void api!.setManualAlertSettings({
                manualAlertSoundPreset: event.target.value as ManualAlertSoundPreset,
              })
                .then(updateState)
                .catch(cause => setError(messageOf(cause)))}
            >
              <option value="chime">{copy.manualAlertPresetChime}</option>
              <option value="double-beep">{copy.manualAlertPresetDoubleBeep}</option>
              <option value="bell">{copy.manualAlertPresetBell}</option>
              <option value="pulse">{copy.manualAlertPresetPulse}</option>
              <option value="custom">{copy.manualAlertPresetCustom}</option>
            </select>
            <SecondaryButton
              disabled={busy}
              onClick={() => {
                const engine = new AlertSoundEngine();
                void engine.test(
                  {
                    preset: snapshot.state.manualAlertSoundPreset,
                    customSoundPath: snapshot.state.manualAlertCustomSoundPath,
                    mode: "once",
                    repeatIntervalSec: snapshot.state.manualAlertRepeatIntervalSec,
                  },
                  (filePath) => api!.readAlertSound(filePath),
                ).catch(cause => setError(messageOf(cause)));
              }}
            >
              {copy.manualAlertTestSound}
            </SecondaryButton>
          </div>
        </SettingRow>
        {snapshot.state.manualAlertSoundPreset === "custom" ? (
          <SettingRow
            body={snapshot.state.manualAlertCustomSoundPath || copy.manualAlertCustomSoundNone}
            label={copy.manualAlertPresetCustom}
          >
            <SecondaryButton
              disabled={busy}
              onClick={() => void api!.pickAlertSound()
                .then((picked) => {
                  if (!picked) return null;
                  return api!.setManualAlertSettings({ manualAlertCustomSoundPath: picked });
                })
                .then((next) => { if (next) updateState(next); })
                .catch(cause => setError(messageOf(cause)))}
            >
              {copy.manualAlertCustomSoundPick}
            </SecondaryButton>
          </SettingRow>
        ) : null}
        <details className="alert-event-sounds">
          <summary className="alert-event-sounds-summary">
            <span>{copy.manualAlertEventSounds}</span>
            <span className="alert-event-sounds-hint">{copy.manualAlertEventSoundsBody}</span>
          </summary>
          <div className="alert-event-sounds-list">
            {(
              [
                ["initial", copy.manualAlertEventInitial],
                ["retained", copy.manualAlertEventRetained],
                ["compaction", copy.manualAlertEventCompaction],
                ["post-compaction", copy.manualAlertEventPostCompaction],
                ["connect-warning", copy.manualAlertEventConnectWarning],
                ["unfinalized", copy.manualAlertEventUnfinalized],
              ] as Array<[ManualAlertEventKey, string]>
            ).map(([eventKey, eventLabel]) => {
              const entry = snapshot.state.manualAlertEventSounds?.[eventKey];
              const preset: ManualAlertEventSoundPreset = entry?.preset ?? "default";
              const customPath = entry?.customSoundPath ?? null;
              return (
                <div className="alert-event-sound-row" key={eventKey}>
                  <span className="alert-event-sound-label">{eventLabel}</span>
                  <div className="manual-turn-actions">
                    <select
                      className="alert-select"
                      disabled={busy}
                      value={preset}
                      onChange={(event) => {
                        const nextPreset = event.target.value as ManualAlertEventSoundPreset;
                        const nextMap = { ...snapshot.state.manualAlertEventSounds };
                        if (nextPreset === "default") {
                          delete nextMap[eventKey];
                        } else {
                          nextMap[eventKey] = {
                            preset: nextPreset,
                            customSoundPath: nextPreset === "custom" ? customPath : null,
                          };
                        }
                        void api!.setManualAlertSettings({ manualAlertEventSounds: nextMap })
                          .then(updateState)
                          .catch(cause => setError(messageOf(cause)));
                      }}
                    >
                      <option value="default">{copy.manualAlertPresetDefault}</option>
                      <option value="chime">{copy.manualAlertPresetChime}</option>
                      <option value="double-beep">{copy.manualAlertPresetDoubleBeep}</option>
                      <option value="bell">{copy.manualAlertPresetBell}</option>
                      <option value="pulse">{copy.manualAlertPresetPulse}</option>
                      <option value="custom">{copy.manualAlertPresetCustom}</option>
                    </select>
                    {preset === "custom" ? (
                      <SecondaryButton
                        disabled={busy}
                        onClick={() => void api!.pickAlertSound()
                          .then((picked) => {
                            if (!picked) return null;
                            const nextMap = {
                              ...snapshot.state.manualAlertEventSounds,
                              [eventKey]: { preset: "custom" as const, customSoundPath: picked },
                            };
                            return api!.setManualAlertSettings({ manualAlertEventSounds: nextMap });
                          })
                          .then((next) => { if (next) updateState(next); })
                          .catch(cause => setError(messageOf(cause)))}
                      >
                        {customPath ? customPath.split(/[\\/]/).pop() : copy.manualAlertCustomSoundPick}
                      </SecondaryButton>
                    ) : null}
                    <SecondaryButton
                      disabled={busy}
                      onClick={() => {
                        const engine = new AlertSoundEngine();
                        void engine.test(
                          {
                            ...resolveAlertSoundConfig(snapshot.state, eventKey),
                            mode: "once",
                          },
                          (filePath) => api!.readAlertSound(filePath),
                        ).catch(cause => setError(messageOf(cause)));
                      }}
                    >
                      {copy.manualAlertTestSound}
                    </SecondaryButton>
                  </div>
                </div>
              );
            })}
          </div>
        </details>
        <SettingRow body={copy.manualAlertModeBody} label={copy.manualAlertMode}>
          <select
            className="alert-select"
            disabled={busy || !snapshot.state.manualAlertsEnabled}
            value={snapshot.state.manualAlertMode}
            onChange={(event) => void api!.setManualAlertSettings({
              manualAlertMode: event.target.value as ManualAlertMode,
            })
              .then(updateState)
              .catch(cause => setError(messageOf(cause)))}
          >
            <option value="once">{copy.manualAlertModeOnce}</option>
            <option value="repeat">{copy.manualAlertModeRepeat}</option>
            <option value="continuous">{copy.manualAlertModeContinuous}</option>
          </select>
        </SettingRow>
        {snapshot.state.manualAlertMode === "repeat" ? (
          <SettingRow body={copy.manualAlertRepeatIntervalBody} label={copy.manualAlertRepeatInterval}>
            <input
              className="alert-number-input"
              disabled={busy || !snapshot.state.manualAlertsEnabled}
              max={300}
              min={2}
              type="number"
              value={snapshot.state.manualAlertRepeatIntervalSec}
              onChange={(event) => {
                const parsed = Number(event.target.value);
                if (!Number.isFinite(parsed)) return;
                void api!.setManualAlertSettings({ manualAlertRepeatIntervalSec: parsed })
                  .then(updateState)
                  .catch(cause => setError(messageOf(cause)));
              }}
            />
          </SettingRow>
        ) : null}
        <SettingRow body={copy.manualAlertConnectTimeoutBody} label={copy.manualAlertConnectTimeout}>
          <input
            className="alert-number-input"
            disabled={busy || !snapshot.state.manualAlertsEnabled}
            max={300}
            min={5}
            type="number"
            value={snapshot.state.manualAlertConnectTimeoutSec}
            onChange={(event) => {
              const parsed = Number(event.target.value);
              if (!Number.isFinite(parsed)) return;
              void api!.setManualAlertSettings({ manualAlertConnectTimeoutSec: parsed })
                .then(updateState)
                .catch(cause => setError(messageOf(cause)));
            }}
          />
        </SettingRow>
        <SettingRow body={copy.manualAlertCompactionConnectTimeoutBody} label={copy.manualAlertCompactionConnectTimeout}>
          <input
            className="alert-number-input"
            disabled={busy || !snapshot.state.manualAlertsEnabled}
            max={600}
            min={5}
            type="number"
            value={snapshot.state.manualAlertCompactionConnectTimeoutSec}
            onChange={(event) => {
              const parsed = Number(event.target.value);
              if (!Number.isFinite(parsed)) return;
              void api!.setManualAlertSettings({ manualAlertCompactionConnectTimeoutSec: parsed })
                .then(updateState)
                .catch(cause => setError(messageOf(cause)));
            }}
          />
        </SettingRow>
        <SettingRow body={copy.manualAlertOsNotificationBody} label={copy.manualAlertOsNotification}>
          <Switch
            checked={snapshot.state.manualAlertOsNotification}
            disabled={busy || !snapshot.state.manualAlertsEnabled}
            onChange={(checked) => void api!.setManualAlertSettings({ manualAlertOsNotification: checked })
              .then(updateState)
              .catch(cause => setError(messageOf(cause)))}
          />
        </SettingRow>
        <SettingRow
          body={
            snapshot.platform === "win32"
              ? copy.manualAlertFlashFrameBodyWin
              : snapshot.platform === "darwin"
                ? copy.manualAlertFlashFrameBodyMac
                : copy.manualAlertFlashFrameBody
          }
          label={
            snapshot.platform === "win32"
              ? copy.manualAlertFlashFrameWin
              : snapshot.platform === "darwin"
                ? copy.manualAlertFlashFrameMac
                : copy.manualAlertFlashFrame
          }
        >
          <Switch
            checked={snapshot.state.manualAlertFlashFrame}
            disabled={busy || !snapshot.state.manualAlertsEnabled}
            onChange={(checked) => void api!.setManualAlertSettings({ manualAlertFlashFrame: checked })
              .then(updateState)
              .catch(cause => setError(messageOf(cause)))}
          />
        </SettingRow>
        <SettingRow body={copy.taskbarAlertBadgeBody} label={copy.taskbarAlertBadge}>
          <Switch
            checked={snapshot.state.taskbarAlertBadge}
            disabled={busy}
            onChange={(checked) => void api!.setPreference("taskbarAlertBadge", checked)
              .then(updateState)
              .catch((cause) => setError(messageOf(cause)))}
          />
        </SettingRow>
      </div>

      <SectionHeading label={copy.unfinalizedDetection} spaced />
      <div className="settings-list">
        <SettingRow body={copy.unfinalizedDetectWebRequestBody} label={copy.unfinalizedDetectWebRequest}>
          <Switch
            checked={snapshot.state.unfinalizedDetectWebRequest}
            onChange={(checked) => void api!.setPreference("unfinalizedDetectWebRequest", checked)
              .then(updateState)
              .catch((cause) => setError(messageOf(cause)))}
          />
        </SettingRow>
        <SettingRow body={copy.unfinalizedWebRequestGraceSecBody} label={copy.unfinalizedWebRequestGraceSec}>
          <NumberPreferenceInput
            disabled={!snapshot.state.unfinalizedDetectWebRequest}
            label={copy.unfinalizedWebRequestGraceSec}
            max={120}
            min={1}
            onCommit={(value) => void api!.setPreference("unfinalizedWebRequestGraceSec", value)
              .then(updateState)
              .catch((cause) => setError(messageOf(cause)))}
            value={snapshot.state.unfinalizedWebRequestGraceSec}
          />
        </SettingRow>
        <SettingRow body={copy.unfinalizedDetectSentStreamBody} label={copy.unfinalizedDetectSentStream}>
          <Switch
            checked={snapshot.state.unfinalizedDetectSentStream}
            onChange={(checked) => void api!.setPreference("unfinalizedDetectSentStream", checked)
              .then(updateState)
              .catch((cause) => setError(messageOf(cause)))}
          />
        </SettingRow>
        <SettingRow body={copy.unfinalizedSentStreamGraceSecBody} label={copy.unfinalizedSentStreamGraceSec}>
          <NumberPreferenceInput
            disabled={!snapshot.state.unfinalizedDetectSentStream}
            label={copy.unfinalizedSentStreamGraceSec}
            max={120}
            min={1}
            onCommit={(value) => void api!.setPreference("unfinalizedSentStreamGraceSec", value)
              .then(updateState)
              .catch((cause) => setError(messageOf(cause)))}
            value={snapshot.state.unfinalizedSentStreamGraceSec}
          />
        </SettingRow>
        <SettingRow body={copy.unfinalizedDetectMcpSilenceBody} label={copy.unfinalizedDetectMcpSilence}>
          <Switch
            checked={snapshot.state.unfinalizedDetectMcpSilence}
            onChange={(checked) => void api!.setPreference("unfinalizedDetectMcpSilence", checked)
              .then(updateState)
              .catch((cause) => setError(messageOf(cause)))}
          />
        </SettingRow>
        <SettingRow body={copy.unfinalizedMcpSilenceSecBody} label={copy.unfinalizedMcpSilenceSec}>
          <NumberPreferenceInput
            disabled={!snapshot.state.unfinalizedDetectMcpSilence}
            label={copy.unfinalizedMcpSilenceSec}
            max={1800}
            min={15}
            onCommit={(value) => void api!.setPreference("unfinalizedMcpSilenceSec", value)
              .then(updateState)
              .catch((cause) => setError(messageOf(cause)))}
            value={snapshot.state.unfinalizedMcpSilenceSec}
          />
        </SettingRow>
        <SettingRow body={copy.unfinalizedOsNotificationBody} label={copy.unfinalizedOsNotification}>
          <Switch
            checked={snapshot.state.unfinalizedOsNotification}
            disabled={!snapshot.state.unfinalizedDetectWebRequest && !snapshot.state.unfinalizedDetectSentStream && !snapshot.state.unfinalizedDetectMcpSilence}
            onChange={(checked) => void api!.setPreference("unfinalizedOsNotification", checked)
              .then(updateState)
              .catch((cause) => setError(messageOf(cause)))}
          />
        </SettingRow>
        <SettingRow body={copy.unfinalizedPlaySoundBody} label={copy.unfinalizedPlaySound}>
          <Switch
            checked={snapshot.state.unfinalizedPlaySound}
            disabled={!snapshot.state.unfinalizedDetectWebRequest && !snapshot.state.unfinalizedDetectSentStream && !snapshot.state.unfinalizedDetectMcpSilence}
            onChange={(checked) => void api!.setPreference("unfinalizedPlaySound", checked)
              .then(updateState)
              .catch((cause) => setError(messageOf(cause)))}
          />
        </SettingRow>
      </div>
      <PromptProfilesSection
        busy={busy}
        copy={copy}
        filePathHint={`${snapshot.profilePaths?.coreHome ?? "~/.codex-chatgpt-web"}/prompt-profiles.json`}
        setBusy={setBusy}
        setError={setError}
        updateState={updateState}
      />

      <SectionHeading label={copy.diagnostics} spaced />
      <button className="diagnostic-row" disabled={busy} onClick={() => void runDoctor()} type="button">
        <Icon name="activity" />
        <span>
          <strong>{copy.runDoctor}</strong>
          <small>{doctor ? (doctor.ok ? copy.healthy : copy.needsAttention) : copy.status}</small>
        </span>
        <Icon name="chevron" />
      </button>
      {!devProfile ? <button className="diagnostic-row" disabled={busy} onClick={() => void cancelTurns()} type="button">
        <Icon name="close" />
        <span>
          <strong>{copy.cancelTurns}</strong>
          <small>{turnsCancelled ? copy.turnsCancelled : copy.cancelTurnsBody}</small>
        </span>
        <Icon name="chevron" />
      </button> : null}
      {!devProfile ? <button className="diagnostic-row" disabled={busy} onClick={() => void uninstallIntegration()} type="button">
        <Icon name="close" />
        <span>
          <strong>{copy.uninstallIntegration}</strong>
          <small>{integrationRemoved ? copy.integrationRemoved : copy.uninstallIntegrationBody}</small>
        </span>
        <Icon name="chevron" />
      </button> : null}
      {doctor ? <DoctorSummary copy={copy} language={language} report={doctor} /> : null}

      <div className="about-row">
        <BrandMark small />
        <span>
          <strong>{copy.product}</strong>
          <small>
            {devProfile ? `${copy.devBadge} · ${snapshot.profilePaths.coreHome} · ` : ""}
            {platformLabel(snapshot.platform)} · v{snapshot.version}
          </small>
        </span>
      </div>
    </ContentSurface>
  );
}

const PROMPT_CONTEXT_WINDOW_MIN = 16_000;
const PROMPT_CONTEXT_WINDOW_MAX = 1_050_000;
const PROMPT_AUTO_COMPACT_MIN = 8_000;
const PROMPT_AUTO_COMPACT_HEADROOM = 1_000;
const PROMPT_COMPACT_RETAINED_USER_CHARS_MIN = 0;
const PROMPT_COMPACT_RETAINED_USER_CHARS_MAX = 80_000;
const PROMPT_MAX_TOOL_RESULT_CHARS_MIN = 0;
const PROMPT_MAX_TOOL_RESULT_CHARS_MAX = 200_000;

const PROMPT_OVERRIDE_FIELDS = [
  "sharedContract",
  "transportContract",
  "answerContract",
  "compactPrompt",
  "mcpInstructions",
] as const;

type PromptOverrideField = typeof PROMPT_OVERRIDE_FIELDS[number];

function formatTokenCountK(tokens: number): string {
  return tokens >= 1000 ? `${Math.round(tokens / 1000)}k` : String(tokens);
}

function clampOptionalInt(value: number | undefined, min: number, max: number): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value)) return undefined;
  return Math.max(min, Math.min(max, Math.trunc(value)));
}

function resolveProfileOptimizationBadges(
  profile: Pick<
    PromptProfile,
    "deduplicateContext" | "thinContextRetrieval" | "compactRetainedUserChars" | "maxToolResultChars"
  >,
  copy: Copy,
): string[] {
  const badges: string[] = [];
  if (profile.deduplicateContext) {
    badges.push(copy.promptProfileBadgeDedup);
  }
  if (profile.thinContextRetrieval) {
    badges.push(copy.promptProfileBadgeThinRetrieval);
  }
  if (typeof profile.compactRetainedUserChars === "number") {
    const formatted = profile.compactRetainedUserChars === 0
      ? "0"
      : formatTokenCountK(profile.compactRetainedUserChars);
    badges.push(copy.promptProfileBadgeRetainedBudget.replace("{chars}", () => formatted));
  }
  if (typeof profile.maxToolResultChars === "number" && profile.maxToolResultChars > 0) {
    badges.push(
      copy.promptProfileBadgeToolCap.replace("{chars}", () => formatTokenCountK(profile.maxToolResultChars!)),
    );
  }
  return badges;
}

function resolveProfileContextSummary(
  profile: Pick<PromptProfile, "contextPreset" | "contextWindow" | "autoCompactTokenLimit">,
  copy: Copy,
): string {
  const preset = profile.contextPreset ?? "inherit";
  if (preset === "instant") return copy.promptProfileContextInstant;
  if (preset === "thinking") return copy.promptProfileContextThinking;
  if (preset === "pro") return copy.promptProfileContextPro;
  if (preset === "custom" && typeof profile.contextWindow === "number") {
    const ac = typeof profile.autoCompactTokenLimit === "number"
      ? profile.autoCompactTokenLimit
      : Math.floor(profile.contextWindow * 0.85);
    return `${formatTokenCountK(profile.contextWindow)} / ${formatTokenCountK(ac)}`;
  }
  return copy.promptProfileContextInheritLabel;
}

function isCustomContextValid(draft: Omit<PromptProfile, "builtIn">): boolean {
  if ((draft.contextPreset ?? "inherit") !== "custom") return true;
  const cw = draft.contextWindow;
  if (
    typeof cw !== "number"
    || !Number.isSafeInteger(cw)
    || cw < PROMPT_CONTEXT_WINDOW_MIN
    || cw > PROMPT_CONTEXT_WINDOW_MAX
  ) {
    return false;
  }
  const ac = draft.autoCompactTokenLimit;
  const maxAc = cw - PROMPT_AUTO_COMPACT_HEADROOM;
  if (
    typeof ac !== "number"
    || !Number.isSafeInteger(ac)
    || ac < PROMPT_AUTO_COMPACT_MIN
    || ac > maxAc
  ) {
    return false;
  }
  return true;
}

function emptyProfileDraft(
  baseDefaults?: Record<BuiltInPromptProfileId, PromptProfileBaseDefaults>,
): Omit<PromptProfile, "builtIn"> {
  const base = baseDefaults?.compact;
  return {
    id: "",
    name: "",
    baseProfile: "compact",
    exposeAsModel: true,
    slimResumePrompt: base?.slimResumePrompt ?? true,
    slimCompactionPrompt: base?.slimCompactionPrompt ?? true,
    contextPreset: "inherit",
    deduplicateContext: false,
    thinContextRetrieval: false,
    compactRetainedUserChars: undefined,
    maxToolResultChars: undefined,
    sharedContract: base?.sharedContract ?? "",
    transportContract: base?.transportContract ?? "",
    answerContract: base?.answerContract ?? "",
    compactPrompt: base?.compactPrompt ?? "",
    mcpInstructions: base?.mcpInstructions ?? "",
  };
}

function PromptExpertPreview({
  baseDefaults,
  copy,
  profile,
}: {
  baseDefaults: Record<BuiltInPromptProfileId, PromptProfileBaseDefaults>;
  copy: Copy;
  profile: PromptProfile;
}) {
  const base = baseDefaults[profile.baseProfile];
  const sections = [
    { key: "sharedContract" as const, label: copy.promptProfileSharedContract },
    { key: "transportContract" as const, label: copy.promptProfileTransportContract },
    { key: "answerContract" as const, label: copy.promptProfileAnswerContract },
    { key: "compactPrompt" as const, label: copy.promptProfileCompactPrompt },
    { key: "mcpInstructions" as const, label: copy.promptProfileMcpInstructions },
  ].map(({ key, label }) => {
    const override = profile[key];
    const overridden = typeof override === "string" && override.trim().length > 0;
    const text = overridden ? override : base[key];
    return { key, label, overridden, text };
  });

  const totalChars = sections.reduce((sum, item) => sum + item.text.length, 0);
  const approxTokens = Math.ceil(totalChars / 4);
  const contextSummary = resolveProfileContextSummary(profile, copy);
  const optimizationBadges = resolveProfileOptimizationBadges(profile, copy);

  return (
    <div className="prompt-expert-panel">
      <div className="prompt-expert-summary">
        <span>
          {copy.promptProfileExpertSlimFlags}:{" "}
          <code>slimResumePrompt={profile.slimResumePrompt ? copy.promptProfileExpertOn : copy.promptProfileExpertOff}</code>
          {", "}
          <code>slimCompactionPrompt={profile.slimCompactionPrompt ? copy.promptProfileExpertOn : copy.promptProfileExpertOff}</code>
          {" · "}
          {copy.promptProfileExpertContext}: <code>{contextSummary}</code>
          {optimizationBadges.length > 0 ? (
            <>
              {" · "}
              {copy.promptProfileExpertOptimization}: <code>{optimizationBadges.join(", ")}</code>
            </>
          ) : null}
        </span>
        <span className="prompt-expert-size">
          {copy.promptProfileExpertSize
            .replace("{chars}", () => totalChars.toLocaleString())
            .replace("{tokens}", () => approxTokens.toLocaleString())}
        </span>
      </div>
      {sections.map((section) => (
        <div className="prompt-expert-section" key={section.key}>
          <div className="prompt-expert-section-header">
            <span>{section.label}</span>
            <span className={`prompt-expert-badge${section.overridden ? " is-overridden" : ""}`}>
              {section.overridden ? copy.promptProfileExpertOverridden : copy.promptProfileExpertInherited}
            </span>
          </div>
          <pre className="prompt-expert-pre">{section.text}</pre>
        </div>
      ))}
    </div>
  );
}

function PromptProfilesSection({
  busy,
  copy,
  filePathHint,
  setBusy,
  setError,
  updateState,
}: {
  busy: boolean;
  copy: Copy;
  filePathHint: string;
  setBusy: (busy: boolean) => void;
  setError: (error: string | null) => void;
  updateState: (state: LauncherState) => void;
}) {
  const [profilesSnapshot, setProfilesSnapshot] = useState<PromptProfilesSnapshot | null>(null);
  const [editing, setEditing] = useState<Omit<PromptProfile, "builtIn"> | null>(null);
  const [isNew, setIsNew] = useState(false);
  const [slimFlagsDirty, setSlimFlagsDirty] = useState(false);
  const [showDefaultExpert, setShowDefaultExpert] = useState(false);
  const [expandedProfileId, setExpandedProfileId] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    void api?.listPromptProfiles().then((next) => {
      if (active) setProfilesSnapshot(next);
    }).catch((cause) => {
      if (active) setError(messageOf(cause));
    });
    return () => { active = false; };
  }, [setError]);

  const setDefaultProfile = async (id: string) => {
    setBusy(true);
    setError(null);
    try {
      setProfilesSnapshot(await api!.setDefaultPromptProfile(id));
    } catch (cause) {
      setError(messageOf(cause));
    } finally {
      setBusy(false);
    }
  };

  const saveDraft = async () => {
    if (!editing || !isCustomContextValid(editing)) return;
    setBusy(true);
    setError(null);
    try {
      const base = baseDefaults?.[editing.baseProfile];
      const overrideOrUndefined = (key: PromptOverrideField) => {
        const raw = editing[key] ?? "";
        const trimmed = raw.trim();
        if (!trimmed) return undefined;
        if (base && trimmed === base[key].trim()) return undefined;
        return raw;
      };
      const sharedContract = overrideOrUndefined("sharedContract");
      const transportContract = overrideOrUndefined("transportContract");
      const answerContract = overrideOrUndefined("answerContract");
      const compactPrompt = overrideOrUndefined("compactPrompt");
      const mcpInstructions = overrideOrUndefined("mcpInstructions");
      const preset = editing.contextPreset ?? "inherit";
      const compactRetainedUserChars = clampOptionalInt(
        editing.compactRetainedUserChars,
        PROMPT_COMPACT_RETAINED_USER_CHARS_MIN,
        PROMPT_COMPACT_RETAINED_USER_CHARS_MAX,
      );
      const maxToolResultChars = clampOptionalInt(
        editing.maxToolResultChars,
        PROMPT_MAX_TOOL_RESULT_CHARS_MIN,
        PROMPT_MAX_TOOL_RESULT_CHARS_MAX,
      );
      const payload: Omit<PromptProfile, "builtIn"> = {
        id: editing.id,
        name: editing.name,
        baseProfile: editing.baseProfile,
        exposeAsModel: editing.exposeAsModel,
        slimResumePrompt: editing.slimResumePrompt,
        slimCompactionPrompt: editing.slimCompactionPrompt,
        ...(preset !== "inherit" ? { contextPreset: preset } : {}),
        ...(preset === "custom" && typeof editing.contextWindow === "number"
          ? {
              contextWindow: editing.contextWindow,
              ...(typeof editing.autoCompactTokenLimit === "number"
                ? { autoCompactTokenLimit: editing.autoCompactTokenLimit }
                : {}),
            }
          : {}),
        ...(editing.deduplicateContext ? { deduplicateContext: true } : {}),
        ...(compactRetainedUserChars !== undefined ? { compactRetainedUserChars } : {}),
        ...(maxToolResultChars !== undefined ? { maxToolResultChars } : {}),
        ...(editing.thinContextRetrieval ? { thinContextRetrieval: true } : {}),
        ...(sharedContract !== undefined ? { sharedContract } : {}),
        ...(transportContract !== undefined ? { transportContract } : {}),
        ...(answerContract !== undefined ? { answerContract } : {}),
        ...(compactPrompt !== undefined ? { compactPrompt } : {}),
        ...(mcpInstructions !== undefined ? { mcpInstructions } : {}),
      };
      const result = await api!.savePromptProfile(payload);
      setProfilesSnapshot({
        filePath: result.filePath,
        defaultProfileId: result.defaultProfileId,
        profiles: result.profiles,
        baseDefaults: result.baseDefaults,
      });
      updateState(result.state);
      setEditing(null);
      setIsNew(false);
      setSlimFlagsDirty(false);
    } catch (cause) {
      setError(messageOf(cause));
    } finally {
      setBusy(false);
    }
  };

  const deleteProfile = async (id: string) => {
    setBusy(true);
    setError(null);
    try {
      const result = await api!.deletePromptProfile(id);
      setProfilesSnapshot({
        filePath: result.filePath,
        defaultProfileId: result.defaultProfileId,
        profiles: result.profiles,
        baseDefaults: result.baseDefaults,
      });
      updateState(result.state);
      if (editing?.id === id) {
        setEditing(null);
        setIsNew(false);
        setSlimFlagsDirty(false);
      }
      if (expandedProfileId === id) {
        setExpandedProfileId(null);
      }
    } catch (cause) {
      setError(messageOf(cause));
    } finally {
      setBusy(false);
    }
  };

  const profiles = profilesSnapshot?.profiles ?? [];
  const defaultProfileId = profilesSnapshot?.defaultProfileId ?? "standard";
  const resolvedPath = profilesSnapshot?.filePath || filePathHint;
  const baseDefaults = profilesSnapshot?.baseDefaults;
  const activeDefaultProfile = profiles.find((p) => p.id === defaultProfileId) ?? profiles[0] ?? null;
  const editingBaseDefaults = editing ? baseDefaults?.[editing.baseProfile] : undefined;

  const fillFromBase = () => {
    if (!editing || !editingBaseDefaults) return;
    setEditing({
      ...editing,
      sharedContract: editing.sharedContract?.trim() ? editing.sharedContract : editingBaseDefaults.sharedContract,
      transportContract: editing.transportContract?.trim() ? editing.transportContract : editingBaseDefaults.transportContract,
      answerContract: editing.answerContract?.trim() ? editing.answerContract : editingBaseDefaults.answerContract,
      compactPrompt: editing.compactPrompt?.trim() ? editing.compactPrompt : editingBaseDefaults.compactPrompt,
      mcpInstructions: editing.mcpInstructions?.trim() ? editing.mcpInstructions : editingBaseDefaults.mcpInstructions,
    });
  };

  const resetToBase = () => {
    if (!editing) return;
    setSlimFlagsDirty(false);
    setEditing({
      ...editing,
      slimResumePrompt: editingBaseDefaults?.slimResumePrompt ?? editing.baseProfile === "compact",
      slimCompactionPrompt: editingBaseDefaults?.slimCompactionPrompt ?? editing.baseProfile === "compact",
      sharedContract: editingBaseDefaults?.sharedContract ?? "",
      transportContract: editingBaseDefaults?.transportContract ?? "",
      answerContract: editingBaseDefaults?.answerContract ?? "",
      compactPrompt: editingBaseDefaults?.compactPrompt ?? "",
      mcpInstructions: editingBaseDefaults?.mcpInstructions ?? "",
    });
  };

  return (
    <div className="prompt-profiles-section">
      <SectionHeading label={copy.promptProfiles} spaced />
      <p className="prompt-profiles-intro">{copy.promptProfilesBody}</p>
      <p className="prompt-profiles-file-note">
        {(() => {
          const [before, after] = copy.promptProfilesFileNote.split("{path}");
          return after === undefined ? copy.promptProfilesFileNote : (
            <>
              {before}
              <code>{resolvedPath}</code>
              {after}
            </>
          );
        })()}
      </p>
      <div className="settings-list">
        <SettingRow body={copy.defaultPromptProfileBody} label={copy.defaultPromptProfile}>
          <select
            aria-label={copy.defaultPromptProfile}
            className="prompt-profile-select"
            disabled={busy || !profilesSnapshot}
            onChange={(event) => void setDefaultProfile(event.target.value)}
            value={defaultProfileId}
          >
            {profiles.map((profile) => (
              <option key={profile.id} value={profile.id}>
                {profile.id === "standard"
                  ? copy.promptProfileStandard
                  : profile.id === "compact"
                    ? copy.promptProfileCompact
                    : `${profile.name} (${profile.id})`}
              </option>
            ))}
          </select>
        </SettingRow>
      </div>
      {activeDefaultProfile && baseDefaults ? (
        <div className="prompt-expert-toggle-row">
          <SecondaryButton
            disabled={busy}
            onClick={() => setShowDefaultExpert((prev) => !prev)}
          >
            {showDefaultExpert ? copy.promptProfileHideExpertView : copy.promptProfileShowExpertView}
          </SecondaryButton>
          {showDefaultExpert ? (
            <PromptExpertPreview
              baseDefaults={baseDefaults}
              copy={copy}
              profile={activeDefaultProfile}
            />
          ) : null}
        </div>
      ) : null}

      <div className="prompt-profile-list">
        {profiles.map((profile) => {
          const isExpanded = expandedProfileId === profile.id;
          const optimizationBadges = !profile.builtIn ? resolveProfileOptimizationBadges(profile, copy) : [];
          return (
            <div className="prompt-profile-item-wrap" key={profile.id}>
              <div className="prompt-profile-item">
            <div className="prompt-profile-meta">
              <strong>{profile.name}</strong>
              <small>
                <code>{profile.id}</code>
                {profile.builtIn ? ` · ${copy.promptProfileBuiltInBadge}` : ""}
                {` · ${resolveProfileContextSummary(profile, copy)}`}
                {profile.exposeAsModel ? ` · ${copy.promptProfileModelRoutePrefix} chatgpt-web/zero-risk/${profile.id}` : ""}
              </small>
              {optimizationBadges.length > 0 ? (
                <div className="prompt-profile-badges">
                  {optimizationBadges.map((badge) => (
                    <span className="prompt-expert-badge" key={badge}>{badge}</span>
                  ))}
                </div>
              ) : null}
            </div>
            <div className="manual-turn-actions">
              {baseDefaults ? (
                <SecondaryButton
                  disabled={busy}
                  onClick={() => setExpandedProfileId(isExpanded ? null : profile.id)}
                >
                  {isExpanded ? copy.promptProfileExpertHide : copy.promptProfileExpertToggle}
                </SecondaryButton>
              ) : null}
              {!profile.builtIn ? (
                <>
                  <SecondaryButton
                    disabled={busy}
                    onClick={() => {
                      const base = baseDefaults?.[profile.baseProfile];
                      setIsNew(false);
                      setSlimFlagsDirty(false);
                      setEditing({
                        id: profile.id,
                        name: profile.name,
                        baseProfile: profile.baseProfile,
                        exposeAsModel: profile.exposeAsModel,
                        slimResumePrompt: profile.slimResumePrompt,
                        slimCompactionPrompt: profile.slimCompactionPrompt,
                        contextPreset: profile.contextPreset ?? "inherit",
                        contextWindow: profile.contextWindow,
                        autoCompactTokenLimit: profile.autoCompactTokenLimit,
                        deduplicateContext: profile.deduplicateContext ?? false,
                        thinContextRetrieval: profile.thinContextRetrieval ?? false,
                        compactRetainedUserChars: profile.compactRetainedUserChars,
                        maxToolResultChars: profile.maxToolResultChars,
                        sharedContract: profile.sharedContract?.trim() ? profile.sharedContract : (base?.sharedContract ?? ""),
                        transportContract: profile.transportContract?.trim() ? profile.transportContract : (base?.transportContract ?? ""),
                        answerContract: profile.answerContract?.trim() ? profile.answerContract : (base?.answerContract ?? ""),
                        compactPrompt: profile.compactPrompt?.trim() ? profile.compactPrompt : (base?.compactPrompt ?? ""),
                        mcpInstructions: profile.mcpInstructions?.trim() ? profile.mcpInstructions : (base?.mcpInstructions ?? ""),
                      });
                    }}
                  >
                    {copy.editPromptProfile}
                  </SecondaryButton>
                  <SecondaryButton disabled={busy} onClick={() => void deleteProfile(profile.id)}>
                    {copy.deletePromptProfile}
                  </SecondaryButton>
                </>
              ) : null}
            </div>
          </div>
          {isExpanded && baseDefaults ? (
            <PromptExpertPreview baseDefaults={baseDefaults} copy={copy} profile={profile} />
          ) : null}
        </div>
        );
        })}
      </div>

      {!editing ? (
        <div className="prompt-profile-actions">
          <SecondaryButton
            disabled={busy}
            onClick={() => {
              setIsNew(true);
              setSlimFlagsDirty(false);
              setEditing(emptyProfileDraft(baseDefaults));
            }}
          >
            {copy.createPromptProfile}
          </SecondaryButton>
        </div>
      ) : (
        <div className="prompt-profile-editor">
          <label className="prompt-profile-field">
            <span>{copy.promptProfileId}</span>
            <input
              disabled={busy || !isNew}
              onChange={(event) => setEditing({ ...editing, id: event.target.value.toLowerCase().replace(/[^a-z0-9-]/g, "") })}
              placeholder="my-compact"
              value={editing.id}
            />
          </label>
          <label className="prompt-profile-field">
            <span>{copy.promptProfileName}</span>
            <input
              disabled={busy}
              onChange={(event) => setEditing({ ...editing, name: event.target.value })}
              placeholder="My Compact"
              value={editing.name}
            />
          </label>
          <label className="prompt-profile-field">
            <span>{copy.promptProfileBase}</span>
            <select
              disabled={busy}
              onChange={(event) => {
                const prevBase = editing.baseProfile;
                const nextBase = event.target.value as BuiltInPromptProfileId;
                const prevDefaults = baseDefaults?.[prevBase];
                const nextDefaults = baseDefaults?.[nextBase];
                const shouldSyncSlim = isNew || !slimFlagsDirty;
                const updatedFields: Partial<Record<PromptOverrideField, string>> = {};
                if (prevDefaults && nextDefaults) {
                  for (const field of PROMPT_OVERRIDE_FIELDS) {
                    const currentVal = (editing[field] ?? "").trim();
                    if (!currentVal || currentVal === prevDefaults[field].trim()) {
                      updatedFields[field] = nextDefaults[field];
                    }
                  }
                }
                setEditing({
                  ...editing,
                  baseProfile: nextBase,
                  ...updatedFields,
                  ...(shouldSyncSlim
                    ? {
                        slimResumePrompt: nextDefaults?.slimResumePrompt ?? nextBase === "compact",
                        slimCompactionPrompt: nextDefaults?.slimCompactionPrompt ?? nextBase === "compact",
                      }
                    : {}),
                });
              }}
              value={editing.baseProfile}
            >
              <option value="standard">standard</option>
              <option value="compact">compact</option>
            </select>
          </label>
          <div className="prompt-profile-field">
            <span>{copy.promptProfileContextPreset}</span>
            <select
              aria-label={copy.promptProfileContextPreset}
              disabled={busy}
              onChange={(event) => {
                const nextPreset = event.target.value as PromptProfileContextPreset;
                if (nextPreset === "custom") {
                  const cw = typeof editing.contextWindow === "number" ? editing.contextWindow : 123_000;
                  const maxAc = cw - PROMPT_AUTO_COMPACT_HEADROOM;
                  const ac = typeof editing.autoCompactTokenLimit === "number"
                    && editing.autoCompactTokenLimit >= PROMPT_AUTO_COMPACT_MIN
                    && editing.autoCompactTokenLimit <= maxAc
                    ? editing.autoCompactTokenLimit
                    : Math.floor(cw * 0.85);
                  setEditing({
                    ...editing,
                    contextPreset: "custom",
                    contextWindow: cw,
                    autoCompactTokenLimit: ac,
                  });
                } else {
                  setEditing({
                    ...editing,
                    contextPreset: nextPreset,
                    contextWindow: undefined,
                    autoCompactTokenLimit: undefined,
                  });
                }
              }}
              value={editing.contextPreset ?? "inherit"}
            >
              <option value="inherit">{copy.promptProfileContextInherit}</option>
              <option value="instant">{copy.promptProfileContextInstant}</option>
              <option value="thinking">{copy.promptProfileContextThinking}</option>
              <option value="pro">{copy.promptProfileContextPro}</option>
              <option value="custom">{copy.promptProfileContextCustom}</option>
            </select>
            <small className="prompt-profile-hint">{copy.promptProfileContextPresetHint}</small>
          </div>
          {(editing.contextPreset ?? "inherit") === "custom" ? (
            <div className="prompt-profile-context-grid">
              <label className="prompt-profile-field">
                <span>{copy.promptProfileContextWindow}</span>
                <input
                  disabled={busy}
                  max={PROMPT_CONTEXT_WINDOW_MAX}
                  min={PROMPT_CONTEXT_WINDOW_MIN}
                  onChange={(event) => {
                    const raw = event.target.value;
                    const parsed = raw === "" ? undefined : Number.parseInt(raw, 10);
                    setEditing({
                      ...editing,
                      contextWindow: Number.isNaN(parsed) ? undefined : parsed,
                    });
                  }}
                  step={1000}
                  type="number"
                  value={editing.contextWindow ?? ""}
                />
                <small className="prompt-profile-hint">{copy.promptProfileContextWindowHint}</small>
              </label>
              <label className="prompt-profile-field">
                <span>{copy.promptProfileAutoCompactLimit}</span>
                <input
                  disabled={busy}
                  max={Math.max(PROMPT_AUTO_COMPACT_MIN, (editing.contextWindow ?? 123_000) - PROMPT_AUTO_COMPACT_HEADROOM)}
                  min={PROMPT_AUTO_COMPACT_MIN}
                  onChange={(event) => {
                    const raw = event.target.value;
                    const parsed = raw === "" ? undefined : Number.parseInt(raw, 10);
                    setEditing({
                      ...editing,
                      autoCompactTokenLimit: Number.isNaN(parsed) ? undefined : parsed,
                    });
                  }}
                  step={1000}
                  type="number"
                  value={editing.autoCompactTokenLimit ?? ""}
                />
                <small className="prompt-profile-hint">
                  {copy.promptProfileAutoCompactLimitHint.replace(
                    "{max}",
                    () => Math.max(
                      PROMPT_AUTO_COMPACT_MIN,
                      (editing.contextWindow ?? 123_000) - PROMPT_AUTO_COMPACT_HEADROOM,
                    ).toLocaleString(),
                  )}
                </small>
              </label>
            </div>
          ) : null}
          <div className="prompt-profile-optimization-group">
            <span className="prompt-profile-optimization-title">{copy.promptProfileContextOptimization}</span>
            <div className="prompt-profile-checkbox-group">
              <label className="prompt-profile-checkbox">
                <input
                  checked={editing.deduplicateContext === true}
                  disabled={busy}
                  onChange={(event) => setEditing({ ...editing, deduplicateContext: event.target.checked })}
                  type="checkbox"
                />
                <span>{copy.promptProfileDeduplicateContext}</span>
              </label>
              <small className="prompt-profile-hint">{copy.promptProfileDeduplicateContextHint}</small>
            </div>
            <div className="prompt-profile-checkbox-group">
              <label className="prompt-profile-checkbox">
                <input
                  checked={editing.thinContextRetrieval === true}
                  disabled={busy}
                  onChange={(event) => setEditing({ ...editing, thinContextRetrieval: event.target.checked })}
                  type="checkbox"
                />
                <span>{copy.promptProfileThinContextRetrieval}</span>
              </label>
              <small className="prompt-profile-hint">{copy.promptProfileThinContextRetrievalHint}</small>
            </div>
            <div className="prompt-profile-context-grid">
              <label className="prompt-profile-field">
                <span>{copy.promptProfileCompactRetainedUserChars}</span>
                <input
                  aria-label={copy.promptProfileCompactRetainedUserChars}
                  disabled={busy}
                  max={PROMPT_COMPACT_RETAINED_USER_CHARS_MAX}
                  min={PROMPT_COMPACT_RETAINED_USER_CHARS_MIN}
                  onChange={(event) => {
                    const raw = event.target.value;
                    const parsed = raw === "" ? undefined : Number.parseInt(raw, 10);
                    setEditing({
                      ...editing,
                      compactRetainedUserChars: Number.isNaN(parsed) ? undefined : parsed,
                    });
                  }}
                  placeholder={copy.promptProfileCompactRetainedUserCharsPlaceholder}
                  step={1000}
                  type="number"
                  value={editing.compactRetainedUserChars ?? ""}
                />
                <small className="prompt-profile-hint">{copy.promptProfileCompactRetainedUserCharsHint}</small>
              </label>
              <label className="prompt-profile-field">
                <span>{copy.promptProfileMaxToolResultChars}</span>
                <input
                  aria-label={copy.promptProfileMaxToolResultChars}
                  disabled={busy}
                  max={PROMPT_MAX_TOOL_RESULT_CHARS_MAX}
                  min={PROMPT_MAX_TOOL_RESULT_CHARS_MIN}
                  onChange={(event) => {
                    const raw = event.target.value;
                    const parsed = raw === "" ? undefined : Number.parseInt(raw, 10);
                    setEditing({
                      ...editing,
                      maxToolResultChars: Number.isNaN(parsed) ? undefined : parsed,
                    });
                  }}
                  placeholder={copy.promptProfileMaxToolResultCharsPlaceholder}
                  step={1000}
                  type="number"
                  value={editing.maxToolResultChars ?? ""}
                />
                <small className="prompt-profile-hint">{copy.promptProfileMaxToolResultCharsHint}</small>
              </label>
            </div>
          </div>
          <div className="prompt-profile-checkbox-group">
            <label className="prompt-profile-checkbox">
              <input
                checked={editing.exposeAsModel}
                disabled={busy}
                onChange={(event) => setEditing({ ...editing, exposeAsModel: event.target.checked })}
                type="checkbox"
              />
              <span>{copy.promptProfileExposeAsModel}</span>
            </label>
            <small className="prompt-profile-hint">{copy.promptProfileExposeAsModelHint}</small>
          </div>
          <div className="prompt-profile-checkbox-group">
            <label className="prompt-profile-checkbox">
              <input
                checked={editing.slimResumePrompt}
                disabled={busy}
                onChange={(event) => {
                  setSlimFlagsDirty(true);
                  setEditing({ ...editing, slimResumePrompt: event.target.checked });
                }}
                type="checkbox"
              />
              <span>{copy.promptProfileSlimResume}</span>
            </label>
            <small className="prompt-profile-hint">{copy.promptProfileSlimResumeHint}</small>
          </div>
          <div className="prompt-profile-checkbox-group">
            <label className="prompt-profile-checkbox">
              <input
                checked={editing.slimCompactionPrompt}
                disabled={busy}
                onChange={(event) => {
                  setSlimFlagsDirty(true);
                  setEditing({ ...editing, slimCompactionPrompt: event.target.checked });
                }}
                type="checkbox"
              />
              <span>{copy.promptProfileSlimCompaction}</span>
            </label>
            <small className="prompt-profile-hint">{copy.promptProfileSlimCompactionHint}</small>
          </div>
          <div className="prompt-profile-editor-tools">
            <SecondaryButton disabled={busy || !editingBaseDefaults} onClick={fillFromBase}>
              {copy.promptProfileFillFromBase}
            </SecondaryButton>
            <SecondaryButton disabled={busy} onClick={resetToBase}>
              {copy.promptProfileResetToBase}
            </SecondaryButton>
          </div>
          {(
            [
              { key: "sharedContract" as const, label: copy.promptProfileSharedContract, rows: 3 },
              { key: "transportContract" as const, label: copy.promptProfileTransportContract, rows: 3 },
              { key: "answerContract" as const, label: copy.promptProfileAnswerContract, rows: 2 },
              { key: "compactPrompt" as const, label: copy.promptProfileCompactPrompt, rows: 3 },
              { key: "mcpInstructions" as const, label: copy.promptProfileMcpInstructions, rows: 2 },
            ] as const
          ).map(({ key, label, rows }) => {
            const baseText = editingBaseDefaults?.[key] ?? "";
            const currentText = editing[key] ?? "";
            const isOverridden = currentText.trim().length > 0 && currentText.trim() !== baseText.trim();
            return (
              <div className="prompt-profile-field" key={key}>
                <div className="prompt-profile-field-header">
                  <span>{label}</span>
                  <div className="prompt-profile-field-status">
                    <span className={`prompt-expert-badge${isOverridden ? " is-overridden" : ""}`}>
                      {isOverridden ? copy.promptProfileFieldCustomOverride : copy.promptProfileExpertInherited}
                    </span>
                    {isOverridden ? (
                      <button
                        className="prompt-profile-field-reset"
                        disabled={busy || !editingBaseDefaults}
                        onClick={() => setEditing({ ...editing, [key]: baseText })}
                        type="button"
                      >
                        {copy.promptProfileResetToBase}
                      </button>
                    ) : null}
                  </div>
                </div>
                <textarea
                  aria-label={label}
                  disabled={busy}
                  onChange={(event) => setEditing({ ...editing, [key]: event.target.value })}
                  rows={rows}
                  value={currentText}
                />
              </div>
            );
          })}
          <div className="manual-turn-actions">
            <SecondaryButton disabled={busy} onClick={() => { setEditing(null); setIsNew(false); setSlimFlagsDirty(false); }}>
              {copy.cancelPromptProfileEdit}
            </SecondaryButton>
            <PrimaryButton disabled={busy || !editing.id || !isCustomContextValid(editing)} onClick={() => void saveDraft()}>
              {copy.savePromptProfile}
            </PrimaryButton>
          </div>
        </div>
      )}
    </div>
  );
}

function ContentSurface({
  children,
  eyebrow,
  fit = false,
  narrow = false,
  subtitle,
  title,
}: {
  children: ReactNode;
  eyebrow?: string;
  fit?: boolean;
  narrow?: boolean;
  subtitle?: string;
  title: string;
}) {
  return (
    <section className="content-surface">
      <div className={`content-scroll${narrow ? " is-narrow" : ""}${fit ? " is-fit" : ""}`}>
        <header className="surface-header">
          {eyebrow ? <span>{eyebrow}</span> : null}
          <h1>{title}</h1>
          {subtitle ? <p>{subtitle}</p> : null}
        </header>
        {children}
      </div>
    </section>
  );
}

function SetupRow({
  action,
  complete,
  description,
  disabled,
  index,
  onAction,
  onSecondaryAction,
  repeatable = false,
  secondaryAction,
  secondaryDisabled = false,
  title,
  titleAction,
}: {
  action: string;
  complete: boolean;
  description: string;
  disabled: boolean;
  index: number;
  onAction: () => void;
  onSecondaryAction?: () => void;
  repeatable?: boolean;
  secondaryAction?: string;
  secondaryDisabled?: boolean;
  title: string;
  titleAction?: ReactNode;
}) {
  return (
    <div className={`setup-row${complete ? " is-complete" : ""}`}>
      <span className="setup-index">{complete ? <Icon name="check" /> : index}</span>
      <div className="setup-row-copy">
        <div className="setup-row-heading">
          <strong>{title}</strong>
          {titleAction}
        </div>
        <p>{description}</p>
      </div>
      <div className="setup-actions">
        {secondaryAction && onSecondaryAction ? (
          <SecondaryButton disabled={secondaryDisabled || complete} onClick={onSecondaryAction}>
            {secondaryAction}
          </SecondaryButton>
        ) : null}
        <SecondaryButton disabled={disabled || (complete && !repeatable)} onClick={onAction}>
          {action}
        </SecondaryButton>
      </div>
    </div>
  );
}

function ZeroRiskModelMenu({
  busy,
  copy,
  onChange,
  proEnabled,
}: {
  busy: boolean;
  copy: Copy;
  onChange: (enabled: boolean) => void;
  proEnabled: boolean;
}) {
  const [open, setOpen] = useState(false);
  const choose = (enabled: boolean) => {
    setOpen(false);
    if (enabled !== proEnabled) onChange(enabled);
  };

  return (
    <div
      className={`zero-risk-model-menu${open ? " is-open" : ""}`}
      onKeyDown={(event) => {
        if (event.key === "Escape") setOpen(false);
      }}
    >
      <button
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-label={copy.zeroRiskModelSettings}
        className="zero-risk-model-trigger"
        disabled={busy}
        onClick={() => setOpen((current) => !current)}
        title={copy.zeroRiskModelSettings}
        type="button"
      >
        <Icon name="settings" />
      </button>
      {open ? (
        <>
          <button
            aria-label={`${copy.close}: ${copy.zeroRiskModelSettings}`}
            className="zero-risk-model-scrim"
            onClick={() => setOpen(false)}
            type="button"
          />
          <div
            aria-label={copy.zeroRiskModelSettings}
            className="zero-risk-model-panel"
            role="radiogroup"
          >
            <p>{copy.zeroRiskModelSettingsBody}</p>
            <div className="zero-risk-model-option-row">
              <button
                aria-checked={!proEnabled}
                className={!proEnabled ? "is-selected" : ""}
                onClick={() => choose(false)}
                role="radio"
                type="button"
              >
                {!proEnabled ? <span className="zero-risk-model-radio"><Icon name="check" /></span> : null}
                <span>
                  <strong>{copy.zeroRiskDefaultProfile}</strong>
                  <small>{copy.zeroRiskDefaultProfileBody}</small>
                </span>
              </button>
            </div>
            <div className="zero-risk-model-option-row has-info">
              <button
                aria-checked={proEnabled}
                className={proEnabled ? "is-selected" : ""}
                onClick={() => choose(true)}
                role="radio"
                type="button"
              >
                {proEnabled ? <span className="zero-risk-model-radio"><Icon name="check" /></span> : null}
                <span>
                  <strong>{copy.zeroRiskProProfile}</strong>
                  <small>{copy.zeroRiskProProfileBody}</small>
                </span>
              </button>
              <span
                aria-label={copy.zeroRiskProProfileInfo}
                className="zero-risk-model-info"
                role="img"
                tabIndex={0}
              >
                <Icon name="info" />
                <span className="zero-risk-model-tooltip" role="tooltip">
                  {copy.zeroRiskProProfileInfo}
                </span>
              </span>
            </div>
          </div>
        </>
      ) : null}
    </div>
  );
}

function TutorialVideo({ copy, label, src }: { copy: Copy; label: string; src: string }) {
  const [expanded, setExpanded] = useState(false);
  const [paused, setPaused] = useState(false);
  const inlineVideo = useRef<HTMLVideoElement>(null);
  const expandedVideo = useRef<HTMLVideoElement>(null);
  const expandedAt = useRef(0);

  useEffect(() => {
    let cancelled = false;
    const active = expanded ? expandedVideo.current : inlineVideo.current;
    if (expanded) inlineVideo.current?.pause();
    if (paused) active?.pause();
    else if (active) void active.play().catch(() => { if (!cancelled) setPaused(true); });
    return () => { cancelled = true; };
  }, [expanded, paused]);

  const playbackControl = {
    "aria-label": `${label}: ${paused ? copy.playGuideVideo : copy.pauseGuideVideo}`,
    role: "button",
    tabIndex: 0,
    onClick: () => setPaused(value => !value),
    onKeyDown: (event: ReactKeyboardEvent<HTMLVideoElement>) => {
      if (event.repeat || (event.key !== " " && event.key !== "Enter")) return;
      event.preventDefault();
      setPaused(value => !value);
    },
  };

  const closeExpanded = () => {
    const currentTime = expandedVideo.current?.currentTime;
    if (inlineVideo.current && Number.isFinite(currentTime)) {
      inlineVideo.current.currentTime = currentTime ?? 0;
    }
    setExpanded(false);
  };

  useEffect(() => {
    if (!expanded) return;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") closeExpanded();
    };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [expanded]);

  return (
    <>
      <div className="guide-media">
        <video {...playbackControl} autoPlay={!paused && !expanded} loop muted playsInline ref={inlineVideo} src={src} />
        <span aria-hidden="true" className={`guide-media-pause${paused ? " is-visible" : ""}`}>
          <Icon name="pause" />
        </span>
        <button
          aria-label={copy.expandGuideVideo}
          className="guide-media-expand"
          onClick={() => {
            expandedAt.current = inlineVideo.current?.currentTime ?? 0;
            setExpanded(true);
          }}
          type="button"
        >
          <Icon name="expand" />
        </button>
      </div>
      {expanded ? createPortal(
        <div
          aria-label={label}
          aria-modal="true"
          className="guide-media is-expanded"
          role="dialog"
        >
          <video
            {...playbackControl}
            autoPlay={!paused}
            loop
            muted
            onLoadedMetadata={(event) => {
              event.currentTarget.currentTime = expandedAt.current;
            }}
            playsInline
            ref={expandedVideo}
            src={src}
          />
          <span aria-hidden="true" className={`guide-media-pause${paused ? " is-visible" : ""}`}>
            <Icon name="pause" />
          </span>
          <button
            aria-label={copy.closeGuideVideo}
            autoFocus
            className="guide-media-close"
            onClick={closeExpanded}
            type="button"
          >
            <Icon name="close" />
          </button>
        </div>,
        document.body,
      ) : null}
    </>
  );
}

function SectionHeading({ label, meta, spaced = false }: { label: string; meta?: string; spaced?: boolean }) {
  return (
    <div className={`section-heading${spaced ? " is-spaced" : ""}`}>
      <span>{label}</span>
      {meta ? <small>{meta}</small> : null}
    </div>
  );
}

function NoticeRow({
  children,
  icon,
  tone,
}: {
  children: ReactNode;
  icon: IconName;
  tone: "warning" | "success";
}) {
  return (
    <div className={`notice-row tone-${tone}`}>
      <Icon name={icon} />
      <span>{children}</span>
    </div>
  );
}

function InteractionModePicker({
  className,
  copy,
  disabled,
  mode,
  onChange,
}: {
  className?: string;
  copy: Copy;
  disabled: boolean;
  mode: BrowserInteractionMode;
  onChange: (mode: BrowserInteractionMode) => void;
}) {
  return (
    <div
      aria-label={copy.interactionMode}
      className={`interaction-mode-picker${className ? ` ${className}` : ""}`}
      role="radiogroup"
    >
      <button
        aria-checked={mode === "automatic"}
        className={mode === "automatic" ? "is-selected" : ""}
        disabled={disabled}
        onClick={() => onChange("automatic")}
        role="radio"
        type="button"
      >
        {mode === "automatic" ? (
          <span className="interaction-mode-check"><Icon name="check" /></span>
        ) : null}
        <span>
          <strong>{copy.automaticInteraction}</strong>
          <small>{copy.automaticInteractionBody}</small>
        </span>
      </button>
      <button
        aria-checked={mode === "manual"}
        className={mode === "manual" ? "is-selected" : ""}
        disabled={disabled}
        onClick={() => onChange("manual")}
        role="radio"
        type="button"
      >
        {mode === "manual" ? (
          <span className="interaction-mode-check"><Icon name="check" /></span>
        ) : null}
        <span>
          <strong>{copy.manualInteraction}</strong>
          <small>{copy.manualInteractionBody}</small>
        </span>
      </button>
    </div>
  );
}

function ManualTimerControl({
  disabled,
  enabled,
  label,
  onToggle,
  onTimeoutCommit,
  timeoutSec,
  unit,
}: {
  disabled: boolean;
  enabled: boolean;
  label: string;
  onToggle: (checked: boolean) => void;
  onTimeoutCommit: (seconds: number) => void;
  timeoutSec: number;
  unit: string;
}) {
  const [draft, setDraft] = useState(String(timeoutSec));
  useEffect(() => {
    setDraft(String(timeoutSec));
  }, [timeoutSec]);
  const commit = () => {
    const parsed = Number(draft.trim());
    if (!Number.isFinite(parsed) || draft.trim() === "") {
      setDraft(String(timeoutSec));
      return;
    }
    const clamped = Math.min(3600, Math.max(5, Math.round(parsed)));
    setDraft(String(clamped));
    if (clamped !== timeoutSec) onTimeoutCommit(clamped);
  };
  return (
    <div className="manual-timer-control">
      <label className="manual-timer-input-wrap">
        <input
          aria-label={label}
          className="manual-timer-input"
          disabled={disabled || !enabled}
          max={3600}
          min={5}
          onBlur={commit}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.currentTarget.blur();
            }
          }}
          step={1}
          type="number"
          value={draft}
        />
        <span>{unit}</span>
      </label>
      <Switch checked={enabled} disabled={disabled} onChange={onToggle} />
    </div>
  );
}

function SettingRow({
  body,
  children,
  flushAfter = false,
  label,
}: {
  body: string;
  children: ReactNode;
  flushAfter?: boolean;
  label: string;
}) {
  return (
    <div className={`setting-row${flushAfter ? " is-flush-after" : ""}`}>
      <div>
        <strong>{label}</strong>
        <p>{body}</p>
      </div>
      {children}
    </div>
  );
}

function FieldRow({ children, label }: { children: ReactNode; label: string }) {
  return (
    <label className="field-row">
      <span>{label}</span>
      {children}
    </label>
  );
}

function DoctorSummary({ copy, language, report }: { copy: Copy; language: Language; report: DoctorReport }) {
  const visibleChecks = report.ok
    ? report.checks.slice(-6)
    : report.checks.filter((check) => check.status !== "ok");
  return (
    <div className={`doctor-summary${report.ok ? " is-healthy" : ""}`}>
      <header>
        <Icon name={report.ok ? "check" : "activity"} />
        <strong>{report.ok ? copy.healthy : copy.needsAttention}</strong>
      </header>
      <div>
        {visibleChecks.map((check) => (
          <p key={check.id}>
            <StateDot state={check.status === "ok" ? "ready" : check.status === "warning" ? "busy" : "error"} />
            <span>{localizeRuntimeMessage(copy, check.message, check.id, language)}</span>
          </p>
        ))}
      </div>
    </div>
  );
}

function WelcomeOption({
  active,
  detail,
  label,
  marker,
  onClick,
}: {
  active: boolean;
  detail: string;
  label: string;
  marker: string;
  onClick: () => void;
}) {
  return (
    <button
      aria-checked={active}
      className={`welcome-option${active ? " is-active" : ""}`}
      onClick={onClick}
      role="radio"
      type="button"
    >
      <span>{marker}</span>
      <strong>{label}</strong>
      <small>{detail}</small>
      {active ? <Icon name="check" /> : null}
    </button>
  );
}

function WelcomeAction({
  complete,
  disabled,
  icon,
  label,
  onClick,
}: {
  complete: boolean;
  disabled?: boolean;
  icon: "github" | "x";
  label: string;
  onClick: () => void;
}) {
  return (
    <button
      className={`welcome-option is-social${complete ? " is-complete" : ""}`}
      disabled={disabled}
      onClick={onClick}
      type="button"
    >
      <span><Icon name={icon} /></span>
      <strong>{label}</strong>
      <Icon name={complete ? "check" : "external"} />
    </button>
  );
}

function PrimaryButton({
  children,
  disabled = false,
  onClick,
}: {
  children: ReactNode;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <button className="button-primary" disabled={disabled} onClick={onClick} type="button">
      {children}
    </button>
  );
}

function SecondaryButton({
  children,
  disabled = false,
  icon,
  onClick,
}: {
  children: ReactNode;
  disabled?: boolean;
  icon?: IconName;
  onClick: () => void;
}) {
  return (
    <button className="button-secondary" disabled={disabled} onClick={onClick} type="button">
      {icon ? <Icon name={icon} /> : null}
      <span>{children}</span>
    </button>
  );
}

function IconButton({
  disabled = false,
  icon,
  label,
  onClick,
}: {
  disabled?: boolean;
  icon: IconName;
  label: string;
  onClick: () => void;
}) {
  return (
    <button
      aria-label={label}
      className="icon-button"
      disabled={disabled}
      onClick={onClick}
      title={label}
      type="button"
    >
      <Icon name={icon} />
    </button>
  );
}

function Switch({
  checked,
  disabled = false,
  onChange,
}: {
  checked: boolean;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <button
      aria-checked={checked}
      className={`switch${checked ? " is-on" : ""}`}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      role="switch"
      type="button"
    >
      <span />
    </button>
  );
}

const languageOptions = (Object.keys(languages) as Language[]).map(value => ({ value, ...languages[value] }));

function LanguageMenu({ copy, language, onChange }: { copy: Copy; language: Language; onChange: (language: Language) => void }) {
  const [open, setOpen] = useState(false);
  const options = languageOptions;
  const selected = options.find((option) => option.value === language) ?? options[0];

  return (
    <div
      className={`language-menu${open ? " is-open" : ""}`}
      onKeyDown={(event) => {
        if (event.key === "Escape") setOpen(false);
      }}
    >
      <button
        aria-expanded={open}
        aria-haspopup="listbox"
        className="language-menu-trigger"
        onClick={() => setOpen((current) => !current)}
        type="button"
      >
        <span>{selected.label}</span>
        <Icon name="chevron" />
      </button>
      {open ? (
        <>
          <button
            aria-label={`${copy.close}: ${copy.language}`}
            className="language-menu-scrim"
            onClick={() => setOpen(false)}
            type="button"
          />
          <div aria-label={copy.language} className="language-menu-panel" role="listbox">
            {options.map((option) => (
              <button
                aria-selected={option.value === language}
                className={option.value === language ? "is-selected" : ""}
                key={option.value}
                onClick={() => {
                  setOpen(false);
                  if (option.value !== language) onChange(option.value);
                }}
                role="option"
                type="button"
              >
                <span>{option.label}</span>
                {option.value === language ? <Icon name="check" /> : null}
              </button>
            ))}
          </div>
        </>
      ) : null}
    </div>
  );
}

function NumberPreferenceInput({
  disabled = false,
  label,
  max,
  min,
  onCommit,
  value,
}: {
  disabled?: boolean;
  label: string;
  max: number;
  min: number;
  onCommit: (next: number) => void;
  value: number;
}) {
  const [draft, setDraft] = useState(String(value));
  useEffect(() => {
    setDraft(String(value));
  }, [value]);
  const commit = () => {
    const parsed = Number(draft);
    if (!Number.isFinite(parsed)) {
      setDraft(String(value));
      return;
    }
    const clamped = Math.min(max, Math.max(min, Math.round(parsed)));
    setDraft(String(clamped));
    if (clamped !== value) onCommit(clamped);
  };
  return (
    <input
      aria-label={label}
      className="setting-number-input"
      disabled={disabled}
      max={max}
      min={min}
      onBlur={commit}
      onChange={(event) => setDraft(event.target.value)}
      onKeyDown={(event) => {
        if (event.key === "Enter") {
          commit();
          (event.target as HTMLInputElement).blur();
        }
      }}
      type="number"
      value={draft}
    />
  );
}

type TabDotTone =
  | "idle"
  | "ready"
  | "busy"
  | "error"
  | "awaiting-user"
  | "sent"
  | "running"
  | "queued"
  | "connect-warning"
  | "unfinalized";

function StateDot({ pulse, state }: { pulse?: boolean; state: TabDotTone }) {
  const pulseClass = pulse === true ? " is-pulse" : pulse === false ? " no-pulse" : "";
  return <i aria-hidden="true" className={`state-dot is-${state}${pulseClass}`} />;
}

function ActionDot({ pulse = false, tone }: { pulse?: boolean; tone: "required" | "optional" | "success" | "error" }) {
  return <i aria-hidden="true" className={`action-dot is-${tone}${pulse ? " is-pulse" : ""}`} />;
}

function BrandMark({ small = false }: { small?: boolean }) {
  return (
    <span className={`brand-mark${small ? " is-small" : ""}`}>
      <svg aria-hidden="true" viewBox="0 0 24 24">
        <path
          d="M22.2819 9.8211a5.9847 5.9847 0 0 0-.5157-4.9108 6.0462 6.0462 0 0 0-6.5098-2.9A6.0651 6.0651 0 0 0 4.9807 4.1818a5.9847 5.9847 0 0 0-3.9977 2.9 6.0462 6.0462 0 0 0 .7427 7.0966 5.98 5.98 0 0 0 .511 4.9107 6.051 6.051 0 0 0 6.5146 2.9001A5.9847 5.9847 0 0 0 13.2599 24a6.0557 6.0557 0 0 0 5.7718-4.2058 5.9894 5.9894 0 0 0 3.9977-2.9001 6.0557 6.0557 0 0 0-.7475-7.0729zm-9.022 12.6081a4.4755 4.4755 0 0 1-2.8764-1.0408l.1419-.0804 4.7783-2.7582a.7948.7948 0 0 0 .3927-.6813v-6.7369l2.02 1.1686a.071.071 0 0 1 .038.052v5.5826a4.504 4.504 0 0 1-4.4945 4.4944zm-9.6607-4.1254a4.4708 4.4708 0 0 1-.5346-3.0137l.142.0852 4.783 2.7582a.7712.7712 0 0 0 .7806 0l5.8428-3.3685v2.3324a.0804.0804 0 0 1-.0332.0615L9.74 19.9502a4.4992 4.4992 0 0 1-6.1408-1.6464zM2.3408 7.8956a4.485 4.485 0 0 1 2.3655-1.9728V11.6a.7664.7664 0 0 0 .3879.6765l5.8144 3.3543-2.0201 1.1685a.0757.0757 0 0 1-.071 0l-4.8303-2.7865A4.504 4.504 0 0 1 2.3408 7.872zm16.5963 3.8558L13.1038 8.364 15.1192 7.2a.0757.0757 0 0 1 .071 0l4.8303 2.7913a4.4944 4.4944 0 0 1-.6765 8.1042v-5.6772a.79.79 0 0 0-.407-.667zm2.0107-3.0231l-.142-.0852-4.7735-2.7818a.7759.7759 0 0 0-.7854 0L9.409 9.2297V6.8974a.0662.0662 0 0 1 .0284-.0615l4.8303-2.7866a4.4992 4.4992 0 0 1 6.6802 4.66zM8.3065 12.863l-2.02-1.1638a.0804.0804 0 0 1-.038-.0567V6.0742a4.4992 4.4992 0 0 1 7.3757-3.4537l-.142.0805L8.704 5.459a.7948.7948 0 0 0-.3927.6813zm1.0976-2.3654l2.602-1.4998 2.6069 1.4998v2.9994l-2.5974 1.4997-2.6067-1.4997Z"
          fill="currentColor"
        />
      </svg>
    </span>
  );
}

function ErrorToast({ copy, message, onDismiss }: { copy: Copy; message: string; onDismiss: () => void }) {
  return (
    <motion.div
      animate={{ opacity: 1, y: 0 }}
      className="error-toast"
      exit={{ opacity: 0, y: 8 }}
      initial={{ opacity: 0, y: 8 }}
      transition={PANEL_TRANSITION}
    >
      <StateDot state="error" />
      <span>
        <strong>{copy.error}</strong>
        <p>{message}</p>
      </span>
      <button onClick={onDismiss} type="button">{copy.dismiss}</button>
    </motion.div>
  );
}

export function SessionRefreshReminder({
  busy,
  copy,
  onDismiss,
  onLogout,
}: {
  busy: boolean;
  copy: Copy;
  onDismiss: () => void;
  onLogout: () => void;
}) {
  return (
    <motion.aside
      animate={{ opacity: 1, y: 0 }}
      aria-live="polite"
      className="session-refresh-reminder"
      exit={{ opacity: 0, y: -8 }}
      initial={{ opacity: 0, y: -8 }}
      transition={PANEL_TRANSITION}
    >
      <span className="session-refresh-reminder-icon"><Icon name="alert" /></span>
      <div className="session-refresh-reminder-copy">
        <strong>{copy.sessionReminderTitle}</strong>
        <p>{copy.sessionReminderBody}</p>
      </div>
      <div className="session-refresh-reminder-actions">
        <button className="text-button" disabled={busy} onClick={onDismiss} type="button">
          {copy.dismiss}
        </button>
        <button className="button-primary" disabled={busy} onClick={onLogout} type="button">
          {copy.logOut}
        </button>
      </div>
    </motion.aside>
  );
}

function BiggerContextRecommendation({
  busy,
  checked,
  copy,
  onChange,
  onClose,
}: {
  busy: boolean;
  checked: boolean;
  copy: Copy;
  onChange: (checked: boolean) => void;
  onClose: () => void;
}) {
  return (
    <motion.div
      animate={{ opacity: 1 }}
      aria-describedby="bigger-context-recommendation-body"
      aria-labelledby="bigger-context-recommendation-title"
      aria-modal="true"
      className="bigger-context-recommendation-backdrop"
      exit={{ opacity: 0 }}
      initial={{ opacity: 0 }}
      role="dialog"
      transition={{ duration: 0.18 }}
    >
      <motion.section
        animate={{ opacity: 1, scale: 1, y: 0 }}
        className="bigger-context-recommendation"
        exit={{ opacity: 0, scale: 0.98, y: 6 }}
        initial={{ opacity: 0, scale: 0.98, y: 8 }}
        transition={PANEL_TRANSITION}
      >
        <header className="bigger-context-recommendation-header">
          <small>{copy.biggerContext}</small>
          <h2 id="bigger-context-recommendation-title">{copy.biggerContextRecommendationTitle}</h2>
        </header>
        <p className="bigger-context-recommendation-body" id="bigger-context-recommendation-body">{copy.biggerContextRecommendationBody}</p>
        <div className="bigger-context-recommendation-toggle">
          <div>
            <strong>{copy.biggerContext}</strong>
            <p>{copy.biggerContextRecommendationToggleBody}</p>
          </div>
          <Switch checked={checked} disabled={busy} onChange={onChange} />
        </div>
        {checked ? <p className="bigger-context-recommendation-restart">{copy.restartCodex}</p> : null}
        <footer>
          <SecondaryButton disabled={busy} onClick={onClose}>{copy.close}</SecondaryButton>
        </footer>
      </motion.section>
    </motion.div>
  );
}

function McpMark() {
  return <i aria-hidden="true" className="mcp-mark" />;
}

function LaunchLoading() {
  return (
    <main className="launch-loading">
      <BrandMark />
      <span />
    </main>
  );
}

function FatalMessage({ message }: { message: string }) {
  return (
    <main className="fatal-message">
      <BrandMark />
      <h1>Codex Web GPT</h1>
      <p>{message}</p>
    </main>
  );
}

function browserTabTitleFromTitle(value: string | undefined, copy: Copy): string {
  const title = value?.trim();
  if (!title || title === "about:blank" || title.includes("codex-web-gpt-browser-host")) return copy.newChat;
  return title.replace(/\s*[|–-]\s*ChatGPT\s*$/i, "") || copy.newChat;
}

function browserTabTone(status: BrowserState["tabs"][number]["status"]): "idle" | "ready" | "busy" | "error" {
  if (status === "error" || status === "aborted") return "error";
  if (status === "loading" || status === "running" || status === "testing") return "busy";
  if (status === "ready") return "ready";
  return "idle";
}

function browserTabPhase(tab: BrowserState["tabs"][number]): TabDotTone {
  if (tab.interactionMode === "manual") {
    if (tab.alertConnectWarning) return "connect-warning";
    if (tab.unfinalizedSuspected) return "unfinalized";
    if (tab.manualState === "awaiting-user") return "awaiting-user";
    if (tab.manualState === "queued") return "queued";
    if (tab.manualState === "sent") return "sent";
    if (tab.manualState === "running") return "running";
    if (
      tab.manualState === "failed"
      || tab.manualState === "timed-out"
      || tab.manualState === "cancelled"
      || tab.status === "error"
      || tab.status === "aborted"
    ) {
      return "error";
    }
    if (tab.manualState === "completed" || tab.status === "ready") return "ready";
    return "idle";
  }
  return browserTabTone(tab.status);
}

function browserTabPulse(phase: TabDotTone, pulseOnlyWhenAwaitingUser: boolean): boolean {
  if (phase === "awaiting-user" || phase === "connect-warning" || phase === "unfinalized") return true;
  if (pulseOnlyWhenAwaitingUser) return false;
  return phase === "busy" || phase === "running" || phase === "sent";
}

function formatTabTitlePreview(template: string): string {
  const ordinal = "2";
  const fallback = `ChatGPT ${ordinal}`;
  if (typeof template !== "string" || !template.trim()) return fallback;
  let formatted = template
    .replaceAll("{project}", "my-app")
    .replaceAll("{prompt}", "Fix login bug")
    .replaceAll("{turn}", "3")
    .replaceAll("{ordinal}", ordinal)
    .replace(/\[\s*\]|\(\s*\)/g, "")
    .replace(/\s+/g, " ")
    .replace(/\s*[-—·|/]\s*(?=[-—·|/])/g, " ")
    .replace(/^[\s:|\-—·/]+|[\s:|\-—·/]+$/g, "")
    .trim();
  if (!formatted) return fallback;
  formatted = formatted.slice(0, 100).trim();
  return formatted || fallback;
}

function formatBrowserAddress(url: string | undefined, copy: Copy): string {
  if (!url || url.startsWith("about:blank")) return copy.browserAddress;
  try {
    const parsed = new URL(url);
    return `${parsed.hostname}${parsed.pathname === "/" ? "" : parsed.pathname}`;
  } catch {
    return copy.browserAddress;
  }
}

function messageOf(value: unknown): string {
  return value instanceof Error ? value.message : String(value);
}

function platformLabel(value: string): string {
  return value === "darwin" ? "macOS" : value === "win32" ? "Windows" : value === "linux" ? "Linux" : value;
}

function humanEvent(value: string): string {
  return value.split(".").map((part) => part.replaceAll("_", " ")).join(" · ");
}

function logDetail(detail: Record<string, unknown>): string {
  const entries = Object.entries(detail).filter(([, value]) => value !== undefined && value !== null);
  if (entries.length === 0) return "";
  return entries
    .slice(0, 3)
    .map(([key, value]) => `${key}: ${typeof value === "string" ? value : JSON.stringify(value)}`)
    .join(" · ");
}

function formatTime(value: string, language: Language): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? value
    : date.toLocaleTimeString(languages[language].locale, {
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
      });
}
