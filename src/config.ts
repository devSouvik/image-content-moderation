/**
 * ============================================================================
 *  Configuration: every setting the app reads, in one place
 * ============================================================================
 *
 *  In Azure, settings come from the Function App's "Environment variables".
 *  Locally, they come from local.settings.json. Both appear as process.env.
 *
 *  Settings are read once, when the app starts. Change them in Azure with:
 *    az functionapp config appsettings set -n <app> -g <rg> --settings NAME=value
 *  (the app restarts automatically).
 *
 *  An empty setting counts as "not set", so its default is used. A number
 *  setting that isn't a number stops the app at startup with a clear error,
 *  rather than silently running with a wrong threshold.
 * ============================================================================
 */

import { AI_QUALITY, STORAGE } from './constants';

/** Read a text setting. Empty counts as not set. */
function text(name: string, fallback?: string): string | undefined {
  const value = process.env[name];
  return value === undefined || value === '' ? fallback : value;
}

/** Read a number setting. Empty counts as not set; anything else must be a number. */
function number(name: string, fallback: number): number {
  const value = text(name);
  if (value === undefined) return fallback;
  const parsed = Number(value);
  if (Number.isNaN(parsed)) throw new Error(`Setting ${name} must be a number, got "${value}"`);
  return parsed;
}

/** Read a true/false setting. Only the exact text "false" turns it off. */
function flag(name: string, fallback: boolean): boolean {
  const value = text(name);
  return value === undefined ? fallback : value !== 'false';
}

/**
 * Read a comma-separated list setting whose items must come from `allowed`.
 * Not set or empty: all of `allowed`. The text "none": an empty list.
 * Case and spaces are ignored. Any unknown item stops the app at startup.
 */
export function list<T extends string>(name: string, allowed: readonly T[]): T[] {
  const value = text(name);
  if (value === undefined) return [...allowed];
  if (value.trim().toLowerCase() === 'none') return [];
  const items = value.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
  const unknown = items.filter((i) => !(allowed as readonly string[]).includes(i));
  if (unknown.length) {
    throw new Error(`Setting ${name} has unknown value(s) "${unknown.join(', ')}". Allowed: ${allowed.join(', ')}, or "none"`);
  }
  return [...new Set(items)] as T[];
}

const selfHarmThreshold = number('OPENAI_THRESHOLD_SELF_HARM', 0.3);

export const config = {
  /** Blob Storage where approved images are saved. */
  storage: {
    connectionString: text('IMAGES_STORAGE_CONNECTION'),
    container: text('IMAGES_CONTAINER', STORAGE.DEFAULT_CONTAINER)!,
  },

  /** Free local quality check (see src/image/imageQuality.ts). */
  quality: {
    /** Minimum width in pixels. */
    minWidth: number('MIN_IMAGE_WIDTH', 300),
    /** Minimum height in pixels. */
    minHeight: number('MIN_IMAGE_HEIGHT', 300),
    /**
     * Minimum sharpness score. Images scoring below this are "blurry".
     * HIGHER number = STRICTER (more images rejected as blurry).
     */
    minSharpness: number('MIN_SHARPNESS', 100),
  },

  /** OpenAI moderation (see src/moderation/). */
  moderation: {
    apiKey: text('OPENAI_API_KEY'),
    /**
     * Block threshold per category, from 0 to 1. An image is blocked when its
     * score is AT OR ABOVE the threshold. LOWER number = STRICTER.
     * The three self-harm categories share one setting.
     */
    thresholds: {
      sexual: number('OPENAI_THRESHOLD_SEXUAL', 0.3),
      violence: number('OPENAI_THRESHOLD_VIOLENCE', 0.4),
      'violence/graphic': number('OPENAI_THRESHOLD_VIOLENCE_GRAPHIC', 0.3),
      'self-harm': selfHarmThreshold,
      'self-harm/intent': selfHarmThreshold,
      'self-harm/instructions': selfHarmThreshold,
    } as Record<string, number>,
    /** Also block anything OpenAI itself flags. Set OPENAI_BLOCK_ON_FLAGGED=false to turn off. */
    blockOnFlagged: flag('OPENAI_BLOCK_ON_FLAGGED', true),
  },

  /**
   * Azure OpenAI vision model for the AI quality check (see src/aiQuality/).
   *
   * Why not the usual AZURE_OPENAI_* names? Locally, `func start` never
   * overrides a variable that already exists in the machine's environment.
   * Developers often have AZURE_OPENAI_API_KEY set for other projects, which
   * would silently replace this app's key. A unique prefix avoids that.
   */
  aiQuality: {
    /** e.g. https://my-resource.openai.azure.com (any form the portal shows works). */
    endpoint: text('QUALITY_AOAI_ENDPOINT'),
    apiKey: text('QUALITY_AOAI_API_KEY'),
    /** Name of the vision model deployment. */
    deployment: text('QUALITY_AOAI_DEPLOYMENT', AI_QUALITY.DEFAULT_DEPLOYMENT)!,
    /**
     * Content found by the vision model that blocks an upload, e.g.
     * "weapons,drugs,hate_symbols". Default: all of AI_QUALITY.CONTENT_FLAGS.
     * "none" turns the content check's blocking off (the model still reports).
     */
    blockedContent: list('BLOCKED_CONTENT', AI_QUALITY.CONTENT_FLAGS),
  },
} as const;
