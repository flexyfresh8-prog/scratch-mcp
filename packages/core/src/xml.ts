/**
 * Bidirectional conversion between sb3 serialized blocks (project.json format)
 * and Blockly XML (scratch-blocks workspaceToDom/domToWorkspace).
 *
 * sb3 input entry: [shadowType, blockId|primitiveArray, shadowId?]
 *   shadowType: 1=SAME_BLOCK_SHADOW 2=NO_SHADOW 3=DIFF_BLOCK_SHADOW
 * primitive kinds: 4 math_number 5 math_whole_number 6 math_integer 7 math_angle
 *   8 math_positive_number 9 colour_picker 10 text 11 broadcast 12 variable 13 list
 */
import type { Sb3Block, BlocksMap, InputEntry, Sb3Primitive, PrimitiveKind } from './blocks.js';
import { isBlock, getBlock } from './blocks.js';
import { getOpcode } from './opcodes.js';
import { newBlockId } from './ids.js';

export function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

const PRIM_KIND: Record<number, string> = {
  4: 'math_number', 5: 'math_whole_number', 6: 'math_integer', 7: 'math_angle', 8: 'math_positive_number',
  9: 'colour_picker', 10: 'text', 11: 'event_broadcast_menu', 12: 'data_variable', 13: 'data_listcontents'
};

function primToXml(prim: unknown[]): { type: string; fieldName: string; value: string } | null {
  const kind = prim[0] as number;
  const t = PRIM_KIND[kind];
  if (!t) return null;
  const fieldName = kind === 12 || kind === 13 || kind === 11 ? 'VARIABLE' : 'NUM';
  switch (kind) {
    case 4: case 5: case 6: case 7: case 8: return { type: t, fieldName, value: String(prim[1] ?? 0) };
    case 9: {
      const c = prim[1] as number[];
      const hex = ((1 << 24) | ((c[0] ?? 0) << 16) | ((c[1] ?? 0) << 8) | (c[2] ?? 0)).toString(16).slice(1);
      return { type: t, fieldName, value: `#${hex}` };
    }
    case 10: return { type: t, fieldName, value: String(prim[1] ?? '') };
    case 11: return { type: t, fieldName, value: String(prim[1] ?? '') };
    case 12: return { type: t, fieldName, value: String(prim[1] ?? '') };
    case 13: return { type: t, fieldName, value: String(prim[1] ?? '') };
    default: return null;
  }
}

function blockXml(b: Sb3Block, map: BlocksMap, depth = 0): string {
  if (depth > 200) return '';
  let s = `<block type="${esc(b.opcode)}" id="${newBlockIdId(b)}"${b.topLevel ? ` x="${b.x ?? 0}" y="${b.y ?? 0}"` : ''}>`;
  const m = b.mutation as Record<string, unknown> | undefined;
  if (m && Object.keys(m).length) {
    const argNames = (m.argumentNames ?? m.argumentnames) as string[] | undefined;
    const argDefaults = (m.argumentDefaults ?? m.argumentdefaults) as string[] | undefined;
    const procCode = (m.proccode ?? m.procedureCode) as string | undefined;
    if (argNames?.length || procCode) {
      const attrs = [
        ...(argNames ?? []).map((n, i) => `argname${i + 1}="${esc(n)}"`),
        ...(argDefaults ?? []).map((d, i) => `arg${i + 1}="${esc(String(d))}"`),
        ...(procCode ? [`proccode="${esc(procCode)}"`] : []),
      ].join(' ');
      s += `<mutation ${attrs}></mutation>`;
    } else {
      const attrs = Object.entries(m).filter(([, v]) => v === true || typeof v === 'string' || typeof v === 'number')
        .map(([k, v]) => `${k}="${esc(String(v))}"`).join(' ');
      if (attrs) s += `<mutation ${attrs}></mutation>`;
    }
  }
  for (const [name, fv] of Object.entries(b.fields ?? {})) {
    const val = Array.isArray(fv) ? fv[0] : fv;
    s += `<field name="${esc(name)}">${esc(String(val ?? ''))}</field>`;
  }
  for (const [name, entry] of Object.entries(b.inputs ?? {})) {
    if (!Array.isArray(entry)) continue;
    const ref = entry[1];
    const meta = getOpcode(b.opcode);
    const argType = [...(meta?.args0 ?? []), ...(meta?.args1 ?? [])].find(a => a.name === name)?.type ?? '';
    const tag = argType === 'input_statement' ? 'statement' : 'value';
    if (typeof ref === 'string' && ref) {
      const child = getBlock(map, ref);
      if (child) s += `<${tag} name="${esc(name)}">${blockXml(child, map, depth + 1)}</${tag}>`;
    } else if (Array.isArray(ref)) {
      const prim = primToXml(ref);
      if (prim) {
        s += `<${tag} name="${esc(name)}"><shadow type="${prim.type}"><field name="${prim.fieldName}">${esc(prim.value)}</field></shadow></${tag}>`;
      } else {
        s += `<${tag} name="${esc(name)}"></${tag}>`;
      }
    } else {
      s += `<${tag} name="${esc(name)}"></${tag}>`;
    }
  }
  if (b.next) {
    const nb = getBlock(map, b.next);
    if (nb) s += `<next>${blockXml(nb, map, depth + 1)}</next>`;
  }
  s += '</block>';
  return s;
}

// sb3 blocks map has no id inside Sb3Block; we need ids for XML `id` attrs and back.
// We store id on a parallel WeakMap populated during xmlToBlocks; for blocksToXml we
// accept an optional id lookup. Simpler: callers pass map AND idOf.
const idOf = new WeakMap<Sb3Block, string>();
export function _tagBlockId(b: Sb3Block, id: string): void { idOf.set(b, id); }
function newBlockIdId(b: Sb3Block): string {
  return idOf.get(b) ?? '';
}

/** Serialize a target's blocks map to a Blockly <xml> workspace body. */
export function blocksToXml(map: BlocksMap): string {
  // tag ids
  for (const [id, v] of Object.entries(map)) if (isBlock(v)) _tagBlockId(v, id);
  const tops = Object.entries(map)
    .filter(([, b]) => isBlock(b) && !!(b as Sb3Block).topLevel && !(b as Sb3Block).parent)
    .map(([id, b]) => [Number((b as Sb3Block).y ?? 0), Number((b as Sb3Block).x ?? 0), b] as const)
    .sort((a, b2) => a[0] - b2[0] || a[1] - b2[1])
    .map(([, , b]) => blockXml(b as Sb3Block, map))
    .join('\n');
  return tops;
}

// ---------- XML -> sb3 ----------

interface XmlEl { name: string; attrs: Record<string, string>; children: XmlEl[]; text: string }

export function parseXml(xml: string): XmlEl[] {
  const roots: XmlEl[] = [];
  const stack: XmlEl[] = [];
  const decode = (s: string) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
  const re = /<(\/?)([a-zA-Z_][\w:.-]*)((?:"[^"]*"|'[^']*'|[^>"'])*)>|([^<]+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml))) {
    if (m[4] !== undefined) {
      const top = stack[stack.length - 1];
      if (top) top.text += decode(m[4]);
      continue;
    }
    const closing = m[1] === '/';
    const name = m[2];
    const attrStr = m[3] ?? '';
    if (closing) { stack.pop(); continue; }
    const attrs: Record<string, string> = {};
    const are = /([\w:.-]+)\s*=\s*("([^"]*)"|'([^']*)')/g;
    let am: RegExpExecArray | null;
    while ((am = are.exec(attrStr))) attrs[am[1]] = decode(am[3] ?? am[4] ?? '');
    const selfClose = /\/\s*$/.test(attrStr);
    const el: XmlEl = { name, attrs, children: [], text: '' };
    if (stack.length) stack[stack.length - 1].children.push(el); else roots.push(el);
    if (!selfClose) stack.push(el);
  }
  return roots;
}

const PRIM_BY_TYPE: Record<string, PrimitiveKind> = {
  math_number: 4, math_whole_number: 5, math_integer: 6, math_angle: 7, math_positive_number: 8,
  colour_picker: 9, text: 10, event_broadcast_menu: 11, data_variable: 12, data_listcontents: 13
};

function primFromShadow(shadow: XmlEl): Sb3Primitive | null {
  const st = shadow.attrs.type ?? 'text';
  const field = shadow.children.find(c => c.name === 'field');
  const val = (field?.text ?? '').trim();
  const kind = PRIM_BY_TYPE[st] ?? 10;
  switch (kind) {
    case 4: case 5: case 6: case 7: case 8: return [kind, Number(val) || 0] as Sb3Primitive;
    case 9: {
      const hex = val.startsWith('#') ? val.slice(1) : val;
      const n = parseInt(hex, 16);
      if (isNaN(n)) return [9, [0, 0, 0]] as Sb3Primitive;
      return [9, [(n >> 16) & 255, (n >> 8) & 255, n & 255]] as Sb3Primitive;
    }
    case 10: return [10, val] as Sb3Primitive;
    case 11: return [11, val] as Sb3Primitive;
    case 12: return [12, val] as Sb3Primitive;
    case 13: return [13, val] as Sb3Primitive;
    default: return [10, val] as Sb3Primitive;
  }
}

function xmlValueToEntry(el: XmlEl | undefined, map: BlocksMap, newId: () => string): InputEntry {
  if (!el) return [2, null];
  const blockEl = el.children.find(c => c.name === 'block');
  if (blockEl) {
    const { id } = xmlBlockToSb3(blockEl, map, newId);
    return [2, id];
  }
  const shadow = el.children.find(c => c.name === 'shadow');
  if (shadow) {
    const prim = primFromShadow(shadow);
    return prim ? [1, prim as unknown[]] : [1, [10, '']];
  }
  return [2, null];
}

function xmlBlockToSb3(el: XmlEl, map: BlocksMap, newId: () => string): { id: string; block: Sb3Block } {
  const opcode = el.attrs.type ?? 'text';
  const rawId = el.attrs.id ?? '';
  const id = /^\d+$/.test(rawId) ? rawId : newId();
  const b: Sb3Block = {
    opcode, next: null, parent: null,
    inputs: {}, fields: {},
    shadow: el.attrs.shadow === 'true',
    topLevel: el.attrs.x !== undefined || el.attrs.y !== undefined,
    x: el.attrs.x !== undefined ? Number(el.attrs.x) : undefined,
    y: el.attrs.y !== undefined ? Number(el.attrs.y) : undefined,
  };
  map[id] = b;
  _tagBlockId(b, id);

  const mut = el.children.find(c => c.name === 'mutation');
  if (mut) {
    const m: Record<string, unknown> = {};
    const argNames: string[] = [];
    const argDefaults: string[] = [];
    for (const [k, v] of Object.entries(mut.attrs)) {
      const an = /^argname(\d+)$/.exec(k);
      const ad = /^arg(\d+)$/.exec(k);
      if (an) { argNames[Number(an[1]) - 1] = v; continue; }
      if (ad) { argDefaults[Number(ad[1]) - 1] = v; continue; }
      m[k] = v === 'true' ? true : v;
    }
    if (argNames.some(Boolean)) { m.argumentNames = argNames.filter(Boolean); m.argumentDefaults = argDefaults.filter((d): d is string => d !== undefined); }
    if (Object.keys(m).length) b.mutation = m;
  }

  for (const f of el.children.filter(c => c.name === 'field')) {
    const name = f.attrs.name ?? '';
    b.fields[name] = [f.text.trim()];
  }

  for (const c of el.children.filter(c => c.name === 'value' || c.name === 'statement')) {
    const name = c.attrs.name ?? '';
    b.inputs[name] = xmlValueToEntry(c, map, newId);
  }

  const nextEl = el.children.find(c => c.name === 'next');
  const nextBlock = nextEl?.children.find(c => c.name === 'block');
  if (nextBlock) {
    const { id: nid, block: nb } = xmlBlockToSb3(nextBlock, map, newId);
    nb.parent = id;
    nb.topLevel = false;
    delete nb.x; delete nb.y;
    b.next = nid;
  }
  return { id, block: b };
}

/** Convert Blockly workspace XML body to an sb3 blocks map. */
export function xmlToBlocks(xml: string, newId: () => string = newBlockId): BlocksMap {
  const roots = parseXml(xml);
  const map: BlocksMap = {};
  const topBlocks: XmlEl[] = [];
  for (const r of roots) {
    if (r.name === 'block') topBlocks.push(r);
    else if (r.name === 'xml') topBlocks.push(...r.children.filter(c => c.name === 'block'));
  }
  for (const r of topBlocks) {
    const { block } = xmlBlockToSb3(r, map, newId);
    block.topLevel = true;
    if (block.x === undefined) block.x = 0;
    if (block.y === undefined) block.y = 0;
  }
  return map;
}

/** input arg kind for XML tag decisions. */
export function inputKind(opcode: string, inputName: string): string {
  const meta = getOpcode(opcode);
  const arg = [...(meta?.args0 ?? []), ...(meta?.args1 ?? [])].find(a => a.name === inputName);
  return arg?.type ?? 'input_value';
}
