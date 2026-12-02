# ScratchMCP

An MCP server that lets AI agents **create, edit, run and debug real Scratch 3.0 projects** — powered by the actual Scratch VM, not browser automation — plus a live browser editor with draggable Scratch blocks.

```
AI agent ──MCP (stdio / Streamable HTTP)──> ScratchMCP server ──> scratch-vm (headless)
                                                        │
                                              browser editor (scratch-render + scratch-blocks)
                                              synced over WebSocket
```

## Features

- **58 MCP tools** across project, block, sprite, asset, execution and debug domains.
- **Deterministic IR compiler** — generate hundreds of blocks in one `compile_script` call; bidirectional decompile back to IR.
- **Real VM execution** — `scratch-vm` headless with a stub renderer; `.sb3` export/import verified round-trip.
- **Live editor** — WebGL stage preview (scratch-render), native draggable blocks (scratch-blocks), sprite/costume panels, variable monitor, tool history, AI activity log, dark mode, touch-friendly.
- **WebSocket sync** with revision tracking; human edits in the editor flow back through the same validated core path.
- **Security** — input validation, transactional batch edits with rollback, project-dir sandboxing, bearer-token auth on HTTP+WS, automatic undo checkpoints.
- **Token-efficient** — compact IR, batch ops, summaries instead of dumps, paginated opcode lists.

## Quick start

```bash
# install + build (Node >= 18)
./install.sh          # Linux/macOS
.\install.ps1         # Windows PowerShell
install.bat           # Windows cmd
```

### MCP server — stdio (for Claude Code, Codex, OpenCode, Devin…)

```bash
node packages/server/dist/index.js --stdio [--project ./my-project]
```

Config examples in `config/` (`mcp-claude-code.json`, `mcp-codex.toml`, `mcp-opencode.json`).

### MCP server — HTTP + live editor (LAN / iPad)

```bash
node packages/server/dist/index.js --http --port 8787 --token secret \
  --project ./my-project --editor packages/editor/dist
```

- MCP endpoint: `http://<host>:8787/mcp` (Streamable HTTP, `Authorization: Bearer secret`)
- Editor: `http://<host>:8787/?token=secret` — works on iPad/any browser
- WS sync: `ws://<host>:8787/ws?token=secret`

## MCP tools (58)

| group | tools |
|---|---|
| project | `create_project`, `open_project`, `save_project`, `export_sb3`, `import_sb3`, `get_project_state`, `get_project_summary`, `validate_project`, `undo`, `redo` |
| blocks | `create_block`, `delete_block`, `move_block`, `connect_blocks`, `disconnect_blocks`, `set_block_input`, `set_block_field`, `duplicate_block`, `create_block_stack`, `replace_block_stack`, `get_block_tree`, `get_available_opcodes`, `compile_script`, `get_script_ir`, `batch_edit_blocks` |
| sprites | `create_sprite`, `delete_sprite`, `duplicate_sprite`, `rename_sprite`, `set_sprite_position`, `set_sprite_rotation`, `set_sprite_scale`, `set_sprite_visibility`, `get_sprite_state`, `list_sprites` |
| assets | `import_costume`, `create_svg_costume`, `edit_costume`, `delete_costume`, `import_sound`, `create_backdrop`, `switch_costume`, `switch_backdrop` |
| execution | `run_project`, `stop_project`, `pause_project`, `step_execution`, `trigger_green_flag`, `trigger_broadcast`, `simulate_keypress`, `simulate_mouse`, `get_runtime_state`, `get_variable_value`, `set_variable_value`, `get_execution_trace`, `get_stage_screenshot`, `detect_runtime_issues`, `get_tool_history` |

## IR script format

```json
{
  "sprite": "Player",
  "script": [
    { "hat": "green_flag" },
    { "op": "motion_gotoxy", "in": { "X": 0, "Y": 0 } },
    { "forever": [
      { "if": {
          "cond": { "key": "right arrow" },
          "then": [{ "op": "motion_changexby", "in": { "DX": 5 } }]
        }
      }
    ]}
  ]
}
```

Statements: `hat` (`green_flag`, `key`, `broadcast`, `backdrop`, `clone`, `sprite_clicked`, `greater_than`), `if{cond,then,else}`, `forever`, `repeat`, `repeat_until`, `wait`, `wait_until`, `broadcast`, `call`, `procedure`, `op{op,in,f}`.
Values: literals, `{var:name}`, `{list:name}`, `{key:name}`, `{touching:sprite}`, `{of:{of:sprite,prop:'x position'}}`, `{mouse_x}`, `{timer}`, `{op, in, f}` nested reporters, `{primitive:[kind,...]}` raw sb3 primitives (colors etc.).

See `packages/core/src/ir.ts` for the full grammar and `examples/hello-world.json`.

## Repository layout

```
packages/core        scratch-vm wrapper, block ops, IR compiler, sb3 I/O, XML converters
packages/server      MCP tools (58), stdio + Streamable HTTP transports, auth, WS sync
packages/editor      Vite app: WebGL stage, scratch-blocks workspace, panels, dark mode
packages/acceptance  5 test games built via the tool layer + sb3 export/verify
config/              MCP client config examples
examples/            hello-world IR + generated .sb3 games
```

## Acceptance tests

```bash
npm run acceptance
```

Builds 5 games (platformer, racing, particles, menu game, procedural animation) through the MCP tool handlers, exports `packages/acceptance/examples/*.sb3`, reimports each, runs it in the VM and verifies runtime state.

## Tests

```bash
npm test
```

## Notes & limitations

- Headless core uses a stub renderer (no WebGL in Node); costumes still resolve and the VM executes fully. Visual verification happens in the browser editor.
- Custom-procedure IR (`procedure`/`call`) is supported; exotic mutations (video sensing, music) pass through as raw `mutation` objects.
- The stage screenshot tool returns the editor's canvas when a browser client is connected; otherwise it reports unavailable.
- Built-in Scratch library assets are fetched from the Scratch CDN on first use (same as scratch.mit.edu).
