import { describe, expect, it } from 'vitest';

import { MAX_PROVIDER_MEDIA_BYTES, readResponseBodyWithLimit } from '@/lib/media/bounded-download';

/** A response whose body streams `chunkCount` chunks of `chunkSize` bytes. */
function streamedResponse(chunkCount: number, chunkSize: number, contentType = 'video/mp4') {
  let sent = 0;
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (sent >= chunkCount) {
        controller.close();
        return;
      }
      sent += 1;
      controller.enqueue(new Uint8Array(chunkSize));
    },
  });
  return new Response(stream, { status: 200, headers: { 'content-type': contentType } });
}

/** Tracks whether the body was cancelled, so a refused download must not hold the stream. */
function cancellableStreamedResponse(chunkCount: number, chunkSize: number) {
  let cancelled = false;
  let sent = 0;
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (sent >= chunkCount) {
        controller.close();
        return;
      }
      sent += 1;
      controller.enqueue(new Uint8Array(chunkSize));
    },
    cancel() {
      cancelled = true;
    },
  });
  const response = new Response(stream, {
    status: 200,
    headers: { 'content-type': 'video/mp4' },
  });
  return { response, wasCancelled: () => cancelled };
}

describe('readResponseBodyWithLimit', () => {
  it('returns the bytes of a response within the limit', async () => {
    const { response } = cancellableStreamedResponse(3, 4);

    const bytes = await readResponseBodyWithLimit(response, { maxBytes: 100 });

    expect(bytes.byteLength).toBe(12);
  });

  it('rejects a declared content-length over the limit before reading a byte', async () => {
    // A null body plus an over-limit declared length: the fast reject must fire
    // on the header alone, with no body to buffer.
    const response = new Response(null, {
      status: 200,
      headers: { 'content-type': 'video/mp4', 'content-length': '101' },
    });
    expect(response.body).toBeNull();

    await expect(
      readResponseBodyWithLimit(response, { maxBytes: 100, label: 'clip download' }),
    ).rejects.toThrow('clip download: Download exceeded the 100-byte response limit');
  });

  it('keeps the unlabeled message shape for existing server callers', async () => {
    const response = new Response(null, {
      status: 200,
      headers: { 'content-type': 'video/mp4', 'content-length': '101' },
    });

    await expect(readResponseBodyWithLimit(response, { maxBytes: 100 })).rejects.toThrow(
      'Download exceeded the 100-byte response limit',
    );
  });

  it('cuts off a body that streams past the limit and cancels the stream', async () => {
    const { response, wasCancelled } = cancellableStreamedResponse(50, 10);

    await expect(
      readResponseBodyWithLimit(response, { maxBytes: 100, label: 'clip download' }),
    ).rejects.toThrow('clip download: Download exceeded the 100-byte response limit');
    expect(wasCancelled()).toBe(true);
  });

  it('rejects a body with no content-length that grows past the limit', async () => {
    const response = streamedResponse(20, 10);
    expect(response.headers.get('content-length')).toBeNull();

    await expect(readResponseBodyWithLimit(response, { maxBytes: 64 })).rejects.toThrow(
      'Download exceeded the 64-byte response limit',
    );
  });

  it('caps provider media at the generated-video budget, not lower', () => {
    // A clip the persist path accepts (MAX_GENERATED_VIDEO_BYTES) must not be
    // refused one step earlier at the adapter download.
    expect(MAX_PROVIDER_MEDIA_BYTES).toBe(200 * 1024 * 1024);
  });
});
