# ScratchMCP — Feature List

## Core engine
- Real `scratch-vm` execution headless in Node (custom renderer stub — full VM semantics, no browser automation)
- Full project lifecycle: create, open, save (`project.json` + `assets/`), `.sb3` export/import via JSZip
- Automatic project backups via JSON snapshot checkpoints
- Undo/redo stacks (100-deep) on every mutation
- Block-graph validation: unknown opcodes, dangling refs, circular/self references, topLevel/parent conflicts, missing variables
- `scratch-storage` integration with asset seeding; CDN fallback for builtin assets

## MCP tools — 59 total
- **Project (10):** create, open, save, export_sb3, import_sb3, get_project_state, get_project_summary, validate_project, undo, redo
- **Blocks (16):** create, delete, move, connect, disconnect, set_input, set_field, duplicate, create_stack, replace_stack, get_block_tree, get_available_opcodes (search + pagination), compile_script, get_script_ir, create_custom_procedure, batch_edit_blocks
- **Sprites (10):** create (with SVG), delete, duplicate, rename, position, rotation, scale, visibility, get_state, list
- **Assets (8):** import/edit/delete costume, create SVG costume, import sound, create backdrop, switch costume/backdrop
- **Execution/debug (15):** run, stop, pause, step_execution (deterministic frames), green flag, broadcast, keypress, mouse simulation, runtime state, variable get/set, execution trace, stage screenshot, issue detection, tool history

## IR block compiler
- Compact JSON IR → real sb3 block graphs: hats, if/else, forever/repeat/repeat-until, wait/wait-until, broadcast, custom procedures with args, nested reporters, Boolean expressions, shadows, clones
- Bidirectional: decompile any sprite's blocks back to IR
- Auto block IDs, parent/next wiring, mutation data — hundreds of blocks per single call

## Transports & sync
- **stdio** for local MCP clients (Claude Code, Codex, OpenCode, Devin)
- **Streamable HTTP** with bearer-token auth
- **WebSocket** sync channel (also token-authed) with revision tracking
- Editor-originated edits flow through the same validated/transactional path as AI edits

## Browser editor
- Real WebGL stage via `scratch-render` + `scratch-vm` in-browser (full scratch.mit.edu rendering)
- Native draggable blocks via `scratch-blocks` — XML↔sb3 sync both directions
- Sprite list, costume thumbnails, variable monitor, sprite inspector
- AI activity panel + MCP tool invocation history
- Live stage screenshot capture relayed to agents (`get_stage_screenshot`)
- Keyboard/mouse/touch input for actually playing projects
- Dark/light theme, responsive layout down to tablet widths
- Undo/redo, run/stop controls, MCP connection status

## Token efficiency
- Compact IR instead of per-block calls
- `batch_edit_blocks` — transactional multi-op edits with rollback
- Project summaries instead of full dumps; paginated opcode lists
- Sprite-scoped context retrieval (`get_block_tree`, `get_script_ir`)

## Security
- Every mutation validated; malformed graphs rejected
- Transactional batches — automatic rollback on failure
- Filesystem restricted to project directories
- Auth required on all remote transports
- Standard sb3 compatibility preserved

## Acceptance suite
- 5 real games built autonomously through the tool layer: **platformer** (gravity/jump/coins/score), **racing** (scrolling road, traffic AI), **particle sim** (60 clones), **menu-driven game** (multi-scene broadcasts), **procedural animation** (math-driven motion)
- Each exported as `.sb3`, reimported, executed in the VM and verified — all passing

## Platform support
- Windows (`install.bat`, `install.ps1`), Linux/macOS (`install.sh`)
- LAN-accessible authenticated server + iPad-ready browser editor
- No paid AI API needed — the connected MCP client supplies intelligence
