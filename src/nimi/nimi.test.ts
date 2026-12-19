import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { render, cleanup, act } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  isNimiSlotReady,
  NIMI_CONNECTION_REQUIRED_REASON_CODE,
  type NimiAppScope,
  type NimiRequireRuntimeOptions,
  type NimiRequireRuntimeResult,
  type NimiShellSlotState
} from '@nimiplatform/app-shell';
import { isNimiStorageNotFoundError } from '@nimiplatform/sdk/app';

import appReducer from '../components/App/App.reducer';
import { NIMI_REPLACE_BOARDS } from '../components/Board/Board.constants';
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
  readNimiBoardBackup,
  writeNimiBoardBackup
} from './storage';
import {
  abortAllActiveOperations,
  getPassiveNimiScope,
  isCboardSlotReady,
  isExplicitScopeTermination,
  NIMI_SLOTS,
  registerActiveOperation,
  requireNimiSlot
} from './runtime';
import {
  addSavedPhrase,
  captureGuestBoardsSnapshot,
  cleanupAuthenticatedSessionState,
  getNimiSessionState,
  handleTransientDisconnect,
  resetSessionStoreForTests,
  updateNimiSessionState
} from './session-store';
import { NimiRuntimeBridgeComponent } from './components/NimiRuntimeBridge';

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

function createBridgeNotFoundError(): Error & { code: string } {
  return Object.assign(new Error('not-found'), {
    name: 'BridgeError',
    code: 'not-found'
  });
}

function createFakeScope(overrides?: {
  viewKey?: string;
  streamEvents?: unknown[];
  jobResult?: unknown;
  artifactBytes?: Uint8Array;
  storage?: Record<string, unknown>;
  aiConfig?: Record<string, unknown>;
  signal?: AbortSignal;
}): NimiAppScope {
  const controller = new AbortController();
  const signal = overrides?.signal ?? controller.signal;
  const cancelSpy = vi.fn(async () => undefined);

  const streamEvents = overrides?.streamEvents ?? [
    {
      type: 'delta',
      sequence: '1',
      traceId: 'tr-1',
      itemIndex: 0,
      text: 'Could I please '
    },
    {
      type: 'delta',
      sequence: '2',
      traceId: 'tr-1',
      itemIndex: 0,
      text: 'have some water?'
    },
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
        get: vi.fn(async () => ({
          job: defaultJob,
          asset: null,
          voiceReference: null
        })),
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
        cancel: vi.fn(async () => ({
          job: { ...defaultJob, status: 'canceled' }
        }))
      },
      artifacts: {
        read: vi.fn(async () => ({
          bytes: overrides?.artifactBytes ?? new Uint8Array([9, 8, 7]),
          mimeType: 'audio/mpeg',
          sizeBytes: 3
        }))
      }
    },
    ...(overrides?.aiConfig ? { aiConfig: overrides.aiConfig } : {}),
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
    viewKey: overrides?.viewKey ?? 'view-account-1'
  } as unknown as NimiAppScope;
}

describe('Cboard Nimi Passive Startup & Non-Intrusive Shell Invariants', () => {
  beforeEach(() => {
    resetSessionStoreForTests();
  });

  afterEach(() => {
    cleanup();
    document.body.innerHTML = '';
  });

  it('starts directly in the AAC workspace with zero login wall or forced Nimi Center prompt', () => {
    const initial = appReducer(undefined, { type: '@@INIT' });
    expect(initial.isFirstVisit).toBe(false);
    expect(initial.unauthEditModalDismissed).toBe(true);
    expect(initial.liveHelp.isRootBoardTourEnabled).toBe(false);
    expect(getPassiveNimiScope()).toBeNull();
  });

  it('mounts exactly one static empty <nimi-shell> sibling in index.html with zero analytics or Service Workers', () => {
    const html = fs.readFileSync(
      path.resolve(process.cwd(), 'index.html'),
      'utf8'
    );
    const shellMatches = html.match(/<nimi-shell\b/gi) ?? [];
    expect(shellMatches).toHaveLength(1);
    expect(html).toContain(
      '<nimi-shell app-id="io.github.nimiplatform.cboard"></nimi-shell>'
    );
    expect(html).not.toContain('googletagmanager.com');
    expect(html).not.toContain('gtag(');
  });

  it('contains zero direct shell.openCenter bypasses, zero forced guest-import modals, and zero permanent navbar/board model pills', () => {
    const runtimeSource = fs.readFileSync(
      path.resolve(process.cwd(), 'src/nimi/runtime.ts'),
      'utf8'
    );
    const bridgeSource = fs.readFileSync(
      path.resolve(process.cwd(), 'src/nimi/components/NimiRuntimeBridge.tsx'),
      'utf8'
    );
    const expandBarSource = fs.readFileSync(
      path.resolve(process.cwd(), 'src/nimi/components/NimiExpandBar.tsx'),
      'utf8'
    );
    const studioSource = fs.readFileSync(
      path.resolve(process.cwd(), 'src/nimi/components/NimiStudioDialog.tsx'),
      'utf8'
    );
    expect(runtimeSource).not.toContain('openCenter');
    expect(bridgeSource).not.toContain('Import Guest Boards');
    expect(bridgeSource).not.toContain('<Dialog');
    expect(expandBarSource).not.toContain('<nimi-model-pill');
    expect(studioSource).not.toContain('Guest Preview (local browser only)');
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

  it('returns connection-required quietly without error when requireNimiRuntime blocks', async () => {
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

    const storageGuard = await requireNimiSlot(
      { feature: 'Nimi PC Board Sync', action: 'storage' },
      vi.fn(async () => createBlockedResult('disconnected'))
    );
    expect(storageGuard.ok).toBe(false);
  });

  it('cancels an active stream when AbortSignal aborts', async () => {
    const controller = new AbortController();
    const cancelSpy = vi.fn(async () => undefined);
    const scope = createFakeScope();
    (
      scope.client.ai.text.streamTurn as ReturnType<typeof vi.fn>
    ).mockResolvedValueOnce({
      cancel: cancelSpy,
      async *[Symbol.asyncIterator]() {
        yield {
          type: 'delta',
          sequence: '1',
          traceId: 't1',
          itemIndex: 0,
          text: 'I '
        };
        controller.abort();
        yield {
          type: 'delta',
          sequence: '2',
          traceId: 't1',
          itemIndex: 0,
          text: 'want'
        };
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
        {
          type: 'delta',
          sequence: '1',
          traceId: 'tr-b',
          itemIndex: 0,
          text: `\`\`\`json\n${boardJson}\n\`\`\``
        },
        {
          type: 'completed',
          sequence: '2',
          traceId: 'tr-b',
          finishReason: 'stop'
        }
      ]
    });

    const result = await generateCaregiverBoard({
      scenario: 'Morning Routine',
      language: 'en-US',
      tileCount: 6,
      requireRuntime: async () => ({ ok: true, scope })
    });

    expect(result.status).toBe('completed');
    if (result.status !== 'completed') {
      throw new Error(`Expected completed board, got ${result.status}`);
    }
    expect(result.board.name).toBe('Morning Routine');
    expect(result.board.tiles).toHaveLength(2);
    expect(result.board.tiles[0].image).toMatch(
      /^\/symbols\/mulberry\/.*\.svg$/
    );
    expect(result.board.tiles[1].image).toMatch(
      /^\/symbols\/mulberry\/.*\.svg$/
    );
  });

  it('parses fenced JSON cleanly and matches Mulberry symbol offline', async () => {
    const parsed = parseGeneratedBoardJson(
      '```json\n{"name":"Test","tiles":[]}\n```'
    );
    expect(parsed.name).toBe('Test');
    const match = await matchMulberrySymbol('water');
    expect(match?.src).toContain('/symbols/mulberry/');
  });
});

describe('Cboard Nimi Optional Speech & Pictogram Slots + isNimiSlotReady', () => {
  beforeEach(() => {
    clearSpeechAudioCache();
  });

  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('uses official isNimiSlotReady helper from @nimiplatform/app-shell', () => {
    const readySlot: NimiShellSlotState = {
      slotId: 'speech',
      capabilityContract: 'audio.synthesize',
      label: 'Neural Voice',
      modelName: 'qwen3-tts',
      source: 'cloud',
      posture: 'cloud-configured',
      ready: true
    };
    const unsetSlot: NimiShellSlotState = {
      slotId: 'speech',
      capabilityContract: 'audio.synthesize',
      label: 'Neural Voice',
      modelName: '',
      source: 'unset',
      posture: 'unconfigured',
      ready: false
    };

    expect(isNimiSlotReady(readySlot)).toBe(true);
    expect(isNimiSlotReady(unsetSlot)).toBe(false);
    expect(isNimiSlotReady(null)).toBe(false);

    const shellEl = document.createElement('nimi-shell') as HTMLElement & {
      getSlotState?: (slotId: string) => NimiShellSlotState | null;
    };
    shellEl.getSlotState = (slotId: string) =>
      slotId === 'speech' ? readySlot : unsetSlot;
    document.body.appendChild(shellEl);

    expect(isCboardSlotReady(NIMI_SLOTS.speech)).toBe(true);
    expect(isCboardSlotReady(NIMI_SLOTS.pictogram)).toBe(false);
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

  it('falls back silently when mounted shell reports speech slot is not ready via isNimiSlotReady', async () => {
    const shellEl = document.createElement('nimi-shell') as HTMLElement & {
      getSlotState?: (slotId: string) => NimiShellSlotState | null;
    };
    shellEl.getSlotState = () => ({
      slotId: 'speech',
      capabilityContract: 'audio.synthesize',
      label: 'Neural Voice',
      modelName: '',
      source: 'unset',
      posture: 'unconfigured',
      ready: false
    });
    document.body.appendChild(shellEl);

    const scope = createFakeScope();
    const result = await synthesizeNimiSpeech({
      text: 'Hello friend',
      language: 'en-US',
      interactive: false,
      requireRuntime: async () => ({ ok: true, scope })
    });

    expect(result).toEqual({
      status: 'fallback',
      reason: 'slot-unconfigured'
    });
    expect(scope.client.ai.scenarioJobs.submit).not.toHaveBeenCalled();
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
    if (result.status !== 'completed') {
      throw new Error(`Expected completed speech, got ${result.status}`);
    }
    expect(result.bytes.byteLength).toBe(3);
    expect(result.mimeType).toBe('audio/mpeg');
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
    if (result.status !== 'completed') {
      throw new Error(`Expected completed pictogram, got ${result.status}`);
    }
    expect(result.mimeType).toBe('image/png');
    expect(result.dataUrl.startsWith('data:image/png;base64,')).toBe(true);
    expect(result.blob.size).toBe(pngHeader.byteLength);
    expect(scope.client.ai.scenarioJobs.submit).toHaveBeenCalledWith(
      expect.objectContaining({
        size: '',
        aspectRatio: '',
        quality: '',
        style: ''
      }),
      expect.objectContaining({
        selection: { slotId: 'pictogram' }
      })
    );
  });

  it('omits aspectRatio and sends square pixel size for local SD pictogram profiles', async () => {
    const pngHeader = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
    const imageJob = {
      jobId: 'job-img-sd',
      scenarioType: 'image-generate',
      status: 'completed',
      progressPercent: 100,
      progressCurrentStep: 1,
      progressTotalSteps: 1,
      reasonCode: '',
      reasonDetail: '',
      traceId: 'tr-img-sd',
      createdAt: null,
      updatedAt: null,
      artifacts: [
        {
          artifactRole: 'primary',
          artifactId: 'art-img-sd',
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
    };

    const localDefaultScope = createFakeScope({
      jobResult: imageJob,
      aiConfig: {
        get: vi.fn(async () => ({
          effectiveSelections: [
            {
              capabilityContract: 'image.generate',
              resource: {
                oneofKind: 'local',
                local: {
                  capabilityProfile: {
                    detail: {
                      oneofKind: 'image',
                      image: {
                        supportedAspectRatios: [],
                        supportedSizes: []
                      }
                    }
                  }
                }
              }
            }
          ]
        }))
      }
    });

    const localRes = await generateCustomPictogram({
      label: 'Red apple',
      requireRuntime: async () => ({ ok: true, scope: localDefaultScope })
    });
    expect(localRes.status).toBe('completed');
    expect(
      localDefaultScope.client.ai.scenarioJobs.submit
    ).toHaveBeenCalledWith(
      expect.objectContaining({
        size: '512x512',
        aspectRatio: '',
        quality: '',
        style: ''
      }),
      expect.objectContaining({ selection: { slotId: 'pictogram' } })
    );

    const localSizedScope = createFakeScope({
      jobResult: imageJob,
      aiConfig: {
        get: vi.fn(async () => ({
          effectiveSelections: [
            {
              capabilityContract: 'image.generate',
              capabilityProfile: {
                detail: {
                  oneofKind: 'image',
                  image: {
                    supportedAspectRatios: [],
                    supportedSizes: ['1024x1024', '1344x768']
                  }
                }
              }
            }
          ]
        }))
      }
    });

    const sizedRes = await generateCustomPictogram({
      label: 'Red apple',
      requireRuntime: async () => ({ ok: true, scope: localSizedScope })
    });
    expect(sizedRes.status).toBe('completed');
    expect(localSizedScope.client.ai.scenarioJobs.submit).toHaveBeenCalledWith(
      expect.objectContaining({
        size: '1024x1024',
        aspectRatio: '',
        quality: '',
        style: ''
      }),
      expect.objectContaining({ selection: { slotId: 'pictogram' } })
    );
  });

  it('sends aspectRatio 1:1 and clears scale-tier size for cloud pictogram profiles', async () => {
    const pngHeader = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
    const imageJob = {
      jobId: 'job-img-cloud',
      scenarioType: 'image-generate',
      status: 'completed',
      progressPercent: 100,
      progressCurrentStep: 1,
      progressTotalSteps: 1,
      reasonCode: '',
      reasonDetail: '',
      traceId: 'tr-img-cloud',
      createdAt: null,
      updatedAt: null,
      artifacts: [
        {
          artifactRole: 'primary',
          artifactId: 'art-img-cloud',
          mimeType: 'image/png',
          bytes: pngHeader,
          sizeBytes: pngHeader.byteLength,
          sha256: 'sha256:png',
          durationMs: 0,
          width: 1024,
          height: 1024,
          sampleRateHz: 0,
          channels: 0
        }
      ]
    };

    const cloudScaleTierScope = createFakeScope({
      jobResult: imageJob,
      aiConfig: {
        get: vi.fn(async () => ({
          effectiveSelections: [
            {
              capabilityContract: 'image.generate',
              resource: {
                oneofKind: 'cloud',
                cloud: {
                  target: {
                    capabilityProfile: {
                      detail: {
                        oneofKind: 'image',
                        image: {
                          supportedAspectRatios: ['1:1', '3:4', '16:9'],
                          supportedSizes: ['1K', '2K', '4K']
                        }
                      }
                    }
                  }
                }
              }
            }
          ]
        }))
      }
    });

    const scaleTierRes = await generateCustomPictogram({
      label: 'Green bicycle',
      requireRuntime: async () => ({ ok: true, scope: cloudScaleTierScope })
    });
    expect(scaleTierRes.status).toBe('completed');
    expect(
      cloudScaleTierScope.client.ai.scenarioJobs.submit
    ).toHaveBeenCalledWith(
      expect.objectContaining({
        size: '',
        aspectRatio: '1:1',
        quality: '',
        style: ''
      }),
      expect.objectContaining({ selection: { slotId: 'pictogram' } })
    );

    const cloudWith512Scope = createFakeScope({
      jobResult: imageJob,
      aiConfig: {
        get: vi.fn(async () => ({
          effectiveSelections: [
            {
              capabilityContract: 'image.generate',
              capabilityProfile: {
                detail: {
                  oneofKind: 'image',
                  image: {
                    supportedAspectRatios: ['1:1', '3:4', '16:9'],
                    supportedSizes: ['512x512', '1024x1024']
                  }
                }
              }
            }
          ]
        }))
      }
    });

    const with512Res = await generateCustomPictogram({
      label: 'Green bicycle',
      requireRuntime: async () => ({ ok: true, scope: cloudWith512Scope })
    });
    expect(with512Res.status).toBe('completed');
    expect(
      cloudWith512Scope.client.ai.scenarioJobs.submit
    ).toHaveBeenCalledWith(
      expect.objectContaining({
        size: '512x512',
        aspectRatio: '1:1',
        quality: '',
        style: ''
      }),
      expect.objectContaining({ selection: { slotId: 'pictogram' } })
    );
  });
});

describe('Cboard Nimi PC Storage & Official isNimiStorageNotFoundError Contract', () => {
  it('uses official isNimiStorageNotFoundError for BridgeError, APP_STORAGE_ENTRY_NOT_FOUND, and gRPC 5', async () => {
    const liveBridgeError = createBridgeNotFoundError();
    expect(isNimiStorageNotFoundError(liveBridgeError)).toBe(true);
    expect(
      isNimiStorageNotFoundError({ reasonCode: 'APP_STORAGE_ENTRY_NOT_FOUND' })
    ).toBe(true);
    expect(isNimiStorageNotFoundError({ grpcCode: 5 })).toBe(true);
    expect(
      isNimiStorageNotFoundError({
        code: 'PERMISSION_DENIED',
        message: 'denied'
      })
    ).toBe(false);

    const storage = {
      readJson: vi.fn(async () => Promise.reject(liveBridgeError)),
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
    const assetsStore = new Map<
      string,
      { bytes: Uint8Array; mediaType: string }
    >();

    const storage = {
      readJson: vi.fn(async (relativePath: string) => {
        if (!jsonDocs.has(relativePath)) {
          return Promise.reject(createBridgeNotFoundError());
        }
        return { value: jsonDocs.get(relativePath), sizeBytes: 128 };
      }),
      writeJson: vi.fn(async (relativePath: string, value: unknown) => {
        expect(JSON.stringify(value)).not.toContain('undefined');
        jsonDocs.set(relativePath, value);
        return { value, sizeBytes: JSON.stringify(value).length };
      }),
      assets: {
        stat: vi.fn(),
        list: vi.fn(),
        write: vi.fn(
          async (input: {
            relativePath: string;
            body: Uint8Array;
            mediaType?: string;
          }) => {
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
          }
        ),
        read: vi.fn(async (input: { relativePath: string }) => {
          const entry = assetsStore.get(input.relativePath);
          if (!entry) {
            return Promise.reject(createBridgeNotFoundError());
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
    expect(storedDoc.customBoards[0].tiles[0].image).toMatch(
      /^nimi-asset:\/\/cboard\/v1\/assets\//
    );

    const restored = await readNimiBoardBackup(storage as never);
    expect(restored).not.toBeNull();
    expect(restored?.customBoards).toHaveLength(1);
    expect(
      (restored?.customBoards[0].tiles as Array<{ image: string }>)[0].image
    ).toBe('data:image/png;base64,iVBORw0KGgo=');
    expect(restored?.savedPhrases[0].text).toBe('Could I please have water?');
  });
});

describe('Cboard Nimi Transient Scope-Change Safety & Explicit Revocation Cleanup', () => {
  beforeEach(() => {
    resetSessionStoreForTests();
  });

  afterEach(() => {
    cleanup();
    document.body.innerHTML = '';
  });

  it('classifies transient vs explicit scope termination accurately', () => {
    expect(
      isExplicitScopeTermination({
        scope: null,
        retained: true,
        reason: 'transient-disconnect'
      })
    ).toBe(false);
    expect(isExplicitScopeTermination({ scope: null, retained: true })).toBe(
      false
    );
    expect(
      isExplicitScopeTermination({
        scope: null,
        reason: 'transient-disconnect'
      })
    ).toBe(false);
    expect(isExplicitScopeTermination({ scope: null })).toBe(false);

    expect(
      isExplicitScopeTermination({
        scope: null,
        retained: false,
        reason: 'signed-out'
      })
    ).toBe(true);
    expect(
      isExplicitScopeTermination({
        scope: null,
        retained: false,
        reason: 'revoked'
      })
    ).toBe(true);
    expect(isExplicitScopeTermination({ scope: null, retained: false })).toBe(
      true
    );
    expect(
      isExplicitScopeTermination({
        scope: null,
        retained: false,
        reason: 'manual-disconnect'
      })
    ).toBe(true);
  });

  it('preserves active AAC boards, output sentence bar, and saved phrases on transient disconnect', async () => {
    const shellEl = document.createElement('nimi-shell') as HTMLElement & {
      ready?: boolean;
      scope?: NimiAppScope | null;
    };
    shellEl.ready = true;
    shellEl.scope = null;
    document.body.appendChild(shellEl);

    const dispatch = vi.fn();
    const { container } = render(
      React.createElement(NimiRuntimeBridgeComponent, { dispatch })
    );
    await act(async () => {
      await Promise.resolve();
    });

    // Bridge renders nothing (zero forced guest-import modal).
    expect(container.innerHTML).toBe('');

    const guestBoards = [{ id: 'guest_board', name: 'Guest Board', tiles: [] }];
    captureGuestBoardsSnapshot(guestBoards, 'guest_board');
    updateNimiSessionState({
      connected: true,
      viewKey: 'view-user-A',
      workspaceMode: 'nimi-pc',
      syncState: 'synced',
      lastConfirmedSyncAt: '2026-01-01T00:00:00.000Z'
    });
    addSavedPhrase('Keep this sentence during network blip', 'en-US');

    const cancelSpy = vi.fn();
    registerActiveOperation(cancelSpy);

    // Emit transient disconnect via nimi:scope-change
    await act(async () => {
      shellEl.dispatchEvent(
        new CustomEvent('nimi:scope-change', {
          detail: {
            scope: null,
            viewKey: 'view-user-A',
            retained: true,
            reason: 'transient-disconnect'
          }
        })
      );
    });

    // In-flight AI streams MUST be cancelled.
    expect(cancelSpy).toHaveBeenCalledTimes(1);
    // Active AAC boards & output sentence bar MUST NOT be wiped or replaced.
    expect(dispatch).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: NIMI_REPLACE_BOARDS })
    );

    const afterTransient = getNimiSessionState();
    expect(afterTransient.connected).toBe(false);
    expect(afterTransient.workspaceMode).toBe('nimi-pc');
    expect(afterTransient.lastConfirmedSyncAt).toBe('2026-01-01T00:00:00.000Z');
    expect(
      afterTransient.savedPhrases.some(
        (p) => p.text === 'Keep this sentence during network blip'
      )
    ).toBe(true);

    // Emit nimi:disconnected with retained: true as well -> still no wipe.
    await act(async () => {
      shellEl.dispatchEvent(
        new CustomEvent('nimi:disconnected', {
          detail: { manual: false, retained: true }
        })
      );
    });
    expect(dispatch).not.toHaveBeenCalled();

    // Now emit EXPLICIT sign-out -> clears private Nimi PC cache and restores isolated guest boards.
    await act(async () => {
      shellEl.dispatchEvent(
        new CustomEvent('nimi:scope-change', {
          detail: {
            scope: null,
            viewKey: null,
            retained: false,
            reason: 'signed-out'
          }
        })
      );
    });

    expect(dispatch).toHaveBeenCalledWith({
      type: NIMI_REPLACE_BOARDS,
      boards: guestBoards,
      activeBoardId: 'guest_board'
    });
    const afterSignOut = getNimiSessionState();
    expect(afterSignOut.workspaceMode).toBe('guest');
    expect(afterSignOut.lastConfirmedSyncAt).toBeNull();
    expect(
      afterSignOut.savedPhrases.some(
        (p) => p.text === 'Keep this sentence during network blip'
      )
    ).toBe(false);
  });

  it('aborts active AI calls, clears audio cache, and restores isolated guest boards on revocation/sign-out', () => {
    const cancelSpy = vi.fn();
    registerActiveOperation(cancelSpy);

    const guestBoards = [
      { id: 'guest_only_board', name: 'Guest Draft', tiles: [] }
    ];
    captureGuestBoardsSnapshot(guestBoards, 'guest_only_board');

    updateNimiSessionState({
      connected: true,
      viewKey: 'view-user-A',
      workspaceMode: 'nimi-pc',
      syncState: 'synced',
      lastConfirmedSyncAt: '2026-01-01T00:00:00.000Z'
    });
    addSavedPhrase('Private account phrase', 'en-US');

    // Transient disconnect helper only aborts ops and preserves workspace.
    handleTransientDisconnect();
    expect(cancelSpy).toHaveBeenCalledTimes(1);
    expect(getNimiSessionState().workspaceMode).toBe('nimi-pc');

    const { restoreGuestBoards, restoreGuestActiveBoardId } =
      cleanupAuthenticatedSessionState();

    expect(getSpeechAudioCacheSize()).toBe(0);
    expect(restoreGuestBoards).toEqual(guestBoards);
    expect(restoreGuestActiveBoardId).toBe('guest_only_board');

    const afterState = getNimiSessionState();
    expect(afterState.connected).toBe(false);
    expect(afterState.workspaceMode).toBe('guest');
    expect(afterState.syncState).toBe('guest-local');
    expect(afterState.lastConfirmedSyncAt).toBeNull();
    expect(
      afterState.savedPhrases.some((p) => p.text === 'Private account phrase')
    ).toBe(false);

    // Confirm abortAllActiveOperations is idempotent after cleanup.
    abortAllActiveOperations();
    expect(cancelSpy).toHaveBeenCalledTimes(1);
  });

  it('never wipes local boards or phrases on explicit sign-out when private Nimi PC boards were not loaded', () => {
    addSavedPhrase('Local guest phrase', 'en-US');
    updateNimiSessionState({
      connected: true,
      viewKey: 'view-user-B',
      workspaceMode: 'guest',
      lastConfirmedSyncAt: '2026-01-02T00:00:00.000Z'
    });

    const { restoreGuestBoards } = cleanupAuthenticatedSessionState();
    expect(restoreGuestBoards).toBeNull();
    expect(getNimiSessionState().viewKey).toBeNull();
    expect(getNimiSessionState().lastConfirmedSyncAt).toBeNull();
    expect(
      getNimiSessionState().savedPhrases.some(
        (p) => p.text === 'Local guest phrase'
      )
    ).toBe(true);
  });

  it('connects passively without replacing local boards or popping modals, and cleans up on nimi:revoked', async () => {
    const shellEl = document.createElement('nimi-shell') as HTMLElement & {
      ready?: boolean;
      scope?: NimiAppScope | null;
    };
    shellEl.ready = true;
    shellEl.scope = null;
    document.body.appendChild(shellEl);

    const dispatch = vi.fn();
    const { container } = render(
      React.createElement(NimiRuntimeBridgeComponent, { dispatch })
    );
    await act(async () => {
      await Promise.resolve();
    });

    const scope = createFakeScope({ viewKey: 'view-user-C' });
    await act(async () => {
      shellEl.dispatchEvent(
        new CustomEvent('nimi:scope-change', {
          detail: {
            scope,
            viewKey: scope.viewKey,
            retained: false,
            reason: 'connected'
          }
        })
      );
    });

    expect(container.innerHTML).toBe('');
    expect(dispatch).not.toHaveBeenCalled();
    expect(scope.client.storage.readJson).not.toHaveBeenCalled();
    expect(getNimiSessionState().connected).toBe(true);
    expect(getNimiSessionState().viewKey).toBe('view-user-C');

    const cancelSpy = vi.fn();
    registerActiveOperation(cancelSpy);

    await act(async () => {
      shellEl.dispatchEvent(
        new CustomEvent('nimi:revoked', {
          detail: { reasonCode: 'RUNTIME_CLIENT_SOURCE_PAUSED' }
        })
      );
    });

    expect(cancelSpy).toHaveBeenCalledTimes(1);
    expect(getNimiSessionState().connected).toBe(false);
    expect(getNimiSessionState().viewKey).toBeNull();
  });
});
