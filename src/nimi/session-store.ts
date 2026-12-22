import shortid from 'shortid';
import type { NimiAppScope } from '@nimiplatform/app-shell';
import { clearNimiAssetCache, type SavedPhrase } from './storage';
import { clearSpeechAudioCache } from './ai-speech';
import { abortAllActiveOperations } from './runtime';
import type { SentenceTone } from './ai-composer';

const GUEST_PHRASES_KEY = 'cboard:nimi:guest-phrases:v1';
const GUEST_PREFS_KEY = 'cboard:nimi:guest-prefs:v1';

export type NimiSyncState =
  'guest-local' | 'connected-unsynced' | 'syncing' | 'synced' | 'error';

export type NimiStudioTab = 'builder' | 'voice' | 'sync';

export interface NimiSessionUiState {
  readonly connected: boolean;
  readonly viewKey: string | null;
  readonly revoked: boolean;
  readonly workspaceMode: 'guest' | 'nimi-pc';
  readonly syncState: NimiSyncState;
  readonly lastConfirmedSyncAt: string | null;
  readonly syncError: string | null;
  readonly preferNimiSpeech: boolean;
  readonly sentenceTone: SentenceTone;
  readonly savedPhrases: SavedPhrase[];
  readonly studioOpen: boolean;
  readonly studioTab: NimiStudioTab;
}

function readGuestLocalPhrases(): SavedPhrase[] {
  try {
    const raw = window.localStorage.getItem(GUEST_PHRASES_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is SavedPhrase =>
        Boolean(item) &&
        typeof item === 'object' &&
        typeof (item as SavedPhrase).id === 'string' &&
        typeof (item as SavedPhrase).text === 'string'
    );
  } catch {
    return [];
  }
}

function writeGuestLocalPhrases(phrases: readonly SavedPhrase[]): void {
  try {
    window.localStorage.setItem(GUEST_PHRASES_KEY, JSON.stringify(phrases));
  } catch {
    // Ignore storage quota errors in restricted sandboxes.
  }
}

function readGuestPrefs(): {
  preferNimiSpeech: boolean;
  sentenceTone: SentenceTone;
} {
  try {
    const raw = window.localStorage.getItem(GUEST_PREFS_KEY);
    if (!raw) return { preferNimiSpeech: false, sentenceTone: 'natural' };
    const parsed = JSON.parse(raw) as {
      preferNimiSpeech?: unknown;
      sentenceTone?: unknown;
    };
    const tone = parsed.sentenceTone;
    const validTone: SentenceTone =
      tone === 'polite' || tone === 'child-friendly' || tone === 'urgent'
        ? tone
        : 'natural';
    return {
      preferNimiSpeech: Boolean(parsed.preferNimiSpeech),
      sentenceTone: validTone
    };
  } catch {
    return { preferNimiSpeech: false, sentenceTone: 'natural' };
  }
}

function writeGuestPrefs(prefs: {
  preferNimiSpeech: boolean;
  sentenceTone: SentenceTone;
}): void {
  try {
    window.localStorage.setItem(GUEST_PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // Ignore storage write failures.
  }
}

const initialPrefs = readGuestPrefs();

let currentState: NimiSessionUiState = {
  connected: false,
  viewKey: null,
  revoked: false,
  workspaceMode: 'guest',
  syncState: 'guest-local',
  lastConfirmedSyncAt: null,
  syncError: null,
  preferNimiSpeech: initialPrefs.preferNimiSpeech,
  sentenceTone: initialPrefs.sentenceTone,
  savedPhrases: readGuestLocalPhrases(),
  studioOpen: false,
  studioTab: 'builder'
};

// Snapshot of isolated local boards taken ONLY before explicitly loading
// private Nimi PC boards, so explicit sign-out or revocation restores the
// prior local boards without leaking authenticated Nimi PC boards.
let isolatedGuestBoardsSnapshot: Record<string, unknown>[] | null = null;
let isolatedGuestActiveBoardId: string | null = null;

const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) {
    listener();
  }
}

export function getNimiSessionState(): NimiSessionUiState {
  return currentState;
}

export function subscribeNimiSessionState(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function updateNimiSessionState(
  patch: Partial<NimiSessionUiState>
): void {
  currentState = { ...currentState, ...patch };
  emit();
}

export function openNimiStudio(tab: NimiStudioTab = 'builder'): void {
  updateNimiSessionState({ studioOpen: true, studioTab: tab });
}

export function closeNimiStudio(): void {
  updateNimiSessionState({ studioOpen: false });
}

export function setNimiStudioTab(tab: NimiStudioTab): void {
  updateNimiSessionState({ studioTab: tab });
}

export function setPreferNimiSpeech(enabled: boolean): void {
  updateNimiSessionState({ preferNimiSpeech: enabled });
  if (currentState.workspaceMode === 'guest') {
    writeGuestPrefs({
      preferNimiSpeech: enabled,
      sentenceTone: currentState.sentenceTone
    });
  }
}

export function setSentenceTone(tone: SentenceTone): void {
  updateNimiSessionState({ sentenceTone: tone });
  if (currentState.workspaceMode === 'guest') {
    writeGuestPrefs({
      preferNimiSpeech: currentState.preferNimiSpeech,
      sentenceTone: tone
    });
  }
}

export function addSavedPhrase(
  text: string,
  language: string
): SavedPhrase | null {
  const trimmed = text.trim();
  if (!trimmed) return null;

  const existing = currentState.savedPhrases.find(
    (entry) => entry.text.toLowerCase() === trimmed.toLowerCase()
  );
  if (existing) {
    return existing;
  }

  const phrase: SavedPhrase = {
    id: shortid.generate(),
    text: trimmed,
    language: language || 'en-US',
    createdAt: new Date().toISOString()
  };
  const nextPhrases = [phrase, ...currentState.savedPhrases].slice(0, 60);
  updateNimiSessionState({
    savedPhrases: nextPhrases,
    syncState: currentState.connected ? 'connected-unsynced' : 'guest-local'
  });

  // Strict guest isolation: only persist to guest localStorage while in guest mode.
  if (currentState.workspaceMode === 'guest') {
    writeGuestLocalPhrases(nextPhrases);
  }
  return phrase;
}

export function removeSavedPhrase(id: string): void {
  const nextPhrases = currentState.savedPhrases.filter((p) => p.id !== id);
  updateNimiSessionState({
    savedPhrases: nextPhrases,
    syncState: currentState.connected ? 'connected-unsynced' : 'guest-local'
  });
  if (currentState.workspaceMode === 'guest') {
    writeGuestLocalPhrases(nextPhrases);
  }
}

export function captureGuestBoardsSnapshot(
  boards: readonly Record<string, unknown>[],
  activeBoardId: string | null
): void {
  if (isolatedGuestBoardsSnapshot === null) {
    isolatedGuestBoardsSnapshot = JSON.parse(JSON.stringify(boards)) as Record<
      string,
      unknown
    >[];
    isolatedGuestActiveBoardId = activeBoardId;
  }
}

export function consumeGuestBoardsSnapshot(): {
  boards: Record<string, unknown>[] | null;
  activeBoardId: string | null;
} {
  const boards = isolatedGuestBoardsSnapshot;
  const activeBoardId = isolatedGuestActiveBoardId;
  isolatedGuestBoardsSnapshot = null;
  isolatedGuestActiveBoardId = null;
  return { boards, activeBoardId };
}

/**
 * Handles a transient disconnect (`nimi:scope-change` with `scope: null` and
 * `retained: true` or `reason: 'transient-disconnect'`, or `nimi:disconnected`
 * with `retained: true`).
 * Aborts in-flight AI operations ONLY — NEVER clears or resets active AAC
 * boards, output sentence bar, saved phrases, preferences, or local storage.
 */
export function handleTransientDisconnect(): void {
  abortAllActiveOperations();
  if (currentState.connected) {
    updateNimiSessionState({ connected: false });
  }
}

/**
 * Tears down authenticated in-memory Nimi PC caches on explicit sign-out,
 * revocation, or non-retained scope loss (`retained === false` / `signed-out` /
 * `revoked` / `nimi:revoked`).
 * Only restores the isolated guest boards snapshot if private Nimi PC boards
 * were explicitly loaded into the workspace; local boards & phrases are never
 * wiped when the user was working locally.
 */
export function cleanupAuthenticatedSessionState(options?: {
  readonly revoked?: boolean;
}): {
  restoreGuestBoards: Record<string, unknown>[] | null;
  restoreGuestActiveBoardId: string | null;
} {
  abortAllActiveOperations();
  clearSpeechAudioCache();
  clearNimiAssetCache();

  const nextRevoked =
    options?.revoked !== undefined ? options.revoked : currentState.revoked;
  const wasAuthenticatedWorkspace = currentState.workspaceMode === 'nimi-pc';
  const snapshot = wasAuthenticatedWorkspace
    ? consumeGuestBoardsSnapshot()
    : { boards: null, activeBoardId: null };

  if (wasAuthenticatedWorkspace) {
    const guestPrefs = readGuestPrefs();
    updateNimiSessionState({
      connected: false,
      viewKey: null,
      revoked: nextRevoked,
      workspaceMode: 'guest',
      syncState: 'guest-local',
      lastConfirmedSyncAt: null,
      syncError: null,
      preferNimiSpeech: guestPrefs.preferNimiSpeech,
      sentenceTone: guestPrefs.sentenceTone,
      savedPhrases: readGuestLocalPhrases()
    });
  } else if (
    currentState.connected ||
    currentState.viewKey !== null ||
    currentState.revoked !== nextRevoked ||
    currentState.syncState !== 'guest-local' ||
    currentState.lastConfirmedSyncAt !== null ||
    currentState.syncError !== null
  ) {
    updateNimiSessionState({
      connected: false,
      viewKey: null,
      revoked: nextRevoked,
      workspaceMode: 'guest',
      syncState: 'guest-local',
      lastConfirmedSyncAt: null,
      syncError: null
    });
  }

  return {
    restoreGuestBoards: snapshot.boards,
    restoreGuestActiveBoardId: snapshot.activeBoardId
  };
}

export function markConnectedScope(
  scope: NimiAppScope,
  resolvedViewKey?: string | null
): void {
  const nextViewKey =
    typeof resolvedViewKey === 'string' && resolvedViewKey.trim().length > 0
      ? resolvedViewKey
      : scope.viewKey;
  if (
    currentState.connected &&
    currentState.viewKey === nextViewKey &&
    !currentState.revoked &&
    currentState.syncError === null
  ) {
    return;
  }
  updateNimiSessionState({
    connected: true,
    viewKey: nextViewKey,
    revoked: false,
    syncError: null
  });
}

export function resetSessionStoreForTests(): void {
  isolatedGuestBoardsSnapshot = null;
  isolatedGuestActiveBoardId = null;
  clearSpeechAudioCache();
  clearNimiAssetCache();
  currentState = {
    connected: false,
    viewKey: null,
    revoked: false,
    workspaceMode: 'guest',
    syncState: 'guest-local',
    lastConfirmedSyncAt: null,
    syncError: null,
    preferNimiSpeech: false,
    sentenceTone: 'natural',
    savedPhrases: [],
    studioOpen: false,
    studioTab: 'builder'
  };
  emit();
}
