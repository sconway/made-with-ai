/**
 * The pixel size of a JPEG, PNG or WebP, read from its header (no decoding).
 * Used where a vision model is told the photo's size so it can answer in
 * pixels (POST /api/shop/pieces). Unit-tested in test/unit/imageSize.test.mjs.
 *
 * @param {Uint8Array} bytes
 * @returns {{ width: number, height: number }|null}  null when it can't tell
 */
export function imageSize(bytes) {
    if (!bytes || bytes.length < 24) return null;
    const u16be = (i) => (bytes[i] << 8) | bytes[i + 1];
    const u16le = (i) => bytes[i] | (bytes[i + 1] << 8);
    const u24le = (i) => bytes[i] | (bytes[i + 1] << 8) | (bytes[i + 2] << 16);
    const u32be = (i) => ((bytes[i] << 24) >>> 0) + (bytes[i + 1] << 16) + (bytes[i + 2] << 8) + bytes[i + 3];
    const ok = (width, height) => (width > 0 && height > 0 ? { width, height } : null);

    // PNG: the IHDR chunk comes first.
    if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
        return ok(u32be(16), u32be(20));
    }

    // JPEG: walk the segments to the first frame header (SOF0–SOF15, except
    // DHT C4, JPG C8 and DAC CC, which share the range).
    if (bytes[0] === 0xff && bytes[1] === 0xd8) {
        let i = 2;
        while (i + 9 < bytes.length) {
            if (bytes[i] !== 0xff) return null;
            const marker = bytes[i + 1];
            if (marker === 0xff) { i += 1; continue; }            // fill byte
            if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { i += 2; continue; }
            if (marker === 0xd9 || marker === 0xda) return null;  // end, or image data before any frame
            const length = u16be(i + 2);
            if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
                return ok(u16be(i + 7), u16be(i + 5));
            }
            i += 2 + length;
        }
        return null;
    }

    // WebP: RIFF....WEBP, then a VP8, VP8L or VP8X chunk.
    if (bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46
        && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50 && bytes.length >= 30) {
        const chunk = String.fromCharCode(bytes[12], bytes[13], bytes[14], bytes[15]);
        if (chunk === 'VP8 ') return ok(u16le(26) & 0x3fff, u16le(28) & 0x3fff);
        if (chunk === 'VP8L') {
            const b = bytes.subarray(21, 25);
            return ok(1 + (((b[1] & 0x3f) << 8) | b[0]), 1 + (((b[3] & 0x0f) << 10) | (b[2] << 2) | ((b[1] & 0xc0) >> 6)));
        }
        if (chunk === 'VP8X') return ok(1 + u24le(24), 1 + u24le(27));
    }
    return null;
}
