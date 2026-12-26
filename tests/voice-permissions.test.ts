import { describe, expect, it, vi } from "vitest";
import {
  VOICE_LANG_OPTIONS,
  createSpeechTranscriptCollector,
  getPermissionCopy,
  getVoiceLangLabel,
  isTtsSupported,
  mapSpeechError,
  mergeTranscriptText,
  queryMicPermissionState,
  requestMicPermission,
  type SpeechRecognitionInstanceLike,
} from "../src/lib/voice.ts";

class MockSpeechRecognition implements SpeechRecognitionInstanceLike {
  lang = "en-IN";
  continuous = false;
  interimResults = true;
  onresult = null;
  onerror = null;
  onend = null;
  start() {}
  stop() {}
  abort() {}
}

function makeStream() {
  const stop = vi.fn();
  return {
    stream: { getTracks: () => [{ stop }] },
    stop,
  };
}

describe("Twiggy Genie user-first microphone permission & speech helpers", () => {
  it("never calls getUserMedia during passive permission checks", async () => {
    const getUserMedia = vi.fn();
    const res = await queryMicPermissionState({
      speechRecognitionCtor: MockSpeechRecognition,
      isSecureContext: true,
      permissions: {
        query: vi.fn().mockResolvedValue({ state: "prompt" }),
      },
      mediaDevices: { getUserMedia },
    });

    expect(res.state).toBe("prompt");
    expect(getUserMedia).not.toHaveBeenCalled();
  });

  it("reports granted, blocked, insecure, unsupported, and Safari-fallback states cleanly", async () => {
    const granted = await queryMicPermissionState({
      speechRecognitionCtor: MockSpeechRecognition,
      isSecureContext: true,
      permissions: { query: vi.fn().mockResolvedValue({ state: "granted" }) },
    });
    expect(granted.state).toBe("granted");

    const blocked = await queryMicPermissionState({
      speechRecognitionCtor: MockSpeechRecognition,
      isSecureContext: true,
      permissions: { query: vi.fn().mockResolvedValue({ state: "denied" }) },
    });
    expect(blocked.state).toBe("blocked");

    const insecure = await queryMicPermissionState({
      speechRecognitionCtor: MockSpeechRecognition,
      isSecureContext: false,
    });
    expect(insecure.state).toBe("blocked");

    const unsupported = await queryMicPermissionState({
      speechRecognitionCtor: null,
      isSecureContext: true,
    });
    expect(unsupported.state).toBe("unsupported");

    const safariFallback = await queryMicPermissionState({
      speechRecognitionCtor: MockSpeechRecognition,
      isSecureContext: true,
      permissions: { query: vi.fn().mockRejectedValue(new TypeError("Not supported")) },
    });
    expect(safariFallback.state).toBe("prompt");
  });

  it("grants permission on explicit user request and stops preview audio tracks immediately", async () => {
    const { stream, stop } = makeStream();
    const getUserMedia = vi.fn().mockResolvedValue(stream);

    const result = await requestMicPermission({
      speechRecognitionCtor: MockSpeechRecognition,
      isSecureContext: true,
      mediaDevices: { getUserMedia },
    });

    expect(getUserMedia).toHaveBeenCalledWith({ audio: true });
    expect(stop).toHaveBeenCalledTimes(1);
    expect(result).toEqual({ state: "granted", message: null });
  });

  it("distinguishes denied vs permanently blocked vs retry-after-change", async () => {
    const notAllowed = Object.assign(new Error("Permission denied"), { name: "NotAllowedError" });

    // First-time denial while permissions API still reports prompt
    const deniedOnce = await requestMicPermission({
      speechRecognitionCtor: MockSpeechRecognition,
      isSecureContext: true,
      permissions: { query: vi.fn().mockResolvedValue({ state: "prompt" }) },
      mediaDevices: { getUserMedia: vi.fn().mockRejectedValue(notAllowed) },
    });
    expect(deniedOnce.state).toBe("denied");
    expect(deniedOnce.message).toMatch(/site settings/i);

    // Permanently blocked by browser
    const blocked = await requestMicPermission({
      speechRecognitionCtor: MockSpeechRecognition,
      isSecureContext: true,
      permissions: { query: vi.fn().mockResolvedValue({ state: "denied" }) },
      mediaDevices: { getUserMedia: vi.fn().mockRejectedValue(notAllowed) },
    });
    expect(blocked.state).toBe("blocked");
    expect(blocked.message).toMatch(/Site Settings|blocking microphone/i);

    // Repeated denial without Permissions API support
    const blockedRepeated = await requestMicPermission(
      {
        speechRecognitionCtor: MockSpeechRecognition,
        isSecureContext: true,
        mediaDevices: { getUserMedia: vi.fn().mockRejectedValue(notAllowed) },
      },
      { wasDeniedBefore: true },
    );
    expect(blockedRepeated.state).toBe("blocked");

    // Retry after user switches browser settings to Allow
    const { stream, stop } = makeStream();
    const retried = await requestMicPermission(
      {
        speechRecognitionCtor: MockSpeechRecognition,
        isSecureContext: true,
        mediaDevices: { getUserMedia: vi.fn().mockResolvedValue(stream) },
      },
      { wasDeniedBefore: true },
    );
    expect(retried.state).toBe("granted");
    expect(stop).toHaveBeenCalledTimes(1);
  });

  it("handles unavailable microphone, SecurityError, unsupported browser, and direct fallback", async () => {
    const noDevice = Object.assign(new Error("No device"), { name: "NotFoundError" });
    const busyDevice = Object.assign(new Error("Busy"), { name: "NotReadableError" });
    const secErr = Object.assign(new Error("Blocked by policy"), { name: "SecurityError" });

    expect(
      (
        await requestMicPermission({
          speechRecognitionCtor: MockSpeechRecognition,
          isSecureContext: true,
          mediaDevices: { getUserMedia: vi.fn().mockRejectedValue(noDevice) },
        })
      ).state,
    ).toBe("unavailable");

    const busy = await requestMicPermission({
      speechRecognitionCtor: MockSpeechRecognition,
      isSecureContext: true,
      mediaDevices: { getUserMedia: vi.fn().mockRejectedValue(busyDevice) },
    });
    expect(busy.state).toBe("unavailable");
    expect(busy.message).toMatch(/busy|another app/i);

    expect(
      (
        await requestMicPermission({
          speechRecognitionCtor: MockSpeechRecognition,
          isSecureContext: true,
          mediaDevices: { getUserMedia: vi.fn().mockRejectedValue(secErr) },
        })
      ).state,
    ).toBe("blocked");

    expect(
      (
        await requestMicPermission({
          speechRecognitionCtor: null,
          isSecureContext: true,
        })
      ).state,
    ).toBe("unsupported");

    const fallback = await requestMicPermission({
      speechRecognitionCtor: MockSpeechRecognition,
      isSecureContext: true,
      mediaDevices: undefined,
    });
    expect(fallback.state).toBe("granted");
    expect(fallback.directRecognitionFallback).toBe(true);
  });

  it("maps speech recognition errors accurately and keeps aborted silent", () => {
    expect(mapSpeechError("aborted")).toEqual({ message: null, shouldStop: true });
    expect(mapSpeechError("not-allowed", false).permissionState).toBe("denied");
    expect(mapSpeechError("service-not-allowed", true).permissionState).toBe("blocked");
    expect(mapSpeechError("audio-capture").permissionState).toBe("unavailable");
    expect(mapSpeechError("no-speech").permissionState).toBeUndefined();
    expect(mapSpeechError("no-speech").message).toMatch(/No speech detected/i);
    expect(mapSpeechError("network").message).toMatch(/speech service/i);
    expect(mapSpeechError("language-not-supported").message).toMatch(/language-not-supported/);
  });

  it("provides clear user-facing copy for every permission state", () => {
    const promptCopy = getPermissionCopy("prompt");
    expect(promptCopy.title).toBe("Talk to Twiggy Genie!");
    expect(promptCopy.body).toMatch(/English, Hindi or Hinglish/i);
    expect(promptCopy.primaryActionLabel).toBe("Enable Microphone");
    expect(promptCopy.secondaryActionLabel).toBe("Not Now");

    expect(getPermissionCopy("denied").steps?.length).toBeGreaterThanOrEqual(2);
    expect(getPermissionCopy("blocked").steps?.length).toBeGreaterThanOrEqual(2);
    expect(getPermissionCopy("unavailable").title).toMatch(/microphone/i);
    expect(getPermissionCopy("unsupported").primaryActionLabel).toBeUndefined();
    expect(getPermissionCopy("unsupported").body).toMatch(/text chat/i);
  });

  it("deduplicates repeated final speech results and preserves English/Hindi drafts", () => {
    const collector = createSpeechTranscriptCollector();

    // First interim result in English
    const r1 = collector.ingest({
      resultIndex: 0,
      results: {
        length: 1,
        0: { isFinal: false, length: 1, 0: { transcript: "order lemon" } },
      },
    });
    expect(r1.combined).toBe("order lemon");
    expect(mergeTranscriptText("Please", r1.combined)).toBe("Please order lemon");

    // Final result
    const r2 = collector.ingest({
      resultIndex: 0,
      results: {
        length: 1,
        0: { isFinal: true, length: 1, 0: { transcript: "order lemon rice" } },
      },
    });
    expect(r2.finalText).toBe("order lemon rice");

    // Duplicate final result emitted by mobile Web Speech at a new index
    const r3 = collector.ingest({
      resultIndex: 1,
      results: {
        length: 2,
        0: { isFinal: true, length: 1, 0: { transcript: "order lemon rice" } },
        1: { isFinal: true, length: 1, 0: { transcript: "Order lemon rice" } },
      },
    });
    expect(r3.finalText).toBe("order lemon rice");

    // Hindi session after reset
    collector.reset();
    const hi = collector.ingest({
      resultIndex: 0,
      results: {
        length: 1,
        0: { isFinal: true, length: 1, 0: { transcript: "मुझे लेमन राइस ऑर्डर करना है" } },
      },
    });
    expect(hi.combined).toBe("मुझे लेमन राइस ऑर्डर करना है");
  });

  it("preserves language options and independent TTS capability check", () => {
    expect(VOICE_LANG_OPTIONS.map((l) => l.value)).toEqual(["en-IN", "hi-IN", "en-US"]);
    expect(getVoiceLangLabel("hi-IN")).toBe("Hindi / Hinglish");
    expect(isTtsSupported({ speechRecognitionCtor: null, speechSynthesis: { cancel: () => {}, speak: () => {} } })).toBe(true);
    expect(isTtsSupported({ speechRecognitionCtor: MockSpeechRecognition, speechSynthesis: undefined })).toBe(false);
  });
});
