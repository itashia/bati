import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { TaskResult } from './types.js';

export type ImageProtocol = 'kitty' | 'iterm2' | 'sixel';

export function imageProtocol(env: NodeJS.ProcessEnv, tty: boolean): ImageProtocol | undefined {
  if (!tty || env.TMUX || env.STY || env.TERM === 'dumb') return;
  if (env.KITTY_WINDOW_ID || /kitty/i.test(env.TERM ?? '') || env.TERM_PROGRAM === 'WezTerm') return 'kitty';
  if (env.ITERM_SESSION_ID || env.TERM_PROGRAM === 'iTerm.app') return 'iterm2';
  if (env.DEC_SIXEL === '1' || /sixel|mlterm|yaft/i.test(env.TERM ?? '') || env.TERM_PROGRAM === 'mintty') return 'sixel';
}

const esc = '\x1b';
export const clearKitty = esc + '_Ga=d,d=I,i=47001;' + esc + '\\';

export function sixel(pixels: Buffer, width: number, height: number) {
  const scale = 3;
  const levels = scale + 1;
  const palette = Array.from({ length: levels ** 3 }, (_, index) =>
    `#${index};2;${Math.round((index >> 4) * 100 / scale)};${Math.round(((index >> 2) & 3) * 100 / scale)};${Math.round((index & 3) * 100 / scale)}`).join('');
  const bands: string[] = [];
  for (let top = 0; top < height; top += 6) {
    const colors = new Map<number, Uint8Array>();
    for (let y = top; y < Math.min(top + 6, height); y++) {
      for (let x = 0; x < width; x++) {
        const offset = (y * width + x) * 4;
        if (pixels[offset + 3] < 128) continue;
        const level = (value: number) => Math.round(value * scale / 255);
        const color = (level(pixels[offset]) << 4) + (level(pixels[offset + 1]) << 2) + level(pixels[offset + 2]);
        const values = colors.get(color) ?? new Uint8Array(width);
        values[x] |= 1 << (y - top);
        colors.set(color, values);
      }
    }
    bands.push([...colors].map(([color, values]) => {
      let last = values.length - 1;
      while (last >= 0 && !values[last]) last--;
      let row = `#${color}`;
      for (let at = 0; at <= last;) {
        const value = values[at];
        let end = at + 1;
        while (end <= last && values[end] === value) end++;
        const count = end - at;
        const char = String.fromCharCode(63 + value);
        row += count > 3 ? `!${count}${char}` : char.repeat(count);
        at = end;
      }
      return row;
    }).join('$'));
  }
  return `${esc}P0;1;0q"1;1;${width};${height}${palette}${bands.join('-')}${esc}\\`;
}

export async function previewImage(file: string, protocol: ImageProtocol | undefined, columns = 80, rows = 18) {
  const target = path.resolve(file);
  const bytes = await readFile(target);
  const ext = path.extname(target).toLowerCase();
  if (!['.svg', '.png'].includes(ext)) throw new Error('Preview requires a PNG or SVG');
  let sequence: string | undefined;
  if (protocol) {
    const maxWidth = Math.max(24, Math.min(1152, (columns - 3) * 8));
    const maxHeight = Math.max(24, Math.min(720, rows * 16));
    const { Resvg } = await import('@resvg/resvg-js');
    if (ext === '.png' && (bytes.length < 24 || bytes.toString('hex', 0, 8) !== '89504e470d0a1a0a')) throw new Error('Invalid PNG');
    const width = ext === '.png' ? bytes.readUInt32BE(16) : undefined;
    const height = ext === '.png' ? bytes.readUInt32BE(20) : undefined;
    if (width && height && width * height > 80_000_000) throw new Error('PNG is too large to preview');
    const source = ext === '.svg' ? bytes : Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><image width="${width}" height="${height}" href="data:image/png;base64,${bytes.toString('base64')}"/></svg>`);
    const svg = new Resvg(source);
    const scale = Math.min(1, maxWidth / svg.width, maxHeight / svg.height);
    const render = (scale < 1 ? new Resvg(source, { fitTo: { mode: 'zoom', value: scale } }) : svg).render();
    if (protocol === 'sixel') sequence = sixel(render.pixels, render.width, render.height);
    else {
      const png = Buffer.from(render.asPng()).toString('base64');
      if (protocol === 'iterm2') sequence = `${esc}]1337;File=inline=1;width=${render.width}px;height=${render.height}px;preserveAspectRatio=1:${png}\x07`;
      else {
        const chunks = png.match(/.{1,4096}/g) ?? [];
        sequence = chunks.map((chunk, index) => `${esc}_G${index === 0 ? 'a=T,f=100,t=d,q=2,i=47001,C=1,' : ''}m=${index < chunks.length - 1 ? 1 : 0};${chunk}${esc}\\`).join('');
      }
    }
  }
  const result: TaskResult = { title: sequence ? 'Diagram preview' : 'Diagram file', output: target, lines: [target], data: { protocol: protocol ?? null } };
  return { result, sequence };
}
