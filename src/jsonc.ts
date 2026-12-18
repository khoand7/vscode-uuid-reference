/**
 * Tiny, dependency-free JSONC reader: accepts `//` and `/* *\/` comments and
 * trailing commas so hand-edited files don't break on small mistakes.
 * Pure module (no `vscode` import) so it can be unit-tested with plain Node.
 */

export interface JsoncResult {
    value: unknown;
    /** True when the text contained comments (they are lost if the file is rewritten). */
    hadComments: boolean;
}

/**
 * Replace comments and trailing commas with spaces. Newlines are preserved so
 * `JSON.parse` error positions still point at the right line.
 */
export function stripJsonc(text: string): { text: string; hadComments: boolean } {
    let out = '';
    let hadComments = false;
    let inString = false;
    let i = 0;
    const n = text.length;

    // Pass 1: comments.
    while (i < n) {
        const ch = text[i];
        if (inString) {
            out += ch;
            if (ch === '\\' && i + 1 < n) {
                out += text[i + 1];
                i += 2;
                continue;
            }
            if (ch === '"') {
                inString = false;
            }
            i++;
            continue;
        }
        if (ch === '"') {
            inString = true;
            out += ch;
            i++;
            continue;
        }
        if (ch === '/' && text[i + 1] === '/') {
            hadComments = true;
            while (i < n && text[i] !== '\n' && text[i] !== '\r') {
                out += ' ';
                i++;
            }
            continue;
        }
        if (ch === '/' && text[i + 1] === '*') {
            hadComments = true;
            out += '  ';
            i += 2;
            while (i < n && !(text[i] === '*' && text[i + 1] === '/')) {
                out += text[i] === '\n' || text[i] === '\r' ? text[i] : ' ';
                i++;
            }
            if (i < n) {
                out += '  ';
                i += 2;
            }
            continue;
        }
        out += ch;
        i++;
    }

    // Pass 2: trailing commas (`,` followed only by whitespace before `}` or `]`).
    const chars = out.split('');
    inString = false;
    for (let j = 0; j < chars.length; j++) {
        const ch = chars[j];
        if (inString) {
            if (ch === '\\') {
                j++;
            } else if (ch === '"') {
                inString = false;
            }
            continue;
        }
        if (ch === '"') {
            inString = true;
        } else if (ch === ',') {
            let k = j + 1;
            while (k < chars.length && /\s/.test(chars[k])) {
                k++;
            }
            if (k < chars.length && (chars[k] === '}' || chars[k] === ']')) {
                chars[j] = ' ';
            }
        }
    }

    return { text: chars.join(''), hadComments };
}

/** Parse JSON that may contain comments / trailing commas. Throws on invalid input. */
export function parseJsonc(text: string): JsoncResult {
    const withoutBom = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
    const stripped = stripJsonc(withoutBom);
    return { value: JSON.parse(stripped.text), hadComments: stripped.hadComments };
}

/* -------------------------------------------------------------------------- */
/*  Comment-preserving edits                                                  */
/*                                                                            */
/*  `stripJsonc` keeps every character position (comments/trailing commas     */
/*  become spaces), so offsets found in the stripped text are valid in the    */
/*  original text. That lets us insert new entries textually and keep the     */
/*  user's comments and formatting intact.                                    */
/* -------------------------------------------------------------------------- */

function detectEol(text: string): string {
    return text.includes('\r\n') ? '\r\n' : '\n';
}

/** Indentation unit used by the file (first indented line), defaulting to 2 spaces. */
function detectIndentUnit(text: string): string {
    const m = /\n([ \t]+)\S/.exec(text);
    return m ? m[1] : '  ';
}

/** Index of the bracket matching the one at `openIdx` in comment-free text, or -1. */
function findClosing(stripped: string, openIdx: number): number {
    let depth = 0;
    let inString = false;
    for (let i = openIdx; i < stripped.length; i++) {
        const ch = stripped[i];
        if (inString) {
            if (ch === '\\') {
                i++;
            } else if (ch === '"') {
                inString = false;
            }
            continue;
        }
        if (ch === '"') {
            inString = true;
        } else if (ch === '{' || ch === '[') {
            depth++;
        } else if (ch === '}' || ch === ']') {
            depth--;
            if (depth === 0) {
                return i;
            }
        }
    }
    return -1;
}

/** Index of the first non-whitespace character at or after `from`. */
function skipWs(stripped: string, from: number): number {
    let i = from;
    while (i < stripped.length && /\s/.test(stripped[i])) {
        i++;
    }
    return i;
}

/**
 * Locate the value of a key that sits directly inside the object starting at
 * `objOpen`. Returns the index of the value's first character, or -1.
 */
function findDirectKey(stripped: string, objOpen: number, key: string): number {
    const objClose = findClosing(stripped, objOpen);
    let depth = 0;
    let i = objOpen;
    while (i < objClose) {
        const ch = stripped[i];
        if (ch === '"') {
            const end = findStringEnd(stripped, i);
            if (depth === 1) {
                const after = skipWs(stripped, end + 1);
                if (stripped[after] === ':') {
                    let name: unknown;
                    try {
                        name = JSON.parse(stripped.slice(i, end + 1));
                    } catch {
                        name = undefined;
                    }
                    if (name === key) {
                        return skipWs(stripped, after + 1);
                    }
                }
            }
            i = end + 1;
            continue;
        }
        if (ch === '{' || ch === '[') {
            depth++;
        } else if (ch === '}' || ch === ']') {
            depth--;
        }
        i++;
    }
    return -1;
}

function findStringEnd(stripped: string, quoteIdx: number): number {
    for (let i = quoteIdx + 1; i < stripped.length; i++) {
        if (stripped[i] === '\\') {
            i++;
        } else if (stripped[i] === '"') {
            return i;
        }
    }
    return stripped.length - 1;
}

/** Indentation (leading whitespace) of the line containing `idx`. */
function lineIndentAt(text: string, idx: number): string {
    const lineStart = Math.max(text.lastIndexOf('\n', idx - 1) + 1, 0);
    const m = /^[ \t]*/.exec(text.slice(lineStart));
    return m ? m[0] : '';
}

/**
 * Insert `itemText` as the last element of the container (object or array)
 * whose opening bracket is at `openIdx`.
 */
function insertIntoContainer(text: string, stripped: string, openIdx: number, itemText: string): string {
    const closeIdx = findClosing(stripped, openIdx);
    if (closeIdx < 0) {
        throw new Error('Unbalanced brackets');
    }
    const eol = detectEol(text);
    const unit = detectIndentUnit(text);
    const closeIndent = lineIndentAt(text, openIdx);
    const itemIndent = closeIndent + unit;

    // Last meaningful character before the closing bracket.
    let last = closeIdx - 1;
    while (last > openIdx && /\s/.test(stripped[last])) {
        last--;
    }

    if (last === openIdx) {
        // Empty container: put the item right after the opening bracket.
        // Empty container (possibly holding only comments).
        const closeLineStart = text.lastIndexOf('\n', closeIdx - 1) + 1;
        if (closeLineStart > openIdx && /^[ \t]*$/.test(text.slice(closeLineStart, closeIdx))) {
            // Closing bracket sits on its own line: add the item just above it, after any comments.
            return text.slice(0, closeLineStart) + itemIndent + itemText + eol + text.slice(closeLineStart);
        }
        const between = text.slice(openIdx + 1, closeIdx);
        const needsCloseNewline = !/[\r\n]/.test(between);
        const insertion = eol + itemIndent + itemText + (needsCloseNewline ? eol + closeIndent : '');
        return text.slice(0, openIdx + 1) + insertion + text.slice(openIdx + 1);
    }

    const insertion = ',' + eol + itemIndent + itemText;
    return text.slice(0, last + 1) + insertion + text.slice(last + 1);
}

function splitBom(text: string): { bom: string; body: string } {
    return text.charCodeAt(0) === 0xfeff ? { bom: text[0], body: text.slice(1) } : { bom: '', body: text };
}

/**
 * Add `"key": <value>` to the top-level object of a JSONC document, keeping
 * comments and formatting. Throws when the document's root is not an object.
 */
export function appendTopLevelProperty(text: string, key: string, valueJson: string): string {
    const { bom, body } = splitBom(text);
    const stripped = stripJsonc(body).text;
    const open = skipWs(stripped, 0);
    if (stripped[open] !== '{') {
        throw new Error('The file must contain a JSON object ({ … }) at the top level.');
    }
    const item = `${JSON.stringify(key)}: ${valueJson}`;
    return bom + insertIntoContainer(body, stripped, open, item);
}

/**
 * Append an element to the array stored under `key` in the top-level object.
 * Creates the property when it does not exist yet.
 */
export function appendToTopLevelArray(text: string, key: string, itemJson: string): string {
    const { bom, body } = splitBom(text);
    const stripped = stripJsonc(body).text;
    const open = skipWs(stripped, 0);
    if (stripped[open] !== '{') {
        throw new Error('The file must contain a JSON object ({ … }) at the top level.');
    }
    const valueIdx = findDirectKey(stripped, open, key);
    if (valueIdx < 0) {
        return bom + insertIntoContainer(body, stripped, open, `${JSON.stringify(key)}: [${itemJson}]`);
    }
    if (stripped[valueIdx] !== '[') {
        throw new Error(`"${key}" must be an array.`);
    }
    return bom + insertIntoContainer(body, stripped, valueIdx, itemJson);
}

/** Single-line, readable JSON for a flat object: `{ "a": "x", "b": "y" }`. */
export function inlineObjectJson(obj: Record<string, string | undefined>): string {
    const parts = Object.entries(obj)
        .filter(([, v]) => v !== undefined)
        .map(([k, v]) => `${JSON.stringify(k)}: ${JSON.stringify(v)}`);
    return `{ ${parts.join(', ')} }`;
}

/** 0-based line number of the first occurrence of `needle` (case-insensitive), or -1. */
export function findLineOf(text: string, needle: string): number {
    const idx = text.toLowerCase().indexOf(needle.toLowerCase());
    return idx < 0 ? -1 : text.slice(0, idx).split('\n').length - 1;
}
