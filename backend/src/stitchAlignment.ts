import { identityTransform, type WorkspaceStitchItem } from "shared/imageWorkspace";

interface GrayImage {
  width: number;
  height: number;
  data: Uint8Array;
}

interface Tile {
  id: string;
  width: number;
  height: number;
  load: (scale: number) => Promise<GrayImage>;
}

interface Edge {
  i: number;
  j: number;
  dx: number;
  dy: number;
  score: number;
}

// Each tile is transformed once. A pair needs just the inverse FFT of
// the normalized cross spectrum. Both axes wrap, so a peak has up to four
// possible physical offsets; verify them against the actual overlap.
const N = 512;
const area = N * N;
const cos = Float64Array.from({ length: N }, (_, k) => Math.cos(2 * Math.PI * k / N));
const sin = Float64Array.from({ length: N }, (_, k) => Math.sin(2 * Math.PI * k / N));

function fft2(re: Float32Array, im: Float32Array, direction: 1 | -1) {
  for (const stride of [1, N]) {
    for (let line = 0; line < N; line++) {
      const start = stride === 1 ? line * N : line;
      for (let i = 1, j = 0; i < N; i++) {
        let bit = N >> 1;
        while (j & bit) {
          j ^= bit;
          bit >>= 1;
        }
        j |= bit;
        if (j <= i) continue;
        const a = start + i * stride, b = start + j * stride;
        const r = re[a], m = im[a];
        re[a] = re[b]; im[a] = im[b];
        re[b] = r; im[b] = m;
      }
      for (let half = 1; half < N; half *= 2) {
        for (let block = 0; block < N; block += 2 * half) {
          for (let k = 0; k < half; k++) {
            const a = start + (block + k) * stride, b = a + half * stride;
            const index = k * N / (2 * half);
            const c = cos[index], s = direction * sin[index];
            const r = re[b] * c - im[b] * s, m = im[b] * c + re[b] * s;
            re[b] = re[a] - r; im[b] = im[a] - m;
            re[a] += r; im[a] += m;
          }
        }
      }
    }
  }
}

function spectrum({ width: w, height: h, data }: GrayImage) {
  const re = new Float32Array(area), im = new Float32Array(area);
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const p = y * w + x;
      // Suppress illumination gradients and very bright straight borders.
      const v = 4 * data[p] - data[p - 1] - data[p + 1] - data[p - w] - data[p + w];
      re[y * N + x] = v / (12 + Math.abs(v));
    }
  }
  fft2(re, im, -1);
  for (let i = 0; i < area; i++) {
    const mag = Math.sqrt(re[i] ** 2 + im[i] ** 2) || 1;
    re[i] /= mag;
    im[i] /= mag;
  }
  return { re, im };
}

// Normalized gradient correlation. Clip large responses so that an aligned
// chip border or a single scratch cannot dominate the rest of the texture.
function correlation(a: GrayImage, b: GrayImage, dx: number, dy: number, radius: number) {
  const left = Math.max(0, dx) + radius, top = Math.max(0, dy) + radius;
  const right = Math.min(a.width, b.width + dx) - radius;
  const bottom = Math.min(a.height, b.height + dy) - radius;
  if (right - left < 6 || bottom - top < 6) return 0;
  const step = Math.max(1, Math.floor(Math.sqrt((right - left) * (bottom - top) / 6000)));
  let aa = 0, ab = 0, bb = 0;
  for (let y = top; y < bottom; y += step) {
    for (let x = left; x < right; x += step) {
      const p = y * a.width + x, q = (y - dy) * b.width + x - dx;
      const ax = Math.max(-30, Math.min(30, a.data[p + radius] - a.data[p - radius]));
      const ay = Math.max(-30, Math.min(30, a.data[p + radius * a.width] - a.data[p - radius * a.width]));
      const bx = Math.max(-30, Math.min(30, b.data[q + radius] - b.data[q - radius]));
      const by = Math.max(-30, Math.min(30, b.data[q + radius * b.width] - b.data[q - radius * b.width]));
      aa += ax * ax + ay * ay;
      bb += bx * bx + by * by;
      ab += ax * bx + ay * by;
    }
  }
  return ab / Math.sqrt(aa * bb || 1);
}

function findOffset(a: GrayImage, b: GrayImage, fa: ReturnType<typeof spectrum>, fb: ReturnType<typeof spectrum>,
                    hint?: { dx: number; dy: number }) {
  const re = new Float32Array(area), im = new Float32Array(area);
  for (let i = 0; i < area; i++) {
    re[i] = fa.re[i] * fb.re[i] + fa.im[i] * fb.im[i];
    im[i] = fa.im[i] * fb.re[i] - fa.re[i] * fb.im[i];
  }
  fft2(re, im, 1);
  const peaks: number[] = [];
  for (let i = 0; i < area; i++) {
    if (re[i] < 4 * N || (peaks.length === 24 && re[i] <= re[peaks[23]])) continue;
    let k = 0;
    while (k < peaks.length && re[peaks[k]] >= re[i]) k++;
    peaks.splice(k, 0, i);
    if (peaks.length > 24) peaks.pop();
  }
  let best = { dx: 0, dy: 0, score: 0 };
  for (const p of peaks) {
    const x = p % N, y = Math.floor(p / N);
    for (const dx of [x, x - N]) {
      for (const dy of [y, y - N]) {
        if (hint && (Math.abs(dx - hint.dx) > a.width * 0.3 || Math.abs(dy - hint.dy) > a.height * 0.3)) continue;
        const w = Math.min(a.width, b.width + dx) - Math.max(0, dx);
        const h = Math.min(a.height, b.height + dy) - Math.max(0, dy);
        if (w * h < Math.min(a.width * a.height, b.width * b.height) * 0.025 || w < 8 || h < 8) continue;
        const score = correlation(a, b, dx, dy, 1);
        if (score > best.score) best = { dx, dy, score };
      }
    }
  }
  return best;
}

function refine(a: GrayImage, b: GrayImage, edge: Edge, ratio: number) {
  let dx = Math.round(edge.dx * ratio), dy = Math.round(edge.dy * ratio);
  for (let step = 2 ** Math.max(0, Math.ceil(Math.log2(ratio / 2))); step >= 1; step /= 2) {
    const x = dx, y = dy;
    let score = 0;
    for (let i = -2; i <= 2; i++) {
      for (let j = -2; j <= 2; j++) {
        const value = correlation(a, b, x + i * step, y + j * step, step);
        if (value > score) {
          score = value;
          dx = x + i * step;
          dy = y + j * step;
        }
      }
    }
  }
  return { dx, dy };
}

export async function alignStitchTiles(
  tiles: Tile[],
  hints: WorkspaceStitchItem[] | undefined,
  progress: (percent: number) => void
) {
  const scale = Math.min(1, N / Math.max(...tiles.map(t => Math.max(t.width, t.height))));
  const small: GrayImage[] = [];
  const spectra: ReturnType<typeof spectrum>[] = [];
  for (const tile of tiles) {
    progress(5 + Math.floor(20 * small.length / tiles.length));
    const image = await tile.load(scale);
    small.push(image);
    spectra.push(spectrum(image));
  }
  const positions = tiles.map(t => hints?.find(h => h.sourceId === t.id)?.transform);
  const edges: Edge[] = [];
  let pair = 0;
  for (let i = 0; i < tiles.length; i++) {
    for (let j = i + 1; j < tiles.length; j++) {
      progress(25 + Math.floor(100 * pair++ / (tiles.length * (tiles.length - 1))));
      const a = positions[i], b = positions[j];
      const hint = a && b ? { dx: (b.dx - a.dx) * scale, dy: (b.dy - a.dy) * scale } : undefined;
      if (hint && (Math.abs(hint.dx) > 1.3 * small[i].width || Math.abs(hint.dy) > 1.3 * small[i].height)) continue;
      const offset = findOffset(small[i], small[j], spectra[i], spectra[j], hint);
      if (offset.score >= (hint ? 0.32 : 0.45)) edges.push({ i, j, ...offset });
      await new Promise<void>(resolve => setImmediate(resolve));
    }
  }
  // Build a maximum-confidence spanning tree. Disconnected tiles must not
  // silently disappear from the output or end up stacked at the origin.
  edges.sort((a, b) => b.score - a.score);
  const tree: Edge[] = [];
  const seen = new Set([0]);
  while (seen.size < tiles.length) {
    const edge = edges.find(e => seen.has(e.i) !== seen.has(e.j));
    if (!edge) throw new Error("unmatched_tiles");
    seen.add(edge.i);
    seen.add(edge.j);
    tree.push(edge);
  }
  const fineScale = Math.min(1, Math.sqrt(180_000_000 / tiles.reduce((n, t) => n + t.width * t.height, 0)));
  const fine = new Map<number, GrayImage>();
  async function get(i: number) {
    if (!fine.has(i)) fine.set(i, fineScale === scale ? small[i] : await tiles[i].load(fineScale));
    return fine.get(i)!;
  }
  const transforms = tiles.map(() => identityTransform());
  const placed = new Set([0]);
  const constraints: Edge[] = [];
  for (const edge of tree) {
    progress(75 + Math.floor(24 * placed.size / tiles.length));
    const { i, j } = edge;
    const { dx, dy } = refine(await get(i), await get(j), edge, fineScale / scale);
    const sign = placed.has(i) ? 1 : -1;
    const from = sign === 1 ? i : j, to = sign === 1 ? j : i;
    transforms[to].dx = transforms[from].dx + sign * dx / fineScale;
    transforms[to].dy = transforms[from].dy + sign * dy / fineScale;
    constraints.push({ ...edge, dx: dx / fineScale, dy: dy / fineScale });
    placed.add(to);
  }

  // Close loops using the remaining consistent overlaps. A wrong periodic
  // match should not pull an entire row away from the trusted tree.
  for (const edge of edges) {
    if (tree.includes(edge)) continue;
    const { i, j } = edge;
    const tx = transforms[j].dx - transforms[i].dx;
    const ty = transforms[j].dy - transforms[i].dy;
    if (Math.hypot(edge.dx - tx * scale, edge.dy - ty * scale) > 3) continue;
    const { dx, dy } = refine(await get(i), await get(j), edge, fineScale / scale);
    if (Math.hypot(dx - tx * fineScale, dy - ty * fineScale) <= 6) {
      constraints.push({ ...edge, dx: dx / fineScale, dy: dy / fineScale });
    }
    await new Promise<void>(resolve => setImmediate(resolve));
    progress(99);
  }
  // Solve the weighted least squares translation system by Gauss-Seidel,
  // fixing the first tile to remove the two free translations.
  for (let iteration = 0; iteration < 100; iteration++) {
    let change = 0;
    for (let k = 1; k < tiles.length; k++) {
      let x = 0, y = 0, total = 0;
      for (const edge of constraints) {
        if (edge.i !== k && edge.j !== k) continue;
        const sign = edge.i === k ? -1 : 1;
        const neighbour = transforms[edge.i === k ? edge.j : edge.i];
        const weight = edge.score ** 2;
        x += weight * (neighbour.dx + sign * edge.dx);
        y += weight * (neighbour.dy + sign * edge.dy);
        total += weight;
      }
      change = Math.max(change, Math.hypot(x / total - transforms[k].dx, y / total - transforms[k].dy));
      transforms[k].dx = x / total;
      transforms[k].dy = y / total;
    }
    if (change < 0.001) break;
  }
  for (const transform of transforms) {
    transform.dx = Math.round(transform.dx);
    transform.dy = Math.round(transform.dy);
  }
  progress(100);
  return tiles.map((tile, i) => ({ sourceId: tile.id, transform: transforms[i] }));
}
