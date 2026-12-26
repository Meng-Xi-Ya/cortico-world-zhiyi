const modes = { static: '静态', gentle: '柔和', immersive: '沉浸' };
const initialScopes = new WeakSet();
const svgNS = 'http://www.w3.org/2000/svg';
const presenceDuration = 300;
const maxPresence = 24;
const tau = 2 * Math.PI;

// A small arc-length table converts time to distance, so an ellipse does not
// speed up at its sides or slow down at its ends. Circle paths need no table.
export function orbitTrack(cx, cy, rx, ry, period) {
  const arc = rx === ry ? null : [0];
  if (arc) {
    const steps = 128;
    let x = rx,
      y = 0;
    for (let i = 1; i <= steps; i++) {
      const angle = (tau * i) / steps,
        nextX = rx * Math.cos(angle),
        nextY = ry * Math.sin(angle);
      arc.push(arc[i - 1] + Math.hypot(nextX - x, nextY - y));
      x = nextX;
      y = nextY;
    }
  }
  return { cx, cy, rx, ry, period, arc };
}

export function orbitPoint({ track, phase, spin }, elapsed = 0) {
  const { cx, cy, rx, ry, period, arc } = track;
  let fraction = (((phase + elapsed / period) % 1) + 1) % 1;
  if (arc) {
    let lo = 0,
      hi = arc.length - 1;
    const target = fraction * arc[hi];
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (arc[mid] <= target) lo = mid;
      else hi = mid;
    }
    fraction = (lo + (target - arc[lo]) / (arc[hi] - arc[lo])) / (arc.length - 1);
  }
  const angle = fraction * tau;
  const x = cx + rx * Math.cos(angle), y = cy + ry * Math.sin(angle);
  if (!spin) return [x, y];
  const turn = spin.angle + tau * (elapsed % 180000) / 180000;
  return [x + spin.radius * Math.cos(turn), y + spin.radius * Math.sin(turn)];
}

function modeFor(preference, reduced, nodes, edges, orbital) {
  if (reduced || preference === 'static') return 'static';
  // Dense galaxies keep their orbit. Drop decorations and reduce repaint frequency, not speed.
  if (orbital) return nodes > 100 || edges > 240 ? 'orbit' : preference;
  if (nodes > 160 || edges > 380) return 'static';
  if (nodes > 84 || edges > 200) return 'light';
  return preference;
}

export function placeEdges(edges, position = node => node) {
  for (const { a, b, el } of edges) {
    const p = position(a), q = position(b);
    const dx = q.x - p.x, dy = q.y - p.y, d = Math.hypot(dx, dy) || 1;
    const ux = dx / d, uy = dy / d;
    el.setAttribute('x1', p.x + ux * a.radius);
    el.setAttribute('y1', p.y + uy * a.radius);
    el.setAttribute('x2', q.x - ux * (b.radius + 2));
    el.setAttribute('y2', q.y - uy * (b.radius + 2));
  }
}

function phaseFor(id) {
  let seed = 0;
  for (const ch of id) seed = (Math.imul(seed, 31) + ch.codePointAt(0)) >>> 0;
  return (seed % 1021) / 1021;
}

// Geometry here is an SVG-only projection. The graph owns the layout, camera and drag coordinates.
export function mountMotion({
  graph,
  bar,
  plot,
  field,
  nodes,
  cores,
  links,
  connections,
  place,
  paintLabels,
  scope,
  persistentLinks,
  dragging,
  previous,
}) {
  const doc = plot.ownerDocument;
  const win = doc.defaultView;
  const reduced = win.matchMedia?.('(prefers-reduced-motion: reduce)');
  const stored = scope?.read?.('motion');
  let preference = Object.hasOwn(modes, stored) ? stored : 'gentle';
  let effective,
    disposed = false,
    hovered = false,
    pointer = null;
  let inView = !win.IntersectionObserver,
    frame = null,
    last = null,
    elapsed = 0,
    placed = false;
  let observer,
    layer,
    glows = [],
    flows = [],
    entry = [],
    presence = null,
    canPresent = true;
  const listeners = [];
  // Hover-added membership lines are a temporary view. Density tiers compare
  // the permanent membership lines plus event connections only, so hovering a
  // star can never switch the motion mode or the repaint cadence.
  const steadyEdges = () => (persistentLinks ?? links.length) + connections.length;
  const watch = (target, name, fn, options) => {
    if (!target?.addEventListener) return;
    target.addEventListener(name, fn, options);
    listeners.push(() => target.removeEventListener(name, fn, options));
  };

  const control = doc.createElement('div');
  control.className = 'sl-motion-controls';
  const label = doc.createElement('label');
  const select = doc.createElement('select');
  select.className = 'sy-input sl-input';
  select.setAttribute('aria-label', '星图动效');
  for (const [value, text] of Object.entries(modes)) {
    const option = doc.createElement('option');
    option.value = value;
    option.textContent = text;
    select.append(option);
  }
  select.value = preference;
  const status = doc.createElement('span');
  status.className = 'sl-sub';
  status.setAttribute('role', 'status');
  label.append('星图动效', select);
  control.append(label, status);
  (graph.querySelector('.sl-graph-note') || bar).append(control);

  const stars = nodes.map((node) => ({
    node,
    id: node.m.id,
    phase: phaseFor(node.m.id),
    x: node.x,
    y: node.y,
  }));
  const points = new Map(stars.map((s) => [s.node, s]));
  const orbital = nodes.some((node) => node.orbit);
  const initially = scope && typeof scope === 'object' && !initialScopes.has(scope);
  if (initially) initialScopes.add(scope);
  const incoming = previous?.scope === scope ? previous?.stars : null;
  const orbitStart = incoming && orbital ? (previous.elapsed ?? 0) : 0;
  const arrivals = incoming ? stars.filter((s) => !incoming.has(s.id)) : initially ? stars : [];
  const present = incoming && new Set(stars.map((s) => s.id));
  const departures = incoming ? [...incoming].filter(([id]) => !present.has(id)).slice(0, maxPresence) : [];

  function svg(tag, cls, attrs = {}) {
    const el = doc.createElementNS(svgNS, tag);
    el.setAttribute('class', cls);
    for (const [name, value] of Object.entries(attrs)) el.setAttribute(name, value);
    return el;
  }

  function ensureLayer() {
    if (!layer) {
      layer = svg('g', 'sl-motion-layer', { 'aria-hidden': 'true', 'pointer-events': 'none' });
      // Keep the decorations behind every interactive star, above the existing edges.
      field.insertBefore(layer, nodes[0]?.el || cores[0]?.el || null);
    }
    return layer;
  }

  function configureFlow() {
    const count = Math.min(8, connections.length);
    for (let i = 0; i < count; i++) {
      const edge = connections[Math.floor((i * connections.length) / count)];
      const dot = svg('circle', 'sl-motion-flow', { r: 2.25, opacity: 0 });
      ensureLayer().append(dot);
      flows.push({ edge, dot, phase: (i * 0.618) % 1, speed: 4200 + i * 240 });
    }
    for (const core of cores) {
      const glow = svg('circle', 'sl-motion-glow', {
        r: core.radius + 4,
        'aria-hidden': 'true',
        'pointer-events': 'none',
      });
      core.el.prepend(glow);
      glows.push(glow);
    }
  }

  function clearPresence() {
    for (const el of entry) el.classList.remove('sl-motion-enter');
    if (presence) {
      presence.remove();
      if (!flows.length) {
        layer.remove();
        layer = null;
      }
    }
    entry = [];
    presence = null;
  }

  function addPresence() {
    for (const { node } of arrivals.slice(0, maxPresence)) {
      node.el.classList.add('sl-motion-enter');
      entry.push(node.el);
    }
    if (!departures.length) return;
    // Never carry labels, tooltips, edges or other interactive content across a redraw.
    presence = svg('g', 'sl-motion-exits');
    for (const [, { x, y, radius }] of departures)
      presence.append(svg('circle', 'sl-motion-exit', { cx: x, cy: y, r: radius }));
    ensureLayer().append(presence);
  }

  function stopFrame() {
    if (frame !== null) win.cancelAnimationFrame(frame);
    frame = null;
    last = null;
  }

  const hasGeometry = () => effective === 'gentle' || effective === 'immersive' || effective === 'orbit';
  function blocksMotion() {
    if (disposed || doc.hidden || !inView || !plot.isConnected || hovered || pointer !== null || dragging?.())
      return true;
    const focus = plot.getRootNode()?.activeElement;
    return plot.contains(focus) && focus?.matches(':focus-visible');
  }

  function sync() {
    if (disposed) return;
    const paused = effective === 'static' || !!blocksMotion();
    const value = String(paused);
    if (graph.dataset.motionPaused !== value) graph.dataset.motionPaused = value;
    if (paused) stopFrame();
    else if (
      hasGeometry() &&
      (stars.some((s) => !s.node.fixed) ||
        flows.length ||
        presence ||
        (canPresent && (arrivals.length || departures.length))) &&
      frame === null
    ) {
      frame = win.requestAnimationFrame(tick);
    }
  }

  function resetProjection() {
    if (placed) place();
    placed = false;
  }

  function configure() {
    const next = modeFor(preference, reduced?.matches, nodes.length, steadyEdges(), orbital);
    status.textContent =
      preference === 'static'
        ? ''
        : reduced?.matches
          ? '跟随系统「减少动态效果」'
          : next === 'static'
            ? '节点或连线较多，已停用动效'
            : next === 'orbit'
              ? '星图较密，已降低刷新频率，保留旋转'
              : next === 'light' ? '节点或连线较多，仅保留呼吸效果' : '';
    if (effective !== next) {
      stopFrame();
      // Static/reduced motion freezes the current galaxy instead of snapping it back.
      if (!orbital) resetProjection();
      clearPresence();
      for (const glow of glows) glow.remove();
      layer?.remove();
      layer = null;
      flows = [];
      glows = [];
      effective = next;
      graph.dataset.motionEffective = next;
      if (next === 'immersive') configureFlow();
    }
    sync();
  }

  function position(node) {
    const star = points.get(node);
    return placed && star && !node.fixed && node.x === star.baseX && node.y === star.baseY ? star : node;
  }

  function projectVisuals(settle = false) {
    const amplitude = (effective === 'immersive' ? 5 : 2.7) * Math.min(1, elapsed / 350);
    placed = true;
    for (const star of stars) {
      const { node, phase } = star;
      star.baseX = node.x;
      star.baseY = node.y;
      if (node.fixed) {
        star.x = node.x;
        star.y = node.y;
      } else if (node.orbit) [star.x, star.y] = orbitPoint(node.orbit, orbitStart + elapsed);
      else {
        const angle = elapsed * (0.0007 + phase * 0.00025) + phase * tau;
        star.x = node.x + amplitude * 0.72 * Math.sin(angle);
        star.y = node.y + amplitude * Math.cos(angle * 0.83 + phase * 3);
      }
      node.el.setAttribute('transform', `translate(${star.x.toFixed(2)} ${star.y.toFixed(2)})`);
    }
    placeEdges(connections, position);
    placeEdges(links, position);
    for (const { edge, dot, phase, speed } of flows) {
      if (edge.el.classList.contains('sl-wash')) {
        dot.setAttribute('opacity', 0);
        continue;
      }
      const p = points.get(edge.a) || edge.a,
        q = points.get(edge.b) || edge.b;
      const distance = Math.hypot(q.x - p.x, q.y - p.y);
      const span = distance - edge.a.radius - edge.b.radius - 2;
      if (span < 14) {
        dot.setAttribute('opacity', 0);
        continue;
      }
      const progress = (phase + elapsed / speed) % 1;
      const t = (edge.a.radius + span * progress) / distance;
      dot.setAttribute('cx', p.x + (q.x - p.x) * t);
      dot.setAttribute('cy', p.y + (q.y - p.y) * t);
      dot.setAttribute('opacity', 0.8 * Math.sin(Math.PI * progress));
    }
    paintLabels?.(position, settle);
  }

  function tick(now) {
    frame = null;
    if (blocksMotion()) {
      sync();
      return;
    }
    const heavy = nodes.length > 180 || steadyEdges() > 450;
    const interval = effective === 'orbit' ? 1000 / (heavy ? 10 : 15) : 1000 / 30;
    if (last === null || now - last >= interval - 1) {
      if (canPresent) {
        addPresence();
        canPresent = false;
      }
      const delta = last === null ? 0 : Math.min(interval * 1.5, now - last);
      last = now;
      elapsed += delta;
      if (elapsed > presenceDuration + 50 && (entry.length || presence)) clearPresence();
      projectVisuals();
    }
    sync();
  }

  const isStar = (target) => !!target?.closest?.('.sl-node') && plot.contains(target);
  function setHover(target, event) {
    if (event.pointerType === 'touch') return;
    const next = isStar(target);
    if (hovered !== next) {
      hovered = next;
      sync();
    }
  }
  function release(event) {
    if (pointer === event.pointerId) {
      pointer = null;
      if (event.type === 'pointercancel') hovered = false;
      sync();
    }
  }

  watch(select, 'change', () => {
    if (!Object.hasOwn(modes, select.value)) return;
    preference = select.value;
    scope?.write?.('motion', preference);
    canPresent = false;
    configure();
  });
  watch(plot, 'pointerover', (event) => setHover(event.target, event));
  watch(plot, 'pointerout', (event) => setHover(event.relatedTarget, event));
  watch(
    plot,
    'pointerdown',
    (event) => {
      if (event.button === 0 && pointer === null) {
        pointer = event.pointerId;
        sync();
      }
    },
    true
  );
  for (const event of ['pointerup', 'pointercancel', 'lostpointercapture']) watch(plot, event, release);
  watch(win, 'pointerup', release);
  watch(win, 'pointercancel', release);
  watch(win, 'blur', () => {
    pointer = null;
    hovered = false;
    sync();
  });
  watch(plot, 'focusin', sync);
  // The next active element is stable after blur/focus events finish.
  watch(plot, 'focusout', () => queueMicrotask(sync));
  watch(reduced, 'change', () => {
    canPresent = false;
    configure();
  });
  watch(doc, 'visibilitychange', sync);
  if (win.IntersectionObserver) {
    observer = new win.IntersectionObserver(
      ([item]) => {
        inView = item.isIntersecting && item.intersectionRatio >= 0.01;
        if (!inView) hovered = false;
        sync();
      },
      { threshold: 0.01 }
    );
    observer.observe(plot);
  } else queueMicrotask(sync);
  for (const { node, phase } of stars) node.el.style.setProperty('--sl-motion-phase', `${-phase * 3700}ms`);
  configure();
  if (orbitStart && hasGeometry()) projectVisuals(true);

  function dispose(transition = false) {
    if (disposed) return;
    let snapshot;
    if (transition && hasGeometry() && inView && !doc.hidden) {
      snapshot = {
        scope,
        elapsed: orbitStart + elapsed,
        stars: new Map(
          stars.map(({ id, node }) => {
            const { x, y } = position(node);
            return [id, { x, y, radius: node.radius }];
          })
        ),
      };
    }
    disposed = true;
    stopFrame();
    observer?.disconnect();
    for (const remove of listeners) remove();
    clearPresence();
    resetProjection();
    for (const { node } of stars) node.el.style.removeProperty('--sl-motion-phase');
    for (const glow of glows) glow.remove();
    layer?.remove();
    control.remove();
    delete graph.dataset.motionPaused;
    delete graph.dataset.motionEffective;
    return snapshot;
  }
  return Object.assign(dispose, {
    position,
    linksChanged() {
      configure();
      placeEdges(links, position);
    },
    refresh: (settle) => {
      if (orbital && (placed || hasGeometry())) projectVisuals(settle);
      else {
        place();
        paintLabels?.(position, settle);
      }
    },
  });
}
