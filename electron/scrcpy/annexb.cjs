/**
 * annexb.cjs — incremental Annex B H.264 parser for `adb exec-out screenrecord`
 *
 * `screenrecord --output-format=h264 -` streams raw Annex B NAL units without
 * any frame container/timestamps. WebCodecs needs one EncodedVideoChunk per
 * access unit, so we group NALs into frames:
 *   - SPS (7) / PPS (8) are collected and emitted once as a `config` packet
 *     (same shape as scrcpy's config packet);
 *   - a VCL NAL (1/5) whose slice header starts with first_mb_in_slice == 0
 *     (ue(v) code '1' -> MSB set) starts a new access unit;
 *   - every frame gets a monotonically increasing synthetic PTS (microseconds).
 *
 * Baseline profile output from Android's hardware encoder has no B-frames, so
 * decode order == presentation order and grouping by first_mb_in_slice is safe.
 */
'use strict';

const START_CODE = Buffer.from([0x00, 0x00, 0x01]);

function headerOffset(nal) {
  if (!nal || nal.length < 3) return -1;
  if (nal[0] === 0 && nal[1] === 0 && nal[2] === 0 && nal[3] === 1) return 4;
  if (nal[0] === 0 && nal[1] === 0 && nal[2] === 1) return 3;
  return -1;
}

function nalType(nal) {
  const off = headerOffset(nal);
  if (off < 0 || nal.length <= off) return -1;
  return nal[off] & 0x1f;
}

function isVclType(type) {
  return type === 1 || type === 5;
}

/**
 * True when a VCL NAL starts a new access unit: first_mb_in_slice == 0.
 * The slice header begins right after the NAL header byte; ue(v) for 0 is a
 * single '1' bit, so the MSB of the first payload byte must be set.
 */
function isFirstSliceOfFrame(nal) {
  const off = headerOffset(nal);
  if (off < 0 || nal.length <= off + 1) return false;
  return (nal[off + 1] & 0x80) !== 0;
}

class AnnexBParser {
  constructor({ onConfig, onFrame } = {}) {
    this.onConfig = typeof onConfig === 'function' ? onConfig : () => {};
    this.onFrame = typeof onFrame === 'function' ? onFrame : () => {};
    this.buf = Buffer.alloc(0);
    this.current = [];
    this.hasVcl = false;
    this.hasKeyframe = false;
    this.sps = null;
    this.pps = null;
    this.lastConfig = null;
    this.lastPts = 0;
  }

  push(chunk) {
    if (!chunk || !chunk.length) return;
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    this.buf = this.buf.length ? Buffer.concat([this.buf, buf]) : Buffer.from(buf);
    this._drain();
  }

  _drain() {
    let start = this.buf.indexOf(START_CODE);
    if (start === -1) {
      // Keep the last 2 bytes in case a start code is split across chunks.
      if (this.buf.length > 2) this.buf = this.buf.subarray(this.buf.length - 2);
      return;
    }
    let pos = start;
    for (;;) {
      const next = this.buf.indexOf(START_CODE, pos + 3);
      if (next === -1) break;
      let end = next;
      // Trim trailing zero bytes (padding / leading zero of a 4-byte start code).
      while (end > pos + 3 && this.buf[end - 1] === 0) end--;
      this._pushNal(Buffer.from(this.buf.subarray(pos, end)));
      pos = next;
    }
    if (pos > 0) this.buf = this.buf.subarray(pos);
  }

  _pushNal(nal) {
    const type = nalType(nal);
    if (type === 7) {
      this.sps = nal;
      this._maybeEmitConfig();
      return;
    }
    if (type === 8) {
      this.pps = nal;
      this._maybeEmitConfig();
      return;
    }
    if (type === 9) { // access unit delimiter
      if (this.hasVcl) this._finishFrame();
      return;
    }
    if (isVclType(type)) {
      if (this.hasVcl && isFirstSliceOfFrame(nal)) this._finishFrame();
      this.current.push(nal);
      this.hasVcl = true;
      if (type === 5) this.hasKeyframe = true;
      return;
    }
    // SEI / filler / other non-VCL NALs belong to the current access unit.
    if (this.hasVcl || this.current.length) this.current.push(nal);
  }

  _maybeEmitConfig() {
    if (!this.sps || !this.pps) return;
    const cfg = Buffer.concat([this.sps, this.pps]);
    if (this.lastConfig && this.lastConfig.equals(cfg)) return;
    this.lastConfig = cfg;
    this.onConfig(cfg);
  }

  _finishFrame() {
    if (!this.current.length) return;
    const data = Buffer.concat(this.current);
    const keyframe = this.hasKeyframe;
    this.current = [];
    this.hasVcl = false;
    this.hasKeyframe = false;
    const nowUs = Date.now() * 1000;
    this.lastPts = Math.max(this.lastPts + 1, nowUs);
    this.onFrame({ data, keyframe, pts: this.lastPts });
  }

  /** Flush the last buffered access unit (call when the stream ends). */
  flush() {
    const start = this.buf.indexOf(START_CODE);
    if (start !== -1) {
      let end = this.buf.length;
      while (end > start + 3 && this.buf[end - 1] === 0) end--;
      this._pushNal(Buffer.from(this.buf.subarray(start, end)));
    }
    this.buf = Buffer.alloc(0);
    this._finishFrame();
  }
}

module.exports = {
  AnnexBParser,
  headerOffset,
  nalType,
  isFirstSliceOfFrame,
  isVclType,
};
