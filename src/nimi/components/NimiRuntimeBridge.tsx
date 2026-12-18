import React, { useEffect, useState } from 'react';
import { connect } from 'react-redux';
import Button from '@material-ui/core/Button';
import Dialog from '@material-ui/core/Dialog';
import DialogActions from '@material-ui/core/DialogActions';
import DialogContent from '@material-ui/core/DialogContent';
import DialogContentText from '@material-ui/core/DialogContentText';
import DialogTitle from '@material-ui/core/DialogTitle';
import type { NimiAppScope } from '@nimiplatform/app-shell';

import { DEFAULT_BOARDS, deepCopy } from '../../helpers';
import { NIMI_REPLACE_BOARDS } from '../../components/Board/Board.constants';
import { showNotification } from '../../components/Notifications/Notifications.actions';
import {
  getPassiveNimiScope,
  subscribeNimiShellEvents,
  waitForCboardNimiShell
} from '../runtime';
import {
  extractCustomBoards,
  hasGuestCustomData,
  readNimiBoardBackup,
  writeNimiBoardBackup,
  type CboardNimiBackupPayload
} from '../storage';
import {
  captureGuestBoardsSnapshot,
  cleanupAuthenticatedSessionState,
  getNimiSessionState,
  hasPromptedGuestImport,
  markConnectedScope,
  markGuestImportPrompted,
  subscribeNimiSessionState,
  updateNimiSessionState
} from '../session-store';

function buildMergedBoards(
  customBoards: Record<string, unknown>[]
): Record<string, unknown>[] {
  const defaults = deepCopy([
    ...DEFAULT_BOARDS.advanced,
    ...DEFAULT_BOARDS.picSeePal
  ]) as Record<string, unknown>[];

  const byId = new Map<string, Record<string, unknown>>();
  for (const board of defaults) {
    if (typeof board.id === 'string') {
      byId.set(board.id, board);
    }
  }
  for (const board of customBoards) {
    if (board && typeof board.id === 'string') {
      byId.set(board.id, deepCopy(board) as Record<string, unknown>);
    }
  }
  return Array.from(byId.values());
}

/**
 * Passive Nimi Runtime lifecycle bridge for Cboard:
 * - Never triggers sign-in or opens Nimi Center on cold visit.
 * - Observes `<nimi-shell>` mounted statically once in `index.html`.
 * - Enforces strict guest-vs-authenticated storage isolation with an explicit
 *   one-time import dialog when a guest with custom boards connects.
 * - Immediately aborts active AI calls and clears authenticated caches on
 *   disconnect, sign-out, or scope revocation.
 */
interface NimiRuntimeBridgeProps {
  readonly dispatch: (action: unknown) => unknown;
  readonly boards: Record<string, unknown>[];
  readonly activeBoardId: string | null;
}

export const NimiRuntimeBridgeComponent: React.FC<NimiRuntimeBridgeProps> = ({
  dispatch,
  boards,
  activeBoardId
}) => {
  const [sessionState, setSessionState] = useState(getNimiSessionState);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    return subscribeNimiSessionState(() => {
      setSessionState(getNimiSessionState());
    });
  }, []);

  // Keep latest Redux snapshot in refs for async scope callbacks.
  const boardsRef = React.useRef(boards);
  const activeBoardIdRef = React.useRef(activeBoardId);
  boardsRef.current = boards;
  activeBoardIdRef.current = activeBoardId;

  const hydrateFromNimiBackup = React.useCallback(
    (backup: CboardNimiBackupPayload) => {
      captureGuestBoardsSnapshot(boardsRef.current, activeBoardIdRef.current);
      const mergedBoards = buildMergedBoards(backup.customBoards);
      dispatch({
        type: NIMI_REPLACE_BOARDS,
        boards: mergedBoards,
        activeBoardId: backup.activeBoardId || 'root'
      });
      updateNimiSessionState({
        workspaceMode: 'nimi-pc',
        syncState: 'synced',
        lastConfirmedSyncAt: backup.updatedAt,
        syncError: null,
        pendingGuestImport: null,
        savedPhrases: backup.savedPhrases ?? [],
        ...(backup.preferences?.preferNimiSpeech !== undefined
          ? { preferNimiSpeech: Boolean(backup.preferences.preferNimiSpeech) }
          : {})
      });
    },
    [dispatch]
  );

  const handleScopeConnected = React.useCallback(
    async (scope: NimiAppScope) => {
      markConnectedScope(scope);

      let remoteBackup: CboardNimiBackupPayload | null = null;
      try {
        remoteBackup = await readNimiBoardBackup(scope.client.storage);
      } catch (error) {
        updateNimiSessionState({
          syncState: 'error',
          syncError:
            error instanceof Error
              ? error.message
              : 'Unable to check Nimi PC storage.'
        });
        return;
      }

      if (scope.signal.aborted) {
        return;
      }

      const currentUi = getNimiSessionState();
      const guestCustomBoards = extractCustomBoards(boardsRef.current);
      const guestHasData = hasGuestCustomData(
        boardsRef.current,
        currentUi.savedPhrases
      );

      if (guestHasData && !hasPromptedGuestImport(scope.viewKey)) {
        // Strict guest isolation: NEVER merge guest drafts silently.
        markGuestImportPrompted(scope.viewKey);
        updateNimiSessionState({
          syncState: 'connected-unsynced',
          pendingGuestImport: {
            viewKey: scope.viewKey,
            guestCustomBoardCount: guestCustomBoards.length,
            guestPhraseCount: currentUi.savedPhrases.length,
            remoteBackup
          }
        });
        return;
      }

      if (remoteBackup) {
        hydrateFromNimiBackup(remoteBackup);
      } else {
        updateNimiSessionState({
          workspaceMode: 'nimi-pc',
          syncState: 'connected-unsynced',
          lastConfirmedSyncAt: null,
          syncError: null
        });
      }
    },
    [hydrateFromNimiBackup]
  );

  const handleScopeTeardown = React.useCallback(() => {
    const { restoreGuestBoards, restoreGuestActiveBoardId } =
      cleanupAuthenticatedSessionState();
    if (restoreGuestBoards) {
      dispatch({
        type: NIMI_REPLACE_BOARDS,
        boards: restoreGuestBoards,
        activeBoardId: restoreGuestActiveBoardId || 'root'
      });
    }
  }, [dispatch]);

  useEffect(() => {
    let disposed = false;
    let unsubscribeShell: (() => void) | null = null;

    void waitForCboardNimiShell(8000).then((shell) => {
      if (disposed || !shell) return;

      unsubscribeShell = subscribeNimiShellEvents(shell, {
        onScopeChange: (scope) => {
          if (scope && !scope.signal.aborted) {
            void handleScopeConnected(scope);
          } else {
            handleScopeTeardown();
          }
        },
        onRevoked: () => {
          handleScopeTeardown();
        },
        onDisconnected: () => {
          handleScopeTeardown();
        }
      });

      // Passive check if shell is already connected on mount.
      const existingScope = getPassiveNimiScope();
      if (existingScope) {
        void handleScopeConnected(existingScope);
      }
    });

    return () => {
      disposed = true;
      unsubscribeShell?.();
    };
  }, [handleScopeConnected, handleScopeTeardown]);

  const pending = sessionState.pendingGuestImport;

  const handleImportGuestToNimi = async () => {
    const scope = getPassiveNimiScope();
    if (!scope || !pending) {
      updateNimiSessionState({ pendingGuestImport: null });
      return;
    }

    setBusy(true);
    updateNimiSessionState({ syncState: 'syncing', syncError: null });
    try {
      const guestCustom = extractCustomBoards(boardsRef.current);
      const remoteBoards = pending.remoteBackup?.customBoards ?? [];
      const mergedById = new Map<string, Record<string, unknown>>();
      for (const b of remoteBoards) {
        if (typeof b.id === 'string') mergedById.set(b.id, b);
      }
      for (const b of guestCustom) {
        if (typeof b.id === 'string') mergedById.set(b.id, b);
      }

      const combinedCustomBoards = Array.from(mergedById.values());
      const mergedPhrasesMap = new Map(
        (pending.remoteBackup?.savedPhrases ?? []).map((p) => [
          p.text.toLowerCase(),
          p
        ])
      );
      for (const p of sessionState.savedPhrases) {
        mergedPhrasesMap.set(p.text.toLowerCase(), p);
      }
      const combinedPhrases = Array.from(mergedPhrasesMap.values());

      captureGuestBoardsSnapshot(boardsRef.current, activeBoardIdRef.current);
      const allBoards = buildMergedBoards(combinedCustomBoards);

      const confirmation = await writeNimiBoardBackup(scope.client.storage, {
        boards: allBoards,
        activeBoardId: activeBoardIdRef.current,
        savedPhrases: combinedPhrases,
        preferences: {
          preferNimiSpeech: sessionState.preferNimiSpeech,
          sentenceTone: sessionState.sentenceTone
        }
      });

      dispatch({
        type: NIMI_REPLACE_BOARDS,
        boards: allBoards,
        activeBoardId: activeBoardIdRef.current || 'root'
      });

      updateNimiSessionState({
        workspaceMode: 'nimi-pc',
        syncState: 'synced',
        lastConfirmedSyncAt: confirmation.updatedAt,
        syncError: null,
        savedPhrases: combinedPhrases,
        pendingGuestImport: null
      });
      dispatch(
        showNotification(
          `Imported ${confirmation.customBoardCount} custom board(s) to Nimi PC.`
        )
      );
    } catch (error) {
      updateNimiSessionState({
        syncState: 'error',
        syncError:
          error instanceof Error
            ? error.message
            : 'Failed to import guest boards to Nimi PC.',
        pendingGuestImport: null
      });
    } finally {
      setBusy(false);
    }
  };

  const handleLoadNimiSeparate = () => {
    if (!pending) return;
    if (pending.remoteBackup) {
      hydrateFromNimiBackup(pending.remoteBackup);
      dispatch(
        showNotification(
          'Loaded boards from Nimi PC (guest drafts kept isolated).'
        )
      );
    } else {
      captureGuestBoardsSnapshot(boardsRef.current, activeBoardIdRef.current);
      const defaults = deepCopy([
        ...DEFAULT_BOARDS.advanced,
        ...DEFAULT_BOARDS.picSeePal
      ]) as Record<string, unknown>[];
      dispatch({
        type: NIMI_REPLACE_BOARDS,
        boards: defaults,
        activeBoardId: 'root'
      });
      updateNimiSessionState({
        workspaceMode: 'nimi-pc',
        syncState: 'connected-unsynced',
        savedPhrases: [],
        pendingGuestImport: null
      });
    }
  };

  const handleKeepLocal = () => {
    updateNimiSessionState({
      pendingGuestImport: null,
      syncState: 'connected-unsynced'
    });
  };

  return (
    <Dialog
      open={Boolean(pending)}
      onClose={busy ? undefined : handleKeepLocal}
      aria-labelledby="nimi-guest-import-title"
      maxWidth="sm"
      fullWidth
    >
      <DialogTitle id="nimi-guest-import-title">
        Import Guest Boards to Nimi PC?
      </DialogTitle>
      <DialogContent>
        <DialogContentText>
          You have {pending?.guestCustomBoardCount ?? 0} custom or edited guest
          board(s) and {pending?.guestPhraseCount ?? 0} saved phrase(s) stored
          locally in Guest Preview.
          {pending?.remoteBackup
            ? ` Your Nimi PC also has ${pending.remoteBackup.customBoards.length} saved board(s).`
            : ''}
        </DialogContentText>
        <DialogContentText>
          Guest data is never merged automatically. Choose whether to import
          your guest changes into your Nimi PC storage, load your Nimi PC
          boards separately, or keep working locally for now.
        </DialogContentText>
      </DialogContent>
      <DialogActions style={{ flexWrap: 'wrap', gap: 8, padding: '12px 16px' }}>
        <Button onClick={handleKeepLocal} disabled={busy}>
          Keep Local for Now
        </Button>
        <Button
          onClick={handleLoadNimiSeparate}
          disabled={busy}
          variant="outlined"
          color="primary"
        >
          {pending?.remoteBackup
            ? 'Load Nimi PC Boards'
            : 'Start Clean Nimi PC Workspace'}
        </Button>
        <Button
          onClick={handleImportGuestToNimi}
          disabled={busy}
          variant="contained"
          color="primary"
        >
          {busy ? 'Importing...' : 'Import Guest Data to Nimi PC'}
        </Button>
      </DialogActions>
    </Dialog>
  );
};

const mapStateToProps = (state: {
  board?: { boards?: Record<string, unknown>[]; activeBoardId?: string | null };
}) => ({
  boards: state?.board?.boards ?? [],
  activeBoardId: state?.board?.activeBoardId ?? null
});

export const NimiRuntimeBridge = connect(mapStateToProps)(
  NimiRuntimeBridgeComponent
);

export default NimiRuntimeBridge;
