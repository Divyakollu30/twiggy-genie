/**
 * User-first microphone permission & Web Speech API helpers for Twiggy Genie.
 * All functions are safe to run in browsers and unit-testable in Node via env injection.
 * Never requests microphone access automatically on page load.
 */

export type VoiceLang = "en-IN" | "hi-IN" | "en-US";

export type MicPermissionState =
  | "unknown"
  | "prompt"
  | "granted"
  | "denied"
  | "blocked"
  | "unavailable"
  | "unsupported";

export interface SpeechRecognitionAlternativeLike {
  transcript: string;
}

export interface SpeechRecognitionResultLike {
  isFinal: boolean;
  length: number;
  [index: number]: SpeechRecognitionAlternativeLike;
}

export interface SpeechRecognitionEventLike {
  resultIndex: number;
  results: {
    length: number;
    [index: number]: SpeechRecognitionResultLike;
  };
}

export interface SpeechRecognitionErrorEventLike {
  error: string;
  message?: string;
}

export interface SpeechRecognitionInstanceLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((ev: SpeechRecognitionEventLike) => void) | null;
  onerror: ((ev: SpeechRecognitionErrorEventLike) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort?: () => void;
}

export type SpeechRecognitionCtor = new () => SpeechRecognitionInstanceLike;

export interface PermissionStatusLike {
  state: PermissionState | "prompt" | "granted" | "denied";
  onchange?: (() => void) | null;
}

export interface MediaStreamLike {
  getTracks: () => Array<{ stop: () => void }>;
}

export interface VoiceBrowserEnv {
  speechRecognitionCtor?: SpeechRecognitionCtor | null;
  isSecureContext?: boolean;
  permissions?: {
    query: (desc: { name: string }) => Promise<PermissionStatusLike>;
  };
  mediaDevices?: {
    getUserMedia: (constraints: { audio: boolean }) => Promise<MediaStreamLike>;
  };
  speechSynthesis?: {
    cancel: () => void;
    speak: (utterance: unknown) => void;
  };
}

export interface PermissionActionResult {
  state: MicPermissionState;
  message: string | null;
  /** True only when getUserMedia is unavailable but SpeechRecognition exists. */
  directRecognitionFallback?: boolean;
}

export interface PermissionCopy {
  title: string;
  body: string;
  steps?: string[];
  primaryActionLabel?: string;
  secondaryActionLabel: string;
  tone: "brand" | "warning" | "info";
}

export const VOICE_LANG_OPTIONS: Array<{ value: VoiceLang; label: string; shortLabel: string }> = [
  { value: "en-IN", label: "English (India)", shortLabel: "English (IN)" },
  { value: "hi-IN", label: "Hindi / Hinglish", shortLabel: "Hindi / Hinglish" },
  { value: "en-US", label: "English (US)", shortLabel: "English (US)" },
];

export function getVoiceLangLabel(lang: VoiceLang): string {
  return VOICE_LANG_OPTIONS.find((opt) => opt.value === lang)?.label ?? lang;
}

function defaultEnv(): VoiceBrowserEnv {
  if (typeof window === "undefined") {
    return { speechRecognitionCtor: null, isSecureContext: true };
  }
  const w = window as unknown as {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
    isSecureContext?: boolean;
    speechSynthesis?: VoiceBrowserEnv["speechSynthesis"];
  };
  const nav =
    typeof navigator !== "undefined"
      ? (navigator as unknown as {
          permissions?: VoiceBrowserEnv["permissions"];
          mediaDevices?: VoiceBrowserEnv["mediaDevices"];
        })
      : undefined;
  return {
    speechRecognitionCtor: w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null,
    isSecureContext: w.isSecureContext ?? true,
    permissions: nav?.permissions,
    mediaDevices: nav?.mediaDevices,
    speechSynthesis: w.speechSynthesis,
  };
}

export function getSpeechRecognitionCtor(env?: VoiceBrowserEnv): SpeechRecognitionCtor | null {
  if (env && "speechRecognitionCtor" in env) {
    return env.speechRecognitionCtor ?? null;
  }
  return defaultEnv().speechRecognitionCtor ?? null;
}

export function isSpeechRecognitionSupported(env?: VoiceBrowserEnv): boolean {
  return Boolean(getSpeechRecognitionCtor(env));
}

export function isTtsSupported(env?: VoiceBrowserEnv): boolean {
  if (env && "speechSynthesis" in env) {
    return Boolean(env.speechSynthesis);
  }
  return typeof window !== "undefined" && "speechSynthesis" in window;
}

export function speakText(text: string, lang = "en-IN"): boolean {
  if (!isTtsSupported()) return false;
  try {
    window.speechSynthesis.cancel();
    const cleaned = text.replace(/[*_`#]/g, "").slice(0, 650);
    if (!cleaned.trim()) return false;
    const utterance = new SpeechSynthesisUtterance(cleaned);
    utterance.lang = lang;
    utterance.rate = 1.0;
    window.speechSynthesis.speak(utterance);
    return true;
  } catch {
    return false;
  }
}

export function stopSpeaking(): void {
  if (!isTtsSupported()) return;
  try {
    window.speechSynthesis.cancel();
  } catch {
    // ignore
  }
}

/**
 * Passive, read-only check of microphone permission status.
 * NEVER triggers a browser permission dialog or accesses audio hardware.
 */
export async function queryMicPermissionState(
  env?: VoiceBrowserEnv,
): Promise<{ state: MicPermissionState; statusObj: PermissionStatusLike | null }> {
  const resolved = env ?? defaultEnv();
  if (!getSpeechRecognitionCtor(resolved)) {
    return { state: "unsupported", statusObj: null };
  }
  if (resolved.isSecureContext === false) {
    return { state: "blocked", statusObj: null };
  }
  if (!resolved.permissions?.query) {
    return { state: "prompt", statusObj: null };
  }
  try {
    const status = await resolved.permissions.query({ name: "microphone" });
    if (status.state === "granted") return { state: "granted", statusObj: status };
    if (status.state === "denied") return { state: "blocked", statusObj: status };
    return { state: "prompt", statusObj: status };
  } catch {
    // Safari/Firefox may reject querying "microphone" via Permissions API
    return { state: "prompt", statusObj: null };
  }
}

function getErrorName(err: unknown): string {
  if (err && typeof err === "object" && "name" in err) {
    return String((err as { name: unknown }).name);
  }
  return "";
}

/**
 * Requests microphone permission strictly in response to a user gesture.
 * Stops any acquired audio track immediately after permission succeeds so
 * SpeechRecognition can cleanly own capture.
 */
export async function requestMicPermission(
  env?: VoiceBrowserEnv,
  opts?: { wasDeniedBefore?: boolean },
): Promise<PermissionActionResult> {
  const resolved = env ?? defaultEnv();

  if (!getSpeechRecognitionCtor(resolved)) {
    return {
      state: "unsupported",
      message: getPermissionCopy("unsupported").body,
    };
  }

  if (resolved.isSecureContext === false) {
    return {
      state: "blocked",
      message:
        "Microphone access requires a secure connection (HTTPS or localhost). You can keep using text chat.",
    };
  }

  if (!resolved.mediaDevices?.getUserMedia) {
    // Some browsers expose Web Speech without mediaDevices.getUserMedia.
    // Proceed only on this explicit user click and let SpeechRecognition report errors honestly.
    return {
      state: "granted",
      message: null,
      directRecognitionFallback: true,
    };
  }

  try {
    const stream = await resolved.mediaDevices.getUserMedia({ audio: true });
    try {
      for (const track of stream.getTracks()) {
        track.stop();
      }
    } catch {
      // ignore track stop failures
    }
    return { state: "granted", message: null };
  } catch (err) {
    const name = getErrorName(err);
    if (
      name === "NotFoundError" ||
      name === "DevicesNotFoundError" ||
      name === "NotReadableError" ||
      name === "TrackStartError" ||
      name === "OverconstrainedError"
    ) {
      const msg =
        name === "NotReadableError" || name === "TrackStartError"
          ? "Your microphone appears to be busy or inaccessible in another app. Close other audio apps and try again, or type your message."
          : getPermissionCopy("unavailable").body;
      return { state: "unavailable", message: msg };
    }

    if (
      name === "NotAllowedError" ||
      name === "PermissionDeniedError" ||
      name === "SecurityError"
    ) {
      if (name === "SecurityError") {
        return {
          state: "blocked",
          message: getPermissionCopy("blocked").body,
        };
      }
      // Check whether the browser has persisted a site-level block ("denied").
      let permanentlyBlocked = Boolean(opts?.wasDeniedBefore);
      if (resolved.permissions?.query) {
        try {
          const status = await resolved.permissions.query({ name: "microphone" });
          if (status.state === "denied") {
            permanentlyBlocked = true;
          }
        } catch {
          // keep fallback
        }
      }
      const nextState: MicPermissionState = permanentlyBlocked ? "blocked" : "denied";
      return {
        state: nextState,
        message: getPermissionCopy(nextState).body,
      };
    }

    return {
      state: "denied",
      message:
        "Could not enable microphone access. Allow microphone access in browser settings or continue using text chat.",
    };
  }
}

export function mapSpeechError(
  errorCode: string,
  wasDeniedBefore = false,
): {
  permissionState?: MicPermissionState;
  message: string | null;
  shouldStop: boolean;
} {
  if (errorCode === "aborted") {
    return { message: null, shouldStop: true };
  }
  if (errorCode === "not-allowed" || errorCode === "service-not-allowed") {
    const nextState: MicPermissionState = wasDeniedBefore ? "blocked" : "denied";
    return {
      permissionState: nextState,
      message: getPermissionCopy(nextState).body,
      shouldStop: true,
    };
  }
  if (errorCode === "audio-capture") {
    return {
      permissionState: "unavailable",
      message: getPermissionCopy("unavailable").body,
      shouldStop: true,
    };
  }
  if (errorCode === "no-speech") {
    return {
      message: "No speech detected. Tap Voice to try again or type your message below.",
      shouldStop: true,
    };
  }
  if (errorCode === "network") {
    return {
      message:
        "Speech recognition couldn't reach the browser's speech service. Check your connection or type your message.",
      shouldStop: true,
    };
  }
  return {
    message: `Voice recognition stopped (${errorCode}). You can continue by typing.`,
    shouldStop: true,
  };
}

export function getPermissionCopy(state: MicPermissionState): PermissionCopy {
  switch (state) {
    case "granted":
      return {
        title: "Microphone ready",
        body: "Tap Voice anytime to speak in English, Hindi, or Hinglish.",
        secondaryActionLabel: "Close",
        tone: "brand",
      };
    case "denied":
      return {
        title: "Microphone access was denied",
        body: "No worries — text chat still works normally. To use voice input, allow microphone access in your browser site settings.",
        steps: [
          "Click the lock or site-settings icon beside the address bar.",
          "Find Microphone and switch it to Allow.",
          "Tap Retry below to try voice input again.",
        ],
        primaryActionLabel: "Retry",
        secondaryActionLabel: "Use Text Chat",
        tone: "warning",
      };
    case "blocked":
      return {
        title: "Microphone is blocked in browser settings",
        body: "Your browser is currently blocking microphone access for this site, so it won't show the prompt again until you change it manually.",
        steps: [
          "Open your browser's Site Settings for this page and set Microphone to Allow.",
          "Check your device/OS privacy settings to confirm microphone access is enabled for this browser.",
          "If this app is inside an embedded frame, open it in a full browser tab, then tap Retry.",
        ],
        primaryActionLabel: "Retry",
        secondaryActionLabel: "Use Text Chat",
        tone: "warning",
      };
    case "unavailable":
      return {
        title: "No usable microphone detected",
        body: "We couldn't find an active microphone (or another app is using it). Connect or free up a microphone and retry, or keep using text chat.",
        primaryActionLabel: "Retry",
        secondaryActionLabel: "Use Text Chat",
        tone: "warning",
      };
    case "unsupported":
      return {
        title: "Voice input isn't supported in this browser",
        body: "Your current browser doesn't support built-in speech recognition. Try Chrome or Edge for voice input — text chat works normally here.",
        secondaryActionLabel: "Continue with Text",
        tone: "info",
      };
    case "prompt":
    case "unknown":
    default:
      return {
        title: "Talk to Twiggy Genie!",
        body: "You can speak naturally in English, Hindi or Hinglish. Allow microphone access to start voice conversations.",
        primaryActionLabel: "Enable Microphone",
        secondaryActionLabel: "Not Now",
        tone: "brand",
      };
  }
}

/**
 * Combines pre-existing draft text in the chat input with a speech transcript segment
 * cleanly (single space separator, no duplicate whitespace).
 */
export function mergeTranscriptText(baseText: string, transcript: string): string {
  const base = baseText.trim();
  const seg = transcript.trim();
  if (!base) return seg;
  if (!seg) return base;
  return `${base} ${seg}`;
}

/**
 * Deduplicates finalized SpeechRecognition chunks so browsers that re-emit
 * identical final results do not duplicate words inside the chat input.
 */
export function createSpeechTranscriptCollector() {
  const finalByIndex = new Map<number, string>();
  let lastFinalText = "";

  return {
    reset() {
      finalByIndex.clear();
      lastFinalText = "";
    },
    ingest(event: SpeechRecognitionEventLike): {
      finalText: string;
      interimText: string;
      combined: string;
    } {
      let interim = "";
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const res = event.results[i];
        const piece = (res?.[0]?.transcript ?? "").trim();
        if (!piece) continue;
        if (res.isFinal) {
          // Guard against duplicate consecutive final chunks emitted at new indices
          if (finalByIndex.has(i) || piece.toLowerCase() !== lastFinalText.toLowerCase()) {
            finalByIndex.set(i, piece);
            lastFinalText = piece;
          }
        } else {
          interim = interim ? `${interim} ${piece}` : piece;
        }
      }
      const orderedFinal = Array.from(finalByIndex.entries())
        .sort(([a], [b]) => a - b)
        .map(([, val]) => val)
        .join(" ")
        .trim();
      const combined = mergeTranscriptText(orderedFinal, interim);
      return {
        finalText: orderedFinal,
        interimText: interim,
        combined,
      };
    },
  };
}
