import type {
  LauncherState,
  ManualAlertEventKey,
  ManualAlertMode,
  ManualAlertSoundPreset,
} from "./types";

export interface AlertSoundConfig {
  preset: ManualAlertSoundPreset;
  customSoundPath: string | null;
  mode: ManualAlertMode;
  repeatIntervalSec: number;
}

export function resolveAlertSoundConfig(
  state: Pick<
    LauncherState,
    | "manualAlertSoundPreset"
    | "manualAlertCustomSoundPath"
    | "manualAlertMode"
    | "manualAlertRepeatIntervalSec"
    | "manualAlertEventSounds"
  >,
  eventKey: ManualAlertEventKey | null | undefined,
): AlertSoundConfig {
  const override = eventKey ? state.manualAlertEventSounds?.[eventKey] : undefined;
  if (override && override.preset && override.preset !== "default") {
    return {
      preset: override.preset,
      customSoundPath: override.preset === "custom"
        ? (override.customSoundPath ?? state.manualAlertCustomSoundPath)
        : null,
      mode: state.manualAlertMode,
      repeatIntervalSec: state.manualAlertRepeatIntervalSec,
    };
  }
  return {
    preset: state.manualAlertSoundPreset,
    customSoundPath: state.manualAlertCustomSoundPath,
    mode: state.manualAlertMode,
    repeatIntervalSec: state.manualAlertRepeatIntervalSec,
  };
}

export type ReadAlertSoundFn = (
  filePath: string,
) => Promise<{ dataBase64: string; mimeType: string } | null>;

function decodeBase64ToArrayBuffer(base64: string): ArrayBuffer {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes.buffer;
}

function playTone(
  ctx: AudioContext,
  freq: number,
  startOffset: number,
  duration: number,
  type: OscillatorType = "sine",
  gainPeak = 0.18,
  activeNodes: Set<AudioNode>,
): void {
  const now = ctx.currentTime + startOffset;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, now);
  gain.gain.setValueAtTime(0.0001, now);
  gain.gain.exponentialRampToValueAtTime(gainPeak, now + 0.015);
  gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);
  osc.connect(gain);
  gain.connect(ctx.destination);
  activeNodes.add(osc);
  activeNodes.add(gain);
  osc.onended = () => {
    try { osc.disconnect(); } catch {}
    try { gain.disconnect(); } catch {}
    activeNodes.delete(osc);
    activeNodes.delete(gain);
  };
  osc.start(now);
  osc.stop(now + duration + 0.02);
}

function playSynthPreset(
  ctx: AudioContext,
  preset: Exclude<ManualAlertSoundPreset, "custom">,
  activeNodes: Set<AudioNode>,
): void {
  switch (preset) {
    case "double-beep":
      playTone(ctx, 880, 0, 0.12, "sine", 0.16, activeNodes);
      playTone(ctx, 880, 0.18, 0.12, "sine", 0.16, activeNodes);
      break;
    case "bell":
      playTone(ctx, 659.25, 0, 0.75, "sine", 0.2, activeNodes);
      playTone(ctx, 1318.5, 0, 0.45, "sine", 0.08, activeNodes);
      playTone(ctx, 1975.5, 0, 0.25, "triangle", 0.04, activeNodes);
      break;
    case "pulse":
      playTone(ctx, 523.25, 0, 0.16, "triangle", 0.18, activeNodes);
      playTone(ctx, 659.25, 0.2, 0.16, "triangle", 0.18, activeNodes);
      playTone(ctx, 523.25, 0.4, 0.16, "triangle", 0.15, activeNodes);
      break;
    case "chime":
    default:
      playTone(ctx, 587.33, 0, 0.22, "sine", 0.16, activeNodes);
      playTone(ctx, 880, 0.14, 0.36, "sine", 0.18, activeNodes);
      break;
  }
}

export class AlertSoundEngine {
  private ctx: AudioContext | null = null;
  private timer: number | null = null;
  private activeNodes = new Set<AudioNode>();
  private activeBufferSource: AudioBufferSourceNode | null = null;
  private cachedCustomPath: string | null = null;
  private cachedCustomBuffer: AudioBuffer | null = null;
  private active = false;
  private configKey = "";
  private playbackGeneration = 0;

  private ensureContext(): AudioContext | null {
    if (typeof window === "undefined") return null;
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return null;
    if (!this.ctx || this.ctx.state === "closed") {
      this.ctx = new AudioCtx();
    }
    if (this.ctx.state === "suspended") {
      void this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  private stopActiveAudio(): void {
    if (this.timer !== null) {
      window.clearInterval(this.timer);
      this.timer = null;
    }
    if (this.activeBufferSource) {
      try { this.activeBufferSource.stop(); } catch {}
      try { this.activeBufferSource.disconnect(); } catch {}
      this.activeBufferSource = null;
    }
    for (const node of this.activeNodes) {
      try {
        if ("stop" in node && typeof (node as OscillatorNode).stop === "function") {
          (node as OscillatorNode).stop();
        }
      } catch {}
      try { node.disconnect(); } catch {}
    }
    this.activeNodes.clear();
  }

  private async loadCustomBuffer(
    ctx: AudioContext,
    customSoundPath: string,
    readAlertSound: ReadAlertSoundFn,
  ): Promise<AudioBuffer | null> {
    if (this.cachedCustomPath === customSoundPath && this.cachedCustomBuffer) {
      return this.cachedCustomBuffer;
    }
    const payload = await readAlertSound(customSoundPath);
    if (!payload) return null;
    const buffer = await ctx.decodeAudioData(decodeBase64ToArrayBuffer(payload.dataBase64));
    this.cachedCustomPath = customSoundPath;
    this.cachedCustomBuffer = buffer;
    return buffer;
  }

  private async triggerOnce(
    config: AlertSoundConfig,
    readAlertSound?: ReadAlertSoundFn,
    loop = false,
    generation?: number,
  ): Promise<void> {
    const ctx = this.ensureContext();
    if (!ctx) return;
    if (config.preset === "custom" && config.customSoundPath && readAlertSound) {
      try {
        const buffer = await this.loadCustomBuffer(ctx, config.customSoundPath, readAlertSound);
        if (generation !== undefined && generation !== this.playbackGeneration) return;
        if (buffer) {
          const source = ctx.createBufferSource();
          source.buffer = buffer;
          source.loop = loop;
          source.connect(ctx.destination);
          this.activeBufferSource = source;
          source.onended = () => {
            if (this.activeBufferSource === source) this.activeBufferSource = null;
            try { source.disconnect(); } catch {}
          };
          source.start(0);
          return;
        }
      } catch {
        if (generation !== undefined && generation !== this.playbackGeneration) return;
      }
    }
    const fallbackPreset: Exclude<ManualAlertSoundPreset, "custom"> =
      config.preset === "custom" ? "chime" : config.preset;
    playSynthPreset(ctx, fallbackPreset, this.activeNodes);
  }

  public sync(
    active: boolean,
    config: AlertSoundConfig,
    readAlertSound?: ReadAlertSoundFn,
  ): void {
    const nextKey = JSON.stringify(config);
    if (!active) {
      if (this.active) {
        this.active = false;
        this.configKey = "";
        this.playbackGeneration += 1;
        this.stopActiveAudio();
      }
      return;
    }
    if (this.active && this.configKey === nextKey) return;
    this.active = true;
    this.configKey = nextKey;
    this.playbackGeneration += 1;
    const generation = this.playbackGeneration;
    this.stopActiveAudio();

    if (config.mode === "once") {
      void this.triggerOnce(config, readAlertSound, false, generation);
      return;
    }

    if (config.mode === "continuous") {
      if (config.preset === "custom" && config.customSoundPath && readAlertSound) {
        void this.triggerOnce(config, readAlertSound, true, generation);
      } else {
        void this.triggerOnce(config, readAlertSound, false, generation);
        this.timer = window.setInterval(() => {
          if (this.playbackGeneration !== generation) return;
          void this.triggerOnce(config, readAlertSound, false, generation);
        }, 1_600);
      }
      return;
    }

    const intervalMs = Math.max(2, Math.min(300, Math.round(config.repeatIntervalSec))) * 1_000;
    void this.triggerOnce(config, readAlertSound, false, generation);
    this.timer = window.setInterval(() => {
      if (this.playbackGeneration !== generation) return;
      void this.triggerOnce(config, readAlertSound, false, generation);
    }, intervalMs);
  }

  public async test(
    config: AlertSoundConfig,
    readAlertSound?: ReadAlertSoundFn,
  ): Promise<void> {
    this.playbackGeneration += 1;
    const generation = this.playbackGeneration;
    this.stopActiveAudio();
    this.active = false;
    this.configKey = "";
    await this.triggerOnce(config, readAlertSound, false, generation);
  }

  public stop(): void {
    this.active = false;
    this.configKey = "";
    this.playbackGeneration += 1;
    this.stopActiveAudio();
  }

  public dispose(): void {
    this.stop();
    if (this.ctx && this.ctx.state !== "closed") {
      void this.ctx.close().catch(() => {});
    }
    this.ctx = null;
  }
}
