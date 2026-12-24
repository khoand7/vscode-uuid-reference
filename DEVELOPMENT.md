# Development

Developer guide for building, testing, understanding the architecture, packaging, and publishing **UUID Reference**.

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
code --install-extension vscode-uuid-reference-0.4.0.vsix --force
```

Then run **Developer: Reload Window** (`Ctrl+Shift+P` / `Cmd+Shift+P`) so the Extension Host loads the updated bundle.

## Testing

`npm test` runs two pure-Node suites (no VS Code instance required):

- `scripts/test-indexer.js` — unit tests for `uuid.ts` (v4/v7/Nil/Max generators & regex), `indexer.ts`, `detect.ts`, `jsonc.ts`, `annotate.ts`, `sync.ts` (3-way merge), and `sourceCache.ts` (incremental mtime/hash caching).
- `scripts/smoke-activate.js` — loads the compiled extension against a minimal `vscode` API mock and verifies activation, 3-way dictionary aggregation, live source updates/removals, status bar, hover, inline decorations, and all 14 registered commands (including single-cursor UUID generation and dictionary insertion).

## Architecture & Key Details

### Auto-Aggregated Dictionary (3-Way Merge)
All configured `sources` are merged into `.vscode/uuid-dictionary.json` using a 3-way merge backed by a sync snapshot in VS Code's `workspaceState`:
- **New UUID in a source** → added to the dictionary.
- **UUID updated in a source** → updated automatically if untouched; **manual edits are preserved**.
- **UUID removed from a source** → removed automatically if untouched; **kept** if manually edited.
- **Manually added UUID** → always kept.
- **Source priority** (on duplicate UUIDs): `.vscode/uuid-reference.json` `sources` (in order) → `uuidReference.sources` setting (in order). Manual edits in the dictionary always win.

### 3-Layer Auto-Reload & Incremental Cache
- Watches workspace files, saves inside `files.watcherExclude` folders, external files (`~/…`, `/shared/…`), and external changes (e.g. `git pull`) when VS Code regains focus.
- `SourceCache` uses stat (`mtime`/`size`) + SHA-256 content hashing so only sources whose content actually changed are re-parsed.

### Supported JSON Shapes
1. **Array of objects** (top-level or nested under wrapper keys) using `uuidKey` / `descriptionKey` (dot paths supported, e.g. `meta.guid`).
2. **Direct `UUID → string` map** (keys used as-is).
3. **Direct `UUID → object` map** (description read from `descriptionKey`).

Non-string descriptions are JSON-stringified; invalid UUIDs are skipped. See `samples/` for examples.

### Inline Descriptions & UUID Generation
- Inline decorations only annotate the visible viewport, up to 3 distinct UUIDs per line (`(+N more)` for extras), skipping lines > 2000 chars and definition/dictionary files themselves.
- UUID generators (`src/uuid.ts`) use Node's built-in `crypto` (zero runtime dependencies) and implement RFC 9562 **v4**, **v7** (48-bit Unix ms timestamp + random), **Nil**, and **Max**.
- All generate/insert commands intentionally edit only the **single primary cursor** (`editor.selection`).

## Publishing

### Automated via GitHub Actions (Trusted Publishing / OIDC — recommended)
[`.github/workflows/release.yml`](.github/workflows/release.yml) builds, tests, packages, and publishes to both **VS Code Marketplace** and **Open VSX** without long-lived tokens:

1. One-time setup on **VS Code Marketplace** (`https://marketplace.visualstudio.com/manage/publishers/khoand7`) and **Open VSX** (`https://open-vsx.org/`): register a **Trusted Publishing** policy pointing to:
   - Owner: `khoand7`
   - Repository: `vscode-uuid-reference`
   - Workflow filename: `release.yml`
2. Bump `version` in `package.json`, update `CHANGELOG.md`, commit, and push a version tag:
   ```bash
   git tag v0.4.0
   git push origin v0.4.0
   ```
   You can also trigger the workflow manually from the GitHub **Actions** tab (**Run workflow**).

### Manual Publishing
- **VS Code Marketplace**: upload the `.vsix` at https://marketplace.visualstudio.com/manage (or run `npx vsce publish`).
- **Open VSX**: upload at https://open-vsx.org/user-settings/extensions (or run `npx ovsx publish vscode-uuid-reference-0.4.0.vsix -p <OPEN_VSX_TOKEN>`).

## Project Layout

```text
src/uuid.ts        UUID regex helpers & RFC 9562 v4/v7/Nil/Max generators (pure, unit-tested)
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
images/            extension icon (icon.png) and README demo GIFs (demo.gif, insert-demo.gif)
samples/           example definition files for all supported shapes
schemas/           JSON Schemas for uuid-reference.json and uuid-dictionary.json
scripts/           unit tests and extension smoke tests
```
