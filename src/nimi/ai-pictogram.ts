import type { NimiAppScope } from '@nimiplatform/app-shell';
import {
  awaitScenarioJobTerminal,
  extractPrimaryArtifactBytes
} from './ai-speech';
import { NIMI_SLOTS, requireNimiSlot, type GuardRuntimeFn } from './runtime';

export interface GeneratePictogramInput {
  readonly label: string;
  readonly description?: string;
  readonly signal?: AbortSignal;
  readonly requireRuntime?: GuardRuntimeFn;
}

export type GeneratePictogramResult =
  | {
      readonly status: 'completed';
      readonly bytes: Uint8Array;
      readonly mimeType: string;
      readonly blob: Blob;
      readonly dataUrl: string;
    }
  | { readonly status: 'connection-required'; readonly reason: string }
  | { readonly status: 'cancelled' }
  | { readonly status: 'error'; readonly message: string };

interface ImageSlotCapabilities {
  readonly supportedAspectRatios: readonly string[];
  readonly supportedSizes: readonly string[];
  readonly supportsNegativePrompt?: boolean;
}

interface ResolvedImageSlotProfile {
  readonly imageCaps: ImageSlotCapabilities | null;
  readonly isLocal: boolean;
}

function parsePixelSize(value: string): {
  readonly width: number;
  readonly height: number;
  readonly raw: string;
} | null {
  const match = /^(\d+)x(\d+)$/i.exec(value.trim());
  if (!match) {
    return null;
  }
  const width = Number(match[1]);
  const height = Number(match[2]);
  if (
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    width <= 0 ||
    height <= 0
  ) {
    return null;
  }
  return { width, height, raw: `${width}x${height}` };
}

function pickSquareSize(supportedSizes: readonly string[]): string {
  const squares = supportedSizes
    .map(parsePixelSize)
    .filter(
      (entry): entry is NonNullable<typeof entry> =>
        entry !== null && entry.width === entry.height
    );
  if (squares.length === 0) {
    return '';
  }
  const preferred512 = squares.find((entry) => entry.raw === '512x512');
  if (preferred512) {
    return preferred512.raw;
  }
  const preferred1024 = squares.find((entry) => entry.raw === '1024x1024');
  if (preferred1024) {
    return preferred1024.raw;
  }
  let best = squares[0];
  let bestDistance = Math.abs(best.width - 512);
  for (let i = 1; i < squares.length; i += 1) {
    const distance = Math.abs(squares[i].width - 512);
    if (distance < bestDistance) {
      bestDistance = distance;
      best = squares[i];
    }
  }
  return best.raw;
}

async function readImageSlotProfile(
  scope: NimiAppScope,
  slotId: string
): Promise<ResolvedImageSlotProfile> {
  if (typeof scope.client.aiConfig?.get !== 'function') {
    return { imageCaps: null, isLocal: false };
  }
  try {
    const snapshot = await scope.client.aiConfig.get({ slotId });
    const selection =
      snapshot?.effectiveSelections?.find(
        (s) => s.capabilityContract === 'image.generate'
      ) ?? snapshot?.effectiveSelections?.[0];
    const isLocal = selection?.resource?.oneofKind === 'local';
    const profile =
      selection?.capabilityProfile ??
      (selection?.resource?.oneofKind === 'local'
        ? selection.resource.local?.capabilityProfile
        : selection?.resource?.oneofKind === 'cloud'
          ? selection.resource.cloud?.target?.capabilityProfile
          : selection?.resource?.oneofKind === 'external'
            ? selection.resource.external?.target?.capabilityProfile
            : undefined);
    const imageCaps =
      profile?.detail?.oneofKind === 'image' ? profile.detail.image : null;
    return { imageCaps, isLocal };
  } catch {
    return { imageCaps: null, isLocal: false };
  }
}

function resolvePictogramDimensions(resolved: ResolvedImageSlotProfile): {
  readonly size: string;
  readonly aspectRatio: string;
} {
  const supportedRatios = resolved.imageCaps?.supportedAspectRatios ?? [];
  const supportedSizes = resolved.imageCaps?.supportedSizes ?? [];

  if (supportedRatios.some((ratio) => ratio.trim() === '1:1')) {
    const has512 = supportedSizes.some(
      (size) => size.trim().toLowerCase() === '512x512'
    );
    return {
      aspectRatio: '1:1',
      size: has512 ? '512x512' : ''
    };
  }

  const squareSize = pickSquareSize(supportedSizes);
  if (squareSize) {
    return { aspectRatio: '', size: squareSize };
  }

  if (supportedSizes.length === 0 && resolved.isLocal) {
    return { aspectRatio: '', size: '512x512' };
  }

  return { aspectRatio: '', size: '' };
}

function bytesToDataUrl(bytes: Uint8Array, mimeType: string): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.byteLength; i += chunkSize) {
    const slice = bytes.subarray(i, Math.min(i + chunkSize, bytes.byteLength));
    binary += String.fromCharCode(...slice);
  }
  return `data:${mimeType};base64,${btoa(binary)}`;
}

/**
 * Generates an accessible AAC pictogram illustration using Nimi Runtime's
 * optional `pictogram` (`image.generate`) slot.
 */
export async function generateCustomPictogram(
  input: GeneratePictogramInput
): Promise<GeneratePictogramResult> {
  const subject = (input.description?.trim() || input.label.trim()).trim();
  if (!subject) {
    return {
      status: 'error',
      message: 'Enter a tile label or description first.'
    };
  }

  const guard = await requireNimiSlot(
    {
      feature: 'Custom Pictogram Generator',
      action: 'ai',
      slotId: NIMI_SLOTS.pictogram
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

  const prompt = [
    `Clean, accessible AAC communication pictogram illustration of: ${subject}.`,
    'Flat vector-style icon, bold dark outlines, friendly high-contrast colors, centered single clear subject on a plain solid white background.',
    'Easy to recognize at small tile size, zero embedded text or letters.'
  ].join(' ');

  try {
    const slotProfile = await readImageSlotProfile(scope, NIMI_SLOTS.pictogram);
    const dimensions = resolvePictogramDimensions(slotProfile);
    if (scope.signal.aborted || input.signal?.aborted) {
      return { status: 'cancelled' };
    }

    const submitted = await scope.client.ai.scenarioJobs.submit(
      {
        type: 'image-generate',
        prompt,
        negativePrompt:
          slotProfile.imageCaps?.supportsNegativePrompt === false
            ? ''
            : 'text, letters, words, watermark, signature, cluttered background, blurry, photorealistic noise',
        n: 1,
        size: dimensions.size,
        aspectRatio: dimensions.aspectRatio,
        quality: '',
        style: '',
        outputFormat: 'png'
      },
      {
        selection: { slotId: NIMI_SLOTS.pictogram }
      }
    );

    const terminal = await awaitScenarioJobTerminal(
      scope,
      submitted.job,
      input.signal
    );

    if (terminal.status === 'canceled') {
      return { status: 'cancelled' };
    }

    if (terminal.status !== 'completed') {
      const detail =
        terminal.reasonDetail || terminal.reasonCode || terminal.status;
      return {
        status: 'error',
        message: `Pictogram generation failed (${detail})`
      };
    }

    const image = await extractPrimaryArtifactBytes(
      scope,
      terminal,
      'image/png'
    );
    if (!image || image.bytes.byteLength === 0) {
      return {
        status: 'error',
        message: 'Image model returned an empty artifact.'
      };
    }

    const copy = new Uint8Array(image.bytes.byteLength);
    copy.set(image.bytes);
    const blob = new Blob([copy], { type: image.mimeType });
    const dataUrl = bytesToDataUrl(copy, image.mimeType);

    return {
      status: 'completed',
      bytes: copy,
      mimeType: image.mimeType,
      blob,
      dataUrl
    };
  } catch (error) {
    if (input.signal?.aborted || scope.signal.aborted) {
      return { status: 'cancelled' };
    }
    return {
      status: 'error',
      message:
        error instanceof Error
          ? error.message
          : 'Failed to generate custom pictogram.'
    };
  }
}
