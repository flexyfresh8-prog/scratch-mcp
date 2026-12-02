declare module 'scratch-vm' {
  const VM: any;
  export default VM;
}

declare module 'scratch-svg-renderer' {
  export function loadSvgString(svg: string): any;
  export function serializeSvgToString(tag: any, shouldInjectFonts?: boolean): string;
  export const SVGRenderer: any;
  export const BitmapAdapter: any;
  export function sanitizeSvg(svg: string): string;
  export function convertFonts(svg: string): string;
  export function inlineSvgFonts(svg: string): string;
}
