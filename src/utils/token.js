// Qwen tokens arrive from odd places: a page read, a saved file, a shell paste.
// The app also appends a human-readable footer to every browser result
// (`  tab_id: 0`), so a token read through the transport can carry junk that
// makes `fetch` reject the Authorization header outright.
const TAB_FOOTER = /\s*tab_id:\s*-?\d+\s*$/i;

export function cleanToken(value) {
    let text = String(value == null ? '' : value).trim();
    if (!text) return '';
    if (/^["']/.test(text)) text = text.replace(/^["']+|["']+$/g, '');
    if (/^bearer\s+/i.test(text)) text = text.replace(/^bearer\s+/i, '');
    text = text.replace(TAB_FOOTER, '');
    // A credential never contains whitespace, newlines or control characters.
    text = text.replace(/[\s\u0000-\u001f\u007f]+/g, '');
    return text;
}

export function isValidToken(value) {
    const token = cleanToken(value);
    if (token.length < 20) return false;
    return /^[\x21-\x7e]+$/.test(token);
}
