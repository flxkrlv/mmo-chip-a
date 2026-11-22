/**
 * QOI decode worker. Receives an ArrayBuffer (transferred, zero-copy), decodes
 * it through the shared codec and answers with an ImageBitmap (also
 * transferred) so the main thread never touches raw pixels.
 */
import { decodeQoi } from "shared/qoi";

interface DecodeRequest {
  id: number;
  buffer: ArrayBuffer;
}

interface DecodeSuccess {
  id: number;
  ok: true;
  width: number;
  height: number;
  bitmap?: ImageBitmap;
  /** Fallback when `createImageBitmap` is unavailable in this worker. */
  data?: ArrayBuffer;
}

interface DecodeFailure {
  id: number;
  ok: false;
  error: string;
}

const ctx = self as unknown as {
  postMessage(message: DecodeSuccess | DecodeFailure, transfer?: Transferable[]): void;
  onmessage: ((event: MessageEvent<DecodeRequest>) => void) | null;
};

ctx.onmessage = (event) => {
  const { id, buffer } = event.data;
  try {
    const decoded = decodeQoi(new Uint8Array(buffer));
    // A copy with a plain ArrayBuffer backing keeps ImageData/transfer types happy.
    const pixels = new Uint8ClampedArray(decoded.data.byteLength);
    pixels.set(decoded.data);
    const image = new ImageData(pixels, decoded.width, decoded.height);
    createImageBitmap(image)
      .then((bitmap) => {
        ctx.postMessage(
          { id, ok: true, width: decoded.width, height: decoded.height, bitmap },
          [bitmap]
        );
      })
      .catch(() => {
        // Old worker runtimes without createImageBitmap: ship the raw RGBA.
        ctx.postMessage(
          {
            id,
            ok: true,
            width: decoded.width,
            height: decoded.height,
            data: pixels.buffer
          },
          [pixels.buffer]
        );
      });
  } catch (error) {
    ctx.postMessage({ id, ok: false, error: String((error as Error)?.message ?? error) });
  }
};
