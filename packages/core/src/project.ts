import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync, existsSync, readdirSync, copyFileSync } from 'node:fs';
import { join, basename } from 'node:path';
import VM from 'scratch-vm';
import storagePkg from 'scratch-storage';
const { ScratchStorage } = storagePkg as unknown as { ScratchStorage: new () => import('scratch-storage').ScratchStorage };
import JSZip from 'jszip';

import {
  BlocksMap, isBlock, VarTable,
  createBlock, deleteBlock, moveBlock, duplicateBlock, validateBlocks,
  getBlock, blockToTree, buildInputEntry, ValidationIssue
} from './blocks.js';
import { compileScript, decompileBlocks, compileStatements as compileStatementsInternal, SpriteScriptIR, IRStatement } from './ir.js';
import { getOpcode, listOpcodes, inputArgNames } from './opcodes.js';
import { newBlockId } from './ids.js';
import { validationError, notFoundError } from './errors.js';
import { HeadlessRenderer } from './headless-renderer.js';
import { blocksToXml } from './xml.js';

// ---------------------------------------------------------------------------
// Types mirroring project.json (sb3)
// ---------------------------------------------------------------------------

export interface Sb3Costume {
  name: string;
  dataFormat: string;
  assetId: string;
  md5ext: string;
  rotationCenterX?: number;
  rotationCenterY?: number;
  bitmapResolution?: number;
}

export interface Sb3Sound {
  name: string;
  dataFormat: string;
  assetId: string;
  md5ext: string;
  format?: string;
  rate?: number;
  sampleCount?: number;
}

export interface Sb3Target {
  isStage: boolean;
  name: string;
  variables: Record<string, unknown[]>;
  lists: Record<string, unknown[]>;
  broadcasts: Record<string, string>;
  blocks: BlocksMap;
  comments: Record<string, unknown>;
  costumes: Sb3Costume[];
  sounds: Sb3Sound[];
  currentCostume: number;
  volume: number;
  layerOrder: number;
  // sprite props
  visible?: boolean;
  x?: number;
  y?: number;
  size?: number;
  direction?: number;
  draggable?: boolean;
  rotationStyle?: string;
  // stage props
  tempo?: number;
  videoTransparency?: number;
  videoState?: string;
}

export interface ProjectDoc {
  targets: Sb3Target[];
  monitors: unknown[];
  extensions: string[];
  meta: { semver: string; vm: string; agent: string };
}

const DEFAULT_COSTUME_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48"><rect x="4" y="4" width="40" height="40" rx="8" fill="#4C97FF" stroke="#3373CC" stroke-width="2"/><circle cx="24" cy="20" r="6" fill="#ffffff"/><rect x="14" y="30" width="20" height="4" rx="2" fill="#ffffff"/></svg>`;
const DEFAULT_BACKDROP_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 480 360"><rect width="480" height="360" fill="#5cb1ff"/><circle cx="400" cy="60" r="36" fill="#ffe066"/><rect y="260" width="480" height="100" fill="#6ecb63"/></svg>`;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

export function md5(data: Buffer | string): string {
  return createHash('md5').update(data).digest('hex');
}

function svgToDataUri(svg: string): string {
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}

function guessImageSize(svg: string): { w: number; h: number } {
  const m = svg.match(/viewBox="([^"]+)"/);
  if (m) {
    const parts = m[1].split(/[\s,]+/).map(Number);
    if (parts.length === 4 && parts[2] > 0 && parts[3] > 0) return { w: parts[2], h: parts[3] };
  }
  const w = svg.match(/width="([\d.]+)"/), h = svg.match(/height="([\d.]+)"/);
  if (w && h) return { w: parseFloat(w[1]), h: parseFloat(h[1]) };
  return { w: 48, h: 48 };
}

function emptyTarget(isStage: boolean, name: string, layerOrder: number): Sb3Target {
  return {
    isStage,
    name,
    variables: {},
    lists: {},
    broadcasts: {},
    blocks: {},
    comments: {},
    costumes: [],
    sounds: [],
    currentCostume: 0,
    volume: 100,
    layerOrder,
    ...(isStage
      ? { tempo: 60, videoTransparency: 50, videoState: 'on' }
      : { visible: true, x: 0, y: 0, size: 100, direction: 90, draggable: false, rotationStyle: 'all around' })
  };
}

function newProjectDoc(): ProjectDoc {
  const stage = emptyTarget(true, 'Stage', 0);
  stage.costumes.push({
    name: 'backdrop1',
    dataFormat: 'svg',
    assetId: md5(DEFAULT_BACKDROP_SVG),
    md5ext: `${md5(DEFAULT_BACKDROP_SVG)}.svg`,
    rotationCenterX: 240,
    rotationCenterY: 180
  });
  return {
    targets: [stage],
    monitors: [],
    extensions: [],
    meta: { semver: '3.0.0', vm: '0.0.0', agent: 'scratchmcp' }
  };
}

// ---------------------------------------------------------------------------
// Project engine
// ---------------------------------------------------------------------------

export interface ChangeEvent {
  revision: number;
  kind: string;
  summary: string;
}

export class ScratchProject {
  readonly dir: string | null;
  doc: ProjectDoc;
  revision = 0;
  private undoStack: string[] = [];
  private redoStack: string[] = [];
  private listeners = new Set<(e: ChangeEvent) => void>();

  // runtime
  vm: any = null;
  storage: any = null;
  renderer: HeadlessRenderer | null = null;
  private vmLoaded = false;
  private vmDirty = true;
  private executionTrace: { t: number; target: string; top: string; opcode: string; status: string }[] = [];
  private traceTimer: NodeJS.Timeout | null = null;

  private constructor(dir: string | null, doc: ProjectDoc) {
    this.dir = dir;
    this.doc = doc;
  }

  static create(dir?: string): ScratchProject {
    const p = new ScratchProject(dir ?? null, newProjectDoc());
    return p;
  }

  static open(dir: string): ScratchProject {
    const file = join(dir, 'project.json');
    if (!existsSync(file)) throw notFoundError('project', file);
    const doc = JSON.parse(readFileSync(file, 'utf8')) as ProjectDoc;
    return new ScratchProject(dir, doc);
  }

  onChange(fn: (e: ChangeEvent) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private emit(kind: string, summary: string): void {
    this.revision++;
    this.vmDirty = true;
    const e: ChangeEvent = { revision: this.revision, kind, summary };
    for (const fn of this.listeners) { try { fn(e); } catch { /* ignore */ } }
  }

  /** Snapshot for undo. Call before mutating doc. */
  private checkpoint(): void {
    this.undoStack.push(JSON.stringify(this.doc));
    if (this.undoStack.length > 100) this.undoStack.shift();
    this.redoStack = [];
  }

  undo(): boolean {
    const snap = this.undoStack.pop();
    if (!snap) return false;
    this.redoStack.push(JSON.stringify(this.doc));
    this.doc = JSON.parse(snap);
    this.vmDirty = true;
    this.revision++;
    this.emit('undo', 'undo');
    return true;
  }

  redo(): boolean {
    const snap = this.redoStack.pop();
    if (!snap) return false;
    this.undoStack.push(JSON.stringify(this.doc));
    this.doc = JSON.parse(snap);
    this.vmDirty = true;
    this.revision++;
    this.emit('redo', 'redo');
    return true;
  }

  canUndo(): boolean { return this.undoStack.length > 0; }
  canRedo(): boolean { return this.redoStack.length > 0; }

  // -------------------------------------------------------------------------
  // Persistence
  // -------------------------------------------------------------------------

  save(dir?: string): void {
    const target = dir ?? this.dir;
    if (!target) throw validationError('No project directory; pass dir or create with one');
    mkdirSync(join(target, 'assets'), { recursive: true });
    writeFileSync(join(target, 'project.json'), JSON.stringify(this.doc, null, 2));
    // write any inline asset data we track in memory
    for (const [id, data] of this.pendingAssets) {
      writeFileSync(join(target, 'assets', id), data);
    }
    this.pendingAssets.clear();
  }

  private pendingAssets = new Map<string, Buffer>();

  async exportSb3(): Promise<Buffer> {
    const zip = new JSZip();
    zip.file('project.json', JSON.stringify(this.doc));
    const seen = new Set<string>();
    for (const t of this.doc.targets) {
      for (const c of t.costumes ?? []) {
        const fname = c.md5ext || `${c.assetId}.${c.dataFormat}`;
        if (seen.has(fname)) continue;
        seen.add(fname);
        const data = this.readAsset(c.assetId, c.dataFormat);
        if (data) zip.file(fname, data);
      }
      for (const s of t.sounds ?? []) {
        const fname = s.md5ext || `${s.assetId}.${s.dataFormat}`;
        if (seen.has(fname)) continue;
        seen.add(fname);
        const data = this.readAsset(s.assetId, s.dataFormat);
        if (data) zip.file(fname, data);
      }
    }
    return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
  }

  static async importSb3(buf: Buffer, dir?: string): Promise<ScratchProject> {
    const zip = await JSZip.loadAsync(buf);
    const pj = zip.file('project.json');
    if (!pj) throw validationError('Not a valid .sb3: missing project.json');
    const doc = JSON.parse(await pj.async('string')) as ProjectDoc;
    const p = new ScratchProject(dir ?? null, doc);
    // extract assets into memory + pending for save
    for (const t of doc.targets) {
      for (const c of t.costumes ?? []) {
        const fname = c.md5ext || `${c.assetId}.${c.dataFormat}`;
        const f = zip.file(new RegExp(`(^|/)${fname.replace('.', '\\.')}$`));
        const file = Array.isArray(f) ? f[0] : f;
        if (file) {
          const data = Buffer.from(await file.async('uint8array'));
          p.pendingAssets.set(fname, data);
          if (p.dir) {
            mkdirSync(join(p.dir, 'assets'), { recursive: true });
            writeFileSync(join(p.dir, 'assets', fname), data);
          }
        }
      }
      for (const s of t.sounds ?? []) {
        const fname = s.md5ext || `${s.assetId}.${s.dataFormat}`;
        const f = zip.file(new RegExp(`(^|/)${fname.replace('.', '\\.')}$`));
        const file = Array.isArray(f) ? f[0] : f;
        if (file) {
          const data = Buffer.from(await file.async('uint8array'));
          p.pendingAssets.set(fname, data);
          if (p.dir) {
            mkdirSync(join(p.dir, 'assets'), { recursive: true });
            writeFileSync(join(p.dir, 'assets', fname), data);
          }
        }
      }
    }
    return p;
  }

  private readAsset(assetId: string, dataFormat: string): Buffer | null {
    // search pending, then assets dir, then storage cache
    const fname = `${assetId}.${dataFormat}`;
    if (this.pendingAssets.has(fname)) return this.pendingAssets.get(fname)!;
    if (this.dir) {
      const p = join(this.dir, 'assets', fname);
      if (existsSync(p)) return readFileSync(p);
      // try all files matching assetId.*
      const adir = join(this.dir, 'assets');
      if (existsSync(adir)) {
        for (const f of readdirSync(adir)) {
          if (f.startsWith(assetId + '.')) return readFileSync(join(adir, f));
        }
      }
    }
    if (this.storage) {
      const asset = this.storage.get(assetId);
      if (asset?.data) {
        const d = asset.data as unknown;
        if (d instanceof Uint8Array) return Buffer.from(d);
        if (typeof d === 'string') return Buffer.from(d, 'utf8');
      }
    }
    return null;
  }

  // -------------------------------------------------------------------------
  // Targets
  // -------------------------------------------------------------------------

  get stage(): Sb3Target {
    const s = this.doc.targets.find(t => t.isStage);
    if (!s) throw validationError('Project has no stage');
    return s;
  }

  get sprites(): Sb3Target[] {
    return this.doc.targets.filter(t => !t.isStage);
  }

  findTarget(ref: string): Sb3Target {
    const byName = this.doc.targets.find(t => t.name === ref);
    if (byName) return byName;
    const byId = this.doc.targets.find(t => (t as unknown as { id?: string }).id === ref);
    if (byId) return byId;
    throw notFoundError('sprite', ref);
  }

  varTable(t: Sb3Target): VarTable {
    return { variables: t.variables, lists: t.lists, broadcasts: this.stage.broadcasts };
  }

  // -------------------------------------------------------------------------
  // Sprite management
  // -------------------------------------------------------------------------

  listSprites(): { name: string; isStage: boolean; x?: number; y?: number; direction?: number; size?: number; costume?: string; visible?: boolean }[] {
    return this.doc.targets.map(t => ({
      name: t.name,
      isStage: t.isStage,
      x: t.x, y: t.y, direction: t.direction, size: t.size,
      costume: t.costumes[t.currentCostume]?.name,
      visible: t.visible
    }));
  }

  createSprite(opts: { name?: string; svg?: string; x?: number; y?: number; costumeName?: string } = {}): Sb3Target {
    this.checkpoint();
    const name = this.uniqueSpriteName(opts.name ?? `Sprite${this.sprites.length + 1}`);
    const t = emptyTarget(false, name, this.doc.targets.length);
    const svg = opts.svg ?? DEFAULT_COSTUME_SVG;
    this.addCostumeToTarget(t, svg, opts.costumeName ?? name, 'image/svg+xml');
    t.x = opts.x ?? 0; t.y = opts.y ?? 0;
    this.doc.targets.push(t);
    this.emit('sprite.create', `created sprite ${name}`);
    return t;
  }

  private uniqueSpriteName(base: string): string {
    let name = base, i = 2;
    const names = new Set(this.doc.targets.map(t => t.name));
    while (names.has(name)) name = `${base}${i++}`;
    return name;
  }

  deleteSprite(ref: string): void {
    this.checkpoint();
    const t = this.findTarget(ref);
    if (t.isStage) throw validationError('Cannot delete the stage');
    this.doc.targets = this.doc.targets.filter(x => x !== t);
    this.emit('sprite.delete', `deleted sprite ${t.name}`);
  }

  duplicateSprite(ref: string): Sb3Target {
    this.checkpoint();
    const src = this.findTarget(ref);
    const copy = JSON.parse(JSON.stringify(src)) as Sb3Target;
    copy.name = this.uniqueSpriteName(`${src.name} copy`);
    // new block ids to avoid collisions are unnecessary (per-target maps)
    copy.layerOrder = this.doc.targets.length;
    this.doc.targets.push(copy);
    this.emit('sprite.duplicate', `duplicated sprite ${src.name}`);
    return copy;
  }

  renameSprite(ref: string, newName: string): void {
    this.checkpoint();
    const t = this.findTarget(ref);
    if (t.isStage && newName !== 'Stage') throw validationError('Stage must be named Stage');
    t.name = newName;
    this.emit('sprite.rename', `renamed to ${newName}`);
  }

  setSpritePosition(ref: string, x: number, y: number): void {
    this.checkpoint();
    const t = this.findTarget(ref);
    t.x = x; t.y = y;
    this.emit('sprite.move', `${t.name} -> (${x},${y})`);
  }

  setSpriteRotation(ref: string, direction: number): void {
    this.checkpoint();
    const t = this.findTarget(ref);
    t.direction = ((direction % 360) + 360) % 360;
    this.emit('sprite.rotate', `${t.name} direction=${t.direction}`);
  }

  setSpriteScale(ref: string, size: number): void {
    this.checkpoint();
    const t = this.findTarget(ref);
    t.size = size;
    this.emit('sprite.scale', `${t.name} size=${size}`);
  }

  setSpriteVisibility(ref: string, visible: boolean): void {
    this.checkpoint();
    const t = this.findTarget(ref);
    t.visible = visible;
    this.emit('sprite.visibility', `${t.name} visible=${visible}`);
  }

  getSpriteState(ref: string): Record<string, unknown> {
    const t = this.findTarget(ref);
    return {
      name: t.name,
      isStage: t.isStage,
      x: t.x, y: t.y,
      direction: t.direction,
      size: t.size,
      visible: t.visible,
      costume: t.costumes[t.currentCostume]?.name,
      costumeIndex: t.currentCostume,
      costumes: (t.costumes ?? []).map(c => c.name),
      sounds: (t.sounds ?? []).map(s => s.name),
      volume: t.volume,
      blocks: Object.keys(t.blocks ?? {}).filter(id => isBlock(t.blocks[id])).length,
      variables: Object.values(t.variables).map(v => Array.isArray(v) ? { name: v[0], value: v[1] } : null).filter(Boolean),
      lists: Object.values(t.lists).map(v => Array.isArray(v) ? { name: v[0], length: Array.isArray(v[1]) ? v[1].length : 0 } : null).filter(Boolean)
    };
  }

  // -------------------------------------------------------------------------
  // Assets
  // -------------------------------------------------------------------------

  private addCostumeToTarget(t: Sb3Target, data: Buffer | string, name: string, mimeOrExt: string): Sb3Costume {
    const isSvg = mimeOrExt.includes('svg') || (typeof data === 'string' && data.includes('<svg'));
    const buf = typeof data === 'string' ? Buffer.from(data, 'utf8') : data;
    const dataFormat = isSvg ? 'svg' : 'png';
    const assetId = md5(buf);
    const md5ext = `${assetId}.${dataFormat}`;
    this.pendingAssets.set(md5ext, buf);
    const { w, h } = isSvg ? guessImageSize(buf.toString('utf8')) : { w: 48, h: 48 };
    const costume: Sb3Costume = {
      name,
      dataFormat,
      assetId,
      md5ext,
      rotationCenterX: w / 2,
      rotationCenterY: h / 2
    };
    t.costumes.push(costume);
    return costume;
  }

  importCostume(ref: string, data: Buffer | string, opts: { name?: string; mime?: string } = {}): Sb3Costume {
    this.checkpoint();
    const t = this.findTarget(ref);
    const c = this.addCostumeToTarget(t, data, opts.name ?? `costume${t.costumes.length + 1}`, opts.mime ?? '');
    this.emit('asset.costume', `imported costume ${c.name} to ${t.name}`);
    return c;
  }

  createSvgCostume(ref: string, svg: string, opts: { name?: string } = {}): Sb3Costume {
    if (!svg.includes('<svg')) throw validationError('Not valid SVG');
    return this.importCostume(ref, svg, { name: opts.name, mime: 'image/svg+xml' });
  }

  createBackdrop(svg: string, opts: { name?: string } = {}): Sb3Costume {
    this.checkpoint();
    const c = this.addCostumeToTarget(this.stage, svg, opts.name ?? `backdrop${this.stage.costumes.length + 1}`, 'image/svg+xml');
    this.emit('asset.backdrop', `created backdrop ${c.name}`);
    return c;
  }

  editCostume(ref: string, costumeName: string, svg: string): Sb3Costume {
    this.checkpoint();
    const t = this.findTarget(ref);
    const c = t.costumes.find(x => x.name === costumeName);
    if (!c) throw notFoundError('costume', costumeName);
    const buf = Buffer.from(svg, 'utf8');
    const assetId = md5(buf);
    c.assetId = assetId;
    c.md5ext = `${assetId}.${c.dataFormat}`;
    c.rotationCenterX = guessImageSize(svg).w / 2;
    c.rotationCenterY = guessImageSize(svg).h / 2;
    this.pendingAssets.set(c.md5ext, buf);
    this.emit('asset.costume.edit', `edited costume ${costumeName}`);
    return c;
  }

  deleteCostume(ref: string, costumeName: string): void {
    this.checkpoint();
    const t = this.findTarget(ref);
    const idx = t.costumes.findIndex(x => x.name === costumeName);
    if (idx < 0) throw notFoundError('costume', costumeName);
    if (t.costumes.length <= 1) throw validationError('Cannot delete the last costume');
    t.costumes.splice(idx, 1);
    if (t.currentCostume >= t.costumes.length) t.currentCostume = t.costumes.length - 1;
    this.emit('asset.costume.delete', `deleted costume ${costumeName}`);
  }

  importSound(ref: string, data: Buffer, opts: { name?: string; format?: string } = {}): Sb3Sound {
    this.checkpoint();
    const t = this.findTarget(ref);
    const assetId = md5(data);
    const dataFormat = opts.format === 'mp3' ? 'mp3' : 'wav';
    const md5ext = `${assetId}.${dataFormat}`;
    this.pendingAssets.set(md5ext, data);
    const sound: Sb3Sound = {
      name: opts.name ?? `sound${t.sounds.length + 1}`,
      dataFormat,
      assetId,
      md5ext,
      format: dataFormat === 'mp3' ? 'MP3' : 'WAV'
    };
    t.sounds.push(sound);
    this.emit('asset.sound', `imported sound ${sound.name}`);
    return sound;
  }

  switchCostume(ref: string, costumeName: string): void {
    this.checkpoint();
    const t = this.findTarget(ref);
    const idx = t.costumes.findIndex(c => c.name === costumeName);
    if (idx < 0) throw notFoundError('costume', costumeName);
    t.currentCostume = idx;
    this.emit('costume.switch', `${t.name} -> ${costumeName}`);
  }

  switchBackdrop(name: string): void {
    this.checkpoint();
    const idx = this.stage.costumes.findIndex(c => c.name === name);
    if (idx < 0) throw notFoundError('backdrop', name);
    this.stage.currentCostume = idx;
    this.emit('backdrop.switch', `backdrop -> ${name}`);
  }

  // -------------------------------------------------------------------------
  // Blocks
  // -------------------------------------------------------------------------

  private targetBlocks(ref: string): { target: Sb3Target; map: BlocksMap } {
    const t = this.findTarget(ref);
    if (!t.blocks) t.blocks = {};
    return { target: t, map: t.blocks };
  }

  createBlock(ref: string, spec: Parameters<typeof createBlock>[1]): string {
    this.checkpoint();
    const { map } = this.targetBlocks(ref);
    const vars = this.varTable(this.findTarget(ref));
    const id = createBlock(map, spec, vars);
    this.emit('block.create', `created ${spec.opcode}`);
    return id;
  }

  deleteBlockOp(ref: string, blockId: string, opts: { cascadeStack?: boolean } = {}): string[] {
    this.checkpoint();
    const { map } = this.targetBlocks(ref);
    const removed = deleteBlock(map, blockId, opts);
    this.emit('block.delete', `deleted ${removed.length} block(s)`);
    return removed;
  }

  moveBlockOp(ref: string, blockId: string, x: number, y: number): void {
    this.checkpoint();
    const { map } = this.targetBlocks(ref);
    moveBlock(map, blockId, x, y);
    this.emit('block.move', `moved ${blockId}`);
  }

  connectBlocks(ref: string, parentId: string, inputName: string, childSpec: Parameters<typeof createBlock>[1]): string {
    this.checkpoint();
    const { target, map } = this.targetBlocks(ref);
    const vars = this.varTable(target);
    const parent = getBlock(map, parentId);
    if (!parent) throw notFoundError('block', parentId);
    const childId = createBlock(map, childSpec, vars);
    const child = getBlock(map, childId);
    if (child) child.parent = parentId;
    const isStatement = !inputArgNames(parent.opcode).includes(inputName) &&
      getOpcode(parent.opcode)?.args0?.some(a => a.name === inputName && a.type?.startsWith('input_value')) !== true &&
      getOpcode(parent.opcode)?.args1?.some(a => a.name === inputName && a.type?.startsWith('input_value')) !== true;
    parent.inputs[inputName] = isStatement ? [2, childId] : [2, childId];
    this.emit('block.connect', `connected ${childSpec.opcode} to ${parentId}.${inputName}`);
    return childId;
  }

  disconnectBlocks(ref: string, parentId: string, inputName: string): void {
    this.checkpoint();
    const { map } = this.targetBlocks(ref);
    const parent = getBlock(map, parentId);
    if (!parent) throw notFoundError('block', parentId);
    const entry = parent.inputs[inputName];
    if (entry) {
      for (let i = 1; i < entry.length; i++) {
        const r = entry[i];
        if (typeof r === 'string' && getBlock(map, r)) {
          const c = getBlock(map, r);
          if (c) c.parent = null;
        }
      }
    }
    parent.inputs[inputName] = [1, [10, '']];
    this.emit('block.disconnect', `disconnected ${parentId}.${inputName}`);
  }

  setBlockInput(ref: string, blockId: string, inputName: string, value: unknown): void {
    this.checkpoint();
    const { target, map } = this.targetBlocks(ref);
    const b = getBlock(map, blockId);
    if (!b) throw notFoundError('block', blockId);
    const vars = this.varTable(target);
    const entry = buildInputEntry(map, inputName, b.opcode, value as never, vars);
    b.inputs[inputName] = entry;
    this.emit('block.input', `set ${blockId}.${inputName}`);
  }

  setBlockField(ref: string, blockId: string, fieldName: string, value: unknown): void {
    this.checkpoint();
    const { target, map } = this.targetBlocks(ref);
    const b = getBlock(map, blockId);
    if (!b) throw notFoundError('block', blockId);
    const vars = this.varTable(target);
    if (value && typeof value === 'object' && 'variable' in (value as object)) {
      const vn = String((value as { variable: string }).variable);
      const vid = ensureVarId(vars, vn);
      b.fields[fieldName] = [vn, vid];
    } else if (value && typeof value === 'object' && 'broadcast' in (value as object)) {
      const bn = String((value as { broadcast: string }).broadcast);
      const bid = ensureBcId(vars, bn);
      b.fields[fieldName] = [bn, bid];
    } else if (typeof value === 'number') {
      b.fields[fieldName] = [String(value)];
    } else {
      b.fields[fieldName] = [String(value ?? '')];
    }
    this.emit('block.field', `set ${blockId}.${fieldName}`);
  }

  duplicateBlockOp(ref: string, blockId: string, opts: { includeStack?: boolean; dx?: number; dy?: number } = {}): { newId: string; idMap: Record<string, string> } {
    this.checkpoint();
    const { map } = this.targetBlocks(ref);
    const r = duplicateBlock(map, blockId, opts);
    this.emit('block.duplicate', `duplicated ${blockId}`);
    return r;
  }

  createBlockStack(ref: string, specs: Parameters<typeof createBlock>[1][]): string {
    this.checkpoint();
    const { map } = this.targetBlocks(ref);
    const vars = this.varTable(this.findTarget(ref));
    const ids: string[] = [];
    for (const s of specs) ids.push(createBlock(map, s, vars));
    // chain via next
    for (let i = 0; i < ids.length - 1; i++) {
      const b = getBlock(map, ids[i]);
      if (b) { b.next = ids[i + 1]; }
      const c = getBlock(map, ids[i + 1]);
      if (c) c.parent = ids[i];
    }
    this.emit('block.stack', `created stack of ${ids.length}`);
    return ids[0];
  }

  replaceBlockStack(ref: string, topId: string, specs: Parameters<typeof createBlock>[1][]): string {
    this.checkpoint();
    const { map } = this.targetBlocks(ref);
    deleteBlock(map, topId, { cascadeStack: true });
    return this.createBlockStackNoCheckpoint(ref, specs);
  }

  private createBlockStackNoCheckpoint(ref: string, specs: Parameters<typeof createBlock>[1][]): string {
    const { map } = this.targetBlocks(ref);
    const vars = this.varTable(this.findTarget(ref));
    const ids = specs.map(s => createBlock(map, s, vars));
    for (let i = 0; i < ids.length - 1; i++) {
      const b = getBlock(map, ids[i]);
      if (b) b.next = ids[i + 1];
      const c = getBlock(map, ids[i + 1]);
      if (c) c.parent = ids[i];
    }
    this.emit('block.stack', `replaced stack with ${ids.length} blocks`);
    return ids[0];
  }

  getBlockTree(ref: string, opts: { blockId?: string; maxDepth?: number } = {}): unknown {
    const { map } = this.targetBlocks(ref);
    if (opts.blockId) return blockToTree(map, opts.blockId);
    const out: Record<string, unknown> = {};
    for (const [id, raw] of Object.entries(map)) {
      if (isBlock(raw) && raw.topLevel && !raw.parent) {
        out[id] = blockToTree(map, id);
      }
    }
    return out;
  }

  /** Public accessor: raw sb3 blocks map for a target. */
  getBlocksMap(ref: string): BlocksMap {
    return this.targetBlocks(ref).map;
  }

  /** Serialize a target's blocks to Blockly XML for the visual editor. */
  blocksXml(ref: string): string {
    return blocksToXml(this.targetBlocks(ref).map);
  }

  /** Replace ALL blocks of a target with a validated sb3 blocks map (editor sync). */
  replaceBlocks(ref: string, blocks: BlocksMap): { ok: boolean; errors: string[] } {
    this.checkpoint();
    const { target, map } = this.targetBlocks(ref);
    const errs = validateBlocks(blocks).filter(e => e.severity === 'error');
    if (errs.length) {
      const snap = this.undoStack.pop();
      if (snap) this.doc = JSON.parse(snap);
      return { ok: false, errors: errs.map(e => e.message) };
    }
    for (const k of Object.keys(map)) delete map[k];
    for (const [k, v] of Object.entries(blocks)) map[k] = v;
    target.blocks = map;
    this.vmDirty = true;
    this.emit('blocks.replace', `replaced blocks on ${target.name}`);
    return { ok: true, errors: [] };
  }

  getAvailableOpcodes(opts: { category?: string; query?: string; limit?: number; offset?: number } = {}): { opcodes: { opcode: string; category: string; message?: string }[]; total: number } {
    let keys = listOpcodes(opts.category);
    if (opts.query) {
      const q = opts.query.toLowerCase();
      keys = keys.filter(k => {
        const info = getOpcode(k);
        return k.toLowerCase().includes(q) || (info?.message0 ?? '').toLowerCase().includes(q) || (info?.category ?? '').includes(q);
      });
    }
    const total = keys.length;
    const limit = opts.limit ?? 100;
    const offset = opts.offset ?? 0;
    const page = keys.slice(offset, offset + limit).map(k => ({
      opcode: k,
      category: getOpcode(k)?.category ?? 'misc',
      message: getOpcode(k)?.message0
    }));
    return { opcodes: page, total };
  }

  compileIR(ref: string, ir: SpriteScriptIR | IRStatement[]): { created: number; topIds: string[] } {
    this.checkpoint();
    const { target, map } = this.targetBlocks(ref);
    const vars = this.varTable(target);
    const stmts = Array.isArray(ir) ? ir : ir.script;
    const before = Object.keys(map).length;
    const { first } = compileStatementsInternal(map, stmts as IRStatement[], vars);
    const created = Object.keys(map).length - before;
    this.emit('blocks.compile', `compiled ${created} blocks to ${target.name}`);
    return { created, topIds: first ? [first] : [] };
  }

  getIR(ref: string): IRStatement[] {
    const { map } = this.targetBlocks(ref);
    return decompileBlocks(map);
  }

  batchEditBlocks(ref: string, ops: unknown[]): { applied: number; revision: number } {
    // Transactional: snapshot, apply, validate, rollback on error.
    const snap = JSON.stringify(this.doc);
    const rev = this.revision;
    let applied = 0;
    try {
      for (const op of ops as Record<string, unknown>[]) {
        const kind = String(op.op ?? '');
        switch (kind) {
          case 'create': this.createBlockOp(ref, op.spec as Parameters<typeof createBlock>[1]); break;
          case 'delete': this.deleteBlockOp(ref, String(op.blockId), op.opts as { cascadeStack?: boolean }); break;
          case 'move': this.moveBlockOp(ref, String(op.blockId), Number(op.x), Number(op.y)); break;
          case 'connect': this.connectBlocks(ref, String(op.parentId), String(op.input), op.spec as Parameters<typeof createBlock>[1]); break;
          case 'disconnect': this.disconnectBlocks(ref, String(op.parentId), String(op.input)); break;
          case 'set_input': this.setBlockInput(ref, String(op.blockId), String(op.input), op.value); break;
          case 'set_field': this.setBlockField(ref, String(op.blockId), String(op.field), op.value); break;
          case 'duplicate': this.duplicateBlockOp(ref, String(op.blockId), op.opts as { includeStack?: boolean }); break;
          case 'compile': this.compileIR(ref, op.ir as SpriteScriptIR); break;
          default: throw validationError(`Unknown batch op: ${kind}`);
        }
        applied++;
      }
    } catch (e) {
      this.doc = JSON.parse(snap);
      this.revision = rev;
      this.vmDirty = true;
      throw e;
    }
    this.emit('blocks.batch', `batch edit: ${applied} ops on ${ref}`);
    return { applied, revision: this.revision };
  }

  private createBlockOp(ref: string, spec: Parameters<typeof createBlock>[1]): string {
    // internal no-checkpoint variant used by batch (checkpoint handled by batch snapshot)
    const { map } = this.targetBlocks(ref);
    const vars = this.varTable(this.findTarget(ref));
    return createBlock(map, spec, vars);
  }

  validateProject(): { ok: boolean; issues: ValidationIssue[]; stats: Record<string, number> } {
    const issues: ValidationIssue[] = [];
    let blockCount = 0, spriteCount = 0;
    for (const t of this.doc.targets) {
      const vars = this.varTable(t);
      issues.push(...validateBlocks(t.blocks ?? {}, vars));
      blockCount += Object.values(t.blocks ?? {}).filter(isBlock).length;
      if (!t.isStage) spriteCount++;
    }
    return {
      ok: !issues.some(i => i.severity === 'error'),
      issues,
      stats: { targets: this.doc.targets.length, sprites: spriteCount, blocks: blockCount, revisions: this.revision }
    };
  }

  getProjectSummary(): Record<string, unknown> {
    const v = this.validateProject();
    return {
      name: this.dir ? basename(this.dir) : 'untitled',
      revision: this.revision,
      targets: this.doc.targets.length,
      sprites: this.sprites.length,
      blocks: v.stats.blocks,
      costumes: this.doc.targets.reduce((n, t) => n + (t.costumes?.length ?? 0), 0),
      sounds: this.doc.targets.reduce((n, t) => n + (t.sounds?.length ?? 0), 0),
      variables: this.doc.targets.reduce((n, t) => n + Object.keys(t.variables ?? {}).length, 0),
      lists: this.doc.targets.reduce((n, t) => n + Object.keys(t.lists ?? {}).length, 0),
      broadcasts: Object.keys(this.stage.broadcasts ?? {}).length,
      extensions: this.doc.extensions ?? [],
      validation: { ok: v.ok, errors: v.issues.filter(i => i.severity === 'error').length, warnings: v.issues.filter(i => i.severity === 'warning').length }
    };
  }

  getProjectState(): ProjectDoc {
    return this.doc;
  }

  // -------------------------------------------------------------------------
  // VM lifecycle
  // -------------------------------------------------------------------------

  private ensureStorage(): any {
    if (this.storage) return this.storage;
    const st = new ScratchStorage();
    // disable web helper network access by removing it? keep builtin only.
    st.addHelper({ load: () => null, store: () => Promise.resolve(null) } as never, 50);
    this.storage = st;
    return st;
  }

  private seedAssetsIntoStorage(): void {
    const st = this.storage!;
    const AssetType = st.AssetType;
    const DataFormat = st.DataFormat;
    const seed = (assetId: string, ext: string, data: Buffer) => {
      const type = ext === 'svg' ? AssetType.ImageVector : ext === 'wav' || ext === 'mp3' ? AssetType.Sound : AssetType.ImageBitmap;
      const fmt = (DataFormat as Record<string, string>)[ext.toUpperCase()] ?? ext;
      try {
        (st.builtinHelper as unknown as { _store(t: unknown, f: string, d: Buffer, id: string): string })
          ._store(type, fmt, data, assetId);
      } catch (e) {
        console.error('seed asset failed', assetId, e);
      }
    };
    for (const t of this.doc.targets) {
      for (const c of t.costumes ?? []) {
        const data = this.readAsset(c.assetId, c.dataFormat);
        if (data) seed(c.assetId, c.dataFormat, data);
      }
      for (const s of t.sounds ?? []) {
        const data = this.readAsset(s.assetId, s.dataFormat);
        if (data) seed(s.assetId, s.dataFormat, data);
      }
    }
  }

  async ensureVM(): Promise<any> {
    if (this.vm && !this.vmDirty) return this.vm;
    if (!this.vm) {
      this.vm = new VM();
      this.renderer = new HeadlessRenderer();
      this.storage = this.ensureStorage();
      this.vm.attachRenderer(this.renderer as never);
      this.vm.attachStorage(this.storage);
      await this.vm.start();
    }
    this.seedAssetsIntoStorage();
    await this.vm.loadProject(JSON.stringify(this.doc));
    this.vmLoaded = true;
    this.vmDirty = false;
    return this.vm;
  }

  private async requireVM(): Promise<any> {
    return this.ensureVM();
    return this.vm!;
  }

  // -------------------------------------------------------------------------
  // Execution
  // -------------------------------------------------------------------------

  async runProject(): Promise<{ running: boolean; threads: number }> {
    const vm = await this.requireVM();
    vm.greenFlag();
    this.startTrace();
    return { running: true, threads: vm.runtime.threads.length };
  }

  async stopProject(): Promise<{ running: boolean }> {
    if (this.vm) {
      this.vm.stopAll();
      this.stopTrace();
    }
    return { running: false };
  }

  /** Stop execution and release the VM so the process can exit. */
  async dispose(): Promise<void> {
    this.stopTrace();
    try { this.vm?.stopAll?.(); } catch { /* ignore */ }
    try { this.vm?.quit?.(); } catch { /* ignore */ }
    this.vm = null;
    this.vmLoaded = false;
    this.vmDirty = true;
  }

  async triggerGreenFlag(): Promise<{ ok: boolean }> {
    const vm = await this.requireVM();
    vm.greenFlag();
    return { ok: true };
  }

  async triggerBroadcast(name: string, andWait = false): Promise<{ started: number }> {
    const vm = await this.requireVM();
    const before = vm.runtime.threads.length;
    vm.runtime.startHats('event_whenbroadcastreceived', { BROADCAST_OPTION: name.toUpperCase() });
    return { started: vm.runtime.threads.length - before };
  }

  async simulateKeypress(key: string, down = true): Promise<{ ok: boolean }> {
    const vm = await this.requireVM();
    vm.postIOData('keyboard', { key, isDown: down });
    return { ok: true };
  }

  async simulateMouse(x: number, y: number, opts: { down?: boolean; canvasWidth?: number; canvasHeight?: number } = {}): Promise<{ ok: boolean }> {
    const vm = await this.requireVM();
    const cw = opts.canvasWidth ?? 480, ch = opts.canvasHeight ?? 360;
    // convert scratch coords (-240..240,-180..180) to canvas pixels
    const px = ((x + 240) / 480) * cw;
    const py = ((180 - y) / 360) * ch;
    vm.postIOData('mouse', { x: px, y: py, canvasWidth: cw, canvasHeight: ch, isDown: opts.down ?? false });
    return { ok: true };
  }

  async stepExecution(steps = 1): Promise<{ stepped: number }> {
    const vm = await this.requireVM();
    const runtime = vm.runtime as unknown as { _step(): void };
    for (let i = 0; i < steps; i++) runtime._step();
    return { stepped: steps };
  }

  private startTrace(): void {
    if (this.traceTimer) return;
    this.traceTimer = setInterval(() => this.sampleTrace(), 100);
    this.traceTimer.unref?.();
  }

  private stopTrace(): void {
    if (this.traceTimer) { clearInterval(this.traceTimer); this.traceTimer = null; }
  }

  private sampleTrace(): void {
    const rt = this.vm?.runtime;
    if (!rt) return;
    const threads = (rt.threads ?? []).slice(0, 50).map((th: { target: { getName(): string }; topBlock: string; status: number; stackClick: boolean }) => {
      let opcode = '?';
      try {
        for (const target of rt.targets as { blocks?: { blocks?: Record<string, { opcode?: string }> } }[]) {
          const b = target.blocks?.blocks?.[th.topBlock];
          if (b?.opcode) { opcode = b.opcode; break; }
        }
      } catch { /* ignore */ }
      return {
        t: Date.now(),
        target: th.target?.getName?.() ?? '?',
        top: th.topBlock,
        opcode,
        status: th.stackClick ? 'stackclick' : String(th.status)
      };
    });
    this.executionTrace.push(...threads);
    if (this.executionTrace.length > 500) this.executionTrace = this.executionTrace.slice(-500);
  }

  getExecutionTrace(opts: { limit?: number } = {}): unknown[] {
    const limit = opts.limit ?? 100;
    return this.executionTrace.slice(-limit);
  }

  // -------------------------------------------------------------------------
  // Runtime state
  // -------------------------------------------------------------------------

  async getRuntimeState(): Promise<Record<string, unknown>> {
    const vm = await this.requireVM();
    const rt = vm.runtime;
    const targets = (rt.targets as { getName(): string; isStage: boolean; id: string; variables?: Record<string, unknown[]>; lists?: Record<string, unknown[]> }[]).map(t => {
      const vars = Object.values(t.variables ?? {}).map(v => Array.isArray(v) ? { name: v[0], value: v[1] } : null).filter(Boolean);
      const lists = Object.values(t.lists ?? {}).map(v => Array.isArray(v) ? { name: v[0], value: v[1] } : null).filter(Boolean);
      return {
        name: t.getName(),
        isStage: t.isStage,
        id: t.id,
        variables: vars,
        lists
      };
    });
    // broadcast messages live on stage target.variables? broadcasts are separate; read from doc
    const broadcasts = Object.values(this.stage.broadcasts ?? {});
    return {
      running: rt.threads.length > 0,
      threads: rt.threads.length,
      targets,
      broadcasts,
      mouse: {
        x: (rt.ioDevices.mouse as { getScratchX?(): number })?.getScratchX?.() ?? null,
        y: (rt.ioDevices.mouse as { getScratchY?(): number })?.getScratchY?.() ?? null,
        down: (rt.ioDevices.mouse as { getIsDown?(): boolean })?.getIsDown?.() ?? null
      },
      timer: (rt.ioDevices.clock as { projectTimer?: () => number })?.projectTimer?.() ?? null
    };
  }

  async getVariableValue(ref: string, varName: string): Promise<unknown> {
    const vm = await this.requireVM();
    const t = this.findTarget(ref);
    const id = findVarId(t.variables, varName);
    if (!id) return null;
    return vm.getVariableValue(tNameToId(vm, t.name), id);
  }

  async setVariableValue(ref: string, varName: string, value: unknown): Promise<boolean> {
    const vm = await this.requireVM();
    const t = this.findTarget(ref);
    let id = findVarId(t.variables, varName);
    if (!id) {
      id = newBlockId();
      t.variables[id] = [varName, value];
      this.vmDirty = true;
      await this.ensureVM();
      return true;
    }
    return vm.setVariableValue(tNameToId(vm, t.name), id, value);
  }

  async getListValue(ref: string, listName: string): Promise<unknown> {
    const vm = await this.requireVM();
    const t = this.findTarget(ref);
    const id = findListIdT(t.lists, listName);
    if (!id) return null;
    const target = vm.runtime.getTargetById(tNameToId(vm, t.name)) as unknown as { lookupVariableById(id: string): { value: unknown } | null };
    return target?.lookupVariableById(id)?.value ?? null;
  }

  async detectRuntimeIssues(): Promise<{ issues: { severity: string; message: string; target?: string }[] }> {
    const state = await this.getRuntimeState() as { targets: { name: string; costumes?: string[] }[]; running: boolean };
    const issues: { severity: string; message: string; target?: string }[] = [];
    // costumes referenced but missing
    for (const t of this.doc.targets) {
      if (!t.isStage && (t.costumes ?? []).length === 0) {
        issues.push({ severity: 'error', message: `Sprite '${t.name}' has no costumes`, target: t.name });
      }
    }
    // orphan blocks
    const v = this.validateProject();
    for (const i of v.issues.filter(i => i.severity === 'error')) {
      issues.push({ severity: 'error', message: i.message });
    }
    void state;
    return { issues };
  }

  async getStageScreenshot(): Promise<{ image: string | null; note: string }> {
    // Headless VM cannot rasterize; the browser editor can capture the real stage.
    return { image: null, note: 'headless: no rasterizer. Use the editor websocket captureStage or run with renderer.' };
  }
}

// ---------------------------------------------------------------------------
// module-level helpers
// ---------------------------------------------------------------------------

function findVarId(vars: Record<string, unknown[]>, name: string): string | null {
  for (const [id, entry] of Object.entries(vars)) {
    if (Array.isArray(entry) && entry[0] === name) return id;
  }
  return null;
}

function findListIdT(lists: Record<string, unknown[]>, name: string): string | null {
  for (const [id, entry] of Object.entries(lists)) {
    if (Array.isArray(entry) && entry[0] === name) return id;
  }
  return null;
}

function ensureVarId(vars: VarTable, name: string): string {
  const existing = findVarId(vars.variables as Record<string, unknown[]>, name);
  if (existing) return existing;
  const id = newBlockId();
  (vars.variables as Record<string, unknown[]>)[id] = [name, 0];
  return id;
}

function ensureBcId(vars: VarTable, name: string): string {
  for (const [id, msg] of Object.entries(vars.broadcasts)) {
    if (msg === name) return id;
  }
  const id = newBlockId();
  vars.broadcasts[id] = name;
  return id;
}

function tNameToId(vm: any, name: string): string {
  const rt = vm.runtime as unknown as { targets: { id: string; sprite?: { name: string }; getName?: () => string }[] };
  const t = rt.targets.find(x => x.sprite?.name === name || x.getName?.() === name);
  if (!t) throw notFoundError('sprite', name);
  return t.id;
}
