import { loadSvgString, serializeSvgToString } from 'scratch-svg-renderer';

/**
 * Headless renderer implementing the subset of the scratch-render
 * RenderWebGL interface that scratch-vm calls. It performs no rasterization;
 * it tracks skin sizes/rotation centers (parsed from SVG viewBoxes) and
 * drawable transforms so that game logic (positions, sizes, bounds queries,
 * approximate AABB collision) works without a GL context.
 *
 * Visual output is provided by the browser editor, which runs a real
 * scratch-render instance.
 */

interface Skin {
  id: number;
  kind: 'svg' | 'bitmap' | 'pen' | 'text';
  size: [number, number];
  rotationCenter: [number, number];
  svg?: string;
}

interface Drawable {
  id: number;
  skinId: number | null;
  x: number;
  y: number;
  direction: number; // degrees
  scale: [number, number];
  visible: boolean;
  rotationStyle?: string;
}

const STAGE_W = 480;
const STAGE_H = 360;
const FENCE = 15;

function svgMetrics(svgData: string): { size: [number, number]; center: [number, number] } {
  try {
    const tag = loadSvgString(svgData) as unknown as {
      viewBox?: { baseVal?: { x: number; y: number; width: number; height: number } };
    };
    const vb = tag?.viewBox?.baseVal;
    if (vb && vb.width > 0 && vb.height > 0) {
      return {
        size: [vb.width, vb.height],
        center: [vb.width / 2 - (vb.x || 0), vb.height / 2 - (vb.y || 0)]
      };
    }
  } catch {
    // fall through
  }
  return { size: [48, 48], center: [24, 24] };
}

export class HeadlessRenderer {
  private skins = new Map<number, Skin>();
  private drawables = new Map<number, Drawable>();
  private nextSkinId = 1;
  private nextDrawableId = 1;
  private drawOrder: number[] = [];
  private nativeSize: [number, number] = [STAGE_W, STAGE_H];
  _allDrawables: Drawable[] = [];

  // -- skins ---------------------------------------------------------------

  createSVGSkin(svgData: string, rotationCenter?: number[]): number {
    const id = this.nextSkinId++;
    let svgText = svgData;
    try {
      svgText = serializeSvgToString(loadSvgString(svgData), true);
    } catch { /* keep original */ }
    const m = svgMetrics(svgText);
    const center = rotationCenter
      ? [rotationCenter[0], rotationCenter[1]] as [number, number]
      : m.center;
    this.skins.set(id, { id, kind: 'svg', size: m.size, rotationCenter: center, svg: svgText });
    return id;
  }

  createBitmapSkin(bitmapData: { width: number; height: number }, _res = 2, rotationCenter?: number[]): number {
    const id = this.nextSkinId++;
    const w = bitmapData?.width ?? 48;
    const h = bitmapData?.height ?? 48;
    const center: [number, number] = rotationCenter ? [rotationCenter[0], rotationCenter[1]] : [w / 2, h / 2];
    this.skins.set(id, { id, kind: 'bitmap', size: [w, h], rotationCenter: center });
    return id;
  }

  createPenSkin(): number {
    const id = this.nextSkinId++;
    this.skins.set(id, { id, kind: 'pen', size: [STAGE_W, STAGE_H], rotationCenter: [0, 0] });
    return id;
  }

  createTextSkin(_type: string, _text: string, _pointsLeft: boolean): number {
    const id = this.nextSkinId++;
    this.skins.set(id, { id, kind: 'text', size: [120, 60], rotationCenter: [60, 30] });
    return id;
  }

  updateSVGSkin(skinId: number, svgData: string, rotationCenter?: number[]): void {
    const skin = this.skins.get(skinId);
    if (skin) {
      const m = svgMetrics(svgData);
      skin.size = m.size;
      skin.rotationCenter = rotationCenter ? [rotationCenter[0], rotationCenter[1]] : m.center;
      skin.svg = svgData;
    } else {
      const nid = this.createSVGSkin(svgData, rotationCenter);
      // remap: copy under requested id
      const s = this.skins.get(nid)!;
      this.skins.delete(nid);
      this.skins.set(skinId, { ...s, id: skinId });
    }
  }

  updateBitmapSkin(skinId: number, bitmapData: { width: number; height: number }, _res = 2, rotationCenter?: number[]): void {
    const skin = this.skins.get(skinId);
    const w = bitmapData?.width ?? 48, h = bitmapData?.height ?? 48;
    if (skin) {
      skin.size = [w, h];
      skin.rotationCenter = rotationCenter ? [rotationCenter[0], rotationCenter[1]] : [w / 2, h / 2];
      skin.kind = 'bitmap';
    } else {
      const nid = this.createBitmapSkin(bitmapData, _res, rotationCenter);
      const s = this.skins.get(nid)!;
      this.skins.delete(nid);
      this.skins.set(skinId, { ...s, id: skinId });
    }
  }

  updateTextSkin(skinId: number, _type: string, _text: string, _pointsLeft: boolean): void {
    if (!this.skins.has(skinId)) {
      const nid = this.createTextSkin(_type, _text, _pointsLeft);
      const s = this.skins.get(nid)!;
      this.skins.delete(nid);
      this.skins.set(skinId, { ...s, id: skinId });
    }
  }

  destroySkin(skinId: number): void { this.skins.delete(skinId); }

  getSkinSize(skinId: number): [number, number] {
    return this.skins.get(skinId)?.size ?? [0, 0];
  }

  getSkinRotationCenter(skinId: number): [number, number] {
    return this.skins.get(skinId)?.rotationCenter ?? [0, 0];
  }

  getCurrentSkinSize(drawableId: number): [number, number] {
    const d = this.drawables.get(drawableId);
    if (!d || d.skinId === null) return [0, 0];
    return this.getSkinSize(d.skinId);
  }

  // -- drawables ------------------------------------------------------------

  createDrawable(skinId: number | null = null): number {
    const id = this.nextDrawableId++;
    const d: Drawable = { id, skinId, x: 0, y: 0, direction: 90, scale: [1, 1], visible: true };
    this.drawables.set(id, d);
    this._allDrawables.push(d);
    this.drawOrder.push(id);
    return id;
  }

  destroyDrawable(drawableId: number): void {
    this.drawables.delete(drawableId);
    const i = this._allDrawables.findIndex(d => d.id === drawableId);
    if (i >= 0) this._allDrawables.splice(i, 1);
    const j = this.drawOrder.indexOf(drawableId);
    if (j >= 0) this.drawOrder.splice(j, 1);
  }

  updateDrawableSkinId(drawableId: number, skinId: number): void {
    const d = this.drawables.get(drawableId);
    if (d) d.skinId = skinId;
  }

  updateDrawablePosition(drawableId: number, x: number, y: number): void {
    const d = this.drawables.get(drawableId);
    if (d) { d.x = x; d.y = y; }
  }

  updateDrawableDirectionScale(drawableId: number, direction: number, scale: [number, number]): void {
    const d = this.drawables.get(drawableId);
    if (d) { d.direction = direction; d.scale = scale; }
  }

  updateDrawableVisible(drawableId: number, visible: boolean): void {
    const d = this.drawables.get(drawableId);
    if (d) d.visible = visible;
  }

  updateDrawableEffect(_drawableId: number, _effect: string, _value: number): void { /* no-op */ }

  setDrawableOrder(drawableId: number, order: number): void {
    const i = this.drawOrder.indexOf(drawableId);
    if (i >= 0) this.drawOrder.splice(i, 1);
    this.drawOrder.splice(Math.max(0, Math.min(order, this.drawOrder.length)), 0, drawableId);
  }

  getDrawableOrder(drawableId: number): number {
    return this.drawOrder.indexOf(drawableId);
  }

  setLayerGroupOrdering(_groups: string[]): void { /* no-op */ }

  drawableTouching(a: number, b: number): boolean {
    return this.aabbOverlap(a, b);
  }

  isTouchingDrawables(drawableId: number, drawableIds: number[]): boolean {
    return drawableIds.some(id => this.aabbOverlap(drawableId, id));
  }

  isTouchingColor(_drawableId: number, _rgb: number[], _mask: number[] | null): boolean {
    return false; // color queries unsupported headless
  }

  pick(x: number, y: number): number | null {
    // topmost drawable whose AABB contains the point
    for (let i = this.drawOrder.length - 1; i >= 0; i--) {
      const id = this.drawOrder[i];
      const d = this.drawables.get(id);
      if (!d || !d.visible) continue;
      const [w, h] = this.drawableAABB(d);
      if (Math.abs(x - d.x) <= w / 2 && Math.abs(y - d.y) <= h / 2) return id;
    }
    return null;
  }

  getFencedPositionOfDrawable(drawableId: number): [number, number] {
    const d = this.drawables.get(drawableId);
    if (!d) return [0, 0];
    const [w, h] = this.drawableAABB(d);
    return [
      Math.min(STAGE_W / 2 - FENCE - w / 2, Math.max(-STAGE_W / 2 + FENCE + w / 2, d.x)),
      Math.min(STAGE_H / 2 - FENCE - h / 2, Math.max(-STAGE_H / 2 + FENCE + h / 2, d.y))
    ];
  }

  getBounds(drawableId: number): { left: number; right: number; top: number; bottom: number } {
    const d = this.drawables.get(drawableId);
    if (!d) return { left: 0, right: 0, top: 0, bottom: 0 };
    const [w, h] = this.drawableAABB(d);
    return { left: d.x - w / 2, right: d.x + w / 2, top: d.y + h / 2, bottom: d.y - h / 2 };
  }

  getBoundsForBubble(drawableId: number): { left: number; right: number; top: number; bottom: number } {
    return this.getBounds(drawableId);
  }

  penLine(_x0: number, _y0: number, _x1: number, _y1: number, _color: number, _size: number): void { /* no-op */ }
  penPoint(_x: number, _y: number, _color: number, _size: number): void { /* no-op */ }
  penStamp(_drawableId: number): void { /* no-op */ }
  penClear(): void { /* no-op */ }

  draw(): void { /* no rasterization headless */ }

  getNativeSize(): [number, number] { return this.nativeSize; }

  resize(w: number, h: number): void { this.nativeSize = [w, h]; }

  // -- internals ------------------------------------------------------------

  private drawableAABB(d: Drawable): [number, number] {
    let w = 0, h = 0;
    if (d.skinId !== null) [w, h] = this.getSkinSize(d.skinId);
    const scale = d.scale?.[0] ?? 1;
    // rotation: swap when ~90/270 deg
    const deg = ((d.direction % 360) + 360) % 360;
    const swap = deg > 45 && deg < 135 || deg > 225 && deg < 315;
    return swap ? [h * scale, w * scale] : [w * scale, h * scale];
  }

  private aabbOverlap(aId: number, bId: number): boolean {
    const a = this.drawables.get(aId), b = this.drawables.get(bId);
    if (!a || !b || !a.visible || !b.visible) return false;
    const [aw, ah] = this.drawableAABB(a);
    const [bw, bh] = this.drawableAABB(b);
    return Math.abs(a.x - b.x) <= (aw + bw) / 2 && Math.abs(a.y - b.y) <= (ah + bh) / 2;
  }
}
