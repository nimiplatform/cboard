import {
  getNimiShell,
  isNimiConnectionRequiredResult,
  NIMI_CONNECTION_REQUIRED_REASON_CODE,
  requireNimiRuntime,
  waitForNimiShell,
  type NimiAppScope,
  type NimiCenterTarget,
  type NimiRequireRuntimeAction,
  type NimiRequireRuntimeBlockedResult,
  type NimiRequireRuntimeOptions,
  type NimiRequireRuntimeResult,
  type NimiShellElement,
  type NimiShellSlotState
} from '@nimiplatform/app-shell';

export const NIMI_APP_ID = 'io.github.nimiplatform.cboard';

export const NIMI_SLOTS = {
  composer: 'composer',
  speech: 'speech',
  pictogram: 'pictogram'
} as const;

export type NimiSlotId = (typeof NIMI_SLOTS)[keyof typeof NIMI_SLOTS];

export type GuardRuntimeFn = (
  options?: NimiRequireRuntimeOptions
) => Promise<NimiRequireRuntimeResult>;

const activeCancelCallbacks = new Set<() => void>();

export function registerActiveOperation(cancel: () => void): () => void {
  activeCancelCallbacks.add(cancel);
  return () => {
    activeCancelCallbacks.delete(cancel);
  };
}

export function abortAllActiveOperations(): void {
  const callbacks = [...activeCancelCallbacks];
  activeCancelCallbacks.clear();
  for (const cancel of callbacks) {
    try {
      cancel();
    } catch {
      // Best-effort cancellation on scope teardown or revocation.
    }
  }
}

export function getCboardNimiShell(): NimiShellElement | null {
  try {
    return getNimiShell();
  } catch {
    return null;
  }
}

export async function waitForCboardNimiShell(
  timeoutMs = 5000
): Promise<NimiShellElement | null> {
  const existing = getCboardNimiShell();
  if (existing) return existing;
  try {
    return await waitForNimiShell({ timeoutMs });
  } catch {
    return null;
  }
}

/**
 * Passive read-only access to current authenticated Nimi scope.
 * Never opens Nimi Center or triggers sign-in.
 */
export function getPassiveNimiScope(): NimiAppScope | null {
  const shell = getCboardNimiShell();
  const scope = shell?.scope ?? null;
  if (!scope || scope.signal.aborted) {
    return null;
  }
  return scope;
}

export function getNimiSlotState(slotId: NimiSlotId): NimiShellSlotState | null {
  const shell = getCboardNimiShell();
  if (!shell || typeof shell.getSlotState !== 'function') {
    return null;
  }
  try {
    return shell.getSlotState(slotId);
  } catch {
    return null;
  }
}

export function openNimiCenter(target?: NimiCenterTarget): void {
  const shell = getCboardNimiShell();
  if (shell && typeof shell.openCenter === 'function') {
    shell.openCenter(target);
  }
}

export type RequireSlotGuardOutcome =
  | { readonly ok: true; readonly scope: NimiAppScope }
  | {
      readonly ok: false;
      readonly connectionRequired: true;
      readonly blocked: NimiRequireRuntimeBlockedResult;
    };

export async function requireNimiSlot(
  options: {
    readonly feature: string;
    readonly action: NimiRequireRuntimeAction;
    readonly slotId?: NimiSlotId;
    readonly silent?: boolean;
  },
  guardFn: GuardRuntimeFn = requireNimiRuntime
): Promise<RequireSlotGuardOutcome> {
  const result = await guardFn({
    feature: options.feature,
    action: options.action,
    ...(options.slotId ? { slotId: options.slotId } : {}),
    ...(options.silent !== undefined ? { silent: options.silent } : {})
  });

  if (result.ok) {
    return { ok: true, scope: result.scope };
  }

  if (isNimiConnectionRequiredResult(result)) {
    return { ok: false, connectionRequired: true, blocked: result };
  }

  return {
    ok: false,
    connectionRequired: true,
    blocked: {
      ok: false,
      reason: 'unavailable',
      reasonCode: NIMI_CONNECTION_REQUIRED_REASON_CODE,
      prompted: false,
      ...(options.slotId ? { slotId: options.slotId } : {})
    }
  };
}

export interface NimiShellEventHandlers {
  onScopeChange?: (scope: NimiAppScope | null, viewKey: string | null) => void;
  onRevoked?: (reasonCode?: string) => void;
  onDisconnected?: (manual: boolean, retained: boolean) => void;
  onSlotChange?: (slotId: string, slot: NimiShellSlotState) => void;
  onReady?: (shell: NimiShellElement) => void;
}

export function subscribeNimiShellEvents(
  shell: NimiShellElement,
  handlers: NimiShellEventHandlers
): () => void {
  const handleReady = (event: Event) => {
    const detail = (event as CustomEvent<{ shell: NimiShellElement }>).detail;
    handlers.onReady?.(detail?.shell ?? shell);
  };
  const handleScopeChange = (event: Event) => {
    const detail = (
      event as CustomEvent<{
        scope: NimiAppScope | null;
        viewKey: string | null;
      }>
    ).detail;
    handlers.onScopeChange?.(detail?.scope ?? null, detail?.viewKey ?? null);
  };
  const handleRevoked = (event: Event) => {
    const detail = (event as CustomEvent<{ reasonCode?: string }>).detail;
    handlers.onRevoked?.(detail?.reasonCode);
  };
  const handleDisconnected = (event: Event) => {
    const detail = (
      event as CustomEvent<{ manual: boolean; retained: boolean }>
    ).detail;
    handlers.onDisconnected?.(
      Boolean(detail?.manual),
      Boolean(detail?.retained)
    );
  };
  const handleSlotChange = (event: Event) => {
    const detail = (
      event as CustomEvent<{ slotId: string; slot: NimiShellSlotState }>
    ).detail;
    if (detail?.slotId && detail?.slot) {
      handlers.onSlotChange?.(detail.slotId, detail.slot);
    }
  };

  shell.addEventListener('nimi:ready', handleReady);
  shell.addEventListener('nimi:scope-change', handleScopeChange);
  shell.addEventListener('nimi:revoked', handleRevoked);
  shell.addEventListener('nimi:disconnected', handleDisconnected);
  shell.addEventListener('nimi:slot-change', handleSlotChange);

  return () => {
    shell.removeEventListener('nimi:ready', handleReady);
    shell.removeEventListener('nimi:scope-change', handleScopeChange);
    shell.removeEventListener('nimi:revoked', handleRevoked);
    shell.removeEventListener('nimi:disconnected', handleDisconnected);
    shell.removeEventListener('nimi:slot-change', handleSlotChange);
  };
}
