/**
 * The images a premium edit (/openai/image-edit) sends to OpenAI: the room,
 * and for "Your photo" (src/referenceStyle.js) the room whose look to match,
 * second. One image goes as the `image` field; two go as `image[]`, which is
 * how the edits endpoint takes several.
 *
 * Unit-tested in test/unit/editImages.test.mjs.
 */

/**
 * Split an image data URL (or bare base64) into bytes, type and a file name.
 * @param {string} value
 * @param {string} name file name without extension
 */
export function decodeImage(value, name) {
    const match = String(value).match(/^data:(image\/[a-zA-Z+.-]+);base64,(.*)$/s);
    const mime = match ? match[1] : 'image/png';
    const b64 = match ? match[2] : String(value);
    const ext = mime.includes('jpeg') ? 'jpg' : mime.split('/')[1] || 'png';
    return { buf: Buffer.from(b64, 'base64'), mime, filename: `${name}.${ext}` };
}

/**
 * @param {string} imageBase64 the room
 * @param {string|undefined} referenceBase64 "Your photo", if any
 * @returns {{ field: 'image'|'image[]', images: Array<{ buf: Buffer, mime: string, filename: string }> }|{ error: string }}
 */
export function editImageParts(imageBase64, referenceBase64) {
    const room = decodeImage(imageBase64, 'input');
    if (referenceBase64 === undefined || referenceBase64 === null || referenceBase64 === '') {
        return { field: 'image', images: [room] };
    }
    // Only an image data URL: this field is never a URL to fetch.
    if (typeof referenceBase64 !== 'string' || !/^data:image\/[a-zA-Z+.-]+;base64,/.test(referenceBase64)) {
        return { error: 'referenceBase64 must be an image data URL' };
    }
    return { field: 'image[]', images: [room, decodeImage(referenceBase64, 'reference')] };
}
