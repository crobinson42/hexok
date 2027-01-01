/** The body, or null when it is larger than `limit` bytes. */
export async function bodyWithin(
  message: Pick<Request | Response, 'body'>,
  limit: number,
): Promise<Buffer<ArrayBuffer> | null> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  if (message.body !== null)
    for await (const chunk of message.body as unknown as AsyncIterable<Uint8Array>) {
      size += chunk.length;
      if (size > limit) return null;
      chunks.push(chunk);
    }
  return Buffer.concat(chunks);
}
