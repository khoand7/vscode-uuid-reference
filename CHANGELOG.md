# Changelog

All notable changes to **UUID Reference** are documented in this file.

## [0.4.1] - 2026-12-26

### Changed
- **Inline descriptions in source files:** Known UUIDs now display `// <description>` inline faded text inside configured source files as well (helpful when source files cross-reference other UUIDs). Only the auto-aggregated dictionary file itself is skipped.

### Fixed
- **Resilient invalid-JSON handling:** When a source file temporarily contains invalid JSON syntax (e.g. while editing), the extension now preserves its previously cached entries and skips auto-removing entries from `.vscode/uuid-dictionary.json`, logging a warning to the Output panel until the file is valid again.

## [0.4.0] - 2026-12-24

### Added
- **Generate UUID (lowercase)** (`uuidReference.generateLowercase`) and **Generate UUID (UPPERCASE)** (`uuidReference.generateUppercase`) commands to insert a generated UUID at the primary cursor.
- **Generate UUID (Choose Type…)** (`uuidReference.generate`) command supporting **UUID v4** (random), **UUID v7** (time-ordered, RFC 9562), **Nil UUID**, and **Max UUID** in lowercase or UPPERCASE.
- **Insert UUID from Dictionary…** (`uuidReference.insertFromDictionary`) command to fuzzy-search indexed UUIDs and insert the chosen one at the primary cursor.
- Setting `uuidReference.generate.version` (`v4` | `v7`) to configure the default version for the quick generate commands.
- Sponsor links (`package.json` `sponsor` field and `.github/FUNDING.yml`).

### Changed
- Streamlined `README.md` and added a demo GIF for UUID generation and insertion.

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
