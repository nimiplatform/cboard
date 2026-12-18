import {
  awaitScenarioJobTerminal,
  extractPrimaryArtifactBytes
} from './ai-speech';
import {
  NIMI_SLOTS,
  requireNimiSlot,
  type GuardRuntimeFn
} from './runtime';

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
    return { status: 'error', message: 'Enter a tile label or description first.' };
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
    const submitted = await scope.client.ai.scenarioJobs.submit(
      {
        type: 'image-generate',
        prompt,
        negativePrompt:
          'text, letters, words, watermark, signature, cluttered background, blurry, photorealistic noise',
        n: 1,
        size: '512x512',
        aspectRatio: '1:1',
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
      const detail = terminal.reasonDetail || terminal.reasonCode || terminal.status;
      return {
        status: 'error',
        message: `Pictogram generation failed (${detail})`
      };
    }

    const image = await extractPrimaryArtifactBytes(scope, terminal, 'image/png');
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
