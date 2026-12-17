import { shadowLayer } from './shadows'
/** One deterministic, bounded-resolution compositor for every screen and export. */
export type Point = { x: number; y: number }
export type FloorOptions = {
  points: Point[]
  tones: string[]
  blend: string
  base: string
  chipSize: number
  sheen: 'satin' | 'gloss'
}
export const MAX_EDGE = 1800
let cachedTexture: { key: string; canvas: HTMLCanvasElement } | undefined

export function canvas2d(width: number, height: number) {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d', { colorSpace: 'srgb' })
  if (!ctx) throw new Error('Your browser could not create the floor preview.')
  return { canvas, ctx }
}

/** Hash absolute floor coordinates; never wrap or reuse a texture tile. */
function cellHash(x: number, y: number, seed: number) {
  let h = Math.imul(x, 374761393) ^ Math.imul(y, 668265263) ^ seed
  h = Math.imul(h ^ (h >>> 13), 1274126177)
  return (h ^ (h >>> 16)) >>> 0
}

/**
 * A unique, full-frame angular chip field (jittered Voronoi cells).
 * Each cell's position, palette entry and brightness derive from its absolute
 * floor coordinate. Only nearby rows of sites are cached; there is no
 * modulo sampling, repeated bitmap, or viewport-dependent density reduction.
 */
function texture(w: number, h: number, top: number, bottom: number, options: FloorOptions) {
  const key = JSON.stringify([w, h, top, bottom, options.blend, options.tones, options.chipSize, options.base])
  if (cachedTexture?.key === key) return cachedTexture.canvas
  const { canvas, ctx } = canvas2d(w, h)
  const image = ctx.createImageData(w, h)
  const pixels = image.data
  const palette = options.tones.map(color => [1, 3, 5].map(i => parseInt(color.slice(i, i + 2), 16)))
  const undercoat = [1, 3, 5].map(i => parseInt(options.base.slice(i, i + 2), 16))
  let seed = 2166136261
  for (const char of options.blend) seed = Math.imul(seed ^ char.charCodeAt(0), 16777619)
  const depth = Math.max(1, bottom - top)
  // Same apparent chip scale as the earlier renderer, independent of viewport.
  const unit = (w / 1200) * 0.48 * options.chipSize * 7
  const minScale = unit * 0.32
  const firstCell = Math.floor(-w * 0.5 / minScale) - 4
  const cellCount = Math.ceil(w / minScale) + 10
  type SiteRow = { x: Float32Array; y: Float32Array; color: Uint8Array }
  const rows = new Map<number, SiteRow>()
  function row(cy: number) {
    const cached = rows.get(cy)
    if (cached) return cached
    const result: SiteRow = {
      x: new Float32Array(cellCount), y: new Float32Array(cellCount), color: new Uint8Array(cellCount * 3),
    }
    for (let i = 0; i < cellCount; i++) {
      const cx = firstCell + i
      const hash = cellHash(cx, cy, seed)
      const tint = cellHash(cx, cy, seed ^ 0x53a9b4f1)
      // Full-cell jitter avoids regular rows/columns of chips. Search a 5x5
      // neighborhood so sites beyond adjacent cells cannot produce seams.
      result.x[i] = cx + (hash & 65535) / 65535
      result.y[i] = cy + (hash >>> 16) / 65535
      // Small, deterministic openings in the dense broadcast reveal the
      // opaque base coat. Keep chip locations/colors independent of the base:
      // changing Grey/Tan/Charcoal must not shuffle or tint all the flakes.
      const exposedBase = cellHash(cx, cy, seed ^ 0x2c9277b5) / 4294967296 < 0.18
      const rgb = exposedBase ? undercoat : palette[tint % palette.length]
      const brightness = 0.92 + (tint >>> 16) / 65535 * 0.14
      for (let c = 0; c < 3; c++) result.color[i * 3 + c] = Math.min(255, Math.round(rgb[c] * brightness))
    }
    rows.set(cy, result)
    return result
  }
  let worldY = 17.371
  for (let y = top; y < bottom; y++) {
    const scale = unit * (0.32 + 0.95 * (y - top) / depth)
    // Four subpixel samples average tiny far-field flakes without lowering
    // material coverage, and avoid shimmering/moire at mobile resolutions.
    for (const oy of [0.25, 0.75]) {
      const v = worldY + oy / scale
      const cy = Math.floor(v)
      const nearby = [row(cy - 2), row(cy - 1), row(cy), row(cy + 1), row(cy + 2)]
      for (let x = 0; x < w; x++) {
        const pixel = (y * w + x) * 4
        for (const ox of [0.25, 0.75]) {
          const u = (x + ox - w * 0.5) / scale
          const cx = Math.floor(u) - firstCell
          let best = Infinity, bestRow = nearby[0], bestIndex = cx
          for (const sites of nearby) for (let i = cx - 2; i <= cx + 2; i++) {
            const dx = u - sites.x[i], dy = v - sites.y[i]
            const distance = dx * dx + dy * dy
            if (distance < best) { best = distance; bestRow = sites; bestIndex = i }
          }
          for (let c = 0; c < 3; c++) pixels[pixel + c] += bestRow.color[bestIndex * 3 + c] / 4
        }
        pixels[pixel + 3] = 255
      }
    }
    worldY += 1 / scale
    // Bound working memory even on long portrait hallway photos.
    const keepFrom = Math.floor(worldY) - 3
    for (const cy of rows.keys()) if (cy < keepFrom) rows.delete(cy)
  }
  ctx.putImageData(image, 0, 0)
  cachedTexture = { key, canvas }
  return canvas
}

type Lighting = { key: string; diffuse: HTMLCanvasElement; shine: HTMLCanvasElement }
const lightingCache = new WeakMap<HTMLCanvasElement, Lighting>()

function lighting(photo: HTMLCanvasElement, path: Path2D, key: string) {
  const cached = lightingCache.get(photo)
  if (cached?.key === key) return cached
  const scale = Math.min(1, 960 / Math.max(photo.width, photo.height))
  const w = Math.round(photo.width * scale), h = Math.round(photo.height * scale)
  const {canvas, ctx} = canvas2d(w, h)
  ctx.scale(w / photo.width, h / photo.height)
  ctx.clip(path)
  ctx.drawImage(photo, 0, 0)
  const pixels = ctx.getImageData(0, 0, w, h)
  // Estimate reflected light from the scene immediately above each floor edge.
  // Downsample before and after projection to avoid sharp upside-down objects.
  const sw = Math.max(1, Math.round(w/6)), sh = Math.max(1, Math.round(h/6))
  const scene = canvas2d(sw, sh)
  scene.ctx.imageSmoothingQuality = 'high'
  scene.ctx.drawImage(photo, 0, 0, sw, sh)
  const source = scene.ctx.getImageData(0, 0, sw, sh).data
  const edges = new Int32Array(w).fill(-1)
  for (let x = 0; x < w; x++) {
    for (let y = 0; y < h; y++) {
      if (pixels.data[(y*w+x)*4+3] >= 192) { edges[x] = y; break }
    }
  }
  const highlights = shadowLayer(pixels.data, w, h)
  ctx.putImageData(pixels, 0, 0)
  const shine = scene.ctx.createImageData(sw, sh)
  for (let y = 0; y < sh; y++) for (let x = 0; x < sw; x++) {
    const px = Math.floor((x+.5)*w/sw), py = Math.floor((y+.5)*h/sh)
    const edge = edges[px], distance = py-edge
    if (edge < 0 || distance < 0) continue
    const sy = Math.floor((edge-distance*1.25)*sh/h)
    const index = (sy*sw+x)*4
    const reflected = sy < 0 ? 0 : (.213*source[index]+.715*source[index+1]+.072*source[index+2])/255
    const fade = Math.max(0, 1-distance/(h*.36))
    const intensity = .035 + .62*highlights[py*w+px]/255 + fade*(.14+.68*reflected**2)
    const i = (y*sw+x)*4
    shine.data[i] = shine.data[i+1] = shine.data[i+2] = 255*intensity
    shine.data[i+3] = 255
  }
  scene.ctx.putImageData(shine, 0, 0)
  const result = {key, diffuse: canvas, shine: scene.canvas}
  lightingCache.set(photo, result)
  return result
}

export function renderFloor(photo: HTMLCanvasElement, options: FloorOptions) {
  const { width: w, height: h } = photo
  const { canvas, ctx } = canvas2d(w, h)
  // Photo is always composited first. Outside-mask pixels remain identical.
  ctx.drawImage(photo, 0, 0)
  if (options.points.length < 3) return canvas
  const points = options.points.map(p => ({ x: p.x * w / 100, y: p.y * h / 100 }))
  ctx.save()
  const path = new Path2D()
  points.forEach((p, i) => i ? path.lineTo(p.x, p.y) : path.moveTo(p.x, p.y))
  path.closePath()
  ctx.clip(path)
  ctx.fillStyle = options.base
  ctx.fillRect(0, 0, w, h)
  const top = Math.max(0, Math.floor(Math.min(...points.map(p => p.y))))
  const bottom = Math.min(h, Math.ceil(Math.max(...points.map(p => p.y))))
  if (options.blend !== 'None') {
    ctx.drawImage(texture(w, h, top, bottom, options), 0, 0)
  }
  const maps = lighting(photo, path, JSON.stringify(points))
  ctx.globalCompositeOperation = 'screen'
  ctx.globalAlpha = options.sheen === 'gloss' ? .33 : .095
  ctx.drawImage(maps.shine, 0, 0, w, h)
  // Apply occlusion last so even a glossy finish stays grounded.
  ctx.globalAlpha = 1
  ctx.globalCompositeOperation = 'multiply'
  ctx.drawImage(maps.diffuse, 0, 0, w, h)
  ctx.restore()
  return canvas
}

export async function loadPhoto(url: string) {
  const image = new Image()
  image.src = url
  await image.decode()
  if (!image.naturalWidth || !image.naturalHeight) throw new Error('This photo could not be decoded. Try a JPEG or PNG.')
  const scale = Math.min(1, MAX_EDGE / Math.max(image.naturalWidth, image.naturalHeight))
  const { canvas, ctx } = canvas2d(Math.max(1, Math.round(image.naturalWidth * scale)), Math.max(1, Math.round(image.naturalHeight * scale)))
  ctx.drawImage(image, 0, 0, canvas.width, canvas.height)
  return canvas
}
