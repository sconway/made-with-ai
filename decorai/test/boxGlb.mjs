/** A plain box as a GLB, like the ones TRELLIS makes but with no picture on it. */
export function boxGlb([w, h, d] = [1, 1, 1]) {
  const pos = new Float32Array([0, 1, 2, 3, 4, 5, 6, 7].flatMap((i) => [(i & 1 ? 0.5 : -0.5) * w, (i & 2 ? 0.5 : -0.5) * h, (i & 4 ? 0.5 : -0.5) * d]));
  const idx = new Uint32Array([0, 1, 3, 0, 3, 2, 4, 6, 7, 4, 7, 5, 0, 4, 5, 0, 5, 1, 2, 3, 7, 2, 7, 6, 0, 2, 6, 0, 6, 4, 1, 5, 7, 1, 7, 3]);
  const bin = Buffer.concat([Buffer.from(idx.buffer), Buffer.from(pos.buffer)]);
  let json = JSON.stringify({
    asset: { version: '2.0' }, meshes: [{ primitives: [{ attributes: { POSITION: 1 }, indices: 0 }] }],
    accessors: [{ componentType: 5125, type: 'SCALAR', bufferView: 0, count: 36 }, { componentType: 5126, type: 'VEC3', bufferView: 1, count: 8 }],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: 144 }, { buffer: 0, byteOffset: 144, byteLength: 96 }], buffers: [{ byteLength: 240 }],
  });
  json += ' '.repeat((4 - (json.length % 4)) % 4);
  const head = Buffer.alloc(20), mid = Buffer.alloc(8);
  head.write('glTF', 0, 'latin1'); head.writeUInt32LE(2, 4); head.writeUInt32LE(28 + json.length + bin.length, 8);
  head.writeUInt32LE(json.length, 12); head.write('JSON', 16, 'latin1');
  mid.writeUInt32LE(bin.length, 0); mid.write('BIN\0', 4, 'latin1');
  return Buffer.concat([head, Buffer.from(json), mid, bin]);
}
