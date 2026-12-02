// Visual blocks workspace powered by scratch-blocks (real draggable blocks).
import { inject, Xml, getMainWorkspace } from 'scratch-blocks';

export interface WorkspaceEvents {
  onChange?: (xml: string) => void;
}

let ws: any = null;
let changeTimer: any = null;
let suppress = false;

function toolboxXml(): string {
  // categories with representative blocks; flyouts are populated lazily per category
  const cats: [string, string, string[]][] = [
    ['motion', 'Motion', ['motion_movesteps', 'motion_turnright', 'motion_pointindirection', 'motion_gotoxy', 'motion_changexby', 'motion_changeyby', 'motion_ifonedgebounce', 'motion_setrotationstyle', 'motion_xposition', 'motion_yposition', 'motion_direction']],
    ['looks', 'Looks', ['looks_say', 'looks_sayforsecs', 'looks_think', 'looks_thinkforsecs', 'looks_show', 'looks_hide', 'looks_switchcostumeto', 'looks_nextcostume', 'looks_changesizeby', 'looks_setsizeto', 'looks_cleargraphiceffects']],
    ['sound', 'Sound', ['sound_playuntildone', 'sound_play', 'sound_stopallsounds', 'sound_changeeffectby', 'sound_seteffectto', 'sound_cleareffects']],
    ['events', 'Events', ['event_whenflagclicked', 'event_whenkeypressed', 'event_whenthisspriteclicked', 'event_whenbackdropswitchesto', 'event_whenbroadcastreceived', 'event_broadcast', 'event_broadcastandwait']],
    ['control', 'Control', ['control_wait', 'control_repeat', 'control_forever', 'control_if', 'control_if_else', 'control_repeat_until', 'control_stop', 'control_create_clone_of']],
    ['sensing', 'Sensing', ['sensing_touchingobject', 'sensing_touchingcolor', 'sensing_keypressed', 'sensing_mousedown', 'sensing_mousex', 'sensing_mousey', 'sensing_timer', 'sensing_loudness', 'sensing_of', 'sensing_distance']],
    ['operators', 'Operators', ['operator_add', 'operator_subtract', 'operator_multiply', 'operator_divide', 'operator_random', 'operator_lt', 'operator_equals', 'operator_and', 'operator_or', 'operator_not', 'operator_join', 'operator_letter', 'operator_length', 'operator_mod', 'operator_round']],
    ['variables', 'Variables', ['data_setvariableto', 'data_changevariableby', 'data_hidevariable']],
    ['lists', 'Lists', ['data_addtolist', 'data_deleteoflist', 'data_insertatlist', 'data_replaceitemoflist', 'data_itemoflist', 'data_itemnumoflist', 'data_lengthoflist', 'data_listcontainsitem']],
  ];
  const items = cats.map(([key, name, blocks]) => {
    const fly = blocks.map(b => `<block type="${b}"></block>`).join('');
    return `<category name="${name}" categorystyle="${key}_category">${fly}</category>`;
  }).join('');
  return `<xml xmlns="https://developers.google.com/blockly/xml"><variables></variables><block type="event_whenflagclicked" deletable="false" x="0" y="0"></block>${items}</xml>`;
}

export function initWorkspace(el: HTMLElement, events: WorkspaceEvents): any {
  if (ws) return ws;
  ws = inject(el, {
    toolbox: toolboxXml(),
    renderer: 'geras',
    scrollbars: true,
    zoom: { controls: true, wheel: true, startScale: 0.9, maxScale: 1.5, minScale: 0.3 },
    trashcan: true,
    sounds: false,
    comments: false,
    collapse: false,
    disable: false,
    maxBlocks: Infinity,
    move: { scrollbars: true, drag: true, wheel: true },
    theme: undefined,
  } as any);

  const fire = () => {
    clearTimeout(changeTimer);
    changeTimer = setTimeout(() => {
      if (suppress || !ws) return;
      try {
        const dom = Xml.workspaceToDom(ws);
        const xml = new XMLSerializer().serializeToString(dom);
        events.onChange?.(xml);
      } catch (e) { console.error('workspaceToDom', e); }
    }, 400);
  };
  ws.addChangeListener((e: any) => {
    // ignore UI/selection events
    if (e.type === 1 /* UI */ || e.type === 5 /* SELECTED? */ || e.type === 6 || e.type === 16) return;
    fire();
  });
  return ws;
}

export function loadWorkspaceXml(xmlBody: string) {
  if (!ws) return;
  suppress = true;
  try {
    ws.clear();
    const full = `<xml xmlns="https://developers.google.com/blockly/xml">${xmlBody}</xml>`;
    const dom = new DOMParser().parseFromString(full, 'text/xml');
    Xml.domToWorkspace(dom.documentElement ?? dom, ws);
  } catch (e) { console.error('domToWorkspace', e); }
  setTimeout(() => { suppress = false; }, 100);
}

export function getWorkspaceXml(): string {
  if (!ws) return '';
  const dom = Xml.workspaceToDom(ws);
  // serialize only the inner blocks (strip <xml> wrapper attrs ok either way)
  return new XMLSerializer().serializeToString(dom);
}

export function getWorkspace() { return ws ?? getMainWorkspace(); }
