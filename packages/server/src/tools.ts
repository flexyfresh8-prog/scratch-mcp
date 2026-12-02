import { ScratchProject, SpriteScriptIR, IRStatement } from '@scratchmcp/core';
import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';

export interface Session {
  project: ScratchProject;
  projectDir: string | null;
  history: { tool: string; args: unknown; at: number; ok: boolean; ms: number }[];
  captureStage: (() => Promise<string | null>) | null;
}

type Handler = (args: any) => Promise<unknown> | unknown;
interface ToolDef { name: string; description: string; schema: Record<string, z.ZodTypeAny>; handler: Handler }

const str = (d?: string) => z.string().optional().describe(d ?? '');
const num = (d?: string) => z.number().optional().describe(d ?? '');
const bool = (d?: string) => z.boolean().optional().describe(d ?? '');
const spriteRef = str('sprite name (default: first sprite)');

const DEF_SPRITE = 'Sprite1';
function ok(data: unknown) { return { content: [{ type: 'text' as const, text: JSON.stringify(data) }], structuredContent: data as Record<string, unknown> }; }

export function buildTools(s: Session): ToolDef[] {
  const P = () => s.project;
  const t = (name: string, description: string, schema: Record<string, z.ZodTypeAny>, handler: Handler): ToolDef => ({ name, description, schema, handler });

  return [
    // ---------- project ----------
    t('create_project', 'Create a new Scratch project (stage + optional sprite).', { dir: str('project directory'), name: str('project name') }, async (a) => {
      const dir = a.dir ?? s.projectDir ?? undefined;
      const p = ScratchProject.create(dir ?? null);
      if (a.name) p.renameSprite('Stage', 'Stage');
      if (a.sprite !== false) p.createSprite({ name: 'Sprite1' });
      s.project = p; s.projectDir = dir ?? null;
      return ok({ ok: true, dir: s.projectDir, summary: p.getProjectSummary() });
    }),
    t('open_project', 'Open an existing project directory (project.json + assets/).', { dir: z.string().describe('project directory') }, async (a) => {
      s.project = ScratchProject.open(a.dir); s.projectDir = a.dir;
      return ok({ ok: true, dir: a.dir, summary: s.project.getProjectSummary() });
    }),
    t('save_project', 'Save project.json + assets to disk.', { dir: str('override dir') }, async (a) => {
      const d = a.dir ?? s.projectDir;
      if (!d) throw new Error('no project dir');
      s.project.save(d);
      s.projectDir = s.projectDir ?? d;
      return ok({ ok: true, dir: d });
    }),
    t('export_sb3', 'Export project as .sb3 (zip). Returns base64 or writes to path.', { path: str('output file path'), base64: bool('return base64 instead of writing') }, async (a) => {
      const buf = await P().exportSb3();
      if (a.path) { const fs = await import('node:fs'); fs.writeFileSync(a.path, buf); return ok({ ok: true, path: a.path, bytes: buf.length }); }
      return { content: [{ type: 'text' as const, text: buf.toString('base64') }], structuredContent: { bytes: buf.length, base64: true } };
    }),
    t('import_sb3', 'Import a .sb3 file (path or base64).', { path: str('sb3 file path'), base64: str('base64 sb3'), dir: str('project dir') }, async (a) => {
      const fs = await import('node:fs');
      const buf = a.path ? fs.readFileSync(a.path) : Buffer.from(a.base64 ?? '', 'base64');
      s.project = await ScratchProject.importSb3(buf, a.dir ?? s.projectDir ?? undefined);
      s.projectDir = a.dir ?? s.projectDir;
      return ok({ ok: true, summary: s.project.getProjectSummary() });
    }),
    t('get_project_state', 'Full project.json document.', {}, async () => ok(P().getProjectState())),
    t('get_project_summary', 'Compact project summary + validation counts.', {}, async () => ok(P().getProjectSummary())),
    t('validate_project', 'Validate block graph, opcodes, references.', {}, async () => ok(P().validateProject())),
    t('undo', 'Undo last project mutation.', {}, async () => ok({ ok: P().undo() })),
    t('redo', 'Redo last undone mutation.', {}, async () => ok({ ok: P().redo() })),

    // ---------- blocks ----------
    t('create_block', 'Create a single block on a sprite.', {
      sprite: spriteRef, opcode: z.string(), x: num(), y: num(), topLevel: bool(),
      inputs: z.record(z.any()).optional(), fields: z.record(z.any()).optional(), mutation: z.record(z.any()).optional()
    }, async (a) => ok({ id: P().createBlock(a.sprite ?? P().sprites[0]?.name ?? 'Sprite1', a) })),
    t('delete_block', 'Delete a block (optionally whole stack).', { sprite: spriteRef, blockId: z.string(), cascadeStack: bool('default true') }, async (a) => ok({ removed: P().deleteBlockOp(a.sprite ?? P().sprites[0]?.name ?? 'Sprite1', a.blockId, { cascadeStack: a.cascadeStack !== false }) })),
    t('move_block', 'Move a top-level block to x,y.', { sprite: spriteRef, blockId: z.string(), x: z.number(), y: z.number() }, async (a) => { P().moveBlockOp(a.sprite ?? P().sprites[0]?.name ?? 'Sprite1', a.blockId, a.x, a.y); return ok({ ok: true }); }),
    t('connect_blocks', 'Attach a new block into a parent input.', {
      sprite: spriteRef, parentId: z.string(), input: z.string(),
      opcode: z.string(), inputs: z.record(z.any()).optional(), fields: z.record(z.any()).optional()
    }, async (a) => ok({ id: P().connectBlocks(a.sprite ?? P().sprites[0]?.name ?? 'Sprite1', a.parentId, a.input, { opcode: a.opcode, inputs: a.inputs, fields: a.fields }) })),
    t('disconnect_blocks', 'Clear an input of a block.', { sprite: spriteRef, parentId: z.string(), input: z.string() }, async (a) => { P().disconnectBlocks(a.sprite ?? P().sprites[0]?.name ?? 'Sprite1', a.parentId, a.input); return ok({ ok: true }); }),
    t('set_block_input', 'Set an input of a block to a literal, {var},{list},{broadcast} or {block:{...}}.', { sprite: spriteRef, blockId: z.string(), input: z.string(), value: z.any() }, async (a) => { P().setBlockInput(a.sprite ?? P().sprites[0]?.name ?? 'Sprite1', a.blockId, a.input, a.value); return ok({ ok: true }); }),
    t('set_block_field', 'Set a field of a block (dropdown value, variable ref, etc).', { sprite: spriteRef, blockId: z.string(), field: z.string(), value: z.any() }, async (a) => { P().setBlockField(a.sprite ?? P().sprites[0]?.name ?? 'Sprite1', a.blockId, a.field, a.value); return ok({ ok: true }); }),
    t('duplicate_block', 'Duplicate a block subtree.', { sprite: spriteRef, blockId: z.string(), includeStack: bool(), dx: num(), dy: num() }, async (a) => ok(P().duplicateBlockOp(a.sprite ?? P().sprites[0]?.name ?? 'Sprite1', a.blockId, { includeStack: a.includeStack, dx: a.dx, dy: a.dy }))),
    t('create_block_stack', 'Create a chain of statement blocks linked by next.', { sprite: spriteRef, blocks: z.array(z.record(z.any())).describe('array of block specs {opcode,inputs,fields,x,y}') }, async (a) => ok({ topId: P().createBlockStack(a.sprite ?? P().sprites[0]?.name ?? 'Sprite1', a.blocks) })),
    t('replace_block_stack', 'Replace a stack top with new blocks.', { sprite: spriteRef, topId: z.string(), blocks: z.array(z.record(z.any())) }, async (a) => ok({ topId: P().replaceBlockStack(a.sprite ?? P().sprites[0]?.name ?? 'Sprite1', a.topId, a.blocks) })),
    t('get_block_tree', 'Get nested block tree for a sprite or single block.', { sprite: spriteRef, blockId: str('single block id'), maxDepth: num() }, async (a) => ok(P().getBlockTree(a.sprite ?? P().sprites[0]?.name ?? 'Sprite1', { blockId: a.blockId }))),
    t('get_available_opcodes', 'List/search opcodes with categories and arg info.', { category: str(), query: str(), limit: num(), offset: num() }, async (a) => ok(P().getAvailableOpcodes(a))),
    t('compile_script', 'Compile compact IR script into real blocks on a sprite.', {
      sprite: spriteRef, stage: bool('target stage instead'),
      script: z.array(z.record(z.any())).describe('IR statements'), ir: z.any().optional()
    }, async (a) => {
      const ref = a.stage ? 'Stage' : (a.sprite ?? P().sprites[0]?.name ?? 'Sprite1');
      return ok(P().compileIR(ref, (a.script ?? a.ir) as IRStatement[]));
    }),
    t('get_script_ir', 'Decompile a sprite\'s blocks back to compact IR.', { sprite: spriteRef }, async (a) => ok(P().getIR(a.sprite ?? P().sprites[0]?.name ?? 'Sprite1'))),
    t('create_custom_procedure', 'Define a custom procedure (with args) and optional body on a sprite, via IR.', {
      sprite: spriteRef, name: z.string(), args: z.array(z.object({ name: z.string(), default: z.any().optional() })).optional(),
      body: z.array(z.record(z.any())).optional(), warp: bool()
    }, async (a) => {
      const ref = a.sprite ?? P().sprites[0]?.name ?? 'Sprite1';
      return ok(P().compileIR(ref, [{ procedure: { name: a.name, args: a.args, body: a.body ?? [], warp: a.warp } }]));
    }),
    t('batch_edit_blocks', 'Apply many block ops atomically (transactional).', {
      sprite: spriteRef, ops: z.array(z.record(z.any())).describe('ops: create/delete/move/connect/disconnect/set_input/set_field/duplicate/compile')
    }, async (a) => ok(P().batchEditBlocks(a.sprite ?? P().sprites[0]?.name ?? 'Sprite1', a.ops))),

    // ---------- sprites ----------
    t('create_sprite', 'Create a sprite, optionally with SVG costume.', { name: str(), svg: str('SVG markup'), x: num(), y: num(), costumeName: str() }, async (a) => { const s2 = P().createSprite(a); return ok({ name: s2.name }); }),
    t('delete_sprite', 'Delete a sprite.', { sprite: z.string() }, async (a) => { P().deleteSprite(a.sprite); return ok({ ok: true }); }),
    t('duplicate_sprite', 'Duplicate a sprite.', { sprite: z.string() }, async (a) => ok({ name: P().duplicateSprite(a.sprite).name })),
    t('rename_sprite', 'Rename a sprite.', { sprite: z.string(), name: z.string() }, async (a) => { P().renameSprite(a.sprite, a.name); return ok({ ok: true }); }),
    t('set_sprite_position', 'Set sprite x,y.', { sprite: z.string(), x: z.number(), y: z.number() }, async (a) => { P().setSpritePosition(a.sprite, a.x, a.y); return ok({ ok: true }); }),
    t('set_sprite_rotation', 'Set sprite direction (degrees).', { sprite: z.string(), direction: z.number() }, async (a) => { P().setSpriteRotation(a.sprite, a.direction); return ok({ ok: true }); }),
    t('set_sprite_scale', 'Set sprite size (%).', { sprite: z.string(), size: z.number() }, async (a) => { P().setSpriteScale(a.sprite, a.size); return ok({ ok: true }); }),
    t('set_sprite_visibility', 'Show/hide sprite.', { sprite: z.string(), visible: z.boolean() }, async (a) => { P().setSpriteVisibility(a.sprite, a.visible); return ok({ ok: true }); }),
    t('get_sprite_state', 'Sprite state: pos, costume, vars, lists, block count.', { sprite: z.string() }, async (a) => ok(P().getSpriteState(a.sprite))),
    t('list_sprites', 'List all targets with key props.', {}, async () => ok(P().listSprites())),

    // ---------- assets ----------
    t('import_costume', 'Import costume from file path or base64.', { sprite: spriteRef, path: str(), base64: str(), name: str(), mime: str() }, async (a) => {
      const fs = await import('node:fs');
      const data = a.path ? fs.readFileSync(a.path) : Buffer.from(a.base64 ?? '', 'base64');
      const c = P().importCostume(a.sprite ?? P().sprites[0]?.name ?? 'Sprite1', data, { name: a.name, mime: a.mime });
      return ok({ name: c.name, assetId: c.assetId });
    }),
    t('create_svg_costume', 'Create a costume from SVG markup.', { sprite: spriteRef, svg: z.string(), name: str() }, async (a) => ok({ name: P().createSvgCostume(a.sprite ?? P().sprites[0]?.name ?? 'Sprite1', a.svg, { name: a.name }).name })),
    t('edit_costume', 'Replace a costume\'s SVG.', { sprite: spriteRef, costume: z.string(), svg: z.string() }, async (a) => ok({ name: P().editCostume(a.sprite ?? P().sprites[0]?.name ?? 'Sprite1', a.costume, a.svg).name })),
    t('delete_costume', 'Delete a costume.', { sprite: spriteRef, costume: z.string() }, async (a) => { P().deleteCostume(a.sprite ?? P().sprites[0]?.name ?? 'Sprite1', a.costume); return ok({ ok: true }); }),
    t('import_sound', 'Import sound from file path or base64 (wav/mp3).', { sprite: spriteRef, path: str(), base64: str(), name: str(), format: str() }, async (a) => {
      const fs = await import('node:fs');
      const data = a.path ? fs.readFileSync(a.path) : Buffer.from(a.base64 ?? '', 'base64');
      return ok({ name: P().importSound(a.sprite ?? P().sprites[0]?.name ?? 'Sprite1', data, { name: a.name, format: a.format }).name });
    }),
    t('create_backdrop', 'Create a stage backdrop from SVG.', { svg: z.string(), name: str() }, async (a) => ok({ name: P().createBackdrop(a.svg, { name: a.name }).name })),
    t('switch_costume', 'Switch a sprite\'s costume.', { sprite: z.string(), costume: z.string() }, async (a) => { P().switchCostume(a.sprite, a.costume); return ok({ ok: true }); }),
    t('switch_backdrop', 'Switch stage backdrop.', { backdrop: z.string() }, async (a) => { P().switchBackdrop(a.backdrop); return ok({ ok: true }); }),

    // ---------- execution & debug ----------
    t('run_project', 'Start execution (green flag equivalent: full project run).', {}, async () => ok(await P().runProject())),
    t('stop_project', 'Stop all scripts.', {}, async () => ok(await P().stopProject())),
    t('pause_project', 'Pause by stopping step ticker (halts new frames).', {}, async () => { await P().stopProject(); return ok({ ok: true, note: 'use step_execution to advance manually' }); }),
    t('step_execution', 'Advance VM by N frames deterministically.', { steps: num('default 1') }, async (a) => ok(await P().stepExecution(a.steps ?? 1))),
    t('trigger_green_flag', 'Trigger green-flag hats only.', {}, async () => ok(await P().triggerGreenFlag())),
    t('trigger_broadcast', 'Trigger a broadcast message.', { msg: z.string(), andWait: bool() }, async (a) => ok(await P().triggerBroadcast(a.msg, a.andWait))),
    t('simulate_keypress', 'Press/release a key.', { key: z.string().describe('e.g. space, left arrow, a'), down: bool('default true') }, async (a) => ok(await P().simulateKeypress(a.key, a.down ?? true))),
    t('simulate_mouse', 'Move/click mouse in scratch coords (-240..240,-180..180).', { x: z.number(), y: z.number(), down: bool(), up: bool() }, async (a) => {
      if (a.up !== undefined && a.down === undefined) return ok(await P().simulateMouse(a.x, a.y, { down: !a.up }));
      return ok(await P().simulateMouse(a.x, a.y, { down: a.down ?? false }));
    }),
    t('get_runtime_state', 'Live runtime state: targets, vars, lists, threads, mouse, timer.', {}, async () => ok(await P().getRuntimeState())),
    t('get_variable_value', 'Get a variable value at runtime.', { sprite: spriteRef, name: z.string() }, async (a) => ok({ value: await P().getVariableValue(a.sprite ?? P().sprites[0]?.name ?? 'Sprite1', a.name) })),
    t('set_variable_value', 'Set a variable value at runtime.', { sprite: spriteRef, name: z.string(), value: z.any() }, async (a) => ok({ ok: await P().setVariableValue(a.sprite ?? P().sprites[0]?.name ?? 'Sprite1', a.name, a.value) })),
    t('get_execution_trace', 'Recent thread/stack trace samples.', { limit: num() }, async (a) => ok(P().getExecutionTrace({ limit: a.limit }))),
    t('get_stage_screenshot', 'Capture stage as PNG dataURL via connected editor, else null.', {}, async () => {
      if (s.captureStage) {
        const img = await s.captureStage();
        if (img) return { content: [{ type: 'image' as const, data: img, mimeType: 'image/png' }], structuredContent: { captured: true } };
      }
      return ok(await P().getStageScreenshot());
    }),
    t('detect_runtime_issues', 'Heuristic runtime/project issue detection.', {}, async () => ok(await P().detectRuntimeIssues())),
    t('get_tool_history', 'Recent MCP tool invocations.', { limit: num() }, async (a) => ok(s.history.slice(-(a.limit ?? 50)))),
  ];
}

export function registerTools(server: McpServer, session: Session): void {
  for (const def of buildTools(session)) {
    (server.registerTool as any)(def.name, {
      description: def.description,
      inputSchema: def.schema
    }, async (args: any) => {
      const t0 = Date.now();
      try {
        const result = await def.handler(args ?? {});
        session.history.push({ tool: def.name, args, at: t0, ok: true, ms: Date.now() - t0 });
        if (session.history.length > 500) session.history.shift();
        return result;
      } catch (e) {
        session.history.push({ tool: def.name, args, at: t0, ok: false, ms: Date.now() - t0 });
        return { content: [{ type: 'text' as const, text: `ERROR: ${e instanceof Error ? e.message : String(e)}` }], isError: true } as any;
      }
    });
  }
}
