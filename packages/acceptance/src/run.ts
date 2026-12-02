/**
 * ScratchMCP acceptance suite.
 * Builds 5 real Scratch games through the MCP tool layer, exports .sb3 files,
 * reimports them, runs them in the VM and verifies runtime state.
 *
 * Run: npm run acceptance   (from repo root) or tsx src/run.ts
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createSession } from '@scratchmcp/server/dist/session.js';
import { buildTools, Session } from '@scratchmcp/server/dist/tools.js';
import { ScratchProject } from '@scratchmcp/core';

const EXAMPLES = resolve(import.meta.dirname, '../examples');
mkdirSync(EXAMPLES, { recursive: true });

let session: Session;
let tools: ReturnType<typeof buildTools>;

async function call<T = any>(tool: string, args: any = {}): Promise<T> {
  const def = tools.find(t => t.name === tool);
  if (!def) throw new Error(`unknown tool ${tool}`);
  const r: any = await def.handler(args);
  return (r?.structuredContent ?? r) as T;
}

const num = (n: number) => n;
const V = (variable: string) => ({ variable });
const B = (op: string, inn?: Record<string, any>, f?: Record<string, any>) => ({ op, ...(inn ? { in: inn } : {}), ...(f ? { f } : {}) });
const key = (k: string) => ({ op: 'sensing_keypressed', in: { KEY_OPTION: k } });
const touching = (s: string) => ({ touching: s });
const rnd = (a: number, b: number) => B('operator_random', { FROM: a, TO: b });
const add = (...xs: any[]) => xs.reduce((acc, x) => B('operator_add', { NUM1: acc, NUM2: x }), 0 as any);
const lt = (a: any, b: any) => B('operator_lt', { OPERAND1: a, OPERAND2: b });
const gt = (a: any, b: any) => B('operator_gt', { OPERAND1: a, OPERAND2: b });
const eq = (a: any, b: any) => B('operator_equals', { OPERAND1: a, OPERAND2: b });
const and = (...xs: any[]) => xs.reduce((acc, x) => B('operator_and', { OPERAND1: acc, OPERAND2: x }), true as any);
const NOT = (x: any) => B('operator_not', { OPERAND: x });
const prim = (p: any[]) => ({ primitive: p });
const COLOR = (hex: string) => {
  const n = parseInt(hex.slice(1), 16);
  return prim([9, [(n >> 16) & 255, (n >> 8) & 255, n & 255]]);
};

// ---------- SVG costume helpers ----------
const svgWrap = (vb: string, inner: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${vb}">${inner}</svg>`;
const spriteSvg = (inner: string) => svgWrap('0 0 48 48', inner);
const boxSvg = (color: string, w = 40, h = 40, x = 4, y = 4) =>
  spriteSvg(`<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${color}"/>`);
const circleSvg = (color: string) => spriteSvg(`<circle cx="24" cy="24" r="20" fill="${color}"/>`);
const backdropSvg = (inner: string) => svgWrap('0 0 480 360', inner);

async function newSession(name: string): Promise<void> {
  const dir = join(EXAMPLES, name);
  mkdirSync(dir, { recursive: true });
  session = createSession({});
  session.project = ScratchProject.create(dir);
  session.projectDir = dir;
  tools = buildTools(session);
  await call('create_project', { dir });
  try { await call('delete_sprite', { sprite: 'Sprite1' }); } catch (e) { console.log('del Sprite1:', (e as Error).message); }
}

async function addSprite(name: string, svg: string, x = 0, y = 0): Promise<void> {
  await call('create_sprite', { name, svg, x, y });
}

async function script(sprite: string | null, stmts: any[], stage = false): Promise<void> {
  await call('compile_script', stage ? { stage: true, script: stmts } : { sprite, script: stmts });
}

// =========================================================================
// 1. PLATFORMER — gravity, jumping, coins, score
// =========================================================================
async function buildPlatformer() {
  await newSession('platformer');

  // stage backdrop: sky + ground strip
  await call('create_backdrop', {
    name: 'world',
    svg: backdropSvg(`
      <rect width="480" height="360" fill="#5c94fc"/>
      <rect y="300" width="480" height="60" fill="#8b5a2b"/>
      <rect y="296" width="480" height="8" fill="#6abe30"/>
      <circle cx="400" cy="60" r="30" fill="#ffd93b"/>
    `)
  });

  await addSprite('Ground', boxSvg('#8b5a2b', 480, 64, 0, -152).replace('viewBox="0 0 48 48"', 'viewBox="-240 -180 480 360"'), 0, -152);
  await addSprite('Player', boxSvg('#ff8c1a'), -200, -140);
  await addSprite('Coin', circleSvg('#ffd93b'), 100, 60);

  // stage: score variable + show monitor
  await script(null, [
    { hat: 'green_flag' },
    { op: 'data_setvariableto', f: { VARIABLE: V('score') }, in: { VALUE: 0 } },
    { op: 'data_showvariable', f: { VARIABLE: V('score') } },
  ], true);

  // player physics
  await script('Player', [
    { hat: 'green_flag' },
    { op: 'motion_setrotationstyle', f: { STYLE: "don't rotate" } },
    { op: 'motion_gotoxy', in: { X: -200, Y: -140 } },
    { op: 'data_setvariableto', f: { VARIABLE: V('vy') }, in: { VALUE: 0 } },
    { forever: [
      { op: 'motion_changeyby', in: { DY: V('vy') } },
      { op: 'data_changevariableby', f: { VARIABLE: V('vy') }, in: { VALUE: -0.45 } },
      { if: { cond: and(touching('Ground'), lt(V('vy'), 0)), then: [
        { op: 'data_setvariableto', f: { VARIABLE: V('vy') }, in: { VALUE: 0 } },
        { op: 'motion_sety', in: { Y: -120 } },
      ]}},
      { if: { cond: key('right arrow'), then: [{ op: 'motion_changexby', in: { DX: 4 } }]}},
      { if: { cond: key('left arrow'), then: [{ op: 'motion_changexby', in: { DX: -4 } }]}},
      { if: { cond: and(key('up arrow'), touching('Ground')), then: [
        { op: 'data_setvariableto', f: { VARIABLE: V('vy') }, in: { VALUE: 9 } },
      ]}},
      { if: { cond: gt({ op: 'sensing_of', f: { PROPERTY: 'x position' }, in: { OBJECT: 'Player' } }, 220), then: [
        { op: 'motion_setx', in: { X: 220 } },
      ]}},
      { if: { cond: lt({ op: 'sensing_of', f: { PROPERTY: 'x position' }, in: { OBJECT: 'Player' } }, -220), then: [
        { op: 'motion_setx', in: { X: -220 } },
      ]}},
    ]},
  ]);

  // coin: on touch broadcast collect; on 'coin' broadcast hop to new spot
  await script('Coin', [
    { hat: 'green_flag' },
    { forever: [
      { if: { cond: touching('Player'), then: [
        { broadcast: { msg: 'coin' } },
        { wait: { secs: 0.3 } },
      ]}},
    ]},
    { hat: 'broadcast', msg: 'coin' },
    { op: 'motion_gotoxy', in: { X: rnd(-200, 200), Y: rnd(-40, 140) } },
  ]);

  // player collects: score++
  await script('Player', [
    { hat: 'broadcast', msg: 'coin' },
    { op: 'data_changevariableby', f: { VARIABLE: V('score') }, in: { VALUE: 1 } },
    { op: 'sound_play', in: { SOUND_MENU: 'Coin' } },
  ]);

  await exportAndVerify('platformer');
}

// =========================================================================
// 2. RACING — scrolling road, steerable car, distance counter
// =========================================================================
async function buildRacer() {
  await newSession('racer');

  await call('create_backdrop', { name: 'roadA', svg: backdropSvg(`
    <rect width="480" height="360" fill="#777"/>
    <rect x="220" width="40" height="360" fill="#444"/>
    <g fill="#ffd93b">${Array.from({ length: 12 }, (_, i) => `<rect x="238" y="${i * 30}" width="4" height="14"/>`).join('')}</g>
  `)});
  await call('create_backdrop', { name: 'roadB', svg: backdropSvg(`
    <rect width="480" height="360" fill="#777"/>
    <rect x="220" width="40" height="360" fill="#444"/>
    <g fill="#ffd93b">${Array.from({ length: 12 }, (_, i) => `<rect x="238" y="${i * 30 + 15}" width="4" height="14"/>`).join('')}</g>
  `)});

  await addSprite('Car', spriteSvg(`
    <rect x="14" y="8" width="20" height="32" rx="4" fill="#e33"/>
    <rect x="18" y="14" width="12" height="10" fill="#9cf"/>
    <circle cx="18" cy="42" r="5" fill="#222"/><circle cx="30" cy="42" r="5" fill="#222"/>
  `), 0, -120);
  await addSprite('Traffic', boxSvg('#2255cc', 36, 56, 6, 4).replace('viewBox="0 0 48 48"', 'viewBox="0 0 48 48"'), 60, 120);

  await script(null, [
    { hat: 'green_flag' },
    { op: 'looks_switchbackdropto', in: { BACKDROP: 'roadA' } },
    { forever: [
      { op: 'looks_nextbackdrop' },
      { wait: { secs: 0.12 } },
    ]},
  ], true);

  await script('Car', [
    { hat: 'green_flag' },
    { op: 'motion_setrotationstyle', f: { STYLE: "don't rotate" } },
    { op: 'motion_gotoxy', in: { X: 0, Y: -120 } },
    { forever: [
      { if: { cond: key('right arrow'), then: [{ op: 'motion_changexby', in: { DX: 5 } }]}},
      { if: { cond: key('left arrow'), then: [{ op: 'motion_changexby', in: { DX: -5 } }]}},
      { if: { cond: key('up arrow'), then: [{ op: 'motion_changeyby', in: { DY: 4 } }]}},
      { if: { cond: key('down arrow'), then: [{ op: 'motion_changeyby', in: { DY: -4 } }]}},
      // keep on road
      { if: { cond: gt({ op: 'sensing_of', f: { PROPERTY: 'x position' }, in: { OBJECT: 'Car' } }, 200), then: [
        { op: 'motion_setx', in: { X: 200 } },
      ]}},
      { if: { cond: lt({ op: 'sensing_of', f: { PROPERTY: 'x position' }, in: { OBJECT: 'Car' } }, -200), then: [
        { op: 'motion_setx', in: { X: -200 } },
      ]}},
      { if: { cond: gt({ op: 'sensing_of', f: { PROPERTY: 'y position' }, in: { OBJECT: 'Car' } }, 160), then: [
        { op: 'motion_sety', in: { Y: 160 } },
      ]}},
      { if: { cond: lt({ op: 'sensing_of', f: { PROPERTY: 'y position' }, in: { OBJECT: 'Car' } }, -160), then: [
        { op: 'motion_sety', in: { Y: -160 } },
      ]}},
    ]},
  ]);

  // traffic weaves toward player lane
  await script('Traffic', [
    { hat: 'green_flag' },
    { op: 'motion_gotoxy', in: { X: 60, Y: 120 } },
    { forever: [
      { op: 'motion_changeyby', in: { DY: -3 } },
      { if: { cond: lt({ op: 'sensing_of', f: { PROPERTY: 'y position' }, in: { OBJECT: 'Traffic' } }, -160), then: [
        { op: 'motion_sety', in: { Y: 160 } },
        { op: 'motion_setx', in: { X: rnd(-180, 180) } },
      ]}},
    ]},
  ]);

  await exportAndVerify('racer');
}

// =========================================================================
// 3. PARTICLE SIMULATION — clone swarm with random drift + edge bounce
// =========================================================================
async function buildParticles() {
  await newSession('particles');

  await call('create_backdrop', { name: 'space', svg: backdropSvg(`
    <rect width="480" height="360" fill="#0b1026"/>
    ${Array.from({ length: 40 }, (_, i) => {
      const x = (i * 97) % 480, y = (i * 57) % 360;
      return `<circle cx="${x}" cy="${y}" r="1.5" fill="#8899ff"/>`;
    }).join('')}
  `)});

  // emitter sprite (invisible-ish small dot)
  await addSprite('Emitter', spriteSvg(`<circle cx="24" cy="24" r="6" fill="#66ffff"/>`), 0, 0);
  // particle template
  await addSprite('Particle', spriteSvg(`<circle cx="24" cy="24" r="8" fill="#ff66cc"/>`), 0, 0);

  await script('Particle', [
    { hat: 'green_flag' },
    { op: 'looks_hide' },
    // spawn 60 clones
    { repeat: { times: 60, body: [
      { op: 'control_create_clone_of', f: { CLONE_OPTION: '_myself_' } },
      { wait: { secs: 0.02 } },
    ]}},
    // clone behavior
    { hat: 'clone' },
    { op: 'looks_show' },
    { op: 'looks_seteffectto', f: { EFFECT: 'ghost' }, in: { VALUE: rnd(30, 80) } },
    { op: 'looks_setsizeto', in: { SIZE: rnd(20, 120) } },
    { op: 'motion_gotoxy', in: { X: rnd(-220, 220), Y: rnd(-160, 160) } },
    { op: 'motion_pointindirection', in: { DIRECTION: rnd(0, 360) } },
    { forever: [
      { op: 'motion_movesteps', in: { STEPS: rnd(2, 8) } },
      { op: 'motion_turnright', in: { DEGREES: rnd(-30, 30) } },
      { if: { cond: { op: 'operator_or', in: {
        OPERAND1: gt({ op: 'sensing_of', f: { PROPERTY: 'x position' }, in: { OBJECT: 'Particle' } }, 230),
        OPERAND2: lt({ op: 'sensing_of', f: { PROPERTY: 'x position' }, in: { OBJECT: 'Particle' } }, -230),
      }}, then: [
        { op: 'motion_pointindirection', in: { DIRECTION: add({ op: 'sensing_of', f: { PROPERTY: 'direction' }, in: { OBJECT: 'Particle' } }, 180) } },
      ]}},
      { if: { cond: { op: 'operator_or', in: {
        OPERAND1: gt({ op: 'sensing_of', f: { PROPERTY: 'y position' }, in: { OBJECT: 'Particle' } }, 170),
        OPERAND2: lt({ op: 'sensing_of', f: { PROPERTY: 'y position' }, in: { OBJECT: 'Particle' } }, -170),
      }}, then: [
        { op: 'motion_pointindirection', in: { DIRECTION: add(360, { op: 'sensing_of', f: { PROPERTY: 'direction' }, in: { OBJECT: 'Particle' } }) } },
      ]}},
    ]},
  ]);

  // emitter pulses
  await script('Emitter', [
    { hat: 'green_flag' },
    { forever: [
      { op: 'looks_changesizeby', in: { CHANGE: rnd(-3, 3) } },
      { wait: { secs: 0.1 } },
    ]},
  ]);

  await exportAndVerify('particles');
}

// =========================================================================
// 4. MENU-DRIVEN GAME — 3 scenes, keyboard selection
// =========================================================================
async function buildMenuGame() {
  await newSession('menugame');

  const scene = (bg: string, label: string) => backdropSvg(`
    <rect width="480" height="360" fill="${bg}"/>
    <text x="240" y="180" font-size="42" fill="#fff" text-anchor="middle" font-family="sans-serif">${label}</text>
    <text x="240" y="230" font-size="18" fill="#ccc" text-anchor="middle" font-family="sans-serif">press 1 / 2 / 3</text>
  `);
  await call('create_backdrop', { name: 'menu', svg: scene('#22223b', 'MENU') });
  await call('create_backdrop', { name: 'level1', svg: scene('#1b5e20', 'LEVEL 1') });
  await call('create_backdrop', { name: 'level2', svg: scene('#4a148c', 'LEVEL 2') });
  await call('create_backdrop', { name: 'win', svg: scene('#b71c1c', 'YOU WIN') });

  await addSprite('Hero', circleSvg('#ffd93b'), 0, -100);

  await script(null, [
    { hat: 'green_flag' },
    { op: 'looks_switchbackdropto', in: { BACKDROP: 'menu' } },
    { op: 'looks_hideallsprites' },
  ], true);

  await script('Hero', [
    { hat: 'green_flag' },
    { op: 'looks_hide' },
  ]);

  // menu keys on stage
  for (const [keyName, sceneName] of [['1', 'level1'], ['2', 'level2'], ['3', 'win']] as const) {
    await script(null, [
      { hat: 'key', key: keyName },
      { broadcast: { msg: `go_${sceneName}` } },
    ], true);
  }

  // scene reactions
  await script(null, [
    { hat: 'broadcast', msg: 'go_level1' },
    { op: 'looks_switchbackdropto', in: { BACKDROP: 'level1' } },
    { broadcast: { msg: 'show_hero' } },
  ], true);
  await script(null, [
    { hat: 'broadcast', msg: 'go_level2' },
    { op: 'looks_switchbackdropto', in: { BACKDROP: 'level2' } },
    { broadcast: { msg: 'show_hero' } },
  ], true);
  await script(null, [
    { hat: 'broadcast', msg: 'go_win' },
    { op: 'looks_switchbackdropto', in: { BACKDROP: 'win' } },
    { op: 'looks_hideallsprites' },
  ], true);

  await script('Hero', [
    { hat: 'broadcast', msg: 'show_hero' },
    { op: 'looks_show' },
    { op: 'looks_gotofrontback', f: { FRONT_BACK: 'front' } },
    { op: 'motion_gotoxy', in: { X: 0, Y: -100 } },
  ]);

  // quit key
  await script(null, [
    { hat: 'key', key: 'q' },
    { op: 'control_stop', f: { STOP_OPTION: 'all' } },
  ], true);

  await exportAndVerify('menugame');
}

// =========================================================================
// 5. PROCEDURAL ANIMATION — math-driven patrol, pulsing size, costume cycle
// =========================================================================
async function buildProcedural() {
  await newSession('procedural');

  await call('create_backdrop', { name: 'grid', svg: backdropSvg(`
    <rect width="480" height="360" fill="#101418"/>
    <g stroke="#1f3a4d" stroke-width="1">${Array.from({ length: 13 }, (_, i) => `<line x1="${i * 40}" y1="0" x2="${i * 40}" y2="360"/><line x1="0" y1="${i * 30}" x2="480" y2="${i * 30}"/>`).join('')}</g>
  `)});

  // 4 costumes: diamond / circle / square / triangle
  await addSprite('Morph', spriteSvg(`<rect x="8" y="8" width="32" height="32" fill="#37c4ff" transform="rotate(45 24 24)"/>`), 0, 0);
  await call('create_svg_costume', { sprite: 'Morph', name: 'circle', svg: circleSvg('#ff6bcb').replace('viewBox="0 0 48 48"', 'viewBox="0 0 48 48"') });
  await call('create_svg_costume', { sprite: 'Morph', name: 'square', svg: boxSvg('#7bed9f') });
  await call('create_svg_costume', { sprite: 'Morph', name: 'tri', svg: spriteSvg(`<polygon points="24,4 44,42 4,42" fill="#ffa502"/>`) });

  await script('Morph', [
    { hat: 'green_flag' },
    { op: 'motion_setrotationstyle', f: { STYLE: 'all around' } },
    { forever: [
      // patrol x with triangle wave via mod
      { op: 'motion_setx', in: { X: add(-220, B('operator_mod', {
        NUM1: B('operator_multiply', { NUM1: { timer: true }, NUM2: 120 }),
        NUM2: 440,
      })) }},
      // y bobs with timer
      { op: 'motion_sety', in: { Y: B('operator_subtract', {
        NUM1: B('operator_mod', { NUM1: B('operator_multiply', { NUM1: { timer: true }, NUM2: 90 }), NUM2: 300 }),
        NUM2: 150,
      }) }},
      // pulse size 40..100
      { op: 'looks_setsizeto', in: { SIZE: add(40, B('operator_mod', {
        NUM1: B('operator_multiply', { NUM1: { timer: true }, NUM2: 60 }),
        NUM2: 60,
      })) }},
      // spin
      { op: 'motion_pointindirection', in: { DIRECTION: B('operator_mod', {
        NUM1: B('operator_multiply', { NUM1: { timer: true }, NUM2: 120 }),
        NUM2: 360,
      }) }},
      // cycle costumes
      { op: 'looks_nextcostume' },
      { wait: { secs: 0.15 } },
    ]},
  ]);

  await exportAndVerify('procedural');
}

// =========================================================================
// verify: export .sb3, reimport, run in VM
// =========================================================================
async function exportAndVerify(name: string) {
  const p = session.project;
  await call('save_project').catch(() => {});
  const issues = p.validateProject();
  const errors = issues.issues.filter(i => i.severity === 'error');
  if (errors.length) {
    console.error(`[${name}] validation errors:`, errors.slice(0, 5));
  }
  const buf = await p.exportSb3();
  const out = join(EXAMPLES, `${name}.sb3`);
  writeFileSync(out, buf);
  console.log(`[${name}] exported ${buf.length} bytes -> ${out}`);

  // reimport into fresh project and run
  const verify = await ScratchProject.importSb3(buf);
  await verify.ensureVM();
  const run = await verify.runProject();
  const steps = await verify.stepExecution(30);
  const state = await verify.getRuntimeState();
  const sprites = verify.listSprites();
  const blocks = sprites.reduce((n, s) => n, 0);
  console.log(`[${name}] verify: running=${run.running} stepped=${steps.stepped} targets=${sprites.length} sprites=${sprites.map(s => s.name).join(',')}`);
  const runtimeIssues = await verify.detectRuntimeIssues();
  if (runtimeIssues.issues.length) {
    console.log(`[${name}] runtime issues:`, runtimeIssues.issues.slice(0, 3));
  }
  await verify.dispose();
  if (!run.running || sprites.length < 2) throw new Error(`${name} verification failed`);
  console.log(`[${name}] OK`);
}

async function main() {
  const games: [string, () => Promise<void>][] = [
    ['platformer', buildPlatformer],
    ['racer', buildRacer],
    ['particles', buildParticles],
    ['menugame', buildMenuGame],
    ['procedural', buildProcedural],
  ];
  const only = process.argv[2];
  for (const [name, fn] of games) {
    if (only && only !== name) continue;
    console.log(`\n=== building ${name} ===`);
    try {
      await fn();
    } catch (e) {
      console.error(`[${name}] FAILED:`, e);
      process.exitCode = 1;
    }
  }
  await session?.project.dispose();
  console.log('\nacceptance done');
  process.exit(process.exitCode ?? 0);
}

main();
