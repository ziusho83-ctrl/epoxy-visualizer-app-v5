// Mask-normalized averages keep dark furniture from bleeding into the floor.
// Input is the original photo clipped to the floor, output a multiply layer.
export function shadowLayer(rgba: Uint8ClampedArray, w: number, h: number) {
  const stride = w + 1
  const light = new Float64Array(stride * (h + 1))
  const count = new Uint32Array(light.length)
  for (let y = 0; y < h; y++) {
    let sum = 0, n = 0
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4, j = y * stride + x
      if (rgba[i+3] >= 192) {
        sum += .213 * rgba[i] + .715 * rgba[i+1] + .072 * rgba[i+2]
        n++
      }
      light[j+stride+1] = light[j+1] + sum
      count[j+stride+1] = count[j+1] + n
    }
  }
  function mean(x: number, y: number, r: number) {
    const left = Math.max(0, x-r), right = Math.min(w, x+r+1)
    const top = Math.max(0, y-r)*stride, bottom = Math.min(h, y+r+1)*stride
    const a = top+left, b = top+right, c = bottom+left, d = bottom+right
    const n = count[d]-count[c]-count[b]+count[a]
    return (light[d]-light[c]-light[b]+light[a])/Math.max(1,n)
  }
  const average = light[light.length-1] / Math.max(1, count[count.length-1])
  const highlights = new Uint8ClampedArray(w*h)
  const r = Math.max(2, Math.round(Math.max(w,h)/210))
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = (y*w+x)*4
    let shade = 0, ambient = 255
    if (rgba[i+3] >= 192) {
      const local = mean(x,y,r), room = mean(x,y,16*r)
      // Combine two radii so broad window light survives without copying the substrate.
      const diffuse = .55*room + .45*mean(x,y,8*r)
      const exposure = (diffuse-average)/Math.max(80,average)
      ambient = Math.min(255, Math.max(166, 228 + 104*exposure))
      const bright = (.65*mean(x,y,4*r)+.35*room-average)/Math.max(80,average)
      highlights[y*w+x] = 255*Math.min(1,Math.max(0,bright-.025)*1.65)
      // Ignore small texture variations; attenuate isolated dark seams.
      const scale = Math.max(55, room)
      const broad = Math.max(0, (room-mean(x,y,2*r))/scale-.045)
      const fine = Math.max(0, (room-local)/scale-.065)
      shade = Math.min(.62, .58*broad + .48*Math.min(fine, 1.7*broad+.04))
    }
    rgba[i] = rgba[i+1] = rgba[i+2] = ambient*(1-shade)
    rgba[i+3] = 255
  }
  return highlights
}
