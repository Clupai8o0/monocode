// Section 4: type (1) | connection (4) | payload. Big-endian. No Cloudflare types.

export const TYPE_OPEN = 1;
export const TYPE_DATA = 2;
export const TYPE_CLOSE = 3;

export const FRAME_BYTES = 5;
export const MAX_RECORD_BYTES = 32800;
export const MAX_FRAME_BYTES = FRAME_BYTES + MAX_RECORD_BYTES;
export const MAX_PHONES = 16;

export const CLOSE_NORMAL = 1000;
export const CLOSE_BROKEN = 4400;
export const CLOSE_UNKNOWN_PHONE = 4401;
export const CLOSE_CODE_USED = 4403;
export const CLOSE_NO_MACHINE = 4404;
export const CLOSE_SILENT = 4408;
export const CLOSE_REPLACED = 4409;
export const CLOSE_MACHINE_LEFT = 4410;
export const CLOSE_TOO_LARGE = 4413;
export const CLOSE_BUSY = 4429;

export const CLOSE_CODE_MIN = 4000;
export const CLOSE_CODE_MAX = 4999;

export type Frame = {
  type: number;
  connection: number;
  payload: Uint8Array;
};

export function encodeFrame(type: number, connection: number, payload: Uint8Array): Uint8Array {
  const out = new Uint8Array(FRAME_BYTES + payload.byteLength);
  const view = new DataView(out.buffer);
  view.setUint8(0, type);
  view.setUint32(1, connection >>> 0);
  out.set(payload, FRAME_BYTES);
  return out;
}

export function decodeFrame(bytes: Uint8Array): Frame | null {
  if (bytes.byteLength < FRAME_BYTES) {
    return null;
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const payload = new Uint8Array(bytes.byteLength - FRAME_BYTES);
  payload.set(bytes.subarray(FRAME_BYTES));
  return {
    type: view.getUint8(0),
    connection: view.getUint32(1),
    payload,
  };
}

export function closeCodeBytes(code: number): Uint8Array {
  return Uint8Array.of((code >>> 8) & 0xff, code & 0xff);
}
