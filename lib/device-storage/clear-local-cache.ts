import { clearAssetPool } from '@/lib/media/asset-pool';
import { clearPendingMediaAllocations } from '@/lib/media/pending-media-allocations';

import { clearDeviceStorage } from './database';

/**
 * Clear what this browser keeps for itself: the device-local database (media
 * and narration cache, course thumbnails, undo history, voice profiles) and the
 * in-memory asset client. Courses, chat history, learner progress and media on
 * the server are durable user data and are not touched.
 */
export async function clearLocalCache(): Promise<void> {
  clearPendingMediaAllocations();
  await clearAssetPool();
  await clearDeviceStorage();
}

/** `localStorage.clear()`; nothing in it is kept for later imports any more. */
export function clearDeviceLocalStorage(storage: Storage = localStorage): void {
  storage.clear();
}
