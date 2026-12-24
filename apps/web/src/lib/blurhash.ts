import { decode, isBlurhashValid } from 'blurhash';

/** Paints a blur-hash onto a canvas (32x32 is plenty; CSS scales it up). */
export function paintBlurhash(canvas: HTMLCanvasElement, hash: string, size = 32): boolean {
  if (!isBlurhashValid(hash).result) return false;
  const ctx = canvas.getContext('2d');
  if (!ctx) return false;
  canvas.width = size;
  canvas.height = size;
  const pixels = decode(hash, size, size);
  const image = ctx.createImageData(size, size);
  image.data.set(pixels);
  ctx.putImageData(image, 0, 0);
  return true;
}
