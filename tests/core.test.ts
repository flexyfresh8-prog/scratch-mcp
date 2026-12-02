import { describe, it, expect } from 'vitest';
import { ScratchProject, xmlToBlocks, blocksToXml, compileStatements, getOpcode, listOpcodes, isReporter } from '@scratchmcp/core';
import type { BlocksMap } from '@scratchmcp/core';

describe('opcode registry', () => {
  it('has real scratch opcodes', () => {
    expect(listOpcodes().length).toBeGreaterThan(150);
    expect(getOpcode('motion_movesteps')?.args0?.[0]?.name).toBe('STEPS');
    expect(isReporter('operator_add')).toBe(true);
    expect(isReporter('motion_movesteps')).toBe(false);
  });
});

describe('IR compiler', () => {
  it('compiles a green-flag script to chained blocks', () => {
    const p = ScratchProject.create(undefined);
    p.createSprite({name:'Sprite1'});
    const r = p.compileIR('Sprite1', [
      { hat: 'green_flag' },
      { op: 'motion_movesteps', in: { STEPS: 10 } },
      { forever: [{ op: 'motion_turnright', in: { DEGREES: 15 } }] },
    ]);
    expect(r.created).toBeGreaterThan(3);
    const v = p.validateProject();
    expect(v.issues.filter(i => i.severity === 'error')).toEqual([]);
  });

  it('decompiles blocks back to IR', () => {
    const p = ScratchProject.create(undefined);
    p.createSprite({name:'Sprite1'});
    p.compileIR('Sprite1', [
      { hat: 'green_flag' },
      { op: 'motion_movesteps', in: { STEPS: 10 } },
    ]);
    const ir = p.getIR('Sprite1');
    expect(ir.length).toBeGreaterThan(0);
  });
});

describe('sb3 <-> XML', () => {
  it('roundtrips blocks through Blockly XML', () => {
    const p = ScratchProject.create(undefined);
    p.createSprite({name:'Sprite1'});
    p.compileIR('Sprite1', [
      { hat: 'green_flag' },
      { op: 'motion_movesteps', in: { STEPS: 10 } },
      { forever: [{ op: 'motion_turnright', in: { DEGREES: 15 } }] },
    ]);
    const map = p.getBlocksMap('Sprite1');
    const xml = blocksToXml(map);
    expect(xml).toContain('event_whenflagclicked');
    expect(xml).toContain('motion_movesteps');
    const back = xmlToBlocks(xml);
    // same opcode set
    const ops = (m: BlocksMap) => Object.values(m).filter((b: any) => b?.opcode).map((b: any) => b.opcode).sort();
    expect(ops(back)).toEqual(ops(map));
  });
});

describe('project lifecycle', () => {
  it('creates, validates, exports and reimports sb3', async () => {
    const p = ScratchProject.create(undefined);
    p.createSprite({name:'Sprite1'});
    p.compileIR('Sprite1', [
      { hat: 'green_flag' },
      { op: 'motion_movesteps', in: { STEPS: 10 } },
    ]);
    const buf = await p.exportSb3();
    expect(buf.length).toBeGreaterThan(500);
    const p2 = await ScratchProject.importSb3(buf);
    expect(p2.listSprites().length).toBeGreaterThanOrEqual(2);
    await p2.ensureVM();
    const run = await p2.runProject();
    expect(run.running).toBe(true);
    await p2.stepExecution(5);
    await p2.dispose();
    await p.dispose();
  });
});
