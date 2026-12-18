import type { NimiAppScope } from '@nimiplatform/app-shell';
import type { NimiJsonValue } from '@nimiplatform/sdk/contracts';
import { DEFAULT_BOARDS } from '../helpers';

export const CBOARD_STORAGE_DOC_PATH = 'cboard/v1/boards.json';
export const CBOARD_SNAPSHOT_ASSET_PATH = 'cboard/v1/boards-snapshot.json';
export const CBOARD_ASSET_PREFIX = 'cboard/v1/assets/';
export const NIMI_ASSET_URI_PREFIX = 'nimi-asset://';

// Stay well below Runtime's 256 KiB single JSON document limit.
const MAX_INLINE_JSON_BYTES = 180 * 1024;

export interface SavedPhrase {
  readonly id: string;
  readonly text: string;
  readonly language: string;
  readonly createdAt: string;
}

export interface CboardNimiBackupPayload {
  readonly format: 'cboard.nimi-boards/v1';
  readonly updatedAt: string;
  readonly activeBoardId: string | null;
  readonly customBoards: Record<string, unknown>[];
  readonly savedPhrases: SavedPhrase[];
  readonly preferences?: {
    readonly preferNimiSpeech?: boolean;
    readonly sentenceTone?: string;
  };
}

interface StoredPointerDocument {
  readonly format: 'cboard.nimi-boards-pointer/v1';
  readonly updatedAt: string;
  readonly snapshotAssetPath: string;
  readonly customBoardCount: number;
  readonly savedPhraseCount: number;
}

type RuntimeStorageSurface = Pick<
  NimiAppScope['client']['storage'],
  'readJson' | 'writeJson' | 'assets'
>;

// In-memory cache of resolved binary Nimi assets for the active authenticated
// session ONLY. Always revoked & cleared on sign-out / scope revocation.
const resolvedAssetObjectUrls = new Map<string, string>();

export function clearNimiAssetCache(): void {
  for (const url of resolvedAssetObjectUrls.values()) {
    try {
      URL.revokeObjectURL(url);
    } catch {
      // Ignore revoke errors in non-browser environments.
    }
  }
  resolvedAssetObjectUrls.clear();
}

export function getCachedNimiAssetUrl(uri: string): string | undefined {
  return resolvedAssetObjectUrls.get(uri);
}

export function isNimiAssetUri(value: unknown): value is string {
  return typeof value === 'string' && value.startsWith(NIMI_ASSET_URI_PREFIX);
}

/**
 * Live Nimi Runtime `storage.readJson` / `assets.read` throws `BridgeError`
 * with hyphenated `code: 'not-found'` and `message: 'not-found'` (NO `.status`).
 */
export function isNotFoundError(error: unknown): boolean {
  if (!error || typeof error !== 'object') {
    return false;
  }
  const record = error as {
    status?: unknown;
    statusCode?: unknown;
    code?: unknown;
    reasonCode?: unknown;
    message?: unknown;
    name?: unknown;
  };
  if (record.status === 404 || record.statusCode === 404) {
    return true;
  }
  const combined = `${String(record.code ?? '')} ${String(record.reasonCode ?? '')} ${String(record.message ?? '')}`.toLowerCase();
  return (
    combined.includes('not-found') ||
    combined.includes('not_found') ||
    combined.includes('not found') ||
    combined.includes('enoent')
  );
}

export function normalizeNimiJson<T>(payload: T): NimiJsonValue {
  return JSON.parse(JSON.stringify(payload)) as NimiJsonValue;
}

const DEFAULT_BOARD_MAP: Map<string, string> = (() => {
  const map = new Map<string, string>();
  const allDefaults = [
    ...(Array.isArray(DEFAULT_BOARDS?.advanced) ? DEFAULT_BOARDS.advanced : []),
    ...(Array.isArray(DEFAULT_BOARDS?.picSeePal) ? DEFAULT_BOARDS.picSeePal : [])
  ];
  for (const board of allDefaults) {
    if (board && typeof board.id === 'string') {
      map.set(board.id, stableBoardDigest(board));
    }
  }
  return map;
})();

function stableBoardDigest(board: Record<string, unknown>): string {
  const { lastEdited: _ignored, ...rest } = board;
  return JSON.stringify(rest);
}

/**
 * Extracts only user-created or user-modified boards so built-in default boards
 * never bloat Nimi PC storage.
 */
export function extractCustomBoards(
  boards: readonly Record<string, unknown>[]
): Record<string, unknown>[] {
  const custom: Record<string, unknown>[] = [];
  for (const board of boards) {
    if (!board || typeof board.id !== 'string') continue;
    const defaultDigest = DEFAULT_BOARD_MAP.get(board.id);
    if (!defaultDigest || stableBoardDigest(board) !== defaultDigest) {
      custom.push(JSON.parse(JSON.stringify(board)) as Record<string, unknown>);
    }
  }
  return custom;
}

export function hasGuestCustomData(
  boards: readonly Record<string, unknown>[],
  savedPhrases: readonly SavedPhrase[]
): boolean {
  return extractCustomBoards(boards).length > 0 || savedPhrases.length > 0;
}

async function computeShortHash(bytes: Uint8Array): Promise<string> {
  if (typeof crypto !== 'undefined' && crypto.subtle?.digest) {
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    const digest = await crypto.subtle.digest('SHA-256', copy.buffer);
    return [...new Uint8Array(digest)]
      .slice(0, 12)
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  }
  let hash = 2166136261;
  for (let i = 0; i < bytes.byteLength; i++) {
    hash ^= bytes[i];
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

function decodeDataUrl(dataUrl: string): { bytes: Uint8Array; mimeType: string } | null {
  const match = dataUrl.match(/^data:([^;,]+)?;base64,(.+)$/i);
  if (!match) return null;
  const mimeType = (match[1] || 'application/octet-stream').toLowerCase();
  const binary = atob(match[2]);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return { bytes, mimeType };
}

function encodeDataUrl(bytes: Uint8Array, mimeType: string): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.byteLength; i += chunkSize) {
    const slice = bytes.subarray(i, Math.min(i + chunkSize, bytes.byteLength));
    binary += String.fromCharCode(...slice);
  }
  return `data:${mimeType};base64,${btoa(binary)}`;
}

function extensionForMime(mimeType: string): string {
  if (mimeType.includes('png')) return 'png';
  if (mimeType.includes('jpeg') || mimeType.includes('jpg')) return 'jpg';
  if (mimeType.includes('webp')) return 'webp';
  if (mimeType.includes('svg')) return 'svg';
  if (mimeType.includes('mpeg') || mimeType.includes('mp3')) return 'mp3';
  if (mimeType.includes('wav')) return 'wav';
  if (mimeType.includes('ogg')) return 'ogg';
  return 'bin';
}

async function externalizeBoardDataUrls(
  storage: RuntimeStorageSurface,
  boards: Record<string, unknown>[]
): Promise<Record<string, unknown>[]> {
  if (!storage.assets?.write) {
    return boards;
  }

  const out: Record<string, unknown>[] = [];
  for (const board of boards) {
    const tiles = Array.isArray(board.tiles)
      ? (board.tiles as Record<string, unknown>[])
      : [];
    const nextTiles: Record<string, unknown>[] = [];

    for (const tile of tiles) {
      let nextTile = tile;
      for (const field of ['image', 'sound'] as const) {
        const value = tile[field];
        if (typeof value === 'string' && value.startsWith('data:')) {
          const decoded = decodeDataUrl(value);
          if (decoded) {
            const hash = await computeShortHash(decoded.bytes);
            const ext = extensionForMime(decoded.mimeType);
            const relativePath = `${CBOARD_ASSET_PREFIX}${hash}.${ext}`;
            await storage.assets.write({
              relativePath,
              body: decoded.bytes,
              mediaType: decoded.mimeType,
              overwrite: true
            });
            nextTile = {
              ...nextTile,
              [field]: `${NIMI_ASSET_URI_PREFIX}${relativePath}`
            };
          }
        }
      }
      nextTiles.push(nextTile);
    }

    out.push({
      ...board,
      tiles: nextTiles
    });
  }
  return out;
}

async function readAssetBytes(
  storage: RuntimeStorageSurface,
  relativePath: string
): Promise<{ bytes: Uint8Array; mimeType: string }> {
  const result = await storage.assets.read({ relativePath });
  const chunks: Uint8Array[] = [];
  let total = 0;
  for await (const chunk of result.body) {
    chunks.push(chunk);
    total += chunk.byteLength;
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return {
    bytes: merged,
    mimeType: result.asset.mediaType || 'application/octet-stream'
  };
}

async function hydrateBoardAssetUris(
  storage: RuntimeStorageSurface,
  boards: Record<string, unknown>[]
): Promise<Record<string, unknown>[]> {
  if (!storage.assets?.read) {
    return boards;
  }

  const out: Record<string, unknown>[] = [];
  for (const board of boards) {
    const tiles = Array.isArray(board.tiles)
      ? (board.tiles as Record<string, unknown>[])
      : [];
    const nextTiles: Record<string, unknown>[] = [];

    for (const tile of tiles) {
      let nextTile = tile;
      for (const field of ['image', 'sound'] as const) {
        const value = tile[field];
        if (isNimiAssetUri(value)) {
          const relativePath = value.slice(NIMI_ASSET_URI_PREFIX.length);
          try {
            const { bytes, mimeType } = await readAssetBytes(storage, relativePath);
            const dataUrl = encodeDataUrl(bytes, mimeType);
            nextTile = { ...nextTile, [field]: dataUrl };
          } catch (err) {
            if (!isNotFoundError(err)) {
              throw err;
            }
          }
        }
      }
      nextTiles.push(nextTile);
    }

    out.push({
      ...board,
      tiles: nextTiles
    });
  }
  return out;
}

export async function readNimiBoardBackup(
  storage: RuntimeStorageSurface
): Promise<CboardNimiBackupPayload | null> {
  let docValue: unknown;
  try {
    const doc = await storage.readJson(CBOARD_STORAGE_DOC_PATH);
    docValue = doc?.value;
  } catch (error) {
    if (isNotFoundError(error)) {
      return null;
    }
    throw error;
  }

  if (!docValue || typeof docValue !== 'object') {
    return null;
  }

  let payload: CboardNimiBackupPayload | null = null;
  const record = docValue as Record<string, unknown>;

  if (record.format === 'cboard.nimi-boards-pointer/v1') {
    const pointer = record as unknown as StoredPointerDocument;
    try {
      const { bytes } = await readAssetBytes(storage, pointer.snapshotAssetPath);
      const parsed = JSON.parse(new TextDecoder().decode(bytes)) as unknown;
      if (
        parsed &&
        typeof parsed === 'object' &&
        (parsed as { format?: unknown }).format === 'cboard.nimi-boards/v1'
      ) {
        payload = parsed as CboardNimiBackupPayload;
      }
    } catch (error) {
      if (isNotFoundError(error)) {
        return null;
      }
      throw error;
    }
  } else if (record.format === 'cboard.nimi-boards/v1') {
    payload = record as unknown as CboardNimiBackupPayload;
  }

  if (!payload) {
    return null;
  }

  const hydratedBoards = await hydrateBoardAssetUris(
    storage,
    Array.isArray(payload.customBoards) ? payload.customBoards : []
  );

  return {
    ...payload,
    customBoards: hydratedBoards,
    savedPhrases: Array.isArray(payload.savedPhrases) ? payload.savedPhrases : []
  };
}

export interface WriteBackupConfirmation {
  readonly updatedAt: string;
  readonly customBoardCount: number;
  readonly savedPhraseCount: number;
  readonly storedInAssetOverflow: boolean;
}

export async function writeNimiBoardBackup(
  storage: RuntimeStorageSurface,
  input: {
    readonly boards: readonly Record<string, unknown>[];
    readonly activeBoardId: string | null;
    readonly savedPhrases: readonly SavedPhrase[];
    readonly preferences?: {
      readonly preferNimiSpeech?: boolean;
      readonly sentenceTone?: string;
    };
    readonly now?: string;
  }
): Promise<WriteBackupConfirmation> {
  const updatedAt = input.now ?? new Date().toISOString();
  const customBoards = extractCustomBoards(input.boards);
  const externalizedBoards = await externalizeBoardDataUrls(storage, customBoards);

  const payload: CboardNimiBackupPayload = {
    format: 'cboard.nimi-boards/v1',
    updatedAt,
    activeBoardId: input.activeBoardId,
    customBoards: externalizedBoards,
    savedPhrases: [...input.savedPhrases],
    ...(input.preferences ? { preferences: input.preferences } : {})
  };

  const normalized = normalizeNimiJson(payload);
  const serialized = JSON.stringify(normalized);
  const byteLength = new TextEncoder().encode(serialized).byteLength;

  if (byteLength > MAX_INLINE_JSON_BYTES && storage.assets?.write) {
    await storage.assets.write({
      relativePath: CBOARD_SNAPSHOT_ASSET_PATH,
      body: new TextEncoder().encode(serialized),
      mediaType: 'application/json',
      overwrite: true
    });

    const pointer: StoredPointerDocument = {
      format: 'cboard.nimi-boards-pointer/v1',
      updatedAt,
      snapshotAssetPath: CBOARD_SNAPSHOT_ASSET_PATH,
      customBoardCount: customBoards.length,
      savedPhraseCount: input.savedPhrases.length
    };
    await storage.writeJson(CBOARD_STORAGE_DOC_PATH, normalizeNimiJson(pointer));
    return {
      updatedAt,
      customBoardCount: customBoards.length,
      savedPhraseCount: input.savedPhrases.length,
      storedInAssetOverflow: true
    };
  }

  await storage.writeJson(CBOARD_STORAGE_DOC_PATH, normalized);
  return {
    updatedAt,
    customBoardCount: customBoards.length,
    savedPhraseCount: input.savedPhrases.length,
    storedInAssetOverflow: false
  };
}
