// Stage preview: real scratch-vm + WebGL renderer in the browser.
import VM from 'scratch-vm';
import ScratchRender from 'scratch-render';
import storagePkg from 'scratch-storage';

const { ScratchStorage } = storagePkg as unknown as { ScratchStorage: new () => any };

export class Stage {
  vm: any = null;
  renderer: any = null;
  canvas: HTMLCanvasElement;
  running = false;
  private raf = 0;
  private storage: any = null;
  private token = '';
  onProjectLoaded: (() => void) | null = null;

  constructor(canvas: HTMLCanvasElement, token: string) {
    this.canvas = canvas;
    this.token = token;
    this.init();
  }

  private init() {
    const canvas = this.canvas;
    canvas.width = 480; canvas.height = 360;
    try {
      this.renderer = new (ScratchRender as any)(canvas);
    } catch (e) {
      console.error('WebGL unavailable', e);
      return;
    }
    this.vm = new VM();
    this.vm.attachRenderer(this.renderer);
    this.storage = new ScratchStorage();
    // route asset fetches through our server first, CDN fallback inside storage
    const base = location.origin;
    try {
      (this.storage as any).addWebSource?.({
        match: () => true,
        // @ts-ignore
        getUrl: (md5ext: string) => `${base}/api/asset/${md5ext}`
      });
    } catch { /* older storage API */ }
    this.vm.attachStorage(this.storage);
    this.bindInput();
  }

  private bindInput() {
    const kb = () => this.vm?.ioDevices?.keyboard;
    const ms = () => this.vm?.ioDevices?.mouse;
    window.addEventListener('keydown', (e) => {
      const k = e.key.toLowerCase();
      kb()?.postData({ key: k, isDown: true });
    });
    window.addEventListener('keyup', (e) => {
      kb()?.postData({ key: e.key.toLowerCase(), isDown: false });
    });
    const toCanvas = (ev: MouseEvent) => {
      const r = this.canvas.getBoundingClientRect();
      return {
        x: (ev.clientX - r.left) * (this.canvas.width / r.width),
        y: (ev.clientY - r.top) * (this.canvas.height / r.height),
        canvasWidth: this.canvas.width,
        canvasHeight: this.canvas.height
      };
    };
    this.canvas.addEventListener('mousemove', (e) => {
      const p = toCanvas(e); ms()?.postData({ ...p, isDown: false });
    });
    this.canvas.addEventListener('mousedown', (e) => {
      const p = toCanvas(e); ms()?.postData({ ...p, isDown: true });
    });
    window.addEventListener('mouseup', (e) => {
      const p = toCanvas(e); ms()?.postData({ ...p, isDown: false });
    });
    this.canvas.addEventListener('touchstart', (e) => {
      const t = e.touches[0]; const p = toCanvas(t as unknown as MouseEvent);
      ms()?.postData({ ...p, isDown: true }); e.preventDefault();
    }, { passive: false });
    this.canvas.addEventListener('touchmove', (e) => {
      const t = e.touches[0]; const p = toCanvas(t as unknown as MouseEvent);
      ms()?.postData({ ...p, isDown: true }); e.preventDefault();
    }, { passive: false });
    this.canvas.addEventListener('touchend', () => {
      const r = this.canvas.getBoundingClientRect();
      ms()?.postData({ x: 0, y: 0, isDown: false, canvasWidth: this.canvas.width, canvasHeight: this.canvas.height });
    });
  }

  async loadProject(doc: any) {
    if (!this.vm) return;
    this.stop();
    try {
      await this.vm.loadProject(JSON.stringify(doc));
      this.onProjectLoaded?.();
    } catch (e) {
      console.error('loadProject failed', e);
    }
  }

  greenFlag() {
    try { this.vm.greenFlag(); } catch (e) { console.error(e); }
    this.running = true;
    this.loop();
  }

  stop() {
    this.running = false;
    cancelAnimationFrame(this.raf);
    try { this.vm?.stopAll(); } catch { /* */ }
  }

  private loop() {
    if (!this.running) return;
    try { this.vm.step(); } catch (e) { console.error('step', e); }
    this.raf = requestAnimationFrame(() => this.loop());
  }

  /** PNG dataURL of the stage canvas. */
  capture(): string | null {
    try { return this.canvas.toDataURL('image/png'); } catch { return null; }
  }
}
