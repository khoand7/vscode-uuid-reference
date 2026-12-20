# Development

Guide for developing, testing, packaging, and publishing **UUID Reference**.

## Setup & Scripts

```bash
npm install
npm run compile   # tsc → out/
npm run watch     # incremental compile
npm test          # unit tests + extension smoke tests (pure Node, no VS Code needed)
npm run package   # build vscode-uuid-reference-<version>.vsix
```

## Running Locally

1. Open this folder in VS Code.
2. Run `npm install`.
3. Press `F5` to launch an Extension Development Host with the extension loaded.

To install a locally packaged `.vsix`:

```bash
npm run package
code --install-extension vscode-uuid-reference-0.3.0.vsix --force
```

Then run **Developer: Reload Window** (`Ctrl+Shift+P` / `Cmd+Shift+P`) in VS Code so the Extension Host loads the updated bundle.

## Testing

`npm test` runs two pure-Node suites (no VS Code instance required):

- `scripts/test-indexer.js` — unit tests for `indexer.ts`, `jsonc.ts`, `annotate.ts`, `sync.ts` (3-way merge), and `sourceCache.ts` (incremental mtime/hash caching).
- `scripts/smoke-activate.js` — loads the compiled extension against a minimal `vscode` API mock and verifies activation, 3-way dictionary aggregation, live source updates/removals, status bar, hover, inline decorations, and all registered commands.

## Publishing

```bash
npx vsce login <publisher-id>
npx vsce publish
```

Or upload the generated `.vsix` manually at https://marketplace.visualstudio.com/manage.

## Project Layout

```text
src/uuid.ts        UUID regex helpers (pure)
src/indexer.ts     JSON → entries extraction (pure, unit-tested)
src/detect.ts      auto-detects UUID/description keys + QuickPick suggestions (pure, unit-tested)
src/jsonc.ts       JSONC parsing + comment-preserving inserts (pure, unit-tested)
src/sync.ts        3-way dictionary merge + formatter (pure, unit-tested)
src/sourceCache.ts incremental per-source mtime/hash cache (pure, unit-tested)
src/watcher.ts     3-layer file watcher (workspace, save hook, external fs.watch, focus check)
src/annotate.ts    end-of-line annotation text (pure, unit-tested)
src/inline.ts      faded end-of-line decorations (visible range only, debounced)
src/config.ts      settings, project config file, dictionary + path resolution
src/extension.ts   activation, hover, status bar, commands, watchers
images/            extension icon
samples/           example definition files for all supported shapes
schemas/           JSON Schemas for uuid-reference.json and uuid-dictionary.json
scripts/           unit tests and extension smoke tests
```
