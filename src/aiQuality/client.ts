/**
 * ============================================================================
 *  Azure OpenAI client for the AI quality check
 * ============================================================================
 *
 *  Package: "openai" on npm, the client Microsoft documents for Azure OpenAI
 *  in JavaScript/TypeScript (the older "@azure/openai" package is retired).
 *  For the v1 API, Microsoft's docs use its standard OpenAI client pointed at
 *  the Azure address (baseURL). The AzureOpenAI class is for the older
 *  dated-version API: it adds "/openai/deployments/..." to the URL, which
 *  gives 404 on a "/openai/v1" endpoint.
 *
 *  The Azure OpenAI "v1" API is used, so no API version setting is needed.
 *  Settings: QUALITY_AOAI_ENDPOINT, QUALITY_AOAI_API_KEY (see src/config.ts).
 * ============================================================================
 */

import OpenAI from 'openai';
import { config } from '../config';
import { AI_QUALITY, INTERNAL_MESSAGES } from '../constants';

/**
 * Azure OpenAI client. Created on first use and reused by later requests
 * (faster than reconnecting each time).
 */
let client: OpenAI | undefined;

export function getClient(): OpenAI {
  if (!client) {
    const { endpoint, apiKey } = config.aiQuality;
    if (!endpoint || !apiKey) {
      throw new Error(INTERNAL_MESSAGES.AI_NOT_CONFIGURED);
    }
    client = new OpenAI({
      baseURL: v1BaseUrl(endpoint),
      apiKey,
      timeout: AI_QUALITY.TIMEOUT_MS, // give up on a hung call rather than keep the uploader waiting
      maxRetries: AI_QUALITY.MAX_RETRIES, // then fail closed
    });
  }
  return client;
}

/**
 * Build the Azure OpenAI "v1" API address from whatever endpoint was configured.
 *
 * The Azure portal shows the endpoint in several forms, for example:
 *   https://my-resource.openai.azure.com
 *   https://my-resource.services.ai.azure.com/openai/v1
 *   https://my-resource.cognitiveservices.azure.com/
 * Only the host part matters, so we keep that and add "/openai/v1/".
 *
 * @param endpoint  The configured endpoint URL.
 * @returns e.g. "https://my-resource.openai.azure.com/openai/v1/"
 */
export function v1BaseUrl(endpoint: string): string {
  return `${new URL(endpoint).origin}${AI_QUALITY.V1_API_PATH}`;
}
