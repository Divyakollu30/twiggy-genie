import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertCircle,
  Check,
  Loader2,
  Mic,
  MicOff,
  RotateCcw,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import {
  createSpeechTranscriptCollector,
  getPermissionCopy,
  getSpeechRecognitionCtor,
  getVoiceLangLabel,
  isSpeechRecognitionSupported,
  isTtsSupported,
  mapSpeechError,
  mergeTranscriptText,
  queryMicPermissionState,
  requestMicPermission,
  speakText,
  stopSpeaking,
  VOICE_LANG_OPTIONS,
  type MicPermissionState,
  type PermissionStatusLike,
  type SpeechRecognitionInstanceLike,
  type VoiceLang,
} from "../lib/voice";

export { isTtsSupported, speakText, stopSpeaking, type MicPermissionState, type VoiceLang };

interface UseVoiceSessionOptions {
  voiceLang: VoiceLang;
  currentInput: string;
  onInputChange: (nextText: string) => void;
  onNotice?: (message: string | null) => void;
}

export interface VoiceSession {
  supported: boolean;
  permissionState: MicPermissionState;
  panelOpen: boolean;
  requestingPermission: boolean;
  listening: boolean;
  interimTranscript: string;
  handleVoiceButtonClick: () => void;
  handleEnableMicrophone: () => Promise<void>;
  handleDismissPanel: () => void;
  handleStopListening: () => void;
  handleCancelListening: () => void;
  stopIfActive: () => void;
}

export function useVoiceSession({
  voiceLang,
  currentInput,
  onInputChange,
  onNotice,
}: UseVoiceSessionOptions): VoiceSession {
  const [supported] = useState<boolean>(() => isSpeechRecognitionSupported());
  const [permissionState, setPermissionState] = useState<MicPermissionState>(() =>
    isSpeechRecognitionSupported() ? "prompt" : "unsupported",
  );
  const [panelOpen, setPanelOpen] = useState(false);
  const [requestingPermission, setRequestingPermission] = useState(false);
  const [listening, setListening] = useState(false);
  const [interimTranscript, setInterimTranscript] = useState("");

  const recognitionRef = useRef<SpeechRecognitionInstanceLike | null>(null);
  const collectorRef = useRef(createSpeechTranscriptCollector());
  const sessionBaseInputRef = useRef("");
  const currentInputRef = useRef(currentInput);
  const voiceLangRef = useRef(voiceLang);
  const wasDeniedRef = useRef(false);
  const cancelledRef = useRef(false);
  const startingRef = useRef(false);
  const activeSessionRef = useRef(false);
  const permissionStatusRef = useRef<PermissionStatusLike | null>(null);

  currentInputRef.current = currentInput;
  voiceLangRef.current = voiceLang;

  const stopRecognitionInstance = useCallback((mode: "stop" | "abort") => {
    const rec = recognitionRef.current;
    recognitionRef.current = null;
    if (!rec) return;
    try {
      if (mode === "abort" && typeof rec.abort === "function") {
        rec.abort();
      } else {
        rec.stop();
      }
    } catch {
      // Ignore already-stopped recognition errors
    }
  }, []);

  const stopIfActive = useCallback(() => {
    if (!activeSessionRef.current && !recognitionRef.current) return;
    activeSessionRef.current = false;
    cancelledRef.current = false;
    stopRecognitionInstance("stop");
    setListening(false);
    setInterimTranscript("");
  }, [stopRecognitionInstance]);

  // Passive, read-only permission status check on mount — NEVER prompts user
  useEffect(() => {
    let mounted = true;
    void queryMicPermissionState().then(({ state, statusObj }) => {
      if (!mounted) return;
      setPermissionState(state);
      if (state === "blocked") {
        wasDeniedRef.current = true;
      }
      if (statusObj) {
        permissionStatusRef.current = statusObj;
        statusObj.onchange = () => {
          if (!mounted) return;
          if (statusObj.state === "granted") {
            setPermissionState("granted");
            wasDeniedRef.current = false;
          } else if (statusObj.state === "denied") {
            setPermissionState("blocked");
            wasDeniedRef.current = true;
          } else {
            setPermissionState("prompt");
          }
        };
      }
    });

    return () => {
      mounted = false;
      if (permissionStatusRef.current) {
        permissionStatusRef.current.onchange = null;
        permissionStatusRef.current = null;
      }
      activeSessionRef.current = false;
      stopRecognitionInstance("abort");
      stopSpeaking();
    };
  }, [stopRecognitionInstance]);

  // If the user switches language while listening, stop the old session cleanly
  // so the next listen uses the newly selected language.
  const prevLangRef = useRef<VoiceLang>(voiceLang);
  useEffect(() => {
    if (prevLangRef.current !== voiceLang) {
      prevLangRef.current = voiceLang;
      if (activeSessionRef.current) {
        stopIfActive();
        onNotice?.(`Language changed to ${getVoiceLangLabel(voiceLang)}. Tap Voice to speak again.`);
      }
    }
  }, [voiceLang, stopIfActive, onNotice]);

  const startRecognition = useCallback(() => {
    if (startingRef.current || activeSessionRef.current) return;
    const Ctor = getSpeechRecognitionCtor();
    if (!Ctor) {
      setPermissionState("unsupported");
      setPanelOpen(true);
      return;
    }

    startingRef.current = true;
    cancelledRef.current = false;
    collectorRef.current.reset();
    sessionBaseInputRef.current = currentInputRef.current;
    onNotice?.(null);

    try {
      const rec = new Ctor();
      rec.lang = voiceLangRef.current;
      rec.continuous = false;
      rec.interimResults = true;
      recognitionRef.current = rec;
      activeSessionRef.current = true;
      setPanelOpen(false);
      setListening(true);
      setInterimTranscript("");

      rec.onresult = (event) => {
        if (cancelledRef.current || recognitionRef.current !== rec) return;
        const parsed = collectorRef.current.ingest(event);
        setInterimTranscript(parsed.interimText);
        if (parsed.combined) {
          onInputChange(mergeTranscriptText(sessionBaseInputRef.current, parsed.combined));
        }
      };

      rec.onerror = (ev) => {
        if (recognitionRef.current !== rec) return;
        recognitionRef.current = null;
        activeSessionRef.current = false;
        startingRef.current = false;
        setListening(false);
        setInterimTranscript("");

        if (cancelledRef.current) {
          return;
        }

        const mapped = mapSpeechError(ev.error, wasDeniedRef.current);
        if (mapped.permissionState) {
          if (mapped.permissionState === "denied" || mapped.permissionState === "blocked") {
            wasDeniedRef.current = true;
          }
          setPermissionState(mapped.permissionState);
          setPanelOpen(true);
          onNotice?.(null);
        } else if (mapped.message) {
          onNotice?.(mapped.message);
        }
      };

      rec.onend = () => {
        if (recognitionRef.current !== rec) return;
        recognitionRef.current = null;
        activeSessionRef.current = false;
        startingRef.current = false;
        setListening(false);
        setInterimTranscript("");
      };

      rec.start();
    } catch {
      recognitionRef.current = null;
      activeSessionRef.current = false;
      setListening(false);
      setInterimTranscript("");
      onNotice?.("Could not start microphone capture. You can keep using text input.");
    } finally {
      startingRef.current = false;
    }
  }, [onInputChange, onNotice]);

  const handleStopListening = useCallback(() => {
    activeSessionRef.current = false;
    cancelledRef.current = false;
    stopRecognitionInstance("stop");
    setListening(false);
    setInterimTranscript("");
  }, [stopRecognitionInstance]);

  const handleCancelListening = useCallback(() => {
    cancelledRef.current = true;
    activeSessionRef.current = false;
    stopRecognitionInstance("abort");
    setListening(false);
    setInterimTranscript("");
    onInputChange(sessionBaseInputRef.current);
    onNotice?.(null);
  }, [onInputChange, onNotice, stopRecognitionInstance]);

  const handleDismissPanel = useCallback(() => {
    setPanelOpen(false);
    onNotice?.(null);
  }, [onNotice]);

  const handleEnableMicrophone = useCallback(async () => {
    if (requestingPermission) return;
    onNotice?.(null);

    if (!supported) {
      setPermissionState("unsupported");
      setPanelOpen(true);
      return;
    }

    setRequestingPermission(true);
    try {
      const result = await requestMicPermission(undefined, {
        wasDeniedBefore: wasDeniedRef.current,
      });
      setPermissionState(result.state);
      if (result.state === "granted") {
        wasDeniedRef.current = false;
        setPanelOpen(false);
        startRecognition();
      } else {
        if (result.state === "denied" || result.state === "blocked") {
          wasDeniedRef.current = true;
        }
        setPanelOpen(true);
      }
    } finally {
      setRequestingPermission(false);
    }
  }, [requestingPermission, supported, onNotice, startRecognition]);

  const handleVoiceButtonClick = useCallback(() => {
    onNotice?.(null);

    if (listening || activeSessionRef.current) {
      handleStopListening();
      return;
    }

    if (!supported) {
      setPermissionState("unsupported");
      setPanelOpen(true);
      return;
    }

    if (permissionState === "granted") {
      startRecognition();
      return;
    }

    // For prompt/unknown/denied/blocked/unavailable: show friendly explanation first,
    // never trigger browser permission without explicit Enable Microphone / Retry click.
    setPanelOpen(true);
  }, [listening, supported, permissionState, onNotice, handleStopListening, startRecognition]);

  return {
    supported,
    permissionState,
    panelOpen,
    requestingPermission,
    listening,
    interimTranscript,
    handleVoiceButtonClick,
    handleEnableMicrophone,
    handleDismissPanel,
    handleStopListening,
    handleCancelListening,
    stopIfActive,
  };
}

interface VoicePermissionPanelProps {
  session: VoiceSession;
}

export function VoicePermissionPanel({ session }: VoicePermissionPanelProps) {
  if (!session.panelOpen) return null;

  const copy = getPermissionCopy(session.permissionState);
  const isBrand = copy.tone === "brand";
  const isWarning = copy.tone === "warning";

  const containerClass = isBrand
    ? "border-[var(--primary)]/30 bg-[var(--brand-soft)]/60 text-[var(--foreground)]"
    : isWarning
      ? "border-amber-300 bg-amber-50 text-amber-950"
      : "border-[var(--border)] bg-[var(--secondary)]/70 text-[var(--foreground)]";

  const iconClass = isBrand
    ? "bg-[var(--primary)] text-[var(--primary-foreground)]"
    : isWarning
      ? "bg-amber-600 text-white"
      : "bg-[var(--muted-foreground)] text-white";

  return (
    <div
      role="dialog"
      aria-label={copy.title}
      className={`mx-3 mb-2 rounded-2xl border p-4 text-xs shadow-sm ${containerClass}`}
    >
      <div className="flex items-start gap-3">
        <div
          className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full ${iconClass}`}
        >
          {isBrand ? (
            <Mic className="h-4 w-4" />
          ) : isWarning ? (
            <AlertCircle className="h-4 w-4" />
          ) : (
            <MicOff className="h-4 w-4" />
          )}
        </div>

        <div className="min-w-0 flex-1 space-y-1.5">
          <div className="flex items-start justify-between gap-2">
            <h2 className="text-sm font-semibold">{copy.title}</h2>
            <button
              type="button"
              onClick={session.handleDismissPanel}
              className="cursor-pointer rounded-full p-0.5 opacity-60 hover:opacity-100"
              aria-label="Close voice panel"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          <p className="leading-relaxed opacity-90">{copy.body}</p>
          {copy.steps && copy.steps.length > 0 && (
            <ol className="list-decimal space-y-0.5 pl-4 pt-0.5 leading-relaxed opacity-90">
              {copy.steps.map((step) => (
                <li key={step}>{step}</li>
              ))}
            </ol>
          )}

          <div className="flex flex-wrap items-center gap-2 pt-2">
            {copy.primaryActionLabel && (
              <button
                type="button"
                disabled={session.requestingPermission}
                onClick={() => void session.handleEnableMicrophone()}
                className="tg-primary-btn inline-flex cursor-pointer items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-semibold disabled:cursor-not-allowed disabled:opacity-70"
              >
                {session.requestingPermission ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    Requesting access…
                  </>
                ) : session.permissionState === "prompt" ||
                  session.permissionState === "unknown" ? (
                  <>
                    <Mic className="h-3.5 w-3.5" />
                    {copy.primaryActionLabel}
                  </>
                ) : (
                  <>
                    <RotateCcw className="h-3.5 w-3.5" />
                    {copy.primaryActionLabel}
                  </>
                )}
              </button>
            )}
            <button
              type="button"
              onClick={session.handleDismissPanel}
              className="cursor-pointer rounded-full border border-[var(--border)] bg-[var(--card)] px-3.5 py-1.5 text-xs font-semibold text-[var(--foreground)] hover:bg-[var(--secondary)]"
            >
              {copy.secondaryActionLabel}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

interface VoiceListeningBarProps {
  session: VoiceSession;
  voiceLang: VoiceLang;
}

export function VoiceListeningBar({ session, voiceLang }: VoiceListeningBarProps) {
  if (!session.listening) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      className="mx-3 mb-2 flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-red-300 bg-red-50 px-3.5 py-2.5 text-xs text-red-950"
    >
      <div className="flex min-w-0 flex-1 items-center gap-2.5">
        <span className="relative flex h-3 w-3 shrink-0">
          <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-red-500 opacity-75" />
          <span className="relative inline-flex h-3 w-3 rounded-full bg-red-600" />
        </span>
        <div className="min-w-0">
          <p className="font-semibold">
            Listening ({getVoiceLangLabel(voiceLang)})…{" "}
            <span className="font-normal opacity-80">
              Review your text in the box before sending.
            </span>
          </p>
          {session.interimTranscript && (
            <p className="truncate text-[11px] italic text-red-800">
              “{session.interimTranscript}”
            </p>
          )}
        </div>
      </div>

      <div className="flex shrink-0 items-center gap-1.5">
        <button
          type="button"
          onClick={session.handleStopListening}
          className="inline-flex cursor-pointer items-center gap-1 rounded-full bg-red-600 px-3 py-1 text-[11px] font-semibold text-white hover:bg-red-700"
        >
          <Check className="h-3 w-3" />
          Done
        </button>
        <button
          type="button"
          onClick={session.handleCancelListening}
          className="inline-flex cursor-pointer items-center gap-1 rounded-full border border-red-300 bg-white px-2.5 py-1 text-[11px] font-semibold text-red-800 hover:bg-red-100"
        >
          <X className="h-3 w-3" />
          Cancel
        </button>
      </div>
    </div>
  );
}

interface VoiceControlsProps {
  disabled?: boolean;
  autoSpeak: boolean;
  onToggleAutoSpeak: () => void;
  voiceLang: VoiceLang;
  onChangeLang: (lang: VoiceLang) => void;
  session: VoiceSession;
}

export function VoiceControls({
  disabled,
  autoSpeak,
  onToggleAutoSpeak,
  voiceLang,
  onChangeLang,
  session,
}: VoiceControlsProps) {
  const { supported, listening, permissionState, handleVoiceButtonClick } = session;

  const voiceTitle = !supported
    ? "Voice input is not supported in this browser — type instead"
    : listening
      ? "Stop listening and review text"
      : permissionState === "granted"
        ? `Speak in ${getVoiceLangLabel(voiceLang)}`
        : permissionState === "blocked" || permissionState === "denied"
          ? "Microphone access needed — click for instructions"
          : "Enable voice input";

  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <select
        aria-label="Voice language"
        value={voiceLang}
        onChange={(e) => onChangeLang(e.target.value as VoiceLang)}
        className="rounded-full border border-[var(--input)] bg-[var(--background)] px-2.5 py-1.5 text-[11px] font-semibold outline-none focus:border-[var(--primary)]"
      >
        {VOICE_LANG_OPTIONS.map((opt) => (
          <option key={opt.value} value={opt.value}>
            {opt.label}
          </option>
        ))}
      </select>

      <button
        type="button"
        disabled={disabled}
        onClick={handleVoiceButtonClick}
        title={voiceTitle}
        aria-pressed={listening}
        className={`inline-flex cursor-pointer items-center gap-1 rounded-full border px-2.5 py-1.5 text-[11px] font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-60 ${
          listening
            ? "border-red-500 bg-red-600 text-white"
            : supported
              ? "border-[var(--border)] bg-[var(--card)] text-[var(--foreground)] hover:bg-[var(--secondary)]"
              : "border-[var(--border)] bg-[var(--muted)] text-[var(--muted-foreground)]"
        }`}
      >
        {listening ? (
          <>
            <span className="h-2 w-2 animate-pulse rounded-full bg-white" />
            <MicOff className="h-3.5 w-3.5" />
            <span>Listening…</span>
          </>
        ) : (
          <>
            <Mic className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">Voice</span>
          </>
        )}
      </button>

      {isTtsSupported() && (
        <button
          type="button"
          onClick={onToggleAutoSpeak}
          title={autoSpeak ? "Auto-read replies on" : "Auto-read replies off"}
          aria-pressed={autoSpeak}
          className={`inline-flex cursor-pointer items-center gap-1 rounded-full border px-2.5 py-1.5 text-[11px] font-semibold transition-colors ${
            autoSpeak
              ? "border-[var(--primary)] bg-[var(--brand-soft)] text-[var(--primary)]"
              : "border-[var(--border)] bg-[var(--card)] text-[var(--muted-foreground)] hover:bg-[var(--secondary)]"
          }`}
        >
          {autoSpeak ? (
            <Volume2 className="h-3.5 w-3.5" />
          ) : (
            <VolumeX className="h-3.5 w-3.5" />
          )}
          <span className="hidden sm:inline">{autoSpeak ? "TTS On" : "TTS Off"}</span>
        </button>
      )}
    </div>
  );
}
