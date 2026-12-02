import { getOpcode, isReporter, isStatement, isHat, isTopLevel, inputArgNames, fieldArgNames } from './opcodes.js';
import { newBlockId } from './ids.js';
import { validationError, notFoundError } from './errors.js';

// ---------------------------------------------------------------------------
// Serialized SB3 block types (as stored in project.json `target.blocks`).
// ---------------------------------------------------------------------------

export type PrimitiveKind = 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 | 12 | 13;

/** [shadowType, blockIdOrPrimitive, shadowId?] */
export type InputEntry = [number, (string | null) | unknown[], (string | unknown[] | null)?, ...unknown[]];
export type FieldEntry = [unknown, string?];

export interface Sb3Block {
  opcode: string;
  next: string | null;
  parent: string | null;
  inputs: Record<string, InputEntry>;
  fields: Record<string, FieldEntry>;
  shadow: boolean;
  topLevel: boolean;
  x?: number;
  y?: number;
  mutation?: Record<string, unknown>;
  comment?: string;
}

export type Sb3Primitive = [PrimitiveKind, ...unknown[]];
export type BlocksMap = Record<string, Sb3Block | Sb3Primitive>;

export function isPrimitive(v: unknown): v is Sb3Primitive {
  return Array.isArray(v);
}

export function isBlock(v: unknown): v is Sb3Block {
  return !!v && typeof v === 'object' && !Array.isArray(v) && typeof (v as Sb3Block).opcode === 'string';
}

export function getBlock(map: BlocksMap, id: string): Sb3Block | null {
  const b = map[id];
  return isBlock(b) ? b : null;
}

// ---------------------------------------------------------------------------
// Variable / list / broadcast resolution
// ---------------------------------------------------------------------------

export interface VarTable {
  variables: Record<string, [string, unknown] | unknown[]>;
  lists: Record<string, unknown[]>;
  broadcasts: Record<string, string>;
}

export function findVariableId(vars: Record<string, unknown[]>, name: string): string | null {
  for (const [id, entry] of Object.entries(vars)) {
    if (Array.isArray(entry) && entry[0] === name) return id;
  }
  return null;
}

export function findListId(lists: Record<string, unknown[]>, name: string): string | null {
  for (const [id, entry] of Object.entries(lists)) {
    if (Array.isArray(entry) && entry[0] === name) return id;
  }
  return null;
}

export function findBroadcastId(bcasts: Record<string, string>, name: string): string | null {
  for (const [id, msg] of Object.entries(bcasts)) {
    if (msg === name) return id;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Primitive construction
// ---------------------------------------------------------------------------

export function numPrim(value: number | string): Sb3Primitive {
  const n = typeof value === 'number' ? value : Number(value);
  return [4, Number.isFinite(n) ? value : String(value)];
}

export function textPrim(value: unknown): Sb3Primitive {
  return [10, String(value)];
}

export function colourPrim(hex: string): Sb3Primitive {
  return [9, hex];
}

export function varPrim(name: string, id: string): Sb3Primitive {
  return [12, name, id];
}

export function broadcastPrim(name: string, id: string): Sb3Primitive {
  return [11, name, id];
}

export function listPrim(name: string, id: string): Sb3Primitive {
  return [13, name, id];
}

/** Guess the best primitive for a JS literal. */
export function literalPrim(value: unknown): Sb3Primitive {
  if (typeof value === 'number') return numPrim(value);
  if (typeof value === 'boolean') return numPrim(value ? 1 : 0);
  const s = String(value);
  if (/^#[0-9a-fA-F]{6}$/.test(s)) return colourPrim(s);
  if (s !== '' && !Number.isNaN(Number(s)) && /^-?\d+(\.\d+)?$/.test(s)) return numPrim(s);
  return textPrim(s);
}

// ---------------------------------------------------------------------------
// Input entry construction
// ---------------------------------------------------------------------------

const INPUT_SAME_BLOCK_SHADOW = 1;
const INPUT_BLOCK_NO_SHADOW = 2;
const INPUT_DIFF_BLOCK_SHADOW = 3;

/** value input containing only a literal/shadow */
export function inputLiteral(prim: Sb3Primitive | string): InputEntry {
  return [INPUT_SAME_BLOCK_SHADOW, prim as unknown[]];
}

/** value input containing a real (non-shadow) block */
export function inputBlock(blockId: string, shadowId?: string): InputEntry {
  if (shadowId) return [INPUT_DIFF_BLOCK_SHADOW, blockId, shadowId];
  return [INPUT_BLOCK_NO_SHADOW, blockId];
}

/** statement input containing a stack top block (or empty) */
export function inputStack(blockId: string | null): InputEntry {
  return [INPUT_BLOCK_NO_SHADOW, blockId];
}

// ---------------------------------------------------------------------------
// Block creation
// ---------------------------------------------------------------------------

export interface BlockSpec {
  opcode: string;
  inputs?: Record<string, InputValue>;
  fields?: Record<string, unknown>;
  x?: number;
  y?: number;
  topLevel?: boolean;
  shadow?: boolean;
  mutation?: Record<string, unknown>;
  next?: string | null;
  parent?: string | null;
  comment?: string;
}

/** A value accepted for an input: literal, variable/list/broadcast ref, or nested block spec. */
export type InputValue =
  | null
  | undefined
  | string
  | number
  | boolean
  | { variable: string }
  | { list: string }
  | { broadcast: string }
  | { block: BlockSpec }
  | { primitive: Sb3Primitive }
  | { input: InputEntry };

let autoX = 0;
function nextAutoPos(): { x: number; y: number } {
  autoX += 40;
  return { x: 40 + (autoX % 7) * 30, y: 40 + Math.floor(autoX / 7) * 30 };
}

/**
 * Create a block (and any nested input blocks) inside `map`.
 * Returns the new block id. Does NOT wire next/parent unless given.
 */
export function createBlock(map: BlocksMap, spec: BlockSpec, vars?: VarTable): string {
  const info = getOpcode(spec.opcode);
  if (!info) throw validationError(`Unknown opcode: ${spec.opcode}`, { opcode: spec.opcode });
  const id = newBlockId();
  const block: Sb3Block = {
    opcode: spec.opcode,
    next: spec.next ?? null,
    parent: spec.parent ?? null,
    inputs: {},
    fields: {},
    shadow: spec.shadow ?? false,
    topLevel: spec.topLevel ?? (!spec.parent && isTopLevel(spec.opcode)),
    ...(spec.x !== undefined ? { x: spec.x } : {}),
    ...(spec.y !== undefined ? { y: spec.y } : {}),
    ...(spec.mutation ? { mutation: spec.mutation } : {}),
    ...(spec.comment ? { comment: spec.comment } : {})
  };
  if (block.x === undefined || block.y === undefined) {
    const p = nextAutoPos();
    if (block.x === undefined) block.x = p.x;
    if (block.y === undefined) block.y = p.y;
  }

  // fields first (needed for variable id resolution inside inputs? no, but cheap)
  const fieldSpecs = [...(info.args0 ?? []), ...(info.args1 ?? [])].filter(a => a.type?.startsWith('field_'));
  for (const [name, value] of Object.entries(spec.fields ?? {})) {
    block.fields[name] = serializeField(name, value, vars);
  }
  // default fields for common dropdowns when not specified
  for (const fs of fieldSpecs) {
    if (!(fs.name in block.fields)) {
      const def = defaultFieldValue(fs, vars);
      if (def !== undefined) block.fields[fs.name] = def;
    }
  }

  // inputs
  for (const [name, value] of Object.entries(spec.inputs ?? {})) {
    block.inputs[name] = buildInputEntry(map, name, spec.opcode, value, vars);
  }
  // default empty inputs for declared input args not provided
  const inputSpecs = [...(info.args0 ?? []), ...(info.args1 ?? [])].filter(a => a.type?.startsWith('input_'));
  for (const is of inputSpecs) {
    if (!(is.name in block.inputs)) {
      block.inputs[is.name] = is.type === 'input_statement' || is.type === 'input_statement_group' || is.type === 'input_dummy'
        ? inputStack(null)
        : inputLiteral(textPrim(''));
    }
  }

  map[id] = block;
  return id;
}

function serializeField(name: string, value: unknown, vars?: VarTable): FieldEntry {
  if (value && typeof value === 'object' && 'variable' in (value as object)) {
    const vn = String((value as { variable: string }).variable);
    const vid = vars ? ensureVariable(vars, vn) : vn;
    return [vn, vid];
  }
  if (value && typeof value === 'object' && 'broadcast' in (value as object)) {
    const bn = String((value as { broadcast: string }).broadcast);
    const bid = vars ? ensureBroadcast(vars, bn) : bn;
    return [bn, bid];
  }
  if (value && typeof value === 'object' && 'list' in (value as object)) {
    const ln = String((value as { list: string }).list);
    const lid = vars ? ensureList(vars, ln) : ln;
    return [ln, lid];
  }
  if (typeof value === 'number') return [String(value)];
  return [String(value ?? '')];
}

function defaultFieldValue(arg: { name: string; options?: unknown; type?: string }, vars?: VarTable): FieldEntry | undefined {
  const opts = arg.options;
  if (Array.isArray(opts) && opts.length > 0) {
    const first = opts[0];
    const val = Array.isArray(first) ? first[1] ?? first[0] : first;
    if (arg.name === 'VARIABLE' || arg.name === 'LIST' || arg.name === 'BROADCAST_OPTION') {
      // variable-ish fields default to first existing var if any
      if (vars) {
        if (arg.name === 'VARIABLE') {
          const firstVar = Object.values(vars.variables)[0];
          if (firstVar) return [String(firstVar[0]), ''];
        }
      }
      return [String(val)];
    }
    return [String(val)];
  }
  if (arg.name === 'FRONT_BACK') return ['front', 'front'];
  if (arg.name === 'STOP_OPTION') return ['all', 'all'];
  if (arg.name === 'VIDEO_STATE') return ['on', 'on'];
  if (arg.name === 'CLIP_OPTION') return ['space', 'space'];
  return undefined;
}

function ensureVariable(vars: VarTable, name: string): string {
  const existing = findVariableId(vars.variables as Record<string, unknown[]>, name);
  if (existing) return existing;
  const id = newBlockId();
  (vars.variables as Record<string, unknown[]>)[id] = [name, 0];
  return id;
}

function ensureList(vars: VarTable, name: string): string {
  const existing = findListId(vars.lists, name);
  if (existing) return existing;
  const id = newBlockId();
  vars.lists[id] = [name, []];
  return id;
}

function ensureBroadcast(vars: VarTable, name: string): string {
  const existing = findBroadcastId(vars.broadcasts, name);
  if (existing) return existing;
  const id = newBlockId();
  vars.broadcasts[id] = name;
  return id;
}

/**
 * Build a serialized InputEntry for `value` on input `inputName` of `opcode`.
 * `map` is mutated with any blocks/primitives created.
 */
export function buildInputEntry(
  map: BlocksMap,
  inputName: string,
  opcode: string,
  value: InputValue,
  vars?: VarTable
): InputEntry {
  const info = getOpcode(opcode);
  const argSpec = [...(info?.args0 ?? []), ...(info?.args1 ?? [])].find(a => a.name === inputName);
  const isStatementInput = argSpec?.type === 'input_statement' || argSpec?.type === 'input_statement_group' || argSpec?.type === 'input_dummy';

  if (value === null || value === undefined || value === '') {
    return isStatementInput ? inputStack(null) : inputLiteral(textPrim(''));
  }

  if (typeof value === 'object') {
    if ('input' in value) return value.input as InputEntry;
    if ('primitive' in value) return inputLiteral(value.primitive as Sb3Primitive);
    if ('block' in value) {
      const childId = createBlock(map, value.block as BlockSpec, vars);
      const child = getBlock(map, childId);
      if (child) { child.parent = null; }
      return isStatementInput ? inputStack(childId) : inputBlock(childId);
    }
    if ('variable' in value) {
      const vn = String((value as { variable: string }).variable);
      const vid = vars ? ensureVariable(vars, vn) : vn;
      return inputLiteral(varPrim(vn, vid));
    }
    if ('list' in value) {
      const ln = String((value as { list: string }).list);
      const lid = vars ? ensureList(vars, ln) : ln;
      return inputLiteral(listPrim(ln, lid));
    }
    if ('broadcast' in value) {
      const bn = String((value as { broadcast: string }).broadcast);
      const bid = vars ? ensureBroadcast(vars, bn) : bn;
      return inputLiteral(broadcastPrim(bn, bid));
    }
  }

  // JS literal
  if (isStatementInput) {
    // statement inputs must reference a block id or be empty
    if (typeof value === 'string' && getBlock(map, value)) return inputStack(value);
    throw validationError(`Input ${inputName} of ${opcode} expects a block stack, got literal`, { inputName, opcode, value });
  }
  return inputLiteral(literalPrim(value));
}

// ---------------------------------------------------------------------------
// Graph helpers
// ---------------------------------------------------------------------------

/** All block ids contained in a stack starting at `topId` (following next). */
export function stackIds(map: BlocksMap, topId: string): string[] {
  const ids: string[] = [];
  let cur: string | null = topId;
  const seen = new Set<string>();
  while (cur && !seen.has(cur)) {
    seen.add(cur);
    ids.push(cur);
    const b = getBlock(map, cur);
    if (!b) break;
    cur = b.next;
  }
  return ids;
}

/** Walk up parents to the top-level block id. */
export function stackTop(map: BlocksMap, id: string): string {
  let cur = id;
  const seen = new Set<string>();
  while (true) {
    if (seen.has(cur)) throw validationError('Cycle detected in parent chain', { id });
    seen.add(cur);
    const b = getBlock(map, cur);
    if (!b || !b.parent) return cur;
    cur = b.parent;
  }
}

/** Collect every block id reachable via inputs (descendants). */
export function descendantIds(map: BlocksMap, id: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const visit = (bid: string) => {
    if (seen.has(bid)) return;
    seen.add(bid);
    out.push(bid);
    const b = getBlock(map, bid);
    if (!b) return;
    for (const entry of Object.values(b.inputs)) {
      for (let i = 1; i < entry.length; i++) {
        const ref = entry[i];
        if (typeof ref === 'string' && getBlock(map, ref)) visit(ref);
        // primitives are arrays, no children
      }
    }
  };
  visit(id);
  return out;
}

/** ids referenced by `id`'s inputs (direct children only). */
export function inputChildIds(map: BlocksMap, id: string): string[] {
  const b = getBlock(map, id);
  if (!b) return [];
  const out: string[] = [];
  for (const entry of Object.values(b.inputs)) {
    for (let i = 1; i < entry.length; i++) {
      const ref = entry[i];
      if (typeof ref === 'string' && map[ref] && !isPrimitive(map[ref])) out.push(ref);
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Mutations
// ---------------------------------------------------------------------------

/** Delete a block. cascade=true also deletes its whole stack + orphaned input children. */
export function deleteBlock(map: BlocksMap, id: string, opts: { cascadeStack?: boolean } = {}): string[] {
  const removed: string[] = [];
  const targets = opts.cascadeStack === false ? [id] : stackIds(map, id);
  // also remove descendants of each removed block that aren't part of the stack
  const all = new Set<string>();
  for (const t of targets) {
    all.add(t);
    for (const d of descendantIds(map, t)) all.add(d);
  }
  // unlink neighbours first
  for (const t of all) {
    const b = getBlock(map, t);
    if (!b) continue;
    if (b.next && !all.has(b.next)) {
      const nb = getBlock(map, b.next);
      if (nb) nb.parent = b.parent;
    }
    if (b.parent) {
      const p = getBlock(map, b.parent);
      if (p) {
        for (const [name, entry] of Object.entries(p.inputs)) {
          for (let i = 1; i < entry.length; i++) {
            if (entry[i] === t) {
              const argSpec = inputArgNames(p.opcode).includes(name);
              p.inputs[name] = argSpec || entry.length > 2
                ? inputLiteral(textPrim(''))
                : inputStack(null);
            }
          }
        }
      }
    }
  }
  for (const t of all) {
    if (map[t]) { delete map[t]; removed.push(t); }
  }
  return removed;
}

/** Move a top-level block to new coordinates. */
export function moveBlock(map: BlocksMap, id: string, x: number, y: number): void {
  const b = getBlock(map, id);
  if (!b) throw notFoundError('block', id);
  b.x = x; b.y = y;
}

/** Re-link a block's position inside its parent's input or stack. */
export function reparentBlock(map: BlocksMap, id: string, newParentId: string, inputName: string): void {
  const child = getBlock(map, id);
  const parent = getBlock(map, newParentId);
  if (!child || !parent) throw notFoundError('block', !child ? id : newParentId);
  // detach from old parent
  if (child.parent) {
    const old = getBlock(map, child.parent);
    if (old) {
      for (const [n, entry] of Object.entries(old.inputs)) {
        for (let i = 1; i < entry.length; i++) {
          if (entry[i] === id) old.inputs[n] = inputLiteral(textPrim(''));
        }
      }
      // also fix next/parent chain if it was a stack member
      if (old.next === id) {
        // find previous in stack
        for (const [oid, ob] of Object.entries(map)) {
          if (isBlock(ob) && ob.next === id) { ob.next = child.next; }
        }
        if (old.parent === null) { /* was stack top region */ }
      }
    }
  }
  const isStack = inputArgNames(parent.opcode).includes(inputName) === false &&
    (inputArgNames(parent.opcode).length === 0 || !getOpcode(parent.opcode)?.args0?.some(a => a.name === inputName && a.type?.startsWith('input_value')));
  child.parent = newParentId;
  parent.inputs[inputName] = isStack ? inputStack(id) : inputBlock(id);
}

/** Duplicate a block subtree with fresh ids. Returns map of oldId->newId. */
export function duplicateBlock(map: BlocksMap, id: string, opts: { includeStack?: boolean; dx?: number; dy?: number } = {}): { newId: string; idMap: Record<string, string> } {
  const idMap: Record<string, string> = {};
  const clone = (bid: string): string => {
    if (idMap[bid]) return idMap[bid];
    const b = map[bid];
    if (!isBlock(b)) throw notFoundError('block', bid);
    const nid = newBlockId();
    idMap[bid] = nid;
    const nb: Sb3Block = JSON.parse(JSON.stringify(b));
    nb.next = null; nb.parent = null;
    if (opts.dx !== undefined) nb.x = (nb.x ?? 0) + opts.dx;
    if (opts.dy !== undefined) nb.y = (nb.y ?? 0) + opts.dy;
    map[nid] = nb;
    // clone input children
    for (const [name, entry] of Object.entries(nb.inputs)) {
      for (let i = 1; i < entry.length; i++) {
        const ref = entry[i];
        if (typeof ref === 'string' && isBlock(map[ref])) {
          const cid = clone(ref);
          (nb.inputs[name] as unknown[])[i] = cid;
        }
      }
    }
    return nid;
  };
  const newId = clone(id);
  // optionally clone the rest of the stack
  if (opts.includeStack !== false) {
    const b = getBlock(map, id);
    let cur = b?.next ?? null;
    let prevNew = newId;
    while (cur) {
      const nid = clone(cur);
      const nb = getBlock(map, prevNew);
      const cb = getBlock(map, nid);
      if (nb && cb) { nb.next = nid; cb.parent = prevNew; }
      prevNew = nid;
      cur = getBlock(map, cur)?.next ?? null;
    }
  }
  return { newId, idMap };
}

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

export interface ValidationIssue {
  severity: 'error' | 'warning';
  message: string;
  blockId?: string;
}

export function validateBlocks(
  map: BlocksMap,
  vars?: VarTable,
  opts: { allowExtensionOpcodes?: boolean } = {}
): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const ids = new Set(Object.keys(map));

  for (const [id, raw] of Object.entries(map)) {
    if (isPrimitive(raw)) continue;
    const b = raw as Sb3Block;
    const info = getOpcode(b.opcode);
    if (!info) {
      issues.push({ severity: opts.allowExtensionOpcodes ? 'warning' : 'error', message: `Unknown opcode '${b.opcode}'`, blockId: id });
      continue;
    }
    // next/parent integrity
    if (b.next && !ids.has(b.next)) issues.push({ severity: 'error', message: `next points to missing block ${b.next}`, blockId: id });
    if (b.parent && !ids.has(b.parent)) issues.push({ severity: 'error', message: `parent points to missing block ${b.parent}`, blockId: id });
    if (b.next === id || b.parent === id) issues.push({ severity: 'error', message: 'block references itself', blockId: id });
    // topLevel consistency
    const shouldBeTop = isTopLevel(b.opcode) && !b.parent;
    if (b.topLevel && b.parent) issues.push({ severity: 'error', message: 'topLevel block has a parent', blockId: id });
    if (!b.topLevel && !b.parent && isTopLevel(b.opcode)) issues.push({ severity: 'warning', message: 'stackable block missing parent', blockId: id });
    if (isReporter(b.opcode) && b.topLevel) issues.push({ severity: 'error', message: 'reporter block marked topLevel', blockId: id });
    if (b.shadow && b.topLevel) issues.push({ severity: 'error', message: 'shadow block marked topLevel', blockId: id });
    // input names
    const validInputs = new Set(inputArgNames(b.opcode));
    for (const name of Object.keys(b.inputs)) {
      if (!validInputs.has(name) && !b.opcode.startsWith('procedures_')) {
        issues.push({ severity: 'warning', message: `input '${name}' not declared for ${b.opcode}`, blockId: id });
      }
      const entry = b.inputs[name];
      if (!Array.isArray(entry) || entry.length < 2) {
        issues.push({ severity: 'error', message: `malformed input '${name}'`, blockId: id });
        continue;
      }
      for (let i = 1; i < entry.length; i++) {
        const ref = entry[i];
        if (typeof ref === 'string' && ref && !ids.has(ref)) {
          issues.push({ severity: 'error', message: `input '${name}' references missing block ${ref}`, blockId: id });
        }
      }
    }
    // fields
    const validFields = new Set(fieldArgNames(b.opcode));
    for (const name of Object.keys(b.fields)) {
      if (!validFields.has(name) && !b.opcode.startsWith('procedures_')) {
        issues.push({ severity: 'warning', message: `field '${name}' not declared for ${b.opcode}`, blockId: id });
      }
    }
  }

  // cycle detection on next pointers
  for (const [id, raw] of Object.entries(map)) {
    if (!isBlock(raw)) continue;
    const seen = new Set<string>();
    let cur: string | null = id;
    while (cur) {
      if (seen.has(cur)) { issues.push({ severity: 'error', message: `cycle in next chain at ${cur}`, blockId: id }); break; }
      seen.add(cur);
      const b = getBlock(map, cur);
      cur = b?.next ?? null;
    }
  }

  // variable/list/broadcast existence
  if (vars) {
    const varNames = new Set(Object.values(vars.variables).map(v => Array.isArray(v) ? v[0] : ''));
    const listNames = new Set(Object.values(vars.lists).map(v => Array.isArray(v) ? v[0] : ''));
    const bcNames = new Set(Object.values(vars.broadcasts));
    for (const [id, raw] of Object.entries(map)) {
      if (!isBlock(raw)) continue;
      for (const [fname, fentry] of Object.entries(raw.fields)) {
        if (!Array.isArray(fentry)) continue;
        const val = fentry[0];
        if (fname === 'VARIABLE' && typeof val === 'string' && val && !varNames.has(val)) {
          issues.push({ severity: 'warning', message: `field VARIABLE references unknown variable '${val}'`, blockId: id });
        }
        if (fname === 'LIST' && typeof val === 'string' && val && !listNames.has(val)) {
          issues.push({ severity: 'warning', message: `field LIST references unknown list '${val}'`, blockId: id });
        }
        if ((fname === 'BROADCAST_OPTION' || fname === 'BROADCAST_MENU') && typeof val === 'string' && val && !bcNames.has(val)) {
          issues.push({ severity: 'warning', message: `field ${fname} references unknown broadcast '${val}'`, blockId: id });
        }
      }
      // primitive refs inside inputs
      for (const entry of Object.values(raw.inputs)) {
        for (let i = 1; i < entry.length; i++) {
          const ref = entry[i];
          if (Array.isArray(ref)) {
            const kind = ref[0];
            if (kind === 12 && typeof ref[1] === 'string' && ref[1] && !varNames.has(ref[1])) {
              issues.push({ severity: 'warning', message: `input references unknown variable '${ref[1]}'`, blockId: id });
            }
            if (kind === 13 && typeof ref[1] === 'string' && ref[1] && !listNames.has(ref[1])) {
              issues.push({ severity: 'warning', message: `input references unknown list '${ref[1]}'`, blockId: id });
            }
            if (kind === 11 && typeof ref[1] === 'string' && ref[1] && !bcNames.has(ref[1])) {
              issues.push({ severity: 'warning', message: `input references unknown broadcast '${ref[1]}'`, blockId: id });
            }
          }
        }
      }
    }
  }
  return issues;
}

// ---------------------------------------------------------------------------
// Tree serialization (compact)
// ---------------------------------------------------------------------------

export interface TreeNode {
  id: string;
  opcode: string;
  inputs?: Record<string, unknown>;
  fields?: Record<string, unknown>;
  shadow?: boolean;
  x?: number;
  y?: number;
  next?: string | null;
  children?: Record<string, TreeNode | TreeNode[] | null>;
}

/** Serialize a block (and its input children recursively) to a compact tree. */
export function blockToTree(map: BlocksMap, id: string, depth = 0): TreeNode | null {
  const raw = map[id];
  if (!raw) return null;
  if (isPrimitive(raw)) {
    return { id, opcode: `prim_${raw[0]}`, inputs: { value: raw.slice(1) } };
  }
  const b = raw;
  const node: TreeNode = { id, opcode: b.opcode };
  if (b.shadow) node.shadow = true;
  if (b.x !== undefined) node.x = b.x;
  if (b.y !== undefined) node.y = b.y;
  if (Object.keys(b.fields).length) {
    node.fields = {};
    for (const [k, v] of Object.entries(b.fields)) node.fields[k] = Array.isArray(v) ? v[0] : v;
  }
  const childEntries: Record<string, TreeNode | TreeNode[] | null> = {};
  let hasChildren = false;
  for (const [name, entry] of Object.entries(b.inputs)) {
    const refs: TreeNode[] = [];
    for (let i = 1; i < entry.length; i++) {
      const ref = entry[i];
      if (typeof ref === 'string' && map[ref]) {
        const t = depth < 12 ? blockToTree(map, ref, depth + 1) : { id: ref, opcode: '...' };
        if (t) refs.push(t);
      } else if (Array.isArray(ref)) {
        refs.push({ id: `prim:${JSON.stringify(ref)}`, opcode: `prim_${ref[0]}`, inputs: { value: ref.slice(1) } });
      }
    }
    if (refs.length === 1) childEntries[name] = refs[0];
    else if (refs.length > 1) childEntries[name] = refs;
    else childEntries[name] = null;
    if (refs.length) hasChildren = true;
  }
  if (hasChildren) node.children = childEntries;
  return node;
}
