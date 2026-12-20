# Changelog

All notable changes to **UUID Reference** are documented in this file.

## [0.3.0] - 2026-12-20

### Added
- **Inline faded descriptions**: known UUIDs now display `// <description>` as faded italic text at the end of each line (visible viewport only, debounced).
- **Toggle Inline Descriptions** command (`uuidReference.toggleInline`) and settings `uuidReference.inline.enabled` / `uuidReference.inline.maxLength`.
- **Auto-aggregated, hand-editable dictionary** (`.vscode/uuid-dictionary.json`) powered by a **3-way merge** using `workspaceState` — automatically adds/updates/removes untouched entries from sources while preserving manual edits, additions, and deletions.
- **3-layer file watcher & incremental per-source cache**: detects changes to workspace files, saves in `files.watcherExclude` folders, external files (`~/…`, `/shared/…`), and external updates when VS Code regains focus, re-parsing only files whose content actually changed.
- **Add Current File as Definition File** command (`uuidReference.addCurrentFile`), available from the Command Palette, editor context menu, editor tab context menu, and Explorer context menu for `.json` / `.jsonc` files.
- **Edit in dictionary** action in the entry details QuickPick alongside **Open source file**.

## [0.2.0] - 2026-12-18

### Added
- Project config file (`.vscode/uuid-reference.json`) and dictionary file (`.vscode/uuid-dictionary.json`) with bundled JSON Schemas for autocomplete and validation.
- JSONC support (comments and trailing commas) across all definition and config files, with comment-preserving textual inserts.
- Commands: **Add UUID to Dictionary…**, **Open Dictionary File**, and **Open Project Config File**.
- Jumping directly to the matching UUID line when opening a source file.

## [0.1.0] - 2025-11-08

### Added
- Initial release: hover tooltips, status bar preview on selection, **Look Up Selected UUID**, **Browse All UUIDs**, **Add Definition File…**, and **Reload Definition Files**.
- Support for arrays of objects, nested wrappers, direct `UUID → string` and `UUID → object` maps, and dot-path key lookup.
