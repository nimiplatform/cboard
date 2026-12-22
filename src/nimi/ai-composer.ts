import shortid from 'shortid';
import type { NimiLocalAppTextMessage } from '@nimiplatform/sdk/app';
import {
  getCboardNimiShell,
  NIMI_SLOTS,
  registerActiveOperation,
  requireNimiSlot,
  type GuardRuntimeFn
} from './runtime';
import { colorForPartOfSpeech, matchMulberrySymbol } from './symbol-matcher';

export type SentenceTone = 'natural' | 'polite' | 'child-friendly' | 'urgent';

export interface ExpandSentenceInput {
  readonly tokens: readonly string[];
  readonly language: string;
  readonly tone?: SentenceTone;
  readonly context?: string;
  readonly silent?: boolean;
  readonly onDelta?: (partialText: string) => void;
  readonly signal?: AbortSignal;
  readonly requireRuntime?: GuardRuntimeFn;
}

export type ExpandSentenceResult =
  | { readonly status: 'completed'; readonly text: string }
  | { readonly status: 'connection-required'; readonly reason: string }
  | { readonly status: 'cancelled' }
  | { readonly status: 'error'; readonly message: string };

const TONE_GUIDANCE: Record<SentenceTone, string> = {
  natural: 'natural, clear, everyday spoken style',
  polite: 'warm, polite, courteous spoken style',
  'child-friendly': 'simple, gentle, child-friendly spoken style',
  urgent:
    'direct, concise, urgent spoken style so a caregiver notices immediately'
};

export async function expandPictogramSentence(
  input: ExpandSentenceInput
): Promise<ExpandSentenceResult> {
  const cleanedTokens = input.tokens
    .map((t) => String(t ?? '').trim())
    .filter((t) => t.length > 0);

  if (cleanedTokens.length === 0) {
    return { status: 'error', message: 'Add at least one pictogram first.' };
  }

  if (input.silent && !input.requireRuntime) {
    const shell = getCboardNimiShell();
    if (!shell?.ready || !shell.scope || shell.scope.signal.aborted) {
      return { status: 'connection-required', reason: 'disconnected' };
    }
  }

  const guard = await requireNimiSlot(
    {
      feature: 'AI Sentence Expander',
      action: 'ai',
      slotId: NIMI_SLOTS.composer,
      ...(input.silent !== undefined ? { silent: input.silent } : {})
    },
    input.requireRuntime
  );

  if (!guard.ok) {
    return {
      status: 'connection-required',
      reason: guard.blocked.reason
    };
  }

  const { scope } = guard;
  if (scope.signal.aborted || input.signal?.aborted) {
    return { status: 'cancelled' };
  }

  const tone = input.tone ?? 'natural';
  const language = (input.language || 'en-US').trim();

  const messages: NimiLocalAppTextMessage[] = [
    {
      role: 'system',
      text: [
        'You are an Augmentative and Alternative Communication (AAC) speech assistant.',
        'Convert a telegraphic sequence of pictogram labels into ONE single natural spoken sentence.',
        `Output ONLY the final spoken sentence in language "${language}" using a ${TONE_GUIDANCE[tone]}.`,
        'Preserve the speaker’s exact intent without adding unrequested facts, explanations, quotes, or markdown.'
      ].join(' ')
    },
    {
      role: 'user',
      text: [
        `Pictogram sequence: ${cleanedTokens.map((t) => `[${t}]`).join(' ')}`,
        input.context?.trim() ? `Context: ${input.context.trim()}` : ''
      ]
        .filter(Boolean)
        .join('\n')
    }
  ];

  let canceled = false;
  let cancelStream: (() => Promise<void>) | null = null;
  const doCancel = () => {
    canceled = true;
    void cancelStream?.().catch(() => undefined);
  };

  const unregister = registerActiveOperation(doCancel);
  const onCallerAbort = () => doCancel();
  const onScopeAbort = () => doCancel();
  input.signal?.addEventListener('abort', onCallerAbort, { once: true });
  scope.signal.addEventListener('abort', onScopeAbort, { once: true });

  let accumulated = '';
  let sawTerminal = false;

  try {
    const stream = await scope.client.ai.text.streamTurn({
      selection: { slotId: NIMI_SLOTS.composer },
      messages,
      temperature: 0.35,
      maxTokens: 160
    });
    cancelStream = () => stream.cancel();

    if (canceled || scope.signal.aborted || input.signal?.aborted) {
      await stream.cancel().catch(() => undefined);
      return { status: 'cancelled' };
    }

    for await (const event of stream) {
      if (canceled || scope.signal.aborted || input.signal?.aborted) {
        await stream.cancel().catch(() => undefined);
        return { status: 'cancelled' };
      }

      if (event.type === 'delta') {
        accumulated += event.text;
        input.onDelta?.(cleanGeneratedSentence(accumulated));
      } else if (event.type === 'completed') {
        sawTerminal = true;
        break;
      } else if (event.type === 'failed') {
        sawTerminal = true;
        const detail = event.actionHint
          ? `${event.reasonCode}: ${event.actionHint}`
          : event.reasonCode;
        return {
          status: 'error',
          message: `Sentence expansion failed (${detail})`
        };
      }
    }

    if (!sawTerminal && !accumulated.trim()) {
      return {
        status: 'error',
        message: 'Nimi Runtime stream ended before completing the sentence.'
      };
    }

    const finalSentence = cleanGeneratedSentence(accumulated);
    if (!finalSentence) {
      return {
        status: 'error',
        message: 'Model returned an empty sentence.'
      };
    }

    return { status: 'completed', text: finalSentence };
  } catch (error) {
    if (canceled || input.signal?.aborted || scope.signal.aborted) {
      return { status: 'cancelled' };
    }
    return {
      status: 'error',
      message:
        error instanceof Error
          ? error.message
          : 'Failed to expand pictogram sequence.'
    };
  } finally {
    unregister();
    input.signal?.removeEventListener('abort', onCallerAbort);
    scope.signal.removeEventListener('abort', onScopeAbort);
  }
}

function cleanGeneratedSentence(raw: string): string {
  return raw
    .trim()
    .replace(/^["'“”«»]+|["'“”«»]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export interface GeneratedBoardTile {
  readonly id: string;
  readonly label: string;
  readonly vocalization: string;
  readonly image: string;
  readonly backgroundColor: string;
  readonly symbolHint: string;
  readonly category: string;
}

export interface GeneratedBoardDraft {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly author: string;
  readonly isPublic: false;
  readonly hidden: false;
  readonly tiles: GeneratedBoardTile[];
}

export interface GenerateBoardInput {
  readonly scenario: string;
  readonly language: string;
  readonly tileCount?: number;
  readonly audience?: string;
  readonly onProgress?: (partialRaw: string) => void;
  readonly signal?: AbortSignal;
  readonly requireRuntime?: GuardRuntimeFn;
}

export type GenerateBoardResult =
  | { readonly status: 'completed'; readonly board: GeneratedBoardDraft }
  | { readonly status: 'connection-required'; readonly reason: string }
  | { readonly status: 'cancelled' }
  | { readonly status: 'error'; readonly message: string };

interface RawBoardTileSpec {
  label?: unknown;
  vocalization?: unknown;
  symbolHint?: unknown;
  category?: unknown;
}

interface RawBoardSpec {
  name?: unknown;
  description?: unknown;
  tiles?: unknown;
}

export function parseGeneratedBoardJson(rawText: string): RawBoardSpec {
  const trimmed = rawText.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : trimmed;
  const firstBrace = candidate.indexOf('{');
  const lastBrace = candidate.lastIndexOf('}');
  const jsonSlice =
    firstBrace >= 0 && lastBrace > firstBrace
      ? candidate.slice(firstBrace, lastBrace + 1)
      : candidate;
  const parsed = JSON.parse(jsonSlice) as unknown;
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('AI response did not contain a valid board JSON object.');
  }
  return parsed as RawBoardSpec;
}

export async function generateCaregiverBoard(
  input: GenerateBoardInput
): Promise<GenerateBoardResult> {
  const scenario = input.scenario.trim();
  if (!scenario) {
    return {
      status: 'error',
      message: 'Describe a routine or scenario first.'
    };
  }

  const guard = await requireNimiSlot(
    {
      feature: 'AI Board Builder',
      action: 'ai',
      slotId: NIMI_SLOTS.composer
    },
    input.requireRuntime
  );

  if (!guard.ok) {
    return {
      status: 'connection-required',
      reason: guard.blocked.reason
    };
  }

  const { scope } = guard;
  if (scope.signal.aborted || input.signal?.aborted) {
    return { status: 'cancelled' };
  }

  const tileCount = Math.max(
    4,
    Math.min(20, Math.round(input.tileCount ?? 12))
  );
  const language = (input.language || 'en-US').trim();

  const messages: NimiLocalAppTextMessage[] = [
    {
      role: 'system',
      text: [
        'You are an expert AAC speech-language pathologist designing custom Cboard communication boards.',
        'Return ONLY valid JSON matching this exact schema:',
        '{"name":"Short Board Title","description":"Brief caregiver description","tiles":[{"label":"Short tile label (1-3 words)","vocalization":"Full natural phrase spoken when tapped","symbolHint":"Simple 1-2 word English noun or verb for matching a Mulberry AAC pictogram (e.g. water, toothbrush, doctor, happy, help)","category":"pronoun|verb|noun|adjective|social|question"}]}',
        `Write "name", "description", "label", and "vocalization" in language "${language}".`,
        'Always write "symbolHint" in simple lowercase English so it matches offline AAC pictograms.',
        `Include exactly ${tileCount} practical, high-frequency AAC tiles covering core needs, actions, feelings, and scenario-specific vocabulary.`
      ].join(' ')
    },
    {
      role: 'user',
      text: [
        `Scenario / daily routine: ${scenario}`,
        input.audience?.trim()
          ? `Communicator profile: ${input.audience.trim()}`
          : ''
      ]
        .filter(Boolean)
        .join('\n')
    }
  ];

  let canceled = false;
  let cancelStream: (() => Promise<void>) | null = null;
  const doCancel = () => {
    canceled = true;
    void cancelStream?.().catch(() => undefined);
  };

  const unregister = registerActiveOperation(doCancel);
  const onCallerAbort = () => doCancel();
  const onScopeAbort = () => doCancel();
  input.signal?.addEventListener('abort', onCallerAbort, { once: true });
  scope.signal.addEventListener('abort', onScopeAbort, { once: true });

  let raw = '';

  try {
    const stream = await scope.client.ai.text.streamTurn({
      selection: { slotId: NIMI_SLOTS.composer },
      messages,
      responseFormat: { type: 'json-object' },
      temperature: 0.45,
      maxTokens: 1600
    });
    cancelStream = () => stream.cancel();

    if (canceled || scope.signal.aborted || input.signal?.aborted) {
      await stream.cancel().catch(() => undefined);
      return { status: 'cancelled' };
    }

    for await (const event of stream) {
      if (canceled || scope.signal.aborted || input.signal?.aborted) {
        await stream.cancel().catch(() => undefined);
        return { status: 'cancelled' };
      }

      if (event.type === 'delta') {
        raw += event.text;
        input.onProgress?.(raw);
      } else if (event.type === 'completed') {
        break;
      } else if (event.type === 'failed') {
        const detail = event.actionHint
          ? `${event.reasonCode}: ${event.actionHint}`
          : event.reasonCode;
        return {
          status: 'error',
          message: `Board generation failed (${detail})`
        };
      }
    }

    const spec = parseGeneratedBoardJson(raw);
    const rawTiles = Array.isArray(spec.tiles)
      ? (spec.tiles as RawBoardTileSpec[])
      : [];
    if (rawTiles.length === 0) {
      return {
        status: 'error',
        message: 'Generated board did not contain any tiles.'
      };
    }

    const tiles: GeneratedBoardTile[] = [];
    for (const item of rawTiles.slice(0, 24)) {
      const label = typeof item?.label === 'string' ? item.label.trim() : '';
      if (!label) continue;
      const vocalization =
        typeof item?.vocalization === 'string' && item.vocalization.trim()
          ? item.vocalization.trim()
          : label;
      const symbolHint =
        typeof item?.symbolHint === 'string' && item.symbolHint.trim()
          ? item.symbolHint.trim()
          : label;
      const category =
        typeof item?.category === 'string' ? item.category.trim() : 'default';

      const matched = await matchMulberrySymbol(symbolHint, label);

      tiles.push({
        id: shortid.generate(),
        label,
        vocalization,
        image: matched?.src ?? '/symbols/cboard/speech_bubble.svg',
        backgroundColor: colorForPartOfSpeech(category),
        symbolHint,
        category
      });
    }

    if (tiles.length === 0) {
      return {
        status: 'error',
        message: 'No valid tiles could be parsed from AI output.'
      };
    }

    const boardName =
      typeof spec.name === 'string' && spec.name.trim()
        ? spec.name.trim()
        : scenario.slice(0, 48);
    const description =
      typeof spec.description === 'string' && spec.description.trim()
        ? spec.description.trim()
        : `Custom AAC board for ${scenario}`;

    return {
      status: 'completed',
      board: {
        id: shortid.generate(),
        name: boardName,
        description,
        author: 'Nimi AI Board Builder',
        isPublic: false,
        hidden: false,
        tiles
      }
    };
  } catch (error) {
    if (canceled || input.signal?.aborted || scope.signal.aborted) {
      return { status: 'cancelled' };
    }
    return {
      status: 'error',
      message:
        error instanceof Error
          ? error.message
          : 'Failed to generate communication board.'
    };
  } finally {
    unregister();
    input.signal?.removeEventListener('abort', onCallerAbort);
    scope.signal.removeEventListener('abort', onScopeAbort);
  }
}
