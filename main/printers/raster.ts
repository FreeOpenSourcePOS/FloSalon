/** One picture, one bit per dot (1 = black), rows padded to whole bytes, first dot in the highest bit. */
export interface Bitmap {
  width: number;
  height: number;
  data: Buffer;
}

/** Small printers buffer a whole `GS v 0` image before printing it, so a page goes out in slices. */
export const MAX_BAND_ROWS = 200;

/** `GS v 0` commands for a picture. Throws when the picture is damaged, so half a receipt never prints. */
export function encodeRaster({ width, height, data }: Bitmap): Buffer {
  const rowBytes = Math.ceil(width / 8);
  if (!(width > 0 && height > 0) || data.length !== rowBytes * height) throw new Error('The receipt image is damaged');
  const parts: Buffer[] = [];
  for (let row = 0; row < height; row += MAX_BAND_ROWS) {
    const rows = Math.min(MAX_BAND_ROWS, height - row);
    parts.push(
      Buffer.from([0x1d, 0x76, 0x30, 0x00, rowBytes & 0xff, rowBytes >> 8, rows & 0xff, rows >> 8]),
      data.subarray(row * rowBytes, (row + rows) * rowBytes),
    );
  }
  return Buffer.concat(parts);
}
