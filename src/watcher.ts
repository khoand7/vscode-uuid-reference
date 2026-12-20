/**
 * Layered file change detection for definition sources, the project config file,
 * and the aggregated dictionary:
 *
 *  Layer 1 — VS Code `createFileSystemWatcher` for files inside workspace folders.
 *  Layer 2 — `workspace.onDidSaveTextDocument` (catches saves inside VS Code even
 *            when a path is excluded by `files.watcherExclude`).
 *  Layer 3 — Node `fs.watch` on the parent directory for files outside the
 *            workspace (handles atomic temp-file + rename saves), plus a
 *            window-focus callback so external changes (e.g. `git pull`) are
 *            picked up via cheap `fs.stat` checks when returning to VS Code.
 *
 * All events are debounced to coalesce bursts (git checkout, codegen, formatters),
 * and self-writes to the dictionary file are tracked by hash to prevent loops.
 */

import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';

function normalizeKey(p: string): string {
    const n = path.normalize(p);
    return process.platform === 'linux' ? n : n.toLowerCase();
}

function isInsideWorkspace(filePath: string): boolean {
    const folders = vscode.workspace.workspaceFolders;
    if (!folders || folders.length === 0) {
        return false;
    }
    const target = normalizeKey(filePath);
    return folders.some(f => {
        const root = normalizeKey(f.uri.fsPath);
        return target === root || target.startsWith(root + path.sep);
    });
}

export class LayeredWatcher implements vscode.Disposable {
    private readonly staticDisposables: vscode.Disposable[] = [];
    private dynamicDisposables: vscode.Disposable[] = [];
    private fsWatchers: fs.FSWatcher[] = [];

    /** normalizedPath → canonical resolvedPath */
    private watchedSet = new Map<string, string>();
    /** normalizedPath → SHA-256 hash of last content written by this extension */
    private readonly writtenHashes = new Map<string, string>();

    private pending = new Set<string>();
    private debounceTimer: ReturnType<typeof setTimeout> | undefined;

    constructor(
        private readonly onFilesChanged: (changedPaths: string[]) => void,
        private readonly onWindowFocus: () => void,
        private readonly debounceMs = 300
    ) {
        // Layer 2: direct saves inside VS Code (works even under files.watcherExclude).
        if (typeof vscode.workspace.onDidSaveTextDocument === 'function') {
            this.staticDisposables.push(
                vscode.workspace.onDidSaveTextDocument(doc => {
                    if (doc.uri.scheme !== 'file') {
                        return;
                    }
                    const canonical = this.watchedSet.get(normalizeKey(doc.uri.fsPath));
                    if (canonical) {
                        this.schedule(canonical);
                    }
                })
            );
        }

        // Layer 3b: lightweight stat check when VS Code regains window focus.
        if (typeof vscode.window.onDidChangeWindowState === 'function') {
            this.staticDisposables.push(
                vscode.window.onDidChangeWindowState(state => {
                    if (state.focused) {
                        this.onWindowFocus();
                    }
                })
            );
        }
    }

    /** Record the hash of a file we just wrote so our own write doesn't trigger a reload loop. */
    markWritten(filePath: string, contentHash: string): void {
        this.writtenHashes.set(normalizeKey(filePath), contentHash);
    }

    /** True when `contentHash` matches the last content written by this extension. */
    isSelfWrite(filePath: string, contentHash: string): boolean {
        return this.writtenHashes.get(normalizeKey(filePath)) === contentHash;
    }

    /** Replace the active set of watched file paths. */
    watch(paths: string[]): void {
        this.clearDynamic();
        this.watchedSet.clear();

        const workspaceDirs = new Map<string, Set<string>>();
        const externalDirs = new Map<string, Map<string, string>>(); // dir → (normalizedBasename → fullPath)

        for (const raw of paths) {
            const resolved = path.normalize(raw);
            const norm = normalizeKey(resolved);
            if (this.watchedSet.has(norm)) {
                continue;
            }
            this.watchedSet.set(norm, resolved);

            const dir = path.dirname(resolved);
            const base = path.basename(resolved);

            if (isInsideWorkspace(resolved)) {
                if (!workspaceDirs.has(dir)) {
                    workspaceDirs.set(dir, new Set());
                }
                workspaceDirs.get(dir)!.add(base);
            } else {
                if (!externalDirs.has(dir)) {
                    externalDirs.set(dir, new Map());
                }
                externalDirs.get(dir)!.set(normalizeKey(base), resolved);
            }
        }

        // Layer 1: VS Code FileSystemWatcher for workspace files.
        workspaceDirs.forEach((names, dir) => {
            const nameList = [...names];
            const pattern = nameList.length === 1 ? nameList[0] : `{${nameList.join(',')}}`;
            try {
                const watcher = vscode.workspace.createFileSystemWatcher(
                    new vscode.RelativePattern(vscode.Uri.file(dir), pattern)
                );
                const onUri = (uri: vscode.Uri) => {
                    const canonical = this.watchedSet.get(normalizeKey(uri.fsPath)) ?? path.normalize(uri.fsPath);
                    this.schedule(canonical);
                };
                this.dynamicDisposables.push(
                    watcher,
                    watcher.onDidChange(onUri),
                    watcher.onDidCreate(onUri),
                    watcher.onDidDelete(onUri)
                );
            } catch {
                // Best-effort; Layer 2 & 3 still cover saves and focus checks.
            }
        });

        // Layer 3a: Node fs.watch on parent directory for files outside the workspace.
        externalDirs.forEach((baseToFull, dir) => {
            try {
                if (!fs.existsSync(dir)) {
                    return;
                }
                const fsw = fs.watch(dir, { persistent: false }, (_eventType, filename) => {
                    if (!filename) {
                        // Some OSes omit filename — trigger all watched files in this dir.
                        baseToFull.forEach(full => this.schedule(full));
                        return;
                    }
                    const full = baseToFull.get(normalizeKey(filename.toString()));
                    if (full) {
                        this.schedule(full);
                    }
                });
                fsw.on('error', () => {
                    // Ignore transient watcher errors (e.g. unmounted external drive).
                });
                this.fsWatchers.push(fsw);
            } catch {
                // Best-effort; focus stat check & manual Reload still work.
            }
        });
    }

    private schedule(filePath: string): void {
        this.pending.add(filePath);
        if (this.debounceTimer) {
            clearTimeout(this.debounceTimer);
        }
        this.debounceTimer = setTimeout(() => {
            this.debounceTimer = undefined;
            const batch = [...this.pending];
            this.pending.clear();
            if (batch.length > 0) {
                this.onFilesChanged(batch);
            }
        }, this.debounceMs);
    }

    private clearDynamic(): void {
        this.dynamicDisposables.forEach(d => d.dispose());
        this.dynamicDisposables = [];
        this.fsWatchers.forEach(w => {
            try {
                w.close();
            } catch {
                // ignore
            }
        });
        this.fsWatchers = [];
    }

    dispose(): void {
        if (this.debounceTimer) {
            clearTimeout(this.debounceTimer);
            this.debounceTimer = undefined;
        }
        this.pending.clear();
        this.clearDynamic();
        this.staticDisposables.forEach(d => d.dispose());
    }
}
