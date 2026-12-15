// Photos are shrunk on the phone before upload: faster on cellular and small in storage.
// iPhone photos (HEIC) are decoded by Safari, so the canvas always gets a normal image.

/** Size that fits inside max × max, keeping the shape. Never enlarges. */
export function fitSize(w: number, h: number, max: number): { width: number; height: number } {
  if (w <= 0 || h <= 0) return { width: max, height: max }
  const scale = Math.min(1, max / Math.max(w, h))
  return { width: Math.round(w * scale), height: Math.round(h * scale) }
}

/** Square crop box (centered) for profile pictures. */
export function squareCrop(w: number, h: number) {
  const side = Math.min(w, h)
  return { sx: Math.round((w - side) / 2), sy: Math.round((h - side) / 2), side }
}

async function loadImage(file: Blob): Promise<ImageBitmap | HTMLImageElement> {
  if ('createImageBitmap' in window) {
    try { return await createImageBitmap(file, { imageOrientation: 'from-image' }) } catch { /* fall back */ }
  }
  const url = URL.createObjectURL(file)
  try {
    const img = new Image()
    img.src = url
    await img.decode()
    return img
  } finally { URL.revokeObjectURL(url) }
}

/**
 * Resize to a JPEG. `square` crops to the middle (profile pictures);
 * otherwise the whole photo is kept (chat).
 */
export async function resizeImage(file: Blob, max: number, square = false): Promise<Blob> {
  const img = await loadImage(file)
  const w = 'naturalWidth' in img ? img.naturalWidth : img.width
  const h = 'naturalHeight' in img ? img.naturalHeight : img.height
  const canvas = document.createElement('canvas')
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('This browser cannot resize photos.')
  if (square) {
    const { sx, sy, side } = squareCrop(w, h)
    const out = Math.min(side, max)
    canvas.width = out; canvas.height = out
    ctx.drawImage(img, sx, sy, side, side, 0, 0, out, out)
  } else {
    const { width, height } = fitSize(w, h, max)
    canvas.width = width; canvas.height = height
    ctx.drawImage(img, 0, 0, width, height)
  }
  const blob = await new Promise<Blob | null>((res) => canvas.toBlob(res, 'image/jpeg', 0.85))
  if (!blob) throw new Error('Could not read that photo.')
  return blob
}
