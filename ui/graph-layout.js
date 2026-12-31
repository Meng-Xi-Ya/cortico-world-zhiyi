import { orbitPoint, orbitTrack } from './motion.js';

export const graphWidth = 960,
  graphHeight = 540,
  graphCap = 200;
export const clamp = (n, min, max) => Math.max(min, Math.min(max, n));
export const memorySubject = (m) => (m.subject === 'owner' || m.subject === 'shared' ? m.subject : 'self');
const storedPoint = (point) => Array.isArray(point) && point.length === 2 && point.every(Number.isFinite);

// Keep hit testing in screen pixels. Equal distances retain the existing caption priority.
export function graphPreview(targets, ranked, position, matrix, cursor, focused) {
  const distances = new Map();
  let nearest = null, best = Infinity;
  if (matrix && cursor) {
    const scale = Math.hypot(matrix.a, matrix.b);
    for (const node of targets) {
      const { x, y } = position(node);
      const distance = Math.hypot(matrix.a * x + matrix.e - cursor.x, matrix.d * y + matrix.f - cursor.y);
      const reach = node.radius * scale + (node.m ? 80 : 0);
      if (!(distance <= reach)) continue;
      if (node.m) distances.set(node, distance);
      if (distance < best) {
        nearest = node.target;
        best = distance;
      }
    }
  }
  const active = nearest || focused;
  const near = ranked.filter(node => distances.has(node) || active?.star === node);
  near.sort((a, b) => (distances.get(a) ?? -1) - (distances.get(b) ?? -1));
  if (near.length > 5) near.length = 5;
  return { nearest, near };
}

export function boundNode(x, y, pad = 0) {
  return [clamp(x, 34 - pad, graphWidth - 34 + pad), clamp(y, 28 - pad, graphHeight - 43 + pad)];
}
export function parseGraphLayout(raw) {
  let state;
  try {
    state = typeof raw === 'string' && raw.length <= 60000 ? JSON.parse(raw) : null;
  } catch {
    // A damaged local layout falls back to default positions without touching memories.
    state = null;
  }
  const viewport = state?.viewport;
  const pad = Number.isFinite(state?.pad) ? clamp(state.pad, 0, 1400) : 0;
  const points = new Map();
  if (Array.isArray(state?.points))
    for (const entry of state.points.slice(-1200)) {
      if (!Array.isArray(entry) || entry.length !== 2) continue;
      const [id, point] = entry;
      if (typeof id === 'string' && /^M[a-f0-9]{16}$/.test(id) && storedPoint(point))
        points.set(id, boundNode(...point, pad));
    }
  return {
    scale: Number.isFinite(viewport?.scale) ? clamp(viewport.scale, 0.35, 5) : 1,
    x: Number.isFinite(viewport?.x) ? clamp(viewport.x, -graphWidth * 5 - pad * 5, graphWidth + pad * 5) : 0,
    y: Number.isFinite(viewport?.y) ? clamp(viewport.y, -graphHeight * 5 - pad * 5, graphHeight + pad * 5) : 0,
    ...(pad ? { pad } : {}),
    points,
  };
}
const dated = (n) => Number.isSafeInteger(n) && n > 0 && n <= 8640000000000000;
export function graphTimeMarks(rows) {
  return [...new Set(rows.map((m) => m.occurredAt).filter(dated))].sort((a, b) => a - b);
}
export function rowsAt(rows, cutoff) {
  return cutoff === null ? rows : rows.filter((m) => dated(m.occurredAt) && m.occurredAt <= cutoff);
}

// Outer tracks have more room. Reserve increasing capacity without changing the display cap.
function capacities(count, shared) {
  const sizes = [];
  while (count > 0) {
    const capacity = shared ? 12 + sizes.length * 2 : 7 + sizes.length * 3;
    sizes.push(Math.min(count, capacity));
    count -= capacity;
  }
  return sizes;
}

// Small galaxies: local circles circle their own core; shared memories follow
// nested ellipses that enclose both cores. The same orbit seeds draw the static view.
const personalRings = [
  [105, 105],
  [73, 73],
  [134, 134],
  [52, 52],
  [160, 160],
];
const sharedRings = [
  [400, 210],
  [374, 184],
  [425, 225],
  [350, 161],
  [440, 226],
];
// Grow small connected groups from actual edges only. A dragged star is never relocated.
function constellations(pool, edges, points) {
  const adj = new Map();
  for (const { from, to } of edges) {
    if (from === to || !pool.has(from) || !pool.has(to) || points.has(from) || points.has(to)) continue;
    for (const [a, b] of [[from, to], [to, from]]) {
      if (!adj.has(a)) adj.set(a, new Set());
      adj.get(a).add(b);
    }
  }
  const used = new Set(), clusters = [];
  const order = (a, b) => adj.get(b).size - adj.get(a).size || a.localeCompare(b);
  for (const root of [...adj.keys()].sort(order)) {
    if (used.has(root)) continue;
    const queue = [root];
    for (let i = 0; i < queue.length && queue.length < 6; i++) {
      for (const id of [...adj.get(queue[i])].sort(order)) {
        if (!used.has(id) && !queue.includes(id)) queue.push(id);
        if (queue.length === 6) break;
      }
    }
    if (queue.length < 2) continue;
    queue.forEach(id => used.add(id));
    const keys = new Set(queue.map(id => memorySubject(pool.get(id))));
    const key = keys.size === 1 ? [...keys][0] : 'mixed';
    const radius = [0, 0, 24, 30, 36, 41, 48][queue.length];
    // Walking a branch before its siblings avoids chords crossing in tree-shaped stories.
    const ids = [];
    function visit(id) {
      if (ids.includes(id) || !queue.includes(id)) return;
      ids.push(id);
      for (const other of [...adj.get(id)].sort(order)) visit(other);
    }
    visit(root);
    clusters.push({ key, ids, radius });
  }
  const byId = new Map();
  for (const c of clusters) for (const id of c.ids) byId.set(id, c);
  const pending = new Set(clusters), ordered = [];
  function append(c) {
    if (!pending.delete(c)) return;
    ordered.push(c);
    for (const id of c.ids) for (const other of [...adj.get(id)].sort(order)) append(byId.get(other));
  }
  for (const c of clusters) append(c);
  return { clusters: ordered, used };
}

// Each group has one moving anchor. Only the offsets rotate; labels remain upright.
function anchor(group, track, phase, orbits) {
  const { ids, radius } = group;
  const turn = [...ids[0]].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 359, 0);
  ids.forEach((id, i) => {
    const angle = turn + 2 * Math.PI * i / ids.length;
    orbits.set(id, { track, phase, cluster: ids[0],
      spin: { radius, angle } });
  });
}

const spanOf = item => 2 * item.radius + 54;

// Keep priority between rings. Within a ring, distribute spare arc between groups.
function spreadRing(items, length) {
  const groups = items.filter(item => item.radius);
  if (groups.length < 2 || groups.length === items.length) return items;
  const singles = items.filter(item => !item.radius);
  const ordered = [];
  const stride = length / groups.length;
  let used = 0, cursor = 0;
  for (const [i, group] of groups.entries()) {
    ordered.push(group);
    used += spanOf(group);
    const next = groups[(i + 1) % groups.length];
    const target = (i + 1) * stride + groups[0].radius - next.radius;
    while (cursor < singles.length && used + spanOf(singles[cursor]) / 2 <= target) {
      used += spanOf(singles[cursor]);
      ordered.push(singles[cursor++]);
    }
  }
  return ordered.concat(singles.slice(cursor));
}

// Pack once per layout. Each item reserves its whole swept disk, including the rim.
function pack(items, baseX, baseY) {
  const layers = [];
  let cursor = 0;
  while (cursor < items.length) {
    const layer = [];
    const prev = layers.at(-1);
    let length = 0, radius = 0, step = 0;
    while (cursor < items.length) {
      const item = items[cursor];
      const span = spanOf(item);
      const rim = Math.max(radius, item.radius + 17);
      const offset = prev ? prev.step + Math.ceil((prev.radius + rim + 8) * 1.1) : 0;
      const capacity = Math.PI * (baseX + baseY + 2 * offset);
      if (length + span > capacity) break;
      layer.push(item);
      radius = rim;
      step = offset;
      length += span;
      cursor++;
    }
    layers.push({ layer: spreadRing(layer, length), length, radius, step });
  }
  return layers;
}

function assignLayers(layers, x, y, rx, ry, period, orbits) {
  layers.forEach(({ layer, length, step }, i) => {
    const track = orbitTrack(x, y, rx + step, ry + step, period);
    let used = 0;
    for (const item of layer) {
      const span = spanOf(item);
      const phase = 0.067 + i * 0.382 + (used + span / 2) / length;
      used += span;
      if (item.radius) anchor(item, track, phase, orbits);
      else orbits.set(item.ids[0], { track, phase });
    }
  });
}

export function graphLayout(
  rows,
  edges,
  { focus = '', connected = false, points = new Map(), orbitRows = rows } = {}
) {
  const sid = new Set(rows.map((m) => m.id));
  const graphEdges = edges.filter((e) => sid.has(e.from) && sid.has(e.to));
  const neighbors = new Map();
  for (const { from, to } of graphEdges) {
    if (!neighbors.has(from)) neighbors.set(from, new Set());
    if (!neighbors.has(to)) neighbors.set(to, new Set());
    neighbors.get(from).add(to);
    neighbors.get(to).add(from);
  }
  const near = neighbors.get(focus) || new Set();
  const score = (m) =>
    m.id === focus
      ? 100
      : near.has(m.id)
        ? 50
        : m.pinned
          ? 4
          : m.tier === 'precious'
            ? 3
            : m.tier === 'important'
              ? 2
              : 1;
  const pool = rows.filter((m) => !connected || neighbors.has(m.id));
  const included = pool.sort((a, b) => score(b) - score(a)).slice(0, graphCap);
  const cores = [
    { key: 'self', x: 285, y: 270, radius: 31 },
    { key: 'owner', x: 675, y: 270, radius: 31 },
  ];
  const orbitPool = new Map(included.map((m) => [m.id, m]));
  for (const m of orbitRows) {
    if (orbitPool.size >= graphCap) break;
    orbitPool.set(m.id, m);
  }
  const dense = orbitPool.size > 32;
  const groups = { self: [], owner: [], shared: [] },
    orbits = new Map();
  const { clusters, used } = constellations(orbitPool, edges, points);
  const clustered = clusters.length > 0;
  for (const m of orbitPool.values()) if (!used.has(m.id)) groups[memorySubject(m)].push(m.id);
  const sizes = Object.fromEntries(Object.entries(groups).map(([key, ids]) =>
    [key, capacities(ids.length, key === 'shared')]));
  const rank = id => {
    const m = orbitPool.get(id);
    return m.pinned ? 4 : m.tier === 'precious' ? 3 : m.tier === 'important' ? 2 : 1;
  };
  const mixed = clusters.find(c => c.key === 'mixed');
  function itemsFor(key) {
    const singles = groups[key].slice().sort().map(id => ({ ids: [id], radius: 0 }));
    const sets = clusters.filter(c => c !== mixed && (c.key === key || (key === 'shared' && c.key === 'mixed')));
    const items = [];
    for (let i = 0; i < Math.max(singles.length, sets.length); i++) {
      if (sets[i]) items.push(sets[i]);
      if (singles[i]) items.push(singles[i]);
    }
    const priority = item => Math.max(...item.ids.map(rank));
    return items.sort((a, b) => priority(b) - priority(a));
  }
  let personal = clustered ? 80 : 105 + 40 * Math.max(0, sizes.self.length - 1, sizes.owner.length - 1);
  const local = [];
  if (clustered) for (const core of cores) {
    const layers = pack(itemsFor(core.key), 115, 115);
    const last = layers.at(-1);
    if (last) personal = Math.max(personal, 115 + last.step + last.radius);
    local.push({ core, layers });
  }
  const separation = Math.max(195, personal + (mixed ? 120 : 28));
  // Minimum distance from a core to the shared ellipse, including its diagonal arcs.
  const major = separation + personal + (clustered ? 90 : 62);
  let minor = personal + (clustered ? 90 : 72);
  while (major ** 2 - minor ** 2 > separation * major &&
    minor * Math.sqrt(1 - separation ** 2 / (major ** 2 - minor ** 2)) < personal + (clustered ? 78 : 42)) minor += 4;
  let halfWidth = graphWidth / 2, halfHeight = graphHeight / 2;
  if (dense || clustered) {
    cores[0].x = graphWidth / 2 - separation;
    cores[1].x = graphWidth / 2 + separation;
  }
  if (clustered) {
    for (const { core, layers } of local)
      assignLayers(layers, core.x, core.y, 115, 115, 145000, orbits);
    if (mixed) anchor(mixed, orbitTrack(480, 270, 30, 56, 112000), 0.13, orbits);
    const outer = pack(itemsFor('shared'), major, minor);
    assignLayers(outer, 480, 270, major, minor, 210000, orbits);
    const last = outer.at(-1);
    const margin = last ? last.step + last.radius + 38 : 0;
    halfWidth = Math.max(halfWidth, separation + personal + 46, last ? major + margin : 0);
    halfHeight = Math.max(halfHeight, personal + 46, last ? minor + margin : 0);
  }
  if (!clustered) for (const [key, ids] of Object.entries(groups)) {
    if (!ids.length) continue;
    ids.sort();
    const shared = key === 'shared',
      owner = key === 'owner';
    const { x, y } = shared ? { x: graphWidth / 2, y: graphHeight / 2 } : cores[owner ? 1 : 0];
    if (dense) {
      let first = 0;
      sizes[key].forEach((count, i) => {
        const rx = shared ? major + 44 * i : 105 + 40 * i;
        const ry = shared ? minor + 34 * i : rx;
        halfWidth = Math.max(halfWidth, Math.abs(x - graphWidth / 2) + rx + 42);
        halfHeight = Math.max(halfHeight, ry + 46);
        const track = orbitTrack(x, y, rx, ry, shared ? 210000 : owner ? 145000 : 132000);
        const start = (shared ? 0.025 : owner ? 0.82 : 0.59) + i * 0.381966;
        for (let slot = 0; slot < count; slot++) {
          orbits.set(ids[first++], { phase: start + slot / count, track });
        }
      });
      continue;
    }
    const rings = shared ? sharedRings : personalRings;
    const perRing = shared ? 9 : 7,
      layers = Math.min(rings.length, Math.ceil(ids.length / perRing));
    const slots = Math.ceil(ids.length / layers),
      period = shared ? 210000 : owner ? 145000 : 132000;
    const tracks = rings.slice(0, layers).map(([rx, ry]) => orbitTrack(x, y, rx, ry, period));
    ids.forEach((id, i) => {
      const offset = i / layers;
      const phase = offset / slots + (shared ? 0.025 : owner ? 0.82 : 0.59);
      orbits.set(id, { phase, track: tracks[i % layers] });
    });
  }
  const nodes = included.map((m) => {
    const key = memorySubject(m),
      orbit = orbits.get(m.id),
      baseRadius = m.tier === 'precious' ? 13 : m.tier === 'important' ? 11 : 8,
      radius = dense ? baseRadius - 2 : baseRadius - 1;
    const point = points.get(m.id),
      fixed = storedPoint(point);
    const [x, y] = fixed ? boundNode(...point, 1400) : orbitPoint(orbit);
    if (fixed) {
      halfWidth = Math.max(halfWidth, Math.abs(x - graphWidth / 2) + 34);
      halfHeight = Math.max(halfHeight, Math.abs(y - graphHeight / 2) + 28);
    }
    return { m, key, radius, x, y, fixed, orbit };
  });
  const index = new Map(nodes.map((n) => [n.m.id, n]));
  const possible = graphEdges.filter((e) => index.has(e.from) && index.has(e.to));
  const connections = (
    focus
      ? possible.sort(
          (a, b) => Number(b.from === focus || b.to === focus) - Number(a.from === focus || a.to === focus)
        )
      : possible
  )
    .slice(0, 900)
    .map((e) => ({ ...e, a: index.get(e.from), b: index.get(e.to) }));
  const bounds = { dx: halfWidth - graphWidth / 2, dy: halfHeight - graphHeight / 2 };
  return { bounds, cores, nodes, index, connections, poolSize: pool.length, relationCount: possible.length };
}

export function graphHighlight(nodes, connections, active) {
  const ids = new Set(),
    cores = new Set();
  if (!active) return { ids, cores };
  if (active.core) {
    cores.add(active.core);
    for (const n of nodes) if (n.key === active.core || n.key === 'shared') ids.add(n.m.id);
  } else {
    ids.add(active.id);
    for (const e of connections) {
      if (e.from === active.id) ids.add(e.to);
      if (e.to === active.id) ids.add(e.from);
    }
    for (const n of nodes)
      if (ids.has(n.m.id)) {
        if (n.key !== 'owner') cores.add('self');
        if (n.key !== 'self') cores.add('owner');
      }
  }
  return { ids, cores };
}
