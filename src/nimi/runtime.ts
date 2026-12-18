import {
  getNimiShell,
  isNimiConnectionRequiredResult,
  isNimiSlotReady,
  NIMI_CONNECTION_REQUIRED_REASON_CODE,
  requireNimiRuntime,
  waitForNimiShell,
  type NimiAppScope,
  type NimiRequireRuntimeAction,
  type NimiRequireRuntimeBlockedResult,
  type NimiRequireRuntimeOptions,
  type NimiRequireRuntimeResult,
  type NimiScopeChangeReason,
  type NimiShellElement,
  type NimiShellSlotState
} from '@nimiplatform/app-shell';

export { isNimiSlotReady };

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

export function getNimiSlotState(
  slotId: NimiSlotId
): NimiShellSlotState | null {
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

export function isCboardSlotReady(slotId: NimiSlotId): boolean {
  return isNimiSlotReady(getNimiSlotState(slotId));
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

export interface NimiScopeChangeDetail {
  readonly scope: NimiAppScope | null;
  readonly viewKey: string | null;
  readonly retained?: boolean;
  readonly reason?: NimiScopeChangeReason;
}

/**
 * Returns true ONLY when a `nimi:scope-change` event with `scope: null`
 * represents an explicit sign-out, revocation, account switch, or non-retained
 * disconnect. Transient disconnects (`retained: true` or
 * `reason: 'transient-disconnect'`) return false so active AAC boards,
 * output sentence bar, and local drafts are NEVER wiped.
 */
export function isExplicitScopeTermination(detail: {
  readonly scope: NimiAppScope | null;
  readonly retained?: boolean;
  readonly reason?: NimiScopeChangeReason | string;
}): boolean {
  if (detail.scope !== null) {
    return false;
  }
  if (detail.reason === 'signed-out' || detail.reason === 'revoked') {
    return true;
  }
  if (detail.retained === true || detail.reason === 'transient-disconnect') {
    return false;
  }
  if (detail.reason === 'manual-disconnect' || detail.retained === false) {
    return true;
  }
  return false;
}

export interface NimiShellEventHandlers {
  onScopeChange?: (detail: NimiScopeChangeDetail) => void;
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
    const detail = (event as CustomEvent<Partial<NimiScopeChangeDetail>>)
      .detail;
    handlers.onScopeChange?.({
      scope: detail?.scope ?? null,
      viewKey: detail?.viewKey ?? null,
      retained: detail?.retained,
      reason: detail?.reason
    });
  };
  const handleRevoked = (event: Event) => {
    const detail = (event as CustomEvent<{ reasonCode?: string }>).detail;
    handlers.onRevoked?.(detail?.reasonCode);
  };
  const handleDisconnected = (event: Event) => {
    const detail = (
      event as CustomEvent<{ manual?: boolean; retained?: boolean }>
    ).detail;
    handlers.onDisconnected?.(
      Boolean(detail?.manual),
      detail?.retained !== false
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
