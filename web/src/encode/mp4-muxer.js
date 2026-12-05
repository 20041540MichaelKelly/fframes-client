// @ts-check
/**
 * Minimal, dependency-free ISO-BMFF (MP4) muxer for one H.264 video track.
 *
 * Writes a "fast start" file — ftyp · moov · mdat — so players can begin
 * before the whole file downloads. All samples go in a single chunk, which
 * keeps the sample tables tiny (one stsc entry, one stco offset).
 *
 * Input is exactly what WebCodecs gives you: EncodedVideoChunk-like objects
 * plus the AVCDecoderConfigurationRecord from `metadata.decoderConfig.description`.
 * It is pure (no DOM), so it runs in workers and in Node tests.
 */

/**
 * @typedef {Object} Sample
 * @property {Uint8Array} data       AVCC (length-prefixed) access unit
 * @property {number} timestamp      presentation time, microseconds
 * @property {number} duration       microseconds
 * @property {boolean} key
 */

const TIMESCALE = 90_000; // standard video timescale; exact for 24/25/30/50/60 fps

export class Mp4Muxer {
  /** @param {{width: number, height: number}} opts */
  constructor({ width, height }) {
    this.width = width;
    this.height = height;
    /** @type {Sample[]} */ this.samples = [];
    /** @type {Uint8Array | null} */ this.avcC = null;
  }

  /**
   * @param {{type: string, timestamp: number, duration: number | null, byteLength: number, copyTo(dst: Uint8Array): void}} chunk
   * @param {{decoderConfig?: {description?: AllowSharedBufferSource}}} [meta]
   */
  addChunk(chunk, meta) {
    const desc = meta?.decoderConfig?.description;
    if (desc && !this.avcC) {
      this.avcC = ArrayBuffer.isView(desc)
        ? new Uint8Array(desc.buffer.slice(desc.byteOffset, desc.byteOffset + desc.byteLength))
        : new Uint8Array(/** @type {ArrayBuffer} */ (desc).slice(0));
    }
    const data = new Uint8Array(chunk.byteLength);
    chunk.copyTo(data);
    this.samples.push({ data, timestamp: chunk.timestamp, duration: chunk.duration ?? 0, key: chunk.type === 'key' });
  }

  /** @returns {Uint8Array} the complete .mp4 file */
  finalize() {
    if (!this.avcC) throw new Error('Mp4Muxer: no AVC decoder config received (is the encoder outputting avc format?)');
    if (!this.samples.length) throw new Error('Mp4Muxer: no samples');
    const s = this.samples;
    const ts = (/** @type {number} */ us) => Math.round((us * TIMESCALE) / 1e6);

    // Decode order = arrival order. DTS are evenly spaced; CTS come from timestamps.
    const defaultDur = ts(s[0].duration) || ts(s.length > 1 ? s[1].timestamp - s[0].timestamp : 33_333);
    const durations = s.map((x, i) => (i + 1 < s.length ? ts(s[i + 1].timestamp) - ts(x.timestamp) : ts(x.duration) || defaultDur));
    const monotonic = s.every((x, i) => i === 0 || x.timestamp > s[i - 1].timestamp);
    const sampleDur = monotonic ? durations : s.map(() => defaultDur);
    const totalDur = sampleDur.reduce((a, b) => a + b, 0);

    const ftyp = box('ftyp', str4('isom'), u32(0x200), str4('isom'), str4('iso2'), str4('avc1'), str4('mp41'));
    const mdatPayload = concat(s.map((x) => x.data));

    // moov size doesn't depend on the offset value (fixed-width stco), so build twice.
    const build = (/** @type {number} */ offset) => this.moov(sampleDur, totalDur, offset, monotonic);
    const moovLen = build(0).length;
    const moov = build(ftyp.length + moovLen + 8);
    const mdat = concat([u32(mdatPayload.length + 8), str4('mdat'), mdatPayload]);
    return concat([ftyp, moov, mdat]);
  }

  /** @param {number[]} sampleDur @param {number} totalDur @param {number} chunkOffset @param {boolean} monotonic */
  moov(sampleDur, totalDur, chunkOffset, monotonic) {
    const s = this.samples;
    const { width: w, height: h } = this;
    const matrix = [0x10000, 0, 0, 0, 0x10000, 0, 0, 0, 0x40000000].map(u32);

    const mvhd = fullBox('mvhd', 0, 0, u32(0), u32(0), u32(TIMESCALE), u32(totalDur), u32(0x10000), u16(0x100),
      zeros(10), ...matrix, zeros(24), u32(2));
    const tkhd = fullBox('tkhd', 0, 3, u32(0), u32(0), u32(1), u32(0), u32(totalDur), zeros(8), u16(0), u16(0),
      u16(0), u16(0), ...matrix, u32(w << 16), u32(h << 16));
    const mdhd = fullBox('mdhd', 0, 0, u32(0), u32(0), u32(TIMESCALE), u32(totalDur), u16(0x55c4), u16(0));
    const hdlr = fullBox('hdlr', 0, 0, u32(0), str4('vide'), zeros(12), ascii('fframes video\0'));
    const vmhd = fullBox('vmhd', 0, 1, zeros(8));
    const dinf = box('dinf', fullBox('dref', 0, 0, u32(1), fullBox('url ', 0, 1)));

    const avc1 = box('avc1', zeros(6), u16(1), zeros(16), u16(w), u16(h), u32(0x480000), u32(0x480000), u32(0),
      u16(1), zeros(32), u16(0x18), u16(0xffff), box('avcC', /** @type {Uint8Array} */ (this.avcC)),
      box('pasp', u32(1), u32(1)));
    const stsd = fullBox('stsd', 0, 0, u32(1), avc1);

    // stts: run-length encode durations.
    const runs = [];
    for (const d of sampleDur) {
      const last = runs[runs.length - 1];
      if (last && last[1] === d) last[0]++;
      else runs.push([1, d]);
    }
    const stts = fullBox('stts', 0, 0, u32(runs.length), ...runs.flatMap(([c, d]) => [u32(c), u32(d)]));

    const keys = s.map((x, i) => (x.key ? i + 1 : 0)).filter(Boolean);
    const stss = keys.length === s.length ? null : fullBox('stss', 0, 0, u32(keys.length), ...keys.map(u32));
    const stsc = fullBox('stsc', 0, 0, u32(1), u32(1), u32(s.length), u32(1));
    const stsz = fullBox('stsz', 0, 0, u32(0), u32(s.length), ...s.map((x) => u32(x.data.length)));
    const stco = fullBox('stco', 0, 0, u32(1), u32(chunkOffset));

    // ctts only if the encoder reordered frames (B-frames).
    let ctts = null;
    if (!monotonic) {
      const t0 = Math.min(...s.map((x) => x.timestamp));
      let dts = 0;
      const offs = s.map((x, i) => {
        const o = Math.round(((x.timestamp - t0) * TIMESCALE) / 1e6) - dts;
        dts += sampleDur[i];
        return o;
      });
      ctts = fullBox('ctts', 1, 0, u32(offs.length), ...offs.flatMap((o) => [u32(1), u32(o >>> 0)]));
    }

    const stbl = box('stbl', ...[stsd, stts, ctts, stss, stsc, stsz, stco].filter(nonNull));
    const minf = box('minf', vmhd, dinf, stbl);
    const mdia = box('mdia', mdhd, hdlr, minf);
    const trak = box('trak', tkhd, mdia);
    return box('moov', mvhd, trak);
  }
}

// ───────────── byte helpers ─────────────
/** @template T @param {T | null} x @returns {x is T} */
const nonNull = (x) => x !== null;
const u32 = (/** @type {number} */ v) => new Uint8Array([(v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255]);
const u16 = (/** @type {number} */ v) => new Uint8Array([(v >>> 8) & 255, v & 255]);
const zeros = (/** @type {number} */ len) => new Uint8Array(len);
const ascii = (/** @type {string} */ s) => new Uint8Array([...s].map((c) => c.charCodeAt(0) & 255));
const str4 = (/** @type {string} */ s) => ascii(s.padEnd(4, ' ').slice(0, 4));

/** @param {Uint8Array[]} parts */
export function concat(parts) {
  let len = 0;
  for (const p of parts) len += p.length;
  const out = new Uint8Array(len);
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

/** @param {string} type @param {...Uint8Array} payload */
export function box(type, ...payload) {
  const body = concat(payload);
  return concat([u32(body.length + 8), str4(type), body]);
}

/** @param {string} type @param {number} version @param {number} flags @param {...Uint8Array} payload */
export function fullBox(type, version, flags, ...payload) {
  return box(type, new Uint8Array([version, (flags >> 16) & 255, (flags >> 8) & 255, flags & 255]), ...payload);
}

/**
 * Walk top-level (or nested) boxes — used by tests and the self-check after export.
 * @param {Uint8Array} buf @param {number} [start] @param {number} [end]
 * @returns {{type: string, offset: number, size: number}[]}
 */
export function parseBoxes(buf, start = 0, end = buf.length) {
  const out = [];
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let o = start;
  while (o + 8 <= end) {
    const size = dv.getUint32(o);
    const type = String.fromCharCode(buf[o + 4], buf[o + 5], buf[o + 6], buf[o + 7]);
    if (size < 8 || o + size > end) break;
    out.push({ type, offset: o, size });
    o += size;
  }
  return out;
}
