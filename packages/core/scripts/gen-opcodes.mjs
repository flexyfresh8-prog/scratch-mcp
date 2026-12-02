#!/usr/bin/env node
/**
 * Generates src/opcodes.json from the vendored Scratch Blocks sources
 * (scratch-blocks src/blocks/*.ts, Apache-2.0, scratch-foundation).
 *
 * Each block file assigns `Blockly.Blocks.<opcode> = { init() { this.jsonInit({...}) } }`.
 * We transpile the TS, evaluate the block objects with a stubbed Blockly/this,
 * capture the jsonInit payload, and emit compact opcode metadata.
 */
import { readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { transformSync } from 'esbuild';

const here = dirname(fileURLToPath(import.meta.url));
const vendorDir = join(here, '..', 'vendor', 'scratch-blocks');
const outFile = join(here, '..', 'src', 'opcodes.json');

const MSG = JSON.parse(readFileSync(join(vendorDir, 'en.json'), 'utf8'));

const CATEGORY_BY_FILE = {
  motion: 'motion',
  looks: 'looks',
  sound: 'sound',
  event: 'events',
  control: 'control',
  sensing: 'sensing',
  operators: 'operators',
  math: 'operators',
  data: 'variables',
  procedures: 'procedures',
  text: 'looks',
  colour: 'looks',
  note: 'looks',
  matrix: 'looks'
};

// ---- stubs -----------------------------------------------------------------

function makeMsgProxy() {
  return new Proxy({}, {
    get: (_t, prop) => {
      if (typeof prop !== 'string') return undefined;
      return MSG[prop] ?? prop;
    }
  });
}

// Deep "anything goes" proxy for Blockly sub-objects (Procedures, Variables, ...)
function anyProxy() {
  const fn = function () { return anyProxy(); };
  return new Proxy(fn, {
    get: (_t, prop) => {
      if (prop === Symbol.toPrimitive) return () => '';
      if (prop === 'toJSON') return () => undefined;
      return anyProxy();
    },
    apply: () => anyProxy(),
    construct: () => anyProxy()
  });
}

const BlocklyStub = new Proxy({
  Msg: makeMsgProxy(),
  Xml: { domToText: (x) => x, textToDom: (x) => x },
  utils: anyProxy(),
  Procedures: anyProxy(),
  Variables: anyProxy(),
  Extensions: { register: () => {} },
  FieldDropdown: class {},
  FieldNote: class {},
  FieldImage: class {},
  FieldLabel: class {},
  FieldNumber: class {},
  FieldAngle: class {},
  FieldColourSlider: class {},
  FieldVariable: class {},
  FieldTextInput: class {},
  Block: class {}
}, {
  get: (t, prop) => (prop in t ? t[prop] : anyProxy())
});

const CONSTANTS = {
  SCALAR_VARIABLE_TYPE: '',
  BROADCAST_MESSAGE_VARIABLE_TYPE: 'broadcast_msg',
  LIST_VARIABLE_TYPE: 'list',
  PROCEDURES_DEFINITION_BLOCK_TYPE: 'procedures_definition',
  PROCEDURES_DECLARATION_BLOCK_TYPE: 'procedures_declaration',
  PROCEDURES_PROTOTYPE_BLOCK_TYPE: 'procedures_prototype',
  PROCEDURES_CALL_BLOCK_TYPE: 'procedures_call',
  OUTPUT_SHAPE_HEXAGONAL: 1,
  OUTPUT_SHAPE_ROUND: 2,
  NEW_BROADCAST_MESSAGE_ID: 'NEW_BROADCAST_MESSAGE_ID'
};

const EXTRA_GLOBALS = {
  Constants: CONSTANTS,
  scratchBlocksUtils: new Proxy({ compareStrings: (a, b) => String(a).localeCompare(String(b)) }, {
    get: (t, p) => (p in t ? t[p] : () => 0)
  }),
  ScratchProcedures: anyProxy(),
  renameVariable: () => {},
  randomColour: () => '#000000',
  FieldTextInputRemovable: class {},
  FlyoutCheckboxIcon: class {},
  ScratchVariableMap: class {},
  ScratchVariableModel: class {},
  getProcCode: () => 'proc',
  DuplicateOnDragDraggable: class {},
  DelegateToParentDraggable: class {},
  removeArgumentCallback_: () => {},
  removeAllInputs_: () => {},
  delegateContextMenuToPrototypeParent: () => {}
};

// fake block `this`
function makeBlockThis() {
  const captured = { defs: [] };
  const self = {
    workspace: { options: { parentWorkspace: null, pathToMedia: '' } },
    isInFlyout: false,
    jsonInit(def) { captured.defs.push(def); },
    setOutput() {}, setPreviousStatement() {}, setNextStatement() {},
    setInputsInline() {}, setOutputShape() {}, setColour() {},
    setTooltip() {}, setHelpUrl() {}, setMutator() {}, setStyle() {},
    setDeletable() {}, setDragStrategy() {},
    appendDummyInput() { return { appendField() { return this; } }; },
    appendValueInput() { return { appendField() { return this; } }; },
    appendStatementInput() { return { appendField() { return this; } }; },
    getInput() { return null; }, getField() { return null; },
    getProcedureDef() { return null; },
    doProcedureUpdate_() {},
    type: 0
  };
  return { self, captured };
}

// ---- extraction ------------------------------------------------------------

function* iterBlockObjects(js) {
  // find `Blockly.Blocks.<name> = {` ... balanced braces
  const re = /Blockly\.Blocks\.([A-Za-z0-9_]+)\s*=\s*\{/g;
  let m;
  while ((m = re.exec(js))) {
    const name = m[1];
    const start = re.lastIndex - 1; // at '{'
    let depth = 0, i = start, inStr = null, esc = false, inTpl = false, tplDepth = 0;
    for (; i < js.length; i++) {
      const c = js[i];
      if (inStr) {
        if (esc) { esc = false; continue; }
        if (c === '\\') { esc = true; continue; }
        if (c === inStr) inStr = null;
        continue;
      }
      if (inTpl) {
        if (esc) { esc = false; continue; }
        if (c === '\\') { esc = true; continue; }
        if (c === '`') { inTpl = false; continue; }
        continue;
      }
      if (c === '"' || c === "'" || c === '`') { inStr = c; inTpl = c === '`'; continue; }
      if (c === '/' && js[i + 1] === '/') { while (i < js.length && js[i] !== '\n') i++; continue; }
      if (c === '/' && js[i + 1] === '*') { i += 2; while (i < js.length && !(js[i] === '*' && js[i + 1] === '/')) i++; i++; continue; }
      if (c === '{') depth++;
      else if (c === '}') { depth--; if (depth === 0) break; }
    }
    yield { name, text: js.slice(start, i + 1) };
  }
}

function simplify(value, depth = 0) {
  if (depth > 6) return undefined;
  if (value === null || typeof value === 'number' || typeof value === 'boolean') return value;
  if (typeof value === 'string') return value;
  if (typeof value === 'function') return undefined;
  if (Array.isArray(value)) return value.map(v => simplify(v, depth + 1)).filter(v => v !== undefined);
  if (typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      const s = simplify(v, depth + 1);
      if (s !== undefined) out[k] = s;
    }
    return out;
  }
  return undefined;
}

const opcodes = {};
const failures = [];
const files = readdirSync(vendorDir).filter(f => f.endsWith('.ts'));

for (const file of files) {
  const category = CATEGORY_BY_FILE[file.replace(/\.ts$/, '')] ?? 'misc';
  const src = readFileSync(join(vendorDir, file), 'utf8');
  const js = transformSync(src, { loader: 'ts', format: 'esm' }).code;
  for (const { name, text } of iterBlockObjects(js)) {
    let defObj;
    try {
      // eslint-disable-next-line no-eval
      defObj = eval(`(${text})`);
    } catch (e) {
      failures.push({ opcode: name, error: `eval: ${e.message}` });
      continue;
    }
    if (!defObj || typeof defObj.init !== 'function') {
      failures.push({ opcode: name, error: 'no init' });
      continue;
    }
    const { self, captured } = makeBlockThis();
    globalThis.Blockly = BlocklyStub;
    for (const [k, v] of Object.entries(EXTRA_GLOBALS)) globalThis[k] = v;
    try {
      defObj.init.call(self);
    } catch (e) {
      failures.push({ opcode: name, error: `init: ${e.message}` });
    }
    delete globalThis.Blockly;
    for (const k of Object.keys(EXTRA_GLOBALS)) delete globalThis[k];
    if (!captured.defs.length) {
      failures.push({ opcode: name, error: 'no jsonInit captured' });
      continue;
    }
    const def = simplify(captured.defs[0]);
    opcodes[name] = { category, ...def };
  }
}

const manual = JSON.parse(readFileSync(join(here, 'manual-opcodes.json'), 'utf8'));
const merged = { ...opcodes, ...manual };
// C-block else branch is added dynamically by scratch_c_block_wrap at runtime
if (merged.control_if?.args1 && !merged.control_if.args1.some(a => a.name === 'SUBSTACK2')) {
  merged.control_if.args1.push({ type: 'input_statement', name: 'SUBSTACK2' });
}
writeFileSync(outFile, JSON.stringify(merged, null, 1) + '\n');
console.log(`wrote ${Object.keys(merged).length} opcodes to ${outFile}`);
if (failures.length) {
  console.log('failures:', failures.length);
  for (const f of failures.slice(0, 30)) console.log(' -', f.opcode, f.error);
}
