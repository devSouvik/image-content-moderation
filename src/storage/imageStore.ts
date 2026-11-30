/**
 * ============================================================================
 *  Saving approved images to Azure Blob Storage
 * ============================================================================
 *
 *  File name in storage: <date>/<random id><extension>
 *    e.g. "2026-11-26/b66bd712-aa83-4dc7-9c72-3cb07904c818.png"
 *    - The date folder groups uploads by day.
 *    - The random id means two uploads can never overwrite each other, and
 *      the user's own file name (which could contain odd characters) is
 *      never used as a storage path.
 *
 *  The returned URL is private (public access is turned off on the storage
 *  account). Reading it needs a SAS token or Azure login.
 * ============================================================================
 */

import { BlobServiceClient, type ContainerClient } from '@azure/storage-blob';
import { randomUUID } from 'node:crypto';
import { config } from '../config';
import { INTERNAL_MESSAGES } from '../constants';
import { AppError } from '../errors';

/**
 * Connection to the container where approved images are saved.
 * Created on first use and then reused by every later request, which is
 * faster than reconnecting each time.
 */
let containerClient: ContainerClient | undefined;

function getContainer(): ContainerClient {
  if (!containerClient) {
    const { connectionString, container } = config.storage;
    if (!connectionString) throw new Error(INTERNAL_MESSAGES.STORAGE_NOT_CONFIGURED);
    containerClient = BlobServiceClient.fromConnectionString(connectionString).getContainerClient(container);
  }
  return containerClient;
}

/** What to save. */
export interface ImageToStore {
  buffer: Buffer;
  /** Real MIME type (from the file's bytes), e.g. "image/png". */
  contentType: string;
  /** File extension, e.g. ".png". */
  ext: string;
  /**
   * Audit information saved alongside the image, e.g. why it was allowed.
   * Values must be plain ASCII (URL-encode anything else).
   */
  metadata: Record<string, string>;
}

/**
 * Save an image and return its storage name and URL.
 *
 * @throws AppError STORAGE_UNAVAILABLE if storage is missing, misconfigured or unreachable.
 */
export async function saveImage(image: ImageToStore): Promise<{ blobName: string; url: string }> {
  const blobName = `${new Date().toISOString().slice(0, 10)}/${randomUUID()}${image.ext}`;

  try {
    const blob = getContainer().getBlockBlobClient(blobName);
    await blob.uploadData(image.buffer, {
      // The real image type, so browsers display the file correctly.
      blobHTTPHeaders: { blobContentType: image.contentType },
      metadata: image.metadata,
    });
    return { blobName, url: blob.url };
  } catch (err) {
    throw new AppError('STORAGE_UNAVAILABLE', undefined, { cause: err });
  }
}
