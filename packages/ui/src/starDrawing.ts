// The AI Lab star: our own 3D mesh, lit like polished metal and written in characters.
type Vec = [number, number, number]
type Vertex = { at: Vec; normal: Vec }

const D = Math.SQRT1_2
const LONG: Vec[] = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]
const SHORT: Vec[] = [[D, D, 0], [D, -D, 0], [-D, D, 0], [-D, -D, 0], [0, D, D], [0, D, -D], [0, -D, D], [0, -D, -D]]
const RINGS = [0, .07, .16, .28, .44, .66, 1]

const cross = (a: Vec, b: Vec): Vec => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
const unit = (v: Vec): Vec => { const length = Math.hypot(...v) || 1; return [v[0] / length, v[1] / length, v[2] / length] }
const negative = (v: Vec): Vec => [-v[0], -v[1], -v[2]]
const combine = (a: Vec, s: number, b: Vec, t: number): Vec => [a[0] * s + b[0] * t, a[1] * s + b[1] * t, a[2] * s + b[2] * t]

/** Each point is a four-sided blade that tapers in a curve. `simple` drops the short points, which blur in small icons. */
function mesh(fat: number, simple: boolean) {
  const triangles: Vertex[][] = []
  const spike = (axis: Vec, length: number, radius: number) => {
    const b = unit(cross(axis, Math.abs(axis[1]) > .9 ? [1, 0, 0] : [0, 1, 0]))
    const c = cross(axis, b)
    const corners = [b, c, negative(b), negative(c)]
    corners.forEach((from, face) => {
      const to = corners[(face + 1) % 4]
      const vertex = (t: number, side: Vec): Vertex => ({
        at: combine(axis, t * length, side, radius * (1 - t) ** 1.8),
        normal: unit(combine(combine(from, 1, to, 1), 1, axis, 1.8 * radius * (1 - t) ** .8 / length)),
      })
      RINGS.slice(1).forEach((end, index) => {
        const start = RINGS[index]
        triangles.push([vertex(start, from), vertex(start, to), vertex(end, from)], [vertex(start, to), vertex(end, to), vertex(end, from)])
      })
    })
  }
  LONG.forEach(axis => spike(axis, axis[1] ? 1 : .96, .25 * fat))
  if (!simple) SHORT.forEach(axis => spike(axis, .64, .2 * fat))
  return triangles
}

const smooth = (from: number, to: number, x: number) => { const t = Math.min(1, Math.max(0, (x - from) / (to - from))); return t * t * (3 - 2 * t) }

/** Reflected studio light: white from the upper left, the brand rose from the lower right and slow moving bands. */
function shade(n: Vec, x: number, y: number, time: number) {
  const rx = 2 * n[2] * n[0], ry = 2 * n[2] * n[1], rz = 2 * n[2] * n[2] - 1
  const white = smooth(.35, .95, -.62 * rx + .62 * ry + .48 * rz)
  const rose = smooth(.25, .9, .66 * rx - .6 * ry + .45 * rz)
  const band = (.5 + .5 * Math.sin(3.4 * ry - 2.3 * rx + 2.6 * x - 1.4 * y + time * .5)) ** 5
  return { light: Math.min(1, .16 + .85 * white + .34 * band + .28 * (1 - n[2]) ** 2.2 + .62 * rose), rose }
}

const meshes = new Map<string, Vertex[][]>()

/** Draws the mesh on a grid of samples. `depth` stays at -Infinity where there is no star. */
function raster(width: number, height: number, scaleX: number, scaleY: number, yaw: number, time: number, fat = 1, simple = false) {
  const key = `${fat} ${simple}`
  const triangles = meshes.get(key) ?? mesh(fat, simple)
  meshes.set(key, triangles)
  const light = new Float32Array(width * height)
  const rose = new Float32Array(width * height)
  const depth = new Float32Array(width * height).fill(-Infinity)
  const c = Math.cos(yaw), s = Math.sin(yaw), ct = Math.cos(.05), st = Math.sin(.05)
  const turn = (v: Vec): Vec => {
    const x = c * v[0] + s * v[2], z = c * v[2] - s * v[0]
    return [x, ct * v[1] - st * z, st * v[1] + ct * z]
  }
  for (const triangle of triangles) {
    const [p, q, r] = triangle.map(vertex => {
      const at = turn(vertex.at), near = 5 / (5 - at[2])
      return { x: width / 2 + at[0] * near * scaleX, y: height / 2 - at[1] * near * scaleY, at, normal: turn(vertex.normal) }
    })
    const area = (q.x - p.x) * (r.y - p.y) - (r.x - p.x) * (q.y - p.y)
    if (Math.abs(area) < 1e-9 || p.normal[2] + q.normal[2] + r.normal[2] <= 0) continue
    const left = Math.max(0, Math.floor(Math.min(p.x, q.x, r.x))), right = Math.min(width - 1, Math.ceil(Math.max(p.x, q.x, r.x)))
    const top = Math.max(0, Math.floor(Math.min(p.y, q.y, r.y))), bottom = Math.min(height - 1, Math.ceil(Math.max(p.y, q.y, r.y)))
    for (let row = top; row <= bottom; row++) for (let column = left; column <= right; column++) {
      const x = column + .5, y = row + .5
      const a = ((q.x - x) * (r.y - y) - (r.x - x) * (q.y - y)) / area
      const b = ((r.x - x) * (p.y - y) - (p.x - x) * (r.y - y)) / area
      const d = 1 - a - b
      if (a < 0 || b < 0 || d < 0) continue
      const between = (axis: 0 | 1 | 2, of: 'at' | 'normal') => a * p[of][axis] + b * q[of][axis] + d * r[of][axis]
      const index = row * width + column, z = between(2, 'at')
      if (z <= depth[index]) continue
      const normal = unit([between(0, 'normal'), between(1, 'normal'), between(2, 'normal')])
      const lit = shade([normal[0], normal[1], Math.max(0, normal[2])], between(0, 'at'), between(1, 'at'), time)
      depth[index] = z
      light[index] = lit.light
      rose[index] = lit.rose
    }
  }
  return { light, rose, depth }
}

const WHITE = [246, 243, 238], ROSE = [243, 79, 153]
const tint = (amount: number) => WHITE.map((from, index) => Math.round(from + (ROSE[index] - from) * Math.min(1, amount)))

/** Characters from faint to bright, one set for each size of letter: the big ones are rougher. */
const RAMPS = [' +#@', ' -+%@', ' .-=+#%@', ' .,:;-=+*#%@']
export const FULL_DETAIL = RAMPS.length - 1

/** Always the same number from 0 to 1 for a given cell. */
function hash(x: number, y: number, level: number) {
  let n = Math.imul(x + 11, 374761393) ^ Math.imul(y + 7, 668265263) ^ Math.imul(level + 3, 1274126177)
  n = Math.imul(n ^ n >>> 13, 1103515245)
  return ((n ^ n >>> 16) >>> 0) / 4294967296
}

export type Pose = { yaw: number; time: number }
/** Rows of letters, always a multiple of 8 so the huge ones split evenly. */
export type Rows = 16 | 24 | 32

/** `cell` is the width of the smallest letter in canvas pixels.
 *  With detail 0 the star is a few huge letters; each one splits into four smaller ones, in its own time, up to FULL_DETAIL. */
export function drawLetters(canvas: HTMLCanvasElement, { yaw, time, cell, rows, detail = FULL_DETAIL, bold = 0 }: Pose & { cell: number; rows: Rows; detail?: number; bold?: number }) {
  const context = canvas.getContext('2d')
  if (!context) return
  const columns = rows * 2, width = Math.round(columns * cell), height = Math.round(rows * cell * 2)
  if (canvas.width !== width || canvas.height !== height) { canvas.width = width; canvas.height = height }
  context.clearRect(0, 0, width, height)
  context.textAlign = 'center'
  context.textBaseline = 'middle'
  const samples = columns * 2
  const { light, rose, depth } = raster(samples, rows * 4, rows * 1.94, rows * 1.94, yaw, time)
  const paint = (level: number, x: number, y: number) => {
    const size = 8 >> level
    if (level < FULL_DETAIL && detail - level > hash(x, y, level)) {
      for (let part = 0; part < 4; part++) paint(level + 1, x * 2 + (part & 1), y * 2 + (part >> 1))
      return
    }
    let bright = 0, pink = 0, hits = 0
    for (let row = 0; row < size * 4; row++) for (let column = 0; column < size * 2; column++) {
      const index = (y * size * 4 + row) * samples + x * size * 2 + column
      if (depth[index] === -Infinity) continue
      hits++
      bright += light[index]
      pink += rose[index]
    }
    if (!hits) return
    const covered = hits / (size * size * 8)
    const level01 = bright / hits * Math.min(1, (covered * (level < 2 ? 2.4 : 1.7)) ** .7)
    const ramp = RAMPS[level], letter = ramp[Math.min(ramp.length - 1, Math.floor(level01 * ramp.length + hash(x, y, 9) * .5))]
    if (letter === ' ') return
    const fresh = level ? Math.max(0, 1 - (detail - level + 1 - hash(x >> 1, y >> 1, level - 1)) * 5) : 0
    const w = cell * size, h = w * 2
    context.font = `600 ${h * .92}px 'Cascadia Mono', Consolas, monospace`
    context.fillStyle = `rgba(${tint(pink / hits * .95 + fresh * .8).join()},${Math.min(1, .4 + level01 * .8 + fresh * .4 + bold)})`
    context.fillText(letter, (x + .5) * w, (y + .53) * h)
  }
  for (let y = 0; y < rows / 8; y++) for (let x = 0; x < columns / 8; x++) paint(0, x, y)
}

/** The same star without letters: at icon sizes they turn into a blur. */
export function drawSolid(canvas: HTMLCanvasElement, { yaw, time, size, fat = 1.9, simple = false }: Pose & { size: number; fat?: number; simple?: boolean }) {
  const context = canvas.getContext('2d')
  if (!context) return
  if (canvas.width !== size || canvas.height !== size) canvas.width = canvas.height = size
  const fine = size < 128 ? 4 : 2, wide = size * fine
  const { light, rose, depth } = raster(wide, wide, wide * .47, wide * .47, yaw, time, fat, simple)
  const image = context.createImageData(size, size)
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    let red = 0, green = 0, blue = 0, hits = 0
    for (let part = 0; part < fine * fine; part++) {
      const index = (y * fine + Math.floor(part / fine)) * wide + x * fine + part % fine
      if (depth[index] === -Infinity) continue
      const tone = tint(rose[index] * .95), bright = Math.min(1, .42 + .75 * light[index])
      red += tone[0] * bright
      green += tone[1] * bright
      blue += tone[2] * bright
      hits++
    }
    if (hits) image.data.set([red / hits, green / hits, blue / hits, 255 * hits / fine / fine], (y * size + x) * 4)
  }
  context.putImageData(image, 0, 0)
}
