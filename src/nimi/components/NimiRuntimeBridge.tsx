import React, { useEffect } from 'react';
import { connect } from 'react-redux';
import type { NimiAppScope } from '@nimiplatform/app-shell';

import { NIMI_REPLACE_BOARDS } from '../../components/Board/Board.constants';
import {
  getPassiveNimiScope,
  isExplicitScopeTermination,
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
  const handleExplicitTeardown = React.useCallback(() => {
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

  const handleScopeConnected = React.useCallback(
    (scope: NimiAppScope) => {
      const prevViewKey = getNimiSessionState().viewKey;
      if (prevViewKey && prevViewKey !== scope.viewKey) {
        handleExplicitTeardown();
      }
      markConnectedScope(scope);
    },
    [handleExplicitTeardown]
  );

  useEffect(() => {
    let disposed = false;
    let unsubscribeShell: (() => void) | null = null;

    void waitForCboardNimiShell(8000).then((shell) => {
      if (disposed || !shell) return;

      unsubscribeShell = subscribeNimiShellEvents(shell, {
        onScopeChange: (detail) => {
          if (detail.scope && !detail.scope.signal.aborted) {
            handleScopeConnected(detail.scope);
            return;
          }
          if (isExplicitScopeTermination(detail)) {
            handleExplicitTeardown();
          } else {
            handleTransientDisconnect();
          }
        },
        onRevoked: () => {
          handleExplicitTeardown();
        },
        onDisconnected: (_manual, retained) => {
          if (retained) {
            handleTransientDisconnect();
          } else {
            handleExplicitTeardown();
          }
        }
      });

      // Passive check if shell is already connected on mount.
      const existingScope = getPassiveNimiScope();
      if (existingScope) {
        handleScopeConnected(existingScope);
      }
    });

    return () => {
      disposed = true;
      unsubscribeShell?.();
    };
  }, [handleScopeConnected, handleExplicitTeardown]);

  return null;
};

export const NimiRuntimeBridge = connect()(NimiRuntimeBridgeComponent);

export default NimiRuntimeBridge;
