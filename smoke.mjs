import { ScratchProject } from './packages/core/dist/index.js';
const p = ScratchProject.create(null);
const spr = p.createSprite({name:'Player', svg:`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48"><rect x="4" y="4" width="40" height="40" rx="8" fill="#f00"/></svg>`});
p.compileIR('Player', [
  {hat:'green_flag'},
  {op:'motion_movesteps', in:{STEPS:10}},
  {if:{cond:{key:'right arrow'},then:[{op:'motion_changexby',in:{DX:5}}]}},
  {forever:[{op:'control_wait',in:{DURATION:0.1}}]}
]);
console.log('blocks', Object.keys(p.getProjectState().targets.find(t=>t.name==='Player').blocks).length);
const v = p.validateProject();
console.log('valid', v.ok, JSON.stringify(v.issues.slice(0,5)));
await p.ensureVM();
const st = await p.getRuntimeState();
console.log('runtime targets', st.targets.map(t=>t.name));
await p.runProject();
await new Promise(r=>setTimeout(r,300));
await p.stepExecution(5);
const st2 = await p.getRuntimeState();
console.log('after run threads', st2.threads, 'running', st2.running);
const sb3 = await p.exportSb3();
console.log('sb3 bytes', sb3.length);
const p2 = await ScratchProject.importSb3(sb3);
console.log('reimported targets', p2.getProjectState().targets.length, 'sprites', p2.sprites.length);
await p2.ensureVM();
console.log('reimport vm ok', (await p2.getRuntimeState()).targets.length);
