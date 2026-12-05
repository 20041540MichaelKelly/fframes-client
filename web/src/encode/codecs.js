// @ts-check
/**
 * H.264 codec negotiation.
 *
 * The original scaffold hard-coded `avc1.640028` (High@4.0) and probed it at
 * 1920×1080 even when exporting 1080×1920 — which happens to pass, but 4K or
 * 60 fps exports would be rejected. Here the level is derived from the actual
 * frame size and rate (ITU-T H.264 Table A-1), then hardware → software is
 * probed for each candidate profile.
 */

/** [level_idc, MaxFS (macroblocks), MaxMBPS (macroblocks/s)] */
const LEVELS = /** @type {const} */ ([
  [0x1f, 3600, 108000], // 3.1
  [0x20, 5120, 216000], // 3.2
  [0x28, 8192, 245760], // 4.0
  [0x2a, 8704, 522240], // 4.2
  [0x32, 22080, 589824], // 5.0
  [0x33, 36864, 983040], // 5.1
  [0x34, 36864, 2073600], // 5.2
]);

const PROFILES = /** @type {const} */ ([
  ['64', 'High'],
  ['4d', 'Main'],
  ['42', 'Baseline'],
]);

/** Smallest H.264 level that fits the stream. @param {number} w @param {number} h @param {number} fps */
export function levelFor(w, h, fps) {
  const mbs = Math.ceil(w / 16) * Math.ceil(h / 16);
  const mbps = mbs * fps;
  const hit = LEVELS.find(([, fs, rate]) => mbs <= fs && mbps <= rate);
  return (hit ?? LEVELS[LEVELS.length - 1])[0];
}

/** Candidate codec strings, best first. */
export function h264Candidates(/** @type {number} */ w, /** @type {number} */ h, /** @type {number} */ fps) {
  const lvl = levelFor(w, h, fps).toString(16).padStart(2, '0');
  // Baseline uses constraint flags 0xE0 (constrained baseline), others 0x00.
  return PROFILES.map(([p, name]) => ({ codec: `avc1.${p}${p === '42' ? 'e0' : '00'}${lvl}`, profile: name }));
}

/** Bits/pixel/frame for quality presets → bitrate. */
export const QUALITY = { standard: 0.07, high: 0.12, max: 0.2 };

/** @param {number} w @param {number} h @param {number} fps @param {keyof typeof QUALITY} q */
export const bitrateFor = (w, h, fps, q = 'high') =>
  Math.round(Math.min(80e6, Math.max(1e6, w * h * fps * QUALITY[q])));

/**
 * Find a supported encoder config. Returns null if this browser can't encode H.264.
 * @param {{width: number, height: number, fps: number, bitrate: number}} o
 * @returns {Promise<{config: VideoEncoderConfig, acceleration: 'hardware'|'software', profile: string} | null>}
 */
export async function negotiateH264({ width, height, fps, bitrate }) {
  if (typeof VideoEncoder === 'undefined') return null;
  for (const { codec, profile } of h264Candidates(width, height, fps)) {
    for (const hw of /** @type {const} */ (['prefer-hardware', 'prefer-software'])) {
      /** @type {VideoEncoderConfig} */
      const config = {
        codec, width, height, bitrate, framerate: fps,
        hardwareAcceleration: hw, avc: { format: 'avc' }, latencyMode: 'quality',
      };
      try {
        const res = await VideoEncoder.isConfigSupported(config);
        if (res.supported) {
          return { config: res.config ?? config, acceleration: hw === 'prefer-hardware' ? 'hardware' : 'software', profile };
        }
      } catch { /* invalid for this UA — try next */ }
    }
  }
  return null;
}
