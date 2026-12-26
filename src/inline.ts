/**
 * Shows UUID descriptions as faded text at the end of each line
 * (like GitLens blame annotations). Only the visible part of each editor is
 * decorated, and updates are debounced while typing/scrolling.
 */

import * as path from 'path';
import * as vscode from 'vscode';

import { buildLineAnnotation } from './annotate';

/** Extra lines decorated above/below the viewport so scrolling looks seamless. */
const VIEWPORT_BUFFER = 100;
const TYPE_DEBOUNCE_MS = 250;
const SCROLL_DEBOUNCE_MS = 100;

export interface InlineDecoratorDeps {
    /** Description for a UUID, or undefined when unknown. */
    lookup(uuid: string): string | undefined;
    /** Aggregated dictionary file is not annotated (every line already shows `"UUID": "description"`). */
    isSkippedFile(fsPath: string): boolean;
    enabled(): boolean;
    maxLength(): number;
}

function samePath(a: string, b: string): boolean {
    const na = path.normalize(a);
    const nb = path.normalize(b);
    return process.platform === 'linux' ? na === nb : na.toLowerCase() === nb.toLowerCase();
}

export function makeFileMatcher(paths: () => (string | undefined)[]): (fsPath: string) => boolean {
    return fsPath => paths().some(p => p !== undefined && samePath(p, fsPath));
}

export class InlineDecorator implements vscode.Disposable {
    private readonly decorationType: vscode.TextEditorDecorationType;
    private readonly disposables: vscode.Disposable[] = [];
    private readonly timers = new Map<vscode.TextEditor, ReturnType<typeof setTimeout>>();

    constructor(private readonly deps: InlineDecoratorDeps) {
        this.decorationType = vscode.window.createTextEditorDecorationType({
            isWholeLine: true,
            after: {
                color: new vscode.ThemeColor('editorCodeLens.foreground'),
                fontStyle: 'italic',
                margin: '0 0 0 2em',
            },
            rangeBehavior: vscode.DecorationRangeBehavior.ClosedClosed,
        });

        this.disposables.push(
            this.decorationType,
            vscode.window.onDidChangeVisibleTextEditors(() => this.refreshAll()),
            vscode.window.onDidChangeActiveTextEditor(editor => {
                if (editor) {
                    this.update(editor);
                }
            }),
            vscode.window.onDidChangeTextEditorVisibleRanges(e => this.schedule(e.textEditor, SCROLL_DEBOUNCE_MS)),
            vscode.workspace.onDidChangeTextDocument(e => {
                for (const editor of vscode.window.visibleTextEditors) {
                    if (editor.document === e.document) {
                        this.schedule(editor, TYPE_DEBOUNCE_MS);
                    }
                }
            })
        );
    }

    /** Re-decorate every visible editor (after index reloads or setting changes). */
    refreshAll(): void {
        for (const editor of vscode.window.visibleTextEditors) {
            this.update(editor);
        }
    }

    private schedule(editor: vscode.TextEditor, delay: number): void {
        const existing = this.timers.get(editor);
        if (existing) {
            clearTimeout(existing);
        }
        this.timers.set(
            editor,
            setTimeout(() => {
                this.timers.delete(editor);
                this.update(editor);
            }, delay)
        );
    }

    /** Compute and apply decorations for one editor. Exposed for tests. */
    update(editor: vscode.TextEditor): void {
        const doc = editor.document;
        const scheme = doc.uri.scheme;
        if (
            !this.deps.enabled() ||
            scheme === 'output' ||
            scheme === 'debug' ||
            (scheme === 'file' && this.deps.isSkippedFile(doc.uri.fsPath))
        ) {
            editor.setDecorations(this.decorationType, []);
            return;
        }

        // Union of the visible ranges, padded with a buffer, clamped to the document.
        const visible = editor.visibleRanges.length > 0
            ? editor.visibleRanges
            : [new vscode.Range(0, 0, Math.min(doc.lineCount - 1, VIEWPORT_BUFFER), 0)];
        const lines = new Set<number>();
        for (const r of visible) {
            const from = Math.max(0, r.start.line - VIEWPORT_BUFFER);
            const to = Math.min(doc.lineCount - 1, r.end.line + VIEWPORT_BUFFER);
            for (let l = from; l <= to; l++) {
                lines.add(l);
            }
        }

        const maxLength = this.deps.maxLength();
        const options: vscode.DecorationOptions[] = [];
        for (const l of [...lines].sort((a, b) => a - b)) {
            const line = doc.lineAt(l);
            const text = buildLineAnnotation(line.text, this.deps.lookup, { maxLength });
            if (!text) {
                continue;
            }
            options.push({
                range: line.range,
                renderOptions: {
                    after: {
                        contentText: `// ${text}`,
                        color: new vscode.ThemeColor('editorCodeLens.foreground'),
                        fontStyle: 'italic',
                        margin: '0 0 0 2em',
                    },
                },
            });
        }
        editor.setDecorations(this.decorationType, options);
    }

    dispose(): void {
        this.timers.forEach(t => clearTimeout(t));
        this.timers.clear();
        this.disposables.forEach(d => d.dispose());
    }
}
