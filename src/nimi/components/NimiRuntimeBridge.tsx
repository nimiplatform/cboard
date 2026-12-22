import React, { useEffect } from 'react';
import { connect } from 'react-redux';
import type {
  NimiAppScope,
  NimiAppSessionSnapshot
} from '@nimiplatform/app-shell';

import { NIMI_REPLACE_BOARDS } from '../../components/Board/Board.constants';
import {
  getPassiveNimiScope,
  isExplicitScopeTermination,
  isExplicitSignedOutSnapshot,
  isSnapshotRevoked,
  resolveStableNimiViewKey,
  subscribeNimiShellEvents,
  waitForCboardNimiShell
} from '../runtime';
import {
  cleanupAuthenticatedSessionState,
  getNimiSessionState,
  handleTransientDisconnect,
  markConnectedScope
} from '../session-store';

/**
 * Passive, non-intrusive Nimi Runtime lifecycle bridge for Cboard:
 * - Never triggers sign-in, opens Nimi Center, or pops guest-import modals.
 * - Observes `<nimi-shell>` mounted statically once in `index.html`.
 * - Preserves active AAC boards, output sentence bar, and local drafts across
 *   connects and transient disconnects (`retained: true` / `transient-disconnect`).
 * - Clears private Nimi PC in-memory caches ONLY on explicit sign-out,
 *   revocation, or non-retained scope termination (`retained === false`,
 *   `signed-out`, `revoked`, or `nimi:revoked`).
 */
interface NimiRuntimeBridgeProps {
  readonly dispatch: (action: unknown) => unknown;
}

export const NimiRuntimeBridgeComponent: React.FC<NimiRuntimeBridgeProps> = ({
  dispatch
}) => {
  const runTeardown = React.useCallback(
    (options?: { readonly revoked?: boolean }) => {
      const { restoreGuestBoards, restoreGuestActiveBoardId } =
        cleanupAuthenticatedSessionState(options);
      if (restoreGuestBoards) {
        dispatch({
          type: NIMI_REPLACE_BOARDS,
          boards: restoreGuestBoards,
          activeBoardId: restoreGuestActiveBoardId || 'root'
        });
      }
    },
    [dispatch]
  );

  const handleExplicitTeardown = React.useCallback(() => {
    runTeardown();
  }, [runTeardown]);

  const handleRevokedTeardown = React.useCallback(() => {
    runTeardown({ revoked: true });
  }, [runTeardown]);

  const handleExplicitSignOut = React.useCallback(() => {
    runTeardown({ revoked: false });
  }, [runTeardown]);

  const handleScopeConnected = React.useCallback(
    (scope: NimiAppScope, resolvedViewKey: string | null) => {
      const nextViewKey = resolvedViewKey ?? scope.viewKey;
      const prevViewKey = getNimiSessionState().viewKey;
      if (prevViewKey && prevViewKey !== nextViewKey) {
        handleExplicitTeardown();
      }
      markConnectedScope(scope, nextViewKey);
    },
    [handleExplicitTeardown]
  );

  const reconcileSnapshot = React.useCallback(
    (snapshot: NimiAppSessionSnapshot) => {
      // Check pendingRevocation and revocation reason codes BEFORE explicit
      // signed-out, because a failed sign-out preserves `runtime.reason =
      // 'signed-out'` while latching `pendingRevocation: true`.
      if (isSnapshotRevoked(snapshot)) {
        handleRevokedTeardown();
        return;
      }

      // Handle `nimi:state-change`-only explicit `signed-out` after
      // `manual-disconnect` or `revoked` (when `nimi:scope-change` does not
      // re-fire because scope and viewKey are already `null`).
      if (isExplicitSignedOutSnapshot(snapshot)) {
        handleExplicitSignOut();
        return;
      }

      const snapshotScope =
        snapshot.runtime.status === 'connected'
          ? snapshot.runtime.scope
          : (snapshot.webView?.scope ?? null);

      if (snapshotScope && !snapshotScope.signal.aborted) {
        const resolvedViewKey = resolveStableNimiViewKey(
          { snapshot, scope: snapshotScope },
          snapshotScope,
          snapshot.webView?.viewKey
        );
        handleScopeConnected(snapshotScope, resolvedViewKey);
        return;
      }

      if (snapshot.identity.status === 'signed-out') {
        if (getNimiSessionState().revoked) {
          handleRevokedTeardown();
        } else {
          handleExplicitTeardown();
        }
        return;
      }

      if (
        snapshot.runtime.status === 'disconnected' &&
        snapshot.runtime.reason === 'manual-disconnect'
      ) {
        handleExplicitTeardown();
        return;
      }

      const current = getNimiSessionState();
      const prevViewKey = current.viewKey;
      const snapshotViewKey = snapshot.webView?.viewKey ?? null;
      if (prevViewKey && snapshotViewKey && snapshotViewKey !== prevViewKey) {
        handleExplicitTeardown();
        return;
      }

      if (snapshot.webView) {
        handleTransientDisconnect();
        return;
      }

      if (
        snapshot.runtime.status === 'disconnected' ||
        snapshot.runtime.status === 'unavailable'
      ) {
        if (
          current.connected ||
          current.viewKey !== null ||
          current.workspaceMode === 'nimi-pc'
        ) {
          handleExplicitTeardown();
        }
      }
    },
    [
      handleExplicitSignOut,
      handleExplicitTeardown,
      handleRevokedTeardown,
      handleScopeConnected
    ]
  );

  useEffect(() => {
    let disposed = false;
    let unsubscribeShell: (() => void) | null = null;

    void waitForCboardNimiShell(8000).then((shell) => {
      if (disposed || !shell) return;

      unsubscribeShell = subscribeNimiShellEvents(shell, {
        onScopeChange: (detail) => {
          if (detail.scope && !detail.scope.signal.aborted) {
            handleScopeConnected(
              detail.scope,
              resolveStableNimiViewKey(shell, detail.scope, detail.viewKey)
            );
            return;
          }
          if (detail.reason === 'revoked') {
            handleRevokedTeardown();
            return;
          }
          if (detail.reason === 'signed-out') {
            if (shell.snapshot && isSnapshotRevoked(shell.snapshot)) {
              handleRevokedTeardown();
            } else {
              handleExplicitSignOut();
            }
            return;
          }
          const prevViewKey = getNimiSessionState().viewKey;
          const switchedViewKey = Boolean(
            prevViewKey && detail.viewKey && detail.viewKey !== prevViewKey
          );
          if (switchedViewKey || isExplicitScopeTermination(detail)) {
            handleExplicitTeardown();
          } else {
            handleTransientDisconnect();
          }
        },
        onStateChange: (snapshot) => {
          reconcileSnapshot(snapshot);
        },
        onRevoked: () => {
          handleRevokedTeardown();
        },
        onDisconnected: (_manual, retained) => {
          if (retained) {
            handleTransientDisconnect();
          } else {
            handleExplicitTeardown();
          }
        }
      });

      // Passive check if shell is already connected or revoked on mount.
      if (shell.snapshot && isSnapshotRevoked(shell.snapshot)) {
        handleRevokedTeardown();
      } else if (
        shell.snapshot &&
        isExplicitSignedOutSnapshot(shell.snapshot)
      ) {
        handleExplicitSignOut();
      } else {
        const existingScope = getPassiveNimiScope();
        if (existingScope) {
          handleScopeConnected(
            existingScope,
            resolveStableNimiViewKey(shell, existingScope)
          );
        } else if (
          shell.snapshot?.runtime.status === 'connected' &&
          !shell.snapshot.runtime.scope.signal.aborted
        ) {
          handleScopeConnected(
            shell.snapshot.runtime.scope,
            resolveStableNimiViewKey(shell, shell.snapshot.runtime.scope)
          );
        }
      }
    });

    return () => {
      disposed = true;
      unsubscribeShell?.();
    };
  }, [
    handleExplicitSignOut,
    handleExplicitTeardown,
    handleRevokedTeardown,
    handleScopeConnected,
    reconcileSnapshot
  ]);

  return null;
};

export const NimiRuntimeBridge = connect()(NimiRuntimeBridgeComponent);

export default NimiRuntimeBridge;
