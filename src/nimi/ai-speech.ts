import { isNimiSlotReady, type NimiAppScope } from '@nimiplatform/app-shell';
import type { NimiLocalAppScenarioJob } from '@nimiplatform/sdk/app';
import {
  getCboardNimiShell,
  getNimiSlotState,
  NIMI_SLOTS,
  registerActiveOperation,
  requireNimiSlot,
  resolveStableNimiViewKey,
  type GuardRuntimeFn
} from './runtime';

interface CachedAudioEntry {
  readonly bytes: Uint8Array;
  readonly mimeType: string;
}

const MAX_AUDIO_CACHE_ENTRIES = 32;
const audioCache = new Map<string, CachedAudioEntry>();

export function clearSpeechAudioCache(): void {
  audioCache.clear();
}

export function getSpeechAudioCacheSize(): number {
  return audioCache.size;
}

export async function awaitScenarioJobTerminal(
  scope: NimiAppScope,
  initialJob: NimiLocalAppScenarioJob,
  signal?: AbortSignal
): Promise<NimiLocalAppScenarioJob> {
  if (isTerminalJobStatus(initialJob.status)) {
    return initialJob;
  }

  let canceled = false;
  let cancelSub: (() => Promise<void>) | null = null;
  const abortJob = () => {
    canceled = true;
    void cancelSub?.().catch(() => undefined);
    void scope.client.ai.scenarioJobs
      .cancel(initialJob.jobId, 'caller_cancelled')
      .catch(() => undefined);
  };

  const unregister = registerActiveOperation(abortJob);
  const onCallerAbort = () => abortJob();
  const onScopeAbort = () => abortJob();
  signal?.addEventListener('abort', onCallerAbort, { once: true });
  scope.signal.addEventListener('abort', onScopeAbort, { once: true });

  try {
    if (typeof scope.client.ai.scenarioJobs.subscribe === 'function') {
      const sub = await scope.client.ai.scenarioJobs.subscribe(
        initialJob.jobId
      );
      cancelSub = () => sub.cancel();
      for await (const event of sub) {
        if (canceled || signal?.aborted || scope.signal.aborted) {
          await sub.cancel().catch(() => undefined);
          return { ...event.job, status: 'canceled' };
        }
        if (isTerminalJobStatus(event.job.status)) {
          return event.job;
        }
      }
    }

    // Fallback poll once if stream ended before terminal status arrived.
    const fetched = await scope.client.ai.scenarioJobs.get(initialJob.jobId);
    return fetched.job;
  } finally {
    unregister();
    signal?.removeEventListener('abort', onCallerAbort);
    scope.signal.removeEventListener('abort', onScopeAbort);
  }
}

function isTerminalJobStatus(
  status: NimiLocalAppScenarioJob['status']
): boolean {
  return (
    status === 'completed' ||
    status === 'failed' ||
    status === 'canceled' ||
    status === 'timeout'
  );
}

export async function extractPrimaryArtifactBytes(
  scope: NimiAppScope,
  job: NimiLocalAppScenarioJob,
  fallbackMimeType: string
): Promise<{ bytes: Uint8Array; mimeType: string } | null> {
  const artifact =
    job.artifacts.find((entry) => entry.artifactRole === 'primary') ??
    job.artifacts[0];
  if (!artifact) {
    return null;
  }
  if (artifact.bytes && artifact.bytes.byteLength > 0) {
    return {
      bytes: artifact.bytes,
      mimeType: artifact.mimeType || fallbackMimeType
    };
  }
  if (artifact.artifactId) {
    const read = await scope.client.ai.artifacts.read(artifact.artifactId);
    return {
      bytes: read.bytes,
      mimeType: read.mimeType || artifact.mimeType || fallbackMimeType
    };
  }
  return null;
}

export interface SynthesizeSpeechInput {
  readonly text: string;
  readonly language?: string;
  readonly rate?: number;
  readonly interactive?: boolean;
  readonly signal?: AbortSignal;
  readonly requireRuntime?: GuardRuntimeFn;
}

export type SynthesizeSpeechResult =
  | {
      readonly status: 'completed';
      readonly bytes: Uint8Array;
      readonly mimeType: string;
    }
  | { readonly status: 'fallback'; readonly reason: string }
  | { readonly status: 'connection-required'; readonly reason: string }
  | { readonly status: 'cancelled' }
  | { readonly status: 'error'; readonly message: string };

/**
 * Optional neural TTS via Nimi Runtime (`speech` slot, `audio.synthesize`).
 * - When `interactive` is false (default for routine tile speaking), silently
 *   checks slot readiness and returns `{ status: 'fallback' }` so Cboard
 *   immediately speaks via browser Web Speech without interrupting the user.
 * - When `interactive` is true (explicit "Test Neural Voice"), invokes
 *   `requireNimiRuntime` interactively to guide slot configuration.
 */
export async function synthesizeNimiSpeech(
  input: SynthesizeSpeechInput
): Promise<SynthesizeSpeechResult> {
  const text = input.text.trim();
  if (!text) {
    return { status: 'error', message: 'Nothing to speak.' };
  }

  const interactive = Boolean(input.interactive);
  if (!interactive && !input.requireRuntime) {
    const shell = getCboardNimiShell();
    if (!shell?.ready || !shell.scope || shell.scope.signal.aborted) {
      return { status: 'fallback', reason: 'disconnected' };
    }
  }
  const guard = await requireNimiSlot(
    {
      feature: 'Neural Voice',
      action: 'ai',
      slotId: NIMI_SLOTS.speech,
      silent: !interactive
    },
    input.requireRuntime
  );

  if (!guard.ok) {
    return interactive
      ? { status: 'connection-required', reason: guard.blocked.reason }
      : { status: 'fallback', reason: guard.blocked.reason };
  }

  const { scope } = guard;
  if (scope.signal.aborted || input.signal?.aborted) {
    return { status: 'cancelled' };
  }

  const language = (input.language || 'en-US').trim();
  const speed =
    typeof input.rate === 'number' && Number.isFinite(input.rate)
      ? Math.max(0.5, Math.min(2.0, input.rate))
      : 1.0;

  const slotState = getNimiSlotState(NIMI_SLOTS.speech);
  if (slotState && !isNimiSlotReady(slotState)) {
    return interactive
      ? { status: 'connection-required', reason: 'slot-unconfigured' }
      : { status: 'fallback', reason: 'slot-unconfigured' };
  }
  const voiceId = slotState?.voiceId?.trim() || '';
  const stableViewKey =
    resolveStableNimiViewKey(getCboardNimiShell(), scope) ?? scope.viewKey;
  const cacheKey = `${stableViewKey}|${language}|${speed.toFixed(2)}|${voiceId}|${text}`;
  const cached = audioCache.get(cacheKey);
  if (cached) {
    return {
      status: 'completed',
      bytes: cached.bytes,
      mimeType: cached.mimeType
    };
  }

  try {
    const submitted = await scope.client.ai.scenarioJobs.submit(
      {
        type: 'speech-synthesize',
        text,
        language,
        audioFormat: 'mp3',
        speed,
        emotion: '',
        voiceRef: voiceId ? { type: 'preset', id: voiceId } : null,
        timingMode: 'none',
        voiceRenderHints: null
      },
      {
        selection: { slotId: NIMI_SLOTS.speech }
      }
    );

    const terminal = await awaitScenarioJobTerminal(
      scope,
      submitted.job,
      input.signal
    );

    if (terminal.status === 'canceled') {
      return { status: 'cancelled' };
    }
    if (terminal.status !== 'completed') {
      const detail =
        terminal.reasonDetail || terminal.reasonCode || terminal.status;
      return interactive
        ? {
            status: 'error',
            message: `Neural voice synthesis failed (${detail})`
          }
        : { status: 'fallback', reason: detail };
    }

    const audio = await extractPrimaryArtifactBytes(
      scope,
      terminal,
      'audio/mpeg'
    );
    if (!audio || audio.bytes.byteLength === 0) {
      return interactive
        ? { status: 'error', message: 'Neural voice returned empty audio.' }
        : { status: 'fallback', reason: 'empty-audio' };
    }

    if (audioCache.size >= MAX_AUDIO_CACHE_ENTRIES) {
      const oldestKey = audioCache.keys().next().value;
      if (oldestKey !== undefined) {
        audioCache.delete(oldestKey);
      }
    }
    audioCache.set(cacheKey, audio);

    return {
      status: 'completed',
      bytes: audio.bytes,
      mimeType: audio.mimeType
    };
  } catch (error) {
    if (input.signal?.aborted || scope.signal.aborted) {
      return { status: 'cancelled' };
    }
    const message =
      error instanceof Error
        ? error.message
        : 'Neural speech synthesis failed.';
    return interactive
      ? { status: 'error', message }
      : { status: 'fallback', reason: message };
  }
}
