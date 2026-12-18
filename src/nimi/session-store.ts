import shortid from 'shortid';
import type { NimiAppScope } from '@nimiplatform/app-shell';
import {
  clearNimiAssetCache,
  type CboardNimiBackupPayload,
  type SavedPhrase
} from './storage';
import { clearSpeechAudioCache } from './ai-speech';
import { abortAllActiveOperations } from './runtime';
import type { SentenceTone } from './ai-composer';

const GUEST_PHRASES_KEY = 'cboard:nimi:guest-phrases:v1';
const GUEST_PREFS_KEY = 'cboard:nimi:guest-prefs:v1';

export type NimiSyncState =
  | 'guest-local'
  | 'connected-unsynced'
  | 'syncing'
  | 'synced'
  | 'error';

export type NimiStudioTab = 'builder' | 'voice' | 'sync';

export interface PendingGuestImport {
  readonly viewKey: string;
  readonly guestCustomBoardCount: number;
  readonly guestPhraseCount: number;
  readonly remoteBackup: CboardNimiBackupPayload | null;
}

export interface NimiSessionUiState {
  readonly connected: boolean;
  readonly viewKey: string | null;
  readonly workspaceMode: 'guest' | 'nimi-pc';
  readonly syncState: NimiSyncState;
  readonly lastConfirmedSyncAt: string | null;
  readonly syncError: string | null;
  readonly preferNimiSpeech: boolean;
  readonly sentenceTone: SentenceTone;
  readonly savedPhrases: SavedPhrase[];
  readonly pendingGuestImport: PendingGuestImport | null;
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

function readGuestPrefs(): { preferNimiSpeech: boolean; sentenceTone: SentenceTone } {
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
  workspaceMode: 'guest',
  syncState: 'guest-local',
  lastConfirmedSyncAt: null,
  syncError: null,
  preferNimiSpeech: initialPrefs.preferNimiSpeech,
  sentenceTone: initialPrefs.sentenceTone,
  savedPhrases: readGuestLocalPhrases(),
  pendingGuestImport: null,
  studioOpen: false,
  studioTab: 'builder'
};

// Track which authenticated viewKeys have already seen/answered the one-time
// guest import prompt during this browser session so we never nag repeatedly.
const promptedViewKeys = new Set<string>();

// Snapshot of isolated guest boards taken BEFORE loading authenticated Nimi PC
// boards, so signing out or revoking restores clean guest state without leaking
// authenticated Nimi PC boards into guest mode.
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

export function addSavedPhrase(text: string, language: string): SavedPhrase | null {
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

export function hasPromptedGuestImport(viewKey: string): boolean {
  return promptedViewKeys.has(viewKey);
}

export function markGuestImportPrompted(viewKey: string): void {
  promptedViewKeys.add(viewKey);
}

export function captureGuestBoardsSnapshot(
  boards: readonly Record<string, unknown>[],
  activeBoardId: string | null
): void {
  if (isolatedGuestBoardsSnapshot === null) {
    isolatedGuestBoardsSnapshot = JSON.parse(
      JSON.stringify(boards)
    ) as Record<string, unknown>[];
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
 * Tears down authenticated in-memory state immediately upon disconnect,
 * sign-out, or scope revocation (`nimi:scope-change` -> `null`, `nimi:revoked`).
 */
export function cleanupAuthenticatedSessionState(): {
  restoreGuestBoards: Record<string, unknown>[] | null;
  restoreGuestActiveBoardId: string | null;
} {
  abortAllActiveOperations();
  clearSpeechAudioCache();
  clearNimiAssetCache();

  const wasAuthenticatedWorkspace = currentState.workspaceMode === 'nimi-pc';
  const snapshot = wasAuthenticatedWorkspace
    ? consumeGuestBoardsSnapshot()
    : { boards: null, activeBoardId: null };

  const guestPrefs = readGuestPrefs();
  updateNimiSessionState({
    connected: false,
    viewKey: null,
    workspaceMode: 'guest',
    syncState: 'guest-local',
    lastConfirmedSyncAt: null,
    syncError: null,
    pendingGuestImport: null,
    preferNimiSpeech: guestPrefs.preferNimiSpeech,
    sentenceTone: guestPrefs.sentenceTone,
    savedPhrases: readGuestLocalPhrases()
  });

  return {
    restoreGuestBoards: snapshot.boards,
    restoreGuestActiveBoardId: snapshot.activeBoardId
  };
}

export function markConnectedScope(scope: NimiAppScope): void {
  updateNimiSessionState({
    connected: true,
    viewKey: scope.viewKey,
    syncError: null
  });
}

export function resetSessionStoreForTests(): void {
  promptedViewKeys.clear();
  isolatedGuestBoardsSnapshot = null;
  isolatedGuestActiveBoardId = null;
  clearSpeechAudioCache();
  clearNimiAssetCache();
  currentState = {
    connected: false,
    viewKey: null,
    workspaceMode: 'guest',
    syncState: 'guest-local',
    lastConfirmedSyncAt: null,
    syncError: null,
    preferNimiSpeech: false,
    sentenceTone: 'natural',
    savedPhrases: [],
    pendingGuestImport: null,
    studioOpen: false,
    studioTab: 'builder'
  };
  emit();
}
