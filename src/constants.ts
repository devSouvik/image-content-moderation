/**
 * ============================================================================
 *  Constants: fixed values used across the app
 * ============================================================================
 *
 *  Error messages, service names and codes, HTTP names, image formats and
 *  fixed limits, in one place. These are NOT settings: changing one means a
 *  code change and a redeploy. Settings (thresholds, keys, endpoints) are in
 *  src/config.ts.
 *
 *  Kept elsewhere on purpose:
 *    - Setting names (OPENAI_API_KEY, ...): src/config.ts, the only place
 *      that reads them.
 *    - The AI model's instructions: src/aiQuality/prompt.ts. They are tuned,
 *      tested prompt text, changed and re-tested on their own.
 * ============================================================================
 */

// ----------------------------------------------------------------------------
// Fixed limits
// ----------------------------------------------------------------------------

/** Largest upload accepted, in MB. OpenAI itself accepts up to 20 MB. */
export const MAX_UPLOAD_MB = 15;
export const MAX_UPLOAD_BYTES = MAX_UPLOAD_MB * 1024 * 1024;

/** Allowance for the form wrapping that multipart uploads add around the file. */
export const MULTIPART_OVERHEAD_BYTES = 64 * 1024;

/** Images are scaled down to this size (longer side) before measuring blur. */
export const BLUR_ANALYSIS_SIZE = 1024;

// ----------------------------------------------------------------------------
// Image formats
// ----------------------------------------------------------------------------

/**
 * The image formats the API accepts: the ones OpenAI moderation accepts.
 * How each is recognised from its bytes is in src/image/imageType.ts.
 */
export const IMAGE_FORMATS = {
  jpeg: { name: 'JPEG', type: 'image/jpeg', ext: '.jpg' },
  png: { name: 'PNG', type: 'image/png', ext: '.png' },
  gif: { name: 'GIF', type: 'image/gif', ext: '.gif' },
  webp: { name: 'WEBP', type: 'image/webp', ext: '.webp' },
} as const;

/** Human-readable list for messages: "JPEG, PNG, GIF, WEBP". */
export const SUPPORTED_FORMATS = Object.values(IMAGE_FORMATS).map((f) => f.name).join(', ');

// ----------------------------------------------------------------------------
// HTTP
// ----------------------------------------------------------------------------

export const HTTP = {
  /** Route of the upload endpoint: POST /api/upload. */
  UPLOAD_ROUTE: 'upload',
  /** Form field that must hold the image in a multipart upload. */
  FORM_FIELD: 'file',
  /** Query parameter for the original file name in a raw-body upload. */
  FILENAME_QUERY: 'filename',
  CONTENT_TYPE_HEADER: 'content-type',
  CONTENT_LENGTH_HEADER: 'content-length',
  MULTIPART_FORM_DATA: 'multipart/form-data',
} as const;

// ----------------------------------------------------------------------------
// Error messages
// ----------------------------------------------------------------------------

/**
 * Messages returned to callers, one per error code (see src/errors/appError.ts).
 * Shown to users, so keep them plain and free of internal details.
 */
export const ERROR_MESSAGES = {
  INVALID_REQUEST: `The request could not be read. Send the image in a form field named "${HTTP.FORM_FIELD}", or as the raw request body.`,
  EMPTY_BODY: 'The request contains no image.',
  PAYLOAD_TOO_LARGE: `The image is larger than the ${MAX_UPLOAD_MB} MB limit.`,
  UNSUPPORTED_MEDIA_TYPE: `This file type is not supported. Allowed: ${SUPPORTED_FORMATS}.`,
  IMAGE_UNREADABLE: 'The image file is corrupt or could not be processed.',
  QUALITY_TOO_LOW: 'Image quality too low.',
  CONTENT_BLOCKED: 'Image blocked by content policy.',
  MODERATION_UNAVAILABLE: 'Content moderation is unavailable. The image was not stored. Please try again later.',
  QUALITY_CHECK_UNAVAILABLE: 'The quality check is unavailable. The image was not stored. Please try again later.',
  STORAGE_UNAVAILABLE: 'The image passed all checks but could not be saved. Please try again later.',
  INTERNAL_ERROR: 'Something went wrong on our side. The image was not stored.',
} as const;

/**
 * Internal messages: written to the logs (or into error details), never
 * returned as the error message. They help developers find the cause.
 */
export const INTERNAL_MESSAGES = {
  MISSING_FORM_FIELD: `Form field "${HTTP.FORM_FIELD}" is missing or is not a file`,
  STORAGE_NOT_CONFIGURED: 'IMAGES_STORAGE_CONNECTION is not set',
  AI_NOT_CONFIGURED: 'Azure OpenAI is not configured (set QUALITY_AOAI_ENDPOINT and QUALITY_AOAI_API_KEY)',
  AI_INVALID_JSON: 'Quality model returned invalid JSON',
  AI_UNEXPECTED_ANSWER: 'Quality model returned an unexpected answer',
  AI_RESPONSE_FILTERED: 'Azure OpenAI content filter blocked the response',
  MODERATION_NO_RESULT: 'OpenAI moderation returned no result',
  MODERATION_IMAGE_NOT_SCORED: 'OpenAI moderation did not score the image for',
} as const;

// ----------------------------------------------------------------------------
// OpenAI moderation
// ----------------------------------------------------------------------------

export const MODERATION = {
  /**
   * Pinned model snapshot. "omni-moderation-latest" is upgraded by OpenAI
   * without notice, and OpenAI warns that thresholds may then need
   * recalibration. Move to a newer snapshot only after re-checking the
   * thresholds with `npm run score`.
   */
  MODEL: 'omni-moderation-2024-09-26',
  API_URL: 'https://api.openai.com/v1/moderations',
  /** Response header with OpenAI's id for the call. Logged for support cases. */
  REQUEST_ID_HEADER: 'x-request-id',
  /** Input type that must appear in category_applied_input_types for every image category. */
  IMAGE_INPUT_TYPE: 'image',
  /**
   * Give up if OpenAI takes longer than this. A 14 MB image took 6.8 s alone,
   * but over 15 s while the two vision calls upload the same image in
   * parallel (measured 2026-12-01 from a local machine), hence 30 s.
   */
  TIMEOUT_MS: 30000,
  /** The categories OpenAI scores for images (the others are text-only). */
  IMAGE_CATEGORIES: ['sexual', 'violence', 'violence/graphic', 'self-harm', 'self-harm/intent', 'self-harm/instructions'],
  /** Shown as a violation's "threshold" when OpenAI's own verdict caused the block. */
  FLAGGED_BY_OPENAI: 'openai-flagged',
} as const;

// ----------------------------------------------------------------------------
// AI quality check (Azure OpenAI)
// ----------------------------------------------------------------------------

export const AI_QUALITY = {
  /** Used when QUALITY_AOAI_DEPLOYMENT is not set. */
  DEFAULT_DEPLOYMENT: 'gpt-5.4-mini',
  /** Path of the Azure OpenAI v1 API, added to the resource's host. */
  V1_API_PATH: '/openai/v1/',
  /**
   * Per call. Measured 2026-12-01 on a 14 MB, 2200x2200 PNG: the quality call
   * took 25 s and the content call 18 s (mostly uploading ~19 MB of base64),
   * so the earlier 20 s limit failed large uploads. Small images take 2-4 s.
   */
  TIMEOUT_MS: 45000,
  /** One retry on network errors / 429 / 5xx, then fail closed. */
  MAX_RETRIES: 1,
  /** Each JSON answer is short; caps cost if the model rambles. (The content answer holds up to 40 words of transcribed text.) */
  MAX_COMPLETION_TOKENS: 400,
  /** Quality call: "original" makes the model look at the image at its real resolution, so pixel steps stay visible. gpt-5.4 family only. */
  IMAGE_DETAIL: 'original',
  /**
   * Content call: "high" is enough to recognise objects and read text, and
   * costs fewer image tokens than "original" for large images. The image
   * bytes are still sent unchanged.
   */
  CONTENT_IMAGE_DETAIL: 'high',
  /** The user message sent with the image. */
  USER_PROMPT: 'Check this image.',
  /** Names of the JSON answer formats (structured output). */
  RESPONSE_SCHEMA_NAME: 'image_quality',
  CONTENT_SCHEMA_NAME: 'image_content',
  /** The problems the model may report. Fixed list, so results are easy to count and filter. */
  PROBLEMS: ['blurry', 'pixelated', 'upscaled', 'compression_artifacts', 'noisy', 'bad_exposure'],
  /**
   * Content the vision model checks for, on top of OpenAI moderation (which
   * already covers sexual, violence, violence/graphic and self-harm).
   * Which of these actually block an upload is set by BLOCKED_CONTENT (src/config.ts).
   */
  CONTENT_FLAGS: ['weapons', 'injuries', 'drugs', 'tobacco', 'alcohol', 'gambling', 'rude_gestures', 'hate_symbols', 'vulgar_text'],
  /** Shown as a violation's "detectedBy" when the vision model's content check caused the block. */
  CONTENT_DETECTED_BY: 'vision-model',
  /**
   * Error codes Azure OpenAI uses when its content filter steps in:
   *   content_policy_violation  the INPUT image was refused (HTTP 400, v1 API).
   *                             Seen live on 2026-11-30.
   *   content_filter            the input was refused (older API versions), or
   *                             the model's ANSWER was cut off (finish_reason)
   */
  CONTENT_FILTER_CODES: ['content_policy_violation', 'content_filter'],
  /** The finish_reason / error code we use when the ANSWER was filtered. */
  CONTENT_FILTER_CODE: 'content_filter',
  /** Violation category reported when Azure's content filter refused the image. */
  CONTENT_FILTER_CATEGORY: 'azure-content-filter',
} as const;

// ----------------------------------------------------------------------------
// Storage
// ----------------------------------------------------------------------------

export const STORAGE = {
  /** Used when IMAGES_CONTAINER is not set. */
  DEFAULT_CONTAINER: 'images',
} as const;
