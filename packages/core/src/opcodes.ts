import opcodesJson from './opcodes.json' with { type: 'json' };

export interface ArgSpec {
  type: string;
  name: string;
  check?: string;
  options?: unknown;
  variableTypes?: string[];
  defaultType?: string;
  [k: string]: unknown;
}

export interface OpcodeInfo {
  category: string;
  message0?: string;
  message1?: string;
  args0?: ArgSpec[];
  args1?: ArgSpec[];
  extensions?: string[];
  output?: string | null;
  outputShape?: number | null;
  previousStatement?: boolean | null;
  nextStatement?: boolean | null;
  inputsInline?: boolean | string;
  colour?: number;
  mutator?: string;
  mutation?: boolean;
  menu?: boolean;
  id?: string;
  [k: string]: unknown;
}

export const OPCODES: Record<string, OpcodeInfo> = opcodesJson as unknown as Record<string, OpcodeInfo>;

export function getOpcode(opcode: string): OpcodeInfo | undefined {
  return OPCODES[opcode];
}

export function listOpcodes(category?: string): string[] {
  const keys = Object.keys(OPCODES);
  if (!category) return keys;
  return keys.filter(k => OPCODES[k].category === category);
}

export function opcodeCategory(opcode: string): string | undefined {
  return OPCODES[opcode]?.category;
}

/** Does this opcode produce a value (reporter)? */
export function isReporter(opcode: string): boolean {
  const ext = OPCODES[opcode]?.extensions ?? [];
  return ext.includes('output_number') || ext.includes('output_string') || ext.includes('output_boolean');
}

export function isHat(opcode: string): boolean {
  const ext = OPCODES[opcode]?.extensions ?? [];
  return ext.includes('shape_hat');
}

export function isTopLevel(opcode: string): boolean {
  return isHat(opcode) || isStatement(opcode);
}

export function isStatement(opcode: string): boolean {
  const ext = OPCODES[opcode]?.extensions ?? [];
  return ext.includes('shape_statement');
}

/** Argument names that are inputs (vs fields). */
export function inputArgNames(opcode: string): string[] {
  const info = OPCODES[opcode];
  if (!info) return [];
  const names: string[] = [];
  for (const arg of [...(info.args0 ?? []), ...(info.args1 ?? [])]) {
    if (arg.type?.startsWith('input_')) names.push(arg.name);
  }
  return names;
}

export function fieldArgNames(opcode: string): string[] {
  const info = OPCODES[opcode];
  if (!info) return [];
  const names: string[] = [];
  for (const arg of [...(info.args0 ?? []), ...(info.args1 ?? [])]) {
    if (arg.type?.startsWith('field_')) names.push(arg.name);
  }
  return names;
}
