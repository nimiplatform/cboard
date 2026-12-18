import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NIMI_CONNECTION_REQUIRED_REASON_CODE } from '@nimiplatform/app-shell';
import type { NimiAppScope, NimiRequireRuntimeOptions, NimiRequireRuntimeResult } from '@nimiplatform/app-shell';

import appReducer from '../components/App/App.reducer';
import {
  expandPictogramSentence,
  generateCaregiverBoard,
  parseGeneratedBoardJson
} from './ai-composer';
import {
  clearSpeechAudioCache,
  getSpeechAudioCacheSize,
  synthesizeNimiSpeech
} from './ai-speech';
import { generateCustomPictogram } from './ai-pictogram';
import { matchMulberrySymbol } from './symbol-matcher';
import {
  CBOARD_STORAGE_DOC_PATH,
  extractCustomBoards,
  hasGuestCustomData,
  isNotFoundError,
  readNimiBoardBackup,
  writeNimiBoardBackup
} from './storage';
import {
  abortAllActiveOperations,
  getPassiveNimiScope,
  registerActiveOperation
} from './runtime';
import {
  addSavedPhrase,
  captureGuestBoardsSnapshot,
  cleanupAuthenticatedSessionState,
  getNimiSessionState,
  resetSessionStoreForTests,
  updateNimiSessionState
} from './session-store';

function createBlockedResult(
  reason: 'signed-out' | 'disconnected' | 'slot-unconfigured' = 'signed-out',
  slotId?: string
): NimiRequireRuntimeResult {
  return {
    ok: false,
    reason,
    reasonCode: NIMI_CONNECTION_REQUIRED_REASON_CODE,
    prompted: true,
    ...(slotId ? { slotId } : {})
  };
}

function createFakeScope(overrides?: {
  streamEvents?: unknown[];
  jobResult?: unknown;
  artifactBytes?: Uint8Array;
  storage?: Record<string, unknown>;
  signal?: AbortSignal;
}): NimiAppScope {
  const controller = new AbortController();
  const signal = overrides?.signal ?? controller.signal;
  const cancelSpy = vi.fn(async () => undefined);

  const streamEvents = overrides?.streamEvents ?? [
    { type: 'delta', sequence: '1', traceId: 'tr-1', itemIndex: 0, text: 'Could I please ' },
    { type: 'delta', sequence: '2', traceId: 'tr-1', itemIndex: 0, text: 'have some water?' },
    { type: 'completed', sequence: '3', traceId: 'tr-1', finishReason: 'stop' }
  ];

  const defaultJob = overrides?.jobResult ?? {
    jobId: 'job-1',
    scenarioType: 'speech-synthesize',
    status: 'completed',
    progressPercent: 100,
    progressCurrentStep: 1,
    progressTotalSteps: 1,
    reasonCode: '',
    reasonDetail: '',
    traceId: 'tr-job-1',
    createdAt: null,
    updatedAt: null,
    artifacts: [
      {
        artifactRole: 'primary',
        artifactId: 'art-1',
        mimeType: 'audio/mpeg',
        bytes: overrides?.artifactBytes ?? new Uint8Array([1, 2, 3, 4]),
        sizeBytes: 4,
        sha256: 'sha256:abc',
        durationMs: 500,
        width: 0,
        height: 0,
        sampleRateHz: 24000,
        channels: 1
      }
    ]
  };

  const client = {
    ai: {
      text: {
        streamTurn: vi.fn(async () => ({
          cancel: cancelSpy,
          async *[Symbol.asyncIterator]() {
            for (const event of streamEvents) {
              yield event;
            }
          }
        }))
      },
      scenarioJobs: {
        submit: vi.fn(async () => ({ job: defaultJob })),
        get: vi.fn(async () => ({ job: defaultJob, asset: null, voiceReference: null })),
        subscribe: vi.fn(async () => ({
          cancel: vi.fn(async () => undefined),
          async *[Symbol.asyncIterator]() {
            yield {
              eventType: 'completed',
              sequence: '1',
              traceId: 'tr-job-1',
              timestamp: null,
              job: defaultJob
            };
          }
        })),
        cancel: vi.fn(async () => ({ job: { ...defaultJob, status: 'canceled' } }))
      },
      artifacts: {
        read: vi.fn(async () => ({
          bytes: overrides?.artifactBytes ?? new Uint8Array([9, 8, 7]),
          mimeType: 'audio/mpeg',
          sizeBytes: 3
        }))
      }
    },
    storage: overrides?.storage ?? {
      readJson: vi.fn(),
      writeJson: vi.fn(),
      removeJson: vi.fn(),
      assets: {
        stat: vi.fn(),
        list: vi.fn(),
        write: vi.fn(),
        read: vi.fn(),
        remove: vi.fn()
      }
    }
  };

  return {
    client,
    features: {},
    signal,
    viewKey: 'view-account-1'
  } as unknown as NimiAppScope;
}

describe('Cboard Nimi Guest-Preview & Static Shell Invariants', () => {
  beforeEach(() => {
    resetSessionStoreForTests();
  });

  it('starts directly in the AAC workspace with zero login wall or forced Nimi Center prompt', () => {
    const initial = appReducer(undefined, { type: '@@INIT' });
    expect(initial.isFirstVisit).toBe(false);
    expect(initial.unauthEditModalDismissed).toBe(true);
    expect(initial.liveHelp.isRootBoardTourEnabled).toBe(false);
    expect(getPassiveNimiScope()).toBeNull();
  });

  it('mounts exactly one static <nimi-shell> in index.html and removes external Google Analytics', () => {
    const html = fs.readFileSync(path.resolve(process.cwd(), 'index.html'), 'utf8');
    const shellMatches = html.match(/<nimi-shell\b/gi) ?? [];
    expect(shellMatches).toHaveLength(1);
    expect(html).toContain('app-id="io.github.nimiplatform.cboard"');
    expect(html).not.toContain('googletagmanager.com');
    expect(html).not.toContain('gtag(');
  });
});

describe('Cboard Nimi AI Composer Slot (text.generate)', () => {
  it('expands pictogram sequences via streaming text.generate and calls onDelta', async () => {
    const scope = createFakeScope();
    const deltas: string[] = [];
    const requireRuntime = vi.fn(async (opts?: NimiRequireRuntimeOptions) => {
      expect(opts?.slotId).toBe('composer');
      expect(opts?.action).toBe('ai');
      return { ok: true as const, scope };
    });

    const result = await expandPictogramSentence({
      tokens: ['I', 'want', 'water', 'please'],
      language: 'en-US',
      tone: 'polite',
      onDelta: (text) => deltas.push(text),
      requireRuntime
    });

    expect(result).toEqual({
      status: 'completed',
      text: 'Could I please have some water?'
    });
    expect(deltas.length).toBeGreaterThan(0);
    expect(scope.client.ai.text.streamTurn).toHaveBeenCalledTimes(1);
  });

  it('cancels cleanly without error toast when requireNimiRuntime returns connection-required', async () => {
    const requireRuntime = vi.fn(async () =>
      createBlockedResult('signed-out', 'composer')
    );

    const result = await expandPictogramSentence({
      tokens: ['I', 'hungry'],
      language: 'en-US',
      requireRuntime
    });

    expect(result).toEqual({
      status: 'connection-required',
      reason: 'signed-out'
    });
  });

  it('cancels an active stream when AbortSignal aborts', async () => {
    const controller = new AbortController();
    const cancelSpy = vi.fn(async () => undefined);
    const scope = createFakeScope();
    (scope.client.ai.text.streamTurn as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      cancel: cancelSpy,
      async *[Symbol.asyncIterator]() {
        yield { type: 'delta', sequence: '1', traceId: 't1', itemIndex: 0, text: 'I ' };
        controller.abort();
        yield { type: 'delta', sequence: '2', traceId: 't1', itemIndex: 0, text: 'want' };
      }
    });

    const result = await expandPictogramSentence({
      tokens: ['I', 'want', 'milk'],
      language: 'en-US',
      signal: controller.signal,
      requireRuntime: async () => ({ ok: true, scope })
    });

    expect(result).toEqual({ status: 'cancelled' });
    expect(cancelSpy).toHaveBeenCalled();
  });

  it('generates a caregiver AAC board and matches offline Mulberry SVG symbols', async () => {
    const boardJson = JSON.stringify({
      name: 'Morning Routine',
      description: 'Daily morning steps',
      tiles: [
        {
          label: 'Brush teeth',
          vocalization: 'I need to brush my teeth',
          symbolHint: 'toothbrush',
          category: 'verb'
        },
        {
          label: 'Water',
          vocalization: 'I want water please',
          symbolHint: 'water',
          category: 'noun'
        }
      ]
    });
    const scope = createFakeScope({
      streamEvents: [
        { type: 'delta', sequence: '1', traceId: 'tr-b', itemIndex: 0, text: `\`\`\`json\n${boardJson}\n\`\`\`` },
        { type: 'completed', sequence: '2', traceId: 'tr-b', finishReason: 'stop' }
      ]
    });

    const result = await generateCaregiverBoard({
      scenario: 'Morning Routine',
      language: 'en-US',
      tileCount: 6,
      requireRuntime: async () => ({ ok: true, scope })
    });

    expect(result.status).toBe('completed');
    if (result.status === 'completed') {
      expect(result.board.name).toBe('Morning Routine');
      expect(result.board.tiles).toHaveLength(2);
      expect(result.board.tiles[0].image).toMatch(/^\/symbols\/mulberry\/.*\.svg$/);
      expect(result.board.tiles[1].image).toMatch(/^\/symbols\/mulberry\/.*\.svg$/);
    }
  });

  it('parses fenced JSON cleanly and matches Mulberry symbol offline', async () => {
    const parsed = parseGeneratedBoardJson('```json\n{"name":"Test","tiles":[]}\n```');
    expect(parsed.name).toBe('Test');
    const match = await matchMulberrySymbol('water');
    expect(match?.src).toContain('/symbols/mulberry/');
  });
});

describe('Cboard Nimi Optional Speech & Pictogram Slots', () => {
  beforeEach(() => {
    clearSpeechAudioCache();
  });

  it('falls back silently to browser Web Speech when optional speech slot is unset/disconnected', async () => {
    const requireRuntime = vi.fn(async (opts?: NimiRequireRuntimeOptions) => {
      expect(opts?.slotId).toBe('speech');
      expect(opts?.silent).toBe(true);
      return createBlockedResult('slot-unconfigured', 'speech');
    });

    const result = await synthesizeNimiSpeech({
      text: 'Hello friend',
      language: 'en-US',
      interactive: false,
      requireRuntime
    });

    expect(result).toEqual({
      status: 'fallback',
      reason: 'slot-unconfigured'
    });
  });

  it('synthesizes neural TTS via speech slot, reads artifact bytes when inline bytes empty, and caches audio', async () => {
    const scope = createFakeScope({
      jobResult: {
        jobId: 'job-tts-1',
        scenarioType: 'speech-synthesize',
        status: 'completed',
        progressPercent: 100,
        progressCurrentStep: 1,
        progressTotalSteps: 1,
        reasonCode: '',
        reasonDetail: '',
        traceId: 'tr-tts',
        createdAt: null,
        updatedAt: null,
        artifacts: [
          {
            artifactRole: 'primary',
            artifactId: 'art-tts-1',
            mimeType: 'audio/mpeg',
            bytes: new Uint8Array(0),
            sizeBytes: 3,
            sha256: 'sha256:123',
            durationMs: 400,
            width: 0,
            height: 0,
            sampleRateHz: 24000,
            channels: 1
          }
        ]
      },
      artifactBytes: new Uint8Array([0x49, 0x44, 0x33])
    });

    const result = await synthesizeNimiSpeech({
      text: 'I want water',
      language: 'en-US',
      interactive: true,
      requireRuntime: async () => ({ ok: true, scope })
    });

    expect(result.status).toBe('completed');
    if (result.status === 'completed') {
      expect(result.bytes.byteLength).toBe(3);
      expect(result.mimeType).toBe('audio/mpeg');
    }
    expect(scope.client.ai.artifacts.read).toHaveBeenCalledWith('art-tts-1');
    expect(getSpeechAudioCacheSize()).toBe(1);
  });

  it('generates custom AAC pictograms via optional pictogram (image.generate) slot', async () => {
    const pngHeader = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
    const scope = createFakeScope({
      jobResult: {
        jobId: 'job-img-1',
        scenarioType: 'image-generate',
        status: 'completed',
        progressPercent: 100,
        progressCurrentStep: 1,
        progressTotalSteps: 1,
        reasonCode: '',
        reasonDetail: '',
        traceId: 'tr-img',
        createdAt: null,
        updatedAt: null,
        artifacts: [
          {
            artifactRole: 'primary',
            artifactId: 'art-img-1',
            mimeType: 'image/png',
            bytes: pngHeader,
            sizeBytes: pngHeader.byteLength,
            sha256: 'sha256:png',
            durationMs: 0,
            width: 512,
            height: 512,
            sampleRateHz: 0,
            channels: 0
          }
        ]
      }
    });

    const result = await generateCustomPictogram({
      label: 'Blue headphones',
      requireRuntime: async (opts) => {
        expect(opts?.slotId).toBe('pictogram');
        return { ok: true, scope };
      }
    });

    expect(result.status).toBe('completed');
    if (result.status === 'completed') {
      expect(result.mimeType).toBe('image/png');
      expect(result.dataUrl.startsWith('data:image/png;base64,')).toBe(true);
      expect(result.blob.size).toBe(pngHeader.byteLength);
    }
  });
});

describe('Cboard Nimi PC Storage & Live BridgeError Contract', () => {
  it('detects live Runtime BridgeError with hyphenated not-found and no status property', async () => {
    const liveBridgeError = {
      name: 'BridgeError',
      code: 'not-found',
      message: 'not-found'
    };
    expect(isNotFoundError(liveBridgeError)).toBe(true);
    expect(isNotFoundError({ status: 404 })).toBe(true);
    expect(isNotFoundError({ code: 'PERMISSION_DENIED', message: 'denied' })).toBe(false);

    const storage = {
      readJson: vi.fn(async () => {
        throw liveBridgeError;
      }),
      writeJson: vi.fn(),
      assets: {
        stat: vi.fn(),
        list: vi.fn(),
        write: vi.fn(),
        read: vi.fn(),
        remove: vi.fn()
      }
    };

    const backup = await readNimiBoardBackup(storage as never);
    expect(backup).toBeNull();
  });

  it('normalizes JSON payloads, externalizes base64 tile assets, and round-trips custom boards', async () => {
    const jsonDocs = new Map<string, unknown>();
    const assetsStore = new Map<string, { bytes: Uint8Array; mediaType: string }>();

    const storage = {
      readJson: vi.fn(async (relativePath: string) => {
        if (!jsonDocs.has(relativePath)) {
          throw { name: 'BridgeError', code: 'not-found', message: 'not-found' };
        }
        return { value: jsonDocs.get(relativePath), sizeBytes: 128 };
      }),
      writeJson: vi.fn(async (relativePath: string, value: unknown) => {
        // Verify strict JSON normalization: no undefined properties remain
        expect(JSON.stringify(value)).not.toContain('undefined');
        jsonDocs.set(relativePath, value);
        return { value, sizeBytes: JSON.stringify(value).length };
      }),
      assets: {
        stat: vi.fn(),
        list: vi.fn(),
        write: vi.fn(async (input: { relativePath: string; body: Uint8Array; mediaType?: string }) => {
          assetsStore.set(input.relativePath, {
            bytes: input.body,
            mediaType: input.mediaType || 'application/octet-stream'
          });
          return {
            relativePath: input.relativePath,
            sizeBytes: input.body.byteLength,
            sha256: 'sha256:mock',
            mediaType: input.mediaType || 'application/octet-stream'
          };
        }),
        read: vi.fn(async (input: { relativePath: string }) => {
          const entry = assetsStore.get(input.relativePath);
          if (!entry) {
            throw { name: 'BridgeError', code: 'not-found', message: 'not-found' };
          }
          return {
            asset: {
              relativePath: input.relativePath,
              sizeBytes: entry.bytes.byteLength,
              sha256: 'sha256:mock',
              mediaType: entry.mediaType
            },
            body: (async function* () {
              yield entry.bytes;
            })()
          };
        }),
        remove: vi.fn()
      }
    };

    const customBoard = {
      id: 'custom_morning',
      name: 'Morning',
      optionalUndef: undefined,
      tiles: [
        {
          id: 't1',
          label: 'Headphones',
          image: 'data:image/png;base64,iVBORw0KGgo='
        }
      ]
    };

    expect(extractCustomBoards([customBoard])).toHaveLength(1);
    expect(hasGuestCustomData([customBoard], [])).toBe(true);

    const confirmation = await writeNimiBoardBackup(storage as never, {
      boards: [customBoard],
      activeBoardId: 'custom_morning',
      savedPhrases: [
        {
          id: 'p1',
          text: 'Could I please have water?',
          language: 'en-US',
          createdAt: '2026-01-01T00:00:00.000Z'
        }
      ]
    });

    expect(confirmation.customBoardCount).toBe(1);
    expect(confirmation.savedPhraseCount).toBe(1);
    expect(assetsStore.size).toBe(1);

    const storedDoc = jsonDocs.get(CBOARD_STORAGE_DOC_PATH) as {
      customBoards: Array<{ tiles: Array<{ image: string }> }>;
    };
    expect(storedDoc.customBoards[0].tiles[0].image).toMatch(/^nimi-asset:\/\/cboard\/v1\/assets\//);

    const restored = await readNimiBoardBackup(storage as never);
    expect(restored).not.toBeNull();
    expect(restored?.customBoards).toHaveLength(1);
    expect((restored?.customBoards[0].tiles as Array<{ image: string }>)[0].image).toBe(
      'data:image/png;base64,iVBORw0KGgo='
    );
    expect(restored?.savedPhrases[0].text).toBe('Could I please have water?');
  });
});

describe('Cboard Nimi Account Isolation & Revocation Cleanup', () => {
  beforeEach(() => {
    resetSessionStoreForTests();
  });

  it('aborts active AI calls, clears audio cache, and restores isolated guest boards on revocation/sign-out', () => {
    const cancelSpy = vi.fn();
    registerActiveOperation(cancelSpy);

    const guestBoards = [{ id: 'guest_only_board', name: 'Guest Draft', tiles: [] }];
    captureGuestBoardsSnapshot(guestBoards, 'guest_only_board');

    updateNimiSessionState({
      connected: true,
      viewKey: 'view-user-A',
      workspaceMode: 'nimi-pc',
      syncState: 'synced',
      lastConfirmedSyncAt: '2026-01-01T00:00:00.000Z'
    });
    addSavedPhrase('Private account phrase', 'en-US');

    const { restoreGuestBoards, restoreGuestActiveBoardId } =
      cleanupAuthenticatedSessionState();

    expect(cancelSpy).toHaveBeenCalledTimes(1);
    expect(getSpeechAudioCacheSize()).toBe(0);
    expect(restoreGuestBoards).toEqual(guestBoards);
    expect(restoreGuestActiveBoardId).toBe('guest_only_board');

    const afterState = getNimiSessionState();
    expect(afterState.connected).toBe(false);
    expect(afterState.workspaceMode).toBe('guest');
    expect(afterState.syncState).toBe('guest-local');
    expect(afterState.lastConfirmedSyncAt).toBeNull();
    // Authenticated account phrase must not leak into guest local phrases.
    expect(
      afterState.savedPhrases.some((p) => p.text === 'Private account phrase')
    ).toBe(false);

    // Confirm abortAllActiveOperations is idempotent after cleanup.
    abortAllActiveOperations();
    expect(cancelSpy).toHaveBeenCalledTimes(1);
  });
});
