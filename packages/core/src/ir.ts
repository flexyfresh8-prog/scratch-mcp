import {
  BlocksMap, Sb3Block, Sb3Primitive, InputValue, BlockSpec, VarTable,
  createBlock, getBlock, isBlock, isPrimitive, stackIds, inputBlock,
  inputLiteral, inputStack, literalPrim, varPrim, listPrim, broadcastPrim,
  textPrim, numPrim, InputEntry
} from './blocks.js';
import { getOpcode, isReporter, isHat, isStatement } from './opcodes.js';
import { validationError } from './errors.js';

// ===========================================================================
// Intermediate Representation (IR)
// ===========================================================================

/**
 * Compact script IR. A script is an ordered list of statements.
 *
 * Hats:
 *   {"hat":"green_flag"}
 *   {"hat":"key","key":"space"}
 *   {"hat":"broadcast","msg":"level_start"}
 *   {"hat":"backdrop","name":"level2"}
 *   {"hat":"clone"}
 *   {"hat":"sprite_clicked"} | {"hat":"stage_clicked"}
 *   {"hat":"greater_than","what":"timer"|"loudness","value":5}
 *   {"hat":"touching","target":"Sprite1"|"mouse-pointer"|"edge"}
 *
 * Statements:
 *   {"op":"<opcode>","in":{INPUT:IRValue},"f":{FIELD:value}}   generic
 *   {"if":{"cond":IRValue,"then":[...],"else":[...]}}
 *   {"forever":[...]}
 *   {"repeat":{"times":IRValue,"body":[...]}}
 *   {"repeat_until":{"cond":IRValue,"body":[...]}}
 *   {"wait":{"secs":IRValue}}
 *   {"wait_until":{"cond":IRValue}}
 *   {"broadcast":{"msg":"x","and_wait":true}}
 *   {"call":"procName","args":[IRValue,...]}
 *   {"procedure":{"name":"p","args":[{"name":"a","default":0}],"body":[...]}}
 *
 * Values (IRValue):
 *   JS literal | {"var":"name"} | {"list":"name"} | {"broadcast":"name"}
 *   | {"op":"<opcode>","in":{...},"f":{...}}   (reporter block)
 *   | {"key":"space"}  (sensing_keypressed shorthand)
 *   | {"touching":"Sprite1"} (sensing_touchingobject shorthand)
 *   | {"distance":"Sprite1"} (sensing_distanceto shorthand)
 *   | {"of":"Sprite1","prop":"x position"} (sensing_of shorthand)
 *   | {"answer":true} | {"mouse_x":true} | {"mouse_y":true} | {"timer":true}
 *     | {"volume":true} | {"loudness":true} | {"stage_width":true} | {"stage_height":true}
 *     | {"current":...} handled by generic op
 */

export type IRValue =
  | null | undefined | string | number | boolean
  | { var: string }
  | { list: string }
  | { broadcast: string }
  | { op: string; in?: Record<string, IRValue>; f?: Record<string, unknown> }
  | Record<string, unknown>;

export type IRStatement = Record<string, unknown>;

export interface SpriteScriptIR {
  sprite?: string;          // sprite name; defaults to editing/first sprite
  stage?: boolean;          // target the stage instead
  script: IRStatement[];
}

// ===========================================================================
// Compile: IR -> blocks
// ===========================================================================

const HAT_OPCODE: Record<string, string> = {
  green_flag: 'event_whenflagclicked',
  flag: 'event_whenflagclicked',
  key: 'event_whenkeypressed',
  broadcast: 'event_whenbroadcastreceived',
  backdrop: 'event_whenbackdropswitchesto',
  clone: 'event_whentouchingobject', // placeholder replaced below
  sprite_clicked: 'event_whenthisspriteclicked',
  stage_clicked: 'event_whenstageclicked',
  greater_than: 'event_whengreaterthan',
  touching: 'event_whentouchingobject',
  loudness: 'event_whengreaterthan',
  video_motion: 'video_whenMotionGreaterThan'
};

function compileHat(map: BlocksMap, stmt: Record<string, unknown>, vars?: VarTable): string {
  const hat = String(stmt.hat);
  let opcode: string;
  let inputs: Record<string, InputValue> = {};
  let fields: Record<string, unknown> = {};

  switch (hat) {
    case 'green_flag':
    case 'flag':
      opcode = 'event_whenflagclicked';
      break;
    case 'key':
      opcode = 'event_whenkeypressed';
      inputs = { KEY_OPTION: String(stmt.key ?? 'space') };
      break;
    case 'broadcast':
      opcode = 'event_whenbroadcastreceived';
      fields = { BROADCAST_OPTION: { broadcast: String(stmt.msg ?? '') } };
      break;
    case 'backdrop':
      opcode = 'event_whenbackdropswitchesto';
      inputs = { BACKDROP: String(stmt.name ?? stmt.backdrop ?? '') };
      break;
    case 'clone':
      opcode = 'control_start_as_clone';
      break;
    case 'sprite_clicked':
      opcode = 'event_whenthisspriteclicked';
      break;
    case 'stage_clicked':
      opcode = 'event_whenstageclicked';
      break;
    case 'greater_than':
    case 'loudness':
      opcode = 'event_whengreaterthan';
      fields = { WHENGREATERTHANMENU: String(stmt.what ?? 'timer') };
      inputs = { VALUE: (stmt.value ?? 0) as InputValue };
      break;
    case 'video_motion':
      opcode = 'video_whenMotionGreaterThan';
      inputs = { MOTION: (stmt.value ?? 10) as InputValue };
      break;
    default:
      throw validationError(`Unknown hat: ${hat}`, { hat });
  }

  const id = createBlock(map, {
    opcode,
    inputs,
    fields,
    topLevel: true,
    x: typeof stmt.x === 'number' ? stmt.x : undefined,
    y: typeof stmt.y === 'number' ? stmt.y : undefined
  }, vars);
  return id;
}

function compileValue(map: BlocksMap, v: IRValue, vars?: VarTable): InputValue {
  if (v === null || v === undefined) return null;
  if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') return v;
  if (typeof v !== 'object') return v as InputValue;

  const o = v as Record<string, unknown>;

  // shorthands
  if ('var' in o) return { variable: String(o.var) };
  if ('list' in o) return { list: String(o.list) };
  if ('broadcast' in o) return { broadcast: String(o.broadcast) };
  if ('key' in o && !('op' in o)) {
    return { block: { opcode: 'sensing_keypressed', inputs: { KEY_OPTION: String(o.key) } } };
  }
  if ('touching' in o && !('op' in o)) {
    return { block: { opcode: 'sensing_touchingobject', inputs: { TOUCHINGOBJECTMENU: String(o.touching) } } };
  }
  if ('distance' in o && !('op' in o)) {
    return { block: { opcode: 'sensing_distanceto', inputs: { DISTANCETOMENU: String(o.distance) } } };
  }
  if ('of' in o && !('op' in o)) {
    return { block: {
      opcode: 'sensing_of',
      fields: { PROPERTY: String(o.prop ?? 'x position') },
      inputs: { OBJECT: String(o.of) }
    } };
  }
  if ('answer' in o) return { block: { opcode: 'sensing_answer' } };
  if ('mouse_x' in o) return { block: { opcode: 'sensing_mousex' } };
  if ('mouse_y' in o) return { block: { opcode: 'sensing_mousey' } };
  if ('mouse_down' in o) return { block: { opcode: 'sensing_mousedown' } };
  if ('timer' in o) return { block: { opcode: 'sensing_timer' } };
  if ('volume' in o) return { block: { opcode: 'sensing_loudness' } };
  if ('loudness' in o) return { block: { opcode: 'sensing_loudness' } };
  if ('costume_number' in o) return { block: { opcode: 'looks_costumenumbername', inputs: { NUMBER_NAME: o.costume_number as InputValue } } };
  if ('backdrop_number' in o) return { block: { opcode: 'looks_backdrops', inputs: { NUMBER_NAME: o.backdrop_number as InputValue } } };
  if ('say' in o) return { block: { opcode: 'looks_say', inputs: { MESSAGE: String(o.say) } } };

  // generic block
  if ('op' in o) {
    const spec: BlockSpec = {
      opcode: String(o.op),
      inputs: {},
      fields: {},
      topLevel: false
    };
    if (o.in && typeof o.in === 'object') {
      for (const [k, val] of Object.entries(o.in as Record<string, IRValue>)) {
        spec.inputs![k] = compileValue(map, val, vars);
      }
    }
    if (o.f && typeof o.f === 'object') spec.fields = { ...(o.f as Record<string, unknown>) };
    return { block: spec };
  }

  // fallback: treat as literal text/number
  return JSON.stringify(o);
}

export function compileStatements(map: BlocksMap, stmts: IRStatement[], vars?: VarTable): { first: string | null; last: string | null } {
  let first: string | null = null;
  let prev: string | null = null;
  let x = 40, y = 40;

  for (const stmt of stmts) {
    let topId: string | null = null;

    if ('hat' in stmt) {
      topId = compileHat(map, stmt, vars);
    } else if ('if' in stmt) {
      const c = stmt.if as { cond: IRValue; then: IRStatement[]; else?: IRStatement[] };
      const { first: thenFirst, last: thenLast } = compileStatements(map, c.then ?? [], vars);
      let elseFirst: string | null = null, elseLast: string | null = null;
      if (c.else) ({ first: elseFirst, last: elseLast } = compileStatements(map, c.else, vars));
      const spec: BlockSpec = {
        opcode: 'control_if',
        topLevel: true, x, y,
        inputs: {
          CONDITION: compileValue(map, c.cond, vars) as InputValue,
          SUBSTACK: thenFirst ? { input: inputStack(thenFirst) } : null,
          SUBSTACK2: elseFirst ? { input: inputStack(elseFirst) } : null
        }
      };
      // ensure children parent pointers
      if (thenFirst) { const b = getBlock(map, thenFirst); if (b) b.parent = ''; }
      topId = createBlock(map, spec, vars);
      // fix child parents to the if block
      const ifBlock = getBlock(map, topId);
      if (ifBlock) {
        if (thenFirst) { const tb = getBlock(map, thenFirst); if (tb) { tb.parent = topId; tb.topLevel = false; } }
        if (elseFirst) { const eb = getBlock(map, elseFirst); if (eb) { eb.parent = topId; eb.topLevel = false; } }
      }
    } else if ('forever' in stmt) {
      const body = stmt.forever as IRStatement[];
      const { first, last } = compileStatements(map, body, vars);
      topId = createBlock(map, {
        opcode: 'control_forever', topLevel: true, x, y,
        inputs: { SUBSTACK: first ? { input: inputStack(first) } : null }
      }, vars);
      if (first) { const b = getBlock(map, first); if (b) { b.parent = topId; b.topLevel = false; } }
      void last;
    } else if ('repeat' in stmt) {
      const r = stmt.repeat as { times: IRValue; body: IRStatement[] };
      const { first } = compileStatements(map, r.body ?? [], vars);
      topId = createBlock(map, {
        opcode: 'control_repeat', topLevel: true, x, y,
        inputs: {
          TIMES: compileValue(map, r.times, vars) as InputValue,
          SUBSTACK: first ? { input: inputStack(first) } : null
        }
      }, vars);
      if (first) { const b = getBlock(map, first); if (b) { b.parent = topId; b.topLevel = false; } }
    } else if ('repeat_until' in stmt) {
      const r = stmt.repeat_until as { cond: IRValue; body: IRStatement[] };
      const { first } = compileStatements(map, r.body ?? [], vars);
      topId = createBlock(map, {
        opcode: 'control_repeat_until', topLevel: true, x, y,
        inputs: {
          CONDITION: compileValue(map, r.cond, vars) as InputValue,
          SUBSTACK: first ? { input: inputStack(first) } : null
        }
      }, vars);
      if (first) { const b = getBlock(map, first); if (b) { b.parent = topId; b.topLevel = false; } }
    } else if ('wait' in stmt) {
      const w = stmt.wait as { secs: IRValue };
      topId = createBlock(map, {
        opcode: 'control_wait', topLevel: true, x, y,
        inputs: { DURATION: compileValue(map, w.secs, vars) as InputValue }
      }, vars);
    } else if ('wait_until' in stmt) {
      const w = stmt.wait_until as { cond: IRValue };
      topId = createBlock(map, {
        opcode: 'control_wait_until', topLevel: true, x, y,
        inputs: { CONDITION: compileValue(map, w.cond, vars) as InputValue }
      }, vars);
    } else if ('broadcast' in stmt && !('hat' in stmt)) {
      const bc = stmt.broadcast as { msg: string; and_wait?: boolean };
      topId = createBlock(map, {
        opcode: bc.and_wait ? 'event_broadcastandwait' : 'event_broadcast',
        topLevel: true, x, y,
        inputs: { BROADCAST_INPUT: { broadcast: String(bc.msg ?? '') } }
      }, vars);
    } else if ('call' in stmt) {
      const procName = String(stmt.call);
      const args = (stmt.args as IRValue[] | undefined) ?? [];
      const spec: BlockSpec = {
        opcode: 'procedures_call',
        topLevel: true, x, y,
        mutation: procMutation(procName, args.length)
      };
      topId = createBlock(map, spec, vars);
      // wire ARG inputs
      const callBlock = getBlock(map, topId);
      if (callBlock) {
        args.forEach((a, i) => {
          callBlock.inputs[`ARG${i}`] = inputLiteral(literalPrim(''));
          // replace with compiled value
          callBlock.inputs[`ARG${i}`] = buildInputFromValue(map, compileValue(map, a, vars));
        });
      }
    } else if ('procedure' in stmt) {
      const p = stmt.procedure as { name: string; args?: { name: string; default?: unknown }[]; body: IRStatement[]; warp?: boolean };
      topId = compileProcedure(map, p, vars, x, y);
    } else if ('op' in stmt) {
      const s = stmt as { op: string; in?: Record<string, IRValue>; f?: Record<string, unknown> };
      const spec: BlockSpec = {
        opcode: String(s.op), topLevel: true, x, y,
        inputs: {}, fields: {}
      };
      for (const [k, val] of Object.entries(s.in ?? {})) spec.inputs![k] = compileValue(map, val, vars);
      if (s.f) spec.fields = { ...s.f };
      topId = createBlock(map, spec, vars);
    } else {
      throw validationError(`Unrecognized IR statement`, { stmt });
    }

    // chain
    if (topId) {
      const b = getBlock(map, topId);
      if (b) { b.x = x; b.y = y; }
      if (!first) first = topId;
      if (prev) {
        const pb = getBlock(map, prev);
        if (pb) pb.next = topId;
        if (b) { b.parent = prev; b.topLevel = false; }
      }
      prev = topId;
      y += 60;
    }
    x += 10;
  }
  return { first, last: prev };
}

function buildInputFromValue(map: BlocksMap, v: InputValue): InputEntry {
  if (v === null || v === undefined) return inputLiteral(textPrim(''));
  if (typeof v === 'object' && 'input' in v) return v.input as InputEntry;
  if (typeof v === 'object' && 'block' in v) {
    const childId = createBlock(map, v.block as BlockSpec);
    return inputBlock(childId);
  }
  if (typeof v === 'object' && 'primitive' in v) return inputLiteral(v.primitive as Sb3Primitive);
  if (typeof v === 'object' && 'variable' in v) return inputLiteral(varPrim(String(v.variable), String(v.variable)));
  if (typeof v === 'object' && 'list' in v) return inputLiteral(listPrim(String(v.list), String(v.list)));
  if (typeof v === 'object' && 'broadcast' in v) return inputLiteral(broadcastPrim(String(v.broadcast), String(v.broadcast)));
  return inputLiteral(literalPrim(v));
}

function procMutation(name: string, argCount: number): Record<string, unknown> {
  const argumentids = Array.from({ length: argCount }, (_, i) => `arg${i}`);
  const argumentnames = argumentids.map((_, i) => `%${i + 1}`);
  const argumentdefaults = argumentids.map(() => '');
  return {
    tagName: 'mutation',
    children: [],
    proccode: `${name} ${argumentnames.join(' ')}`.trim(),
    argumentids: argumentids.join(','),
    argumentnames: argumentnames.join(','),
    argumentdefaults: argumentdefaults.join(','),
    warp: 'false'
  };
}

function compileProcedure(
  map: BlocksMap, p: { name: string; args?: { name: string; default?: unknown }[]; body: IRStatement[]; warp?: boolean },
  vars: VarTable | undefined, x: number, y: number
): string {
  const argNames = (p.args ?? []).map(a => a.name);
  const mutation = {
    tagName: 'mutation',
    children: [],
    proccode: `${p.name} ${argNames.map((_, i) => `%${i + 1}`).join(' ')}`.trim(),
    argumentids: argNames.map((_, i) => `arg${i}`).join(','),
    argumentnames: argNames.map((_, i) => `%${i + 1}`).join(','),
    argumentdefaults: (p.args ?? []).map(a => String(a.default ?? '')).join(','),
    warp: p.warp ? 'true' : 'false'
  };

  // definition (hat) block
  const { first: bodyFirst } = compileStatements(map, p.body ?? [], vars);
  const defId = createBlock(map, {
    opcode: 'procedures_definition',
    topLevel: true, x, y,
    mutation,
    inputs: { custom_block: bodyFirst ? { input: inputStack(bodyFirst) } : null }
  }, vars);
  if (bodyFirst) { const b = getBlock(map, bodyFirst); if (b) { b.parent = defId; b.topLevel = false; } }

  // declaration block (the visible "define" hat is definition; declaration sits above it visually)
  // In sb3, procedures_definition IS the hat; procedures_declaration is used for prototypes in flyout.
  // We also create a prototype for completeness.
  const declId = createBlock(map, {
    opcode: 'procedures_prototype',
    topLevel: true, x: x + 300, y,
    mutation: { ...mutation },
    shadow: true
  }, vars);
  void declId;

  return defId;
}

/**
 * Compile a full SpriteScriptIR into a target's blocks map.
 * Returns list of top-level stack ids created.
 */
export function compileScript(map: BlocksMap, ir: SpriteScriptIR | IRStatement[], vars?: VarTable): string[] {
  const stmts = Array.isArray(ir) ? ir : ir.script;
  const { first } = compileStatements(map, stmts as IRStatement[], vars);
  return first ? stackIds(map, first) : [];
}

// ===========================================================================
// Decompile: blocks -> IR
// ===========================================================================

function decompileValue(map: BlocksMap, entry: InputEntry | undefined): IRValue {
  if (!entry || !Array.isArray(entry) || entry.length < 2) return null;
  const ref = entry[1];
  if (Array.isArray(ref)) {
    // primitive
    const kind = ref[0] as number;
    switch (kind) {
      case 4: case 5: case 6: case 7: case 8: {
        const v = ref[1] as string | number;
        return typeof v === 'number' ? v : v;
      }
      case 9: return String(ref[1]);
      case 10: return String(ref[1]);
      case 11: return { broadcast: String(ref[1]) };
      case 12: return { var: String(ref[1]) };
      case 13: return { list: String(ref[1]) };
      default: return ref.slice(1) as unknown as IRValue;
    }
  }
  if (typeof ref === 'string') {
    const child = getBlock(map, ref);
    if (!child) return null;
    if (child.shadow) {
      // shadow primitive block -> literal
      const fid = Object.values(child.fields)[0];
      if (fid) return decompileFieldValue(fid);
    }
    return decompileBlock(map, child, true);
  }
  return null;
}

function decompileFieldValue(f: unknown): IRValue {
  if (Array.isArray(f)) {
    const name = f[0];
    if (f.length > 1) {
      const id = f[1];
      // variable/broadcast/list fields carry ids; return name for now
      void id;
    }
    return name;
  }
  return f as IRValue;
}

function decompileBlock(map: BlocksMap, b: Sb3Block, reporter = false): Record<string, unknown> {
  const out: Record<string, unknown> = { op: b.opcode };
  const ins: Record<string, IRValue> = {};
  const flds: Record<string, unknown> = {};
  for (const [name, entry] of Object.entries(b.inputs)) {
    const v = decompileValue(map, entry as InputEntry);
    if (v !== null && v !== undefined && v !== '') ins[name] = v;
  }
  for (const [name, f] of Object.entries(b.fields)) {
    if (Array.isArray(f)) flds[name] = f[0];
  }
  if (Object.keys(ins).length) out.in = ins;
  if (Object.keys(flds).length) out.f = flds;
  if (b.mutation) out.mutation = b.mutation;
  void reporter;
  return out;
}

function decompileHat(map: BlocksMap, b: Sb3Block): Record<string, unknown> | null {
  const f = (n: string) => {
    const e = b.fields[n];
    return Array.isArray(e) ? e[0] : undefined;
  };
  const inp = (n: string) => decompileValue(map, b.inputs[n] as InputEntry);
  switch (b.opcode) {
    case 'event_whenflagclicked': return { hat: 'green_flag' };
    case 'event_whenkeypressed': return { hat: 'key', key: inp('KEY_OPTION') };
    case 'event_whenbroadcastreceived': return { hat: 'broadcast', msg: f('BROADCAST_OPTION') };
    case 'event_whenbackdropswitchesto': return { hat: 'backdrop', name: inp('BACKDROP') };
    case 'event_whenthisspriteclicked': return { hat: 'sprite_clicked' };
    case 'event_whenstageclicked': return { hat: 'stage_clicked' };
    case 'event_whengreaterthan': return { hat: 'greater_than', what: f('WHENGREATERTHANMENU'), value: inp('VALUE') };
    case 'event_whentouchingobject': return { hat: 'touching', target: inp('TOUCHINGOBJECTMENU') };
    case 'video_whenMotionGreaterThan': return { hat: 'video_motion', value: inp('MOTION') };
    default: return null;
  }
}

function decompileStatement(map: BlocksMap, b: Sb3Block): Record<string, unknown> {
  // structured control blocks
  const sub = (n: string) => {
    const entry = b.inputs[n] as InputEntry | undefined;
    if (!entry || !Array.isArray(entry) || entry.length < 2) return [];
    const ref = entry[1];
    if (typeof ref !== 'string' || !map[ref]) return [];
    return decompileStack(map, ref);
  };
  switch (b.opcode) {
    case 'control_if': {
      const out: Record<string, unknown> = { if: {
        cond: decompileValue(map, b.inputs.CONDITION as InputEntry),
        then: sub('SUBSTACK')
      } };
      const els = sub('SUBSTACK2');
      if (els.length) (out.if as Record<string, unknown>).else = els;
      return out;
    }
    case 'control_forever': return { forever: sub('SUBSTACK') };
    case 'control_repeat': return { repeat: { times: decompileValue(map, b.inputs.TIMES as InputEntry), body: sub('SUBSTACK') } };
    case 'control_repeat_until': return { repeat_until: { cond: decompileValue(map, b.inputs.CONDITION as InputEntry), body: sub('SUBSTACK') } };
    case 'control_wait': return { wait: { secs: decompileValue(map, b.inputs.DURATION as InputEntry) } };
    case 'control_wait_until': return { wait_until: { cond: decompileValue(map, b.inputs.CONDITION as InputEntry) } };
    case 'event_broadcast': {
      const v = decompileValue(map, b.inputs.BROADCAST_INPUT as InputEntry);
      const msg = v && typeof v === 'object' && 'broadcast' in v ? String((v as { broadcast: string }).broadcast) : String(v ?? '');
      return { broadcast: { msg } };
    }
    case 'event_broadcastandwait': {
      const v = decompileValue(map, b.inputs.BROADCAST_INPUT as InputEntry);
      const msg = v && typeof v === 'object' && 'broadcast' in v ? String((v as { broadcast: string }).broadcast) : String(v ?? '');
      return { broadcast: { msg, and_wait: true } };
    }
    case 'procedures_call': {
      const mut = b.mutation as Record<string, unknown> | undefined;
      const proccode = String(mut?.proccode ?? '');
      const name = proccode.split(' ')[0];
      const ids = String(mut?.argumentids ?? '').split(',').filter(Boolean);
      const args = ids.map(id => decompileValue(map, b.inputs[id] as InputEntry));
      return { call: name, args };
    }
    case 'procedures_definition': {
      const mut = b.mutation as Record<string, unknown> | undefined;
      const proccode = String(mut?.proccode ?? '');
      const name = proccode.split(' ')[0];
      const names = String(mut?.argumentnames ?? '').split(',').filter(Boolean);
      const defaults = String(mut?.argumentdefaults ?? '').split(',');
      return { procedure: {
        name,
        args: names.map((n, i) => ({ name: n.replace(/^%/, `arg${i}`), default: defaults[i] ?? '' })),
        body: sub('custom_block'),
        warp: mut?.warp === 'true' || mut?.warp === true
      } };
    }
    default:
      return decompileBlock(map, b);
  }
}

/** Decompile all top-level stacks in a blocks map into IR statements. */
export function decompileBlocks(map: BlocksMap): IRStatement[] {
  const tops: string[] = [];
  for (const [id, raw] of Object.entries(map)) {
    if (isBlock(raw) && raw.topLevel && !raw.parent) tops.push(id);
  }
  // sort by y then x for stable output
  tops.sort((a, b) => {
    const ba = map[a] as Sb3Block, bb = map[b] as Sb3Block;
    return (ba.y ?? 0) - (bb.y ?? 0) || (ba.x ?? 0) - (bb.x ?? 0);
  });
  const out: IRStatement[] = [];
  for (const top of tops) {
    out.push(...decompileStack(map, top));
  }
  return out;
}

function decompileStack(map: BlocksMap, topId: string): IRStatement[] {
  const out: IRStatement[] = [];
  let cur: string | null = topId;
  const seen = new Set<string>();
  while (cur && !seen.has(cur)) {
    seen.add(cur);
    const b = getBlock(map, cur);
    if (!b) break;
    const hat = decompileHat(map, b);
    out.push(hat ?? decompileStatement(map, b));
    cur = b.next;
  }
  return out;
}
