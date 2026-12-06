// @ts-check
/**
 * Frame → WebCodecs → MP4 pipeline. Context-agnostic: runs inside the export
 * worker (normal path) or on the main thread (fallback), because it only needs
 * a function that draws frame i onto a canvas it can wrap in a VideoFrame.
 */
import { Mp4Muxer } from './mp4-muxer.js';
import { negotiateH264 } from './codecs.js';

export class CancelledError extends Error {
  constructor() { super('Export cancelled'); this.name = 'CancelledError'; }
}

/**
 * @typedef {Object} EncodeOptions
 * @property {number} width
 * @property {number} height
 * @property {number} fps
 * @property {number} frameCount
 * @property {number} bitrate
 * @property {(i: number) => (HTMLCanvasElement | OffscreenCanvas | ImageBitmap) | Promise<HTMLCanvasElement | OffscreenCanvas | ImageBitmap>} drawFrame
 *   Returned ImageBitmaps are closed by the pipeline once encoded.
 * @property {(p: {frame: number, total: number, fps: number}) => void} [onProgress]
 * @property {() => boolean} [isCancelled]
 */

/**
 * @typedef {Object} EncodeResult
 * @property {Uint8Array} bytes
 * @property {string} codec
 * @property {'hardware'|'software'} acceleration
 * @property {string} profile
 * @property {number} elapsedMs
 */

/** @param {EncodeOptions} o @returns {Promise<EncodeResult>} */
export async function encodeMp4(o) {
  const { width, height, fps, frameCount, bitrate, drawFrame, onProgress, isCancelled = () => false } = o;
  const negotiated = await negotiateH264({ width, height, fps, bitrate });
  if (!negotiated) throw new Error('H.264 encoding is not available in this browser');

  const t0 = performance.now();
  const muxer = new Mp4Muxer({ width, height });
  /** @type {unknown} */ let failure = null;
  const encoder = new VideoEncoder({
    output: (chunk, meta) => muxer.addChunk(chunk, meta),
    error: (e) => { failure = e; },
  });
  encoder.configure(negotiated.config);

  const frameUs = 1e6 / fps;
  const gop = Math.max(1, Math.round(fps * 2)); // keyframe every 2s: seekable, still compact
  let lastReport = 0;

  try {
    for (let i = 0; i < frameCount; i++) {
      if (isCancelled()) throw new CancelledError();
      if (failure) throw failure;
      const source = await drawFrame(i);
      const frame = new VideoFrame(source, { timestamp: Math.round(i * frameUs), duration: Math.round(frameUs) });
      encoder.encode(frame, { keyFrame: i % gop === 0 });
      frame.close();
      if (typeof ImageBitmap !== 'undefined' && source instanceof ImageBitmap) source.close();

      // Backpressure: don't let the encoder queue (and memory) grow unbounded.
      while (encoder.encodeQueueSize > 4) {
        await new Promise((r) => encoder.addEventListener('dequeue', r, { once: true }));
      }
      const now = performance.now();
      if (onProgress && (now - lastReport > 100 || i === frameCount - 1)) {
        lastReport = now;
        onProgress({ frame: i + 1, total: frameCount, fps: ((i + 1) * 1000) / Math.max(1, now - t0) });
      }
    }
    await encoder.flush();
  } finally {
    if (encoder.state !== 'closed') encoder.close();
  }
  if (failure) throw failure;

  return {
    bytes: muxer.finalize(),
    codec: String(negotiated.config.codec),
    acceleration: negotiated.acceleration,
    profile: negotiated.profile,
    elapsedMs: performance.now() - t0,
  };
}
