import { readAvatar } from './avatar.js';
import { el, wrap as block } from './dom.js';
import {
  boundNode, clamp, graphHeight, graphHighlight, graphLayout, graphTimeMarks, graphWidth,
} from './graph-layout.js';
import { kinds, relations, subjects } from './labels.js';
import { btn, check, input } from './library-controls.js';
import { cut, fmt, listed, memoTitle } from './memory-detail.js';
import { mountMotion, placeEdges } from './motion.js';

// Labels are anchored independently of the orbit angles. Collision checks are
// in world coordinates, so a zoom or pan does not reshuffle the captions.
function graphLabels(nodes, cores, { dx: padX, dy: padY }, expansion) {
  const ordered = [...nodes].sort(
    (a, b) =>
      Number(b.emphasis) - Number(a.emphasis) ||
      Number(b.m.pinned ?? false) - Number(a.m.pinned ?? false) ||
      b.radius - a.radius || (b.m.strength ?? 1) - (a.m.strength ?? 1)
  );
  const all = [...nodes, ...cores];
  for (const n of all) {
    const size = n.m ? 14 : 17;
    const width = Array.from(n.caption.textContent).reduce(
      (sum, ch) => sum + (/^[\u0020-\u007e]$/.test(ch) ? 0.58 : 1) * size,
      0
    );
    n.captionBox = { left: -width / 2 - 3, right: width / 2 + 3, top: -size - 1, bottom: 5 };
  }
  function measure() {
    for (const n of all) {
      const { caption } = n;
      const box = caption.getBBox();
      if (!(box.width > 0 && box.height > 0)) continue;
      const x = Number(caption.getAttribute('x')),
        y = Number(caption.getAttribute('y'));
      n.captionBox = {
        left: box.x - x - 3,
        right: box.x + box.width - x + 3,
        top: box.y - y - 3,
        bottom: box.y + box.height - y + 3,
      };
    }
  }
  const rectangle = (box, x, y) => ({
    left: x + box.left,
    right: x + box.right,
    top: y + box.top,
    bottom: y + box.bottom,
  });
  const intersects = (a, b, gap) =>
    a.left < b.right + gap && a.right > b.left - gap && a.top < b.bottom + gap && a.bottom > b.top - gap;
  let budget = Infinity;
  function setScale(scale) {
    budget = Math.max(8, Math.round(20 * scale ** 1.5));
    const size = 13 * expansion / Math.sqrt(Math.max(1, scale));
    for (const n of nodes) n.caption.style.fontSize = size + 'px';
  }
  function paint(position = (n) => n, settle = false) {
    let remaining = budget;
    const reserved = cores.map((c) => rectangle(c.captionBox, c.x, c.y + 51));
    const occupied = all.map((n) => {
      const { x, y } = position(n);
      return { n, x, y, r: (n.emphasis ? n.radius + 9 : n.radius + (n.m?.tier === 'precious' ? 4 : 0)) + 3 };
    });
    for (const n of ordered) {
      if (remaining <= 0) {
        if (n.labelVisible !== false) n.caption.setAttribute('visibility', 'hidden');
        n.labelVisible = false;
        continue;
      }
      const { x, y } = position(n),
        b = n.captionBox,
        r = n.radius + (n.emphasis ? 9 : n.m.tier === 'precious' ? 4 : 0) + 6;
      const midY = -(b.top + b.bottom) / 2;
      const down = [0, r - b.top],
        up = [0, -r - b.bottom],
        right = [r - b.left, midY],
        left = [-r - b.right, midY];
      const options = [
        down,
        up,
        right,
        left,
        [right[0] * 0.7, down[1]],
        [left[0] * 0.7, down[1]],
        [right[0] * 0.7, up[1]],
        [left[0] * 0.7, up[1]],
      ];
      const previous = n.labelSlot,
        gap = n.labelVisible ? 1 : 5;
      let next = -1,
        rect;
      function fits(slot) {
        if (slot === undefined || slot < 0) return false;
        const [dx, dy] = options[slot];
        rect = rectangle(b, x + dx, y + dy);
        if (rect.left < 4 - padX || rect.top < 4 - padY ||
          rect.right > graphWidth + padX - 4 || rect.bottom > graphHeight + padY - 4)
          return false;
        if (reserved.some((other) => intersects(rect, other, gap))) return false;
        return !occupied.some((p) => {
          if (p.n === n) return false; // Candidate offsets already clear their own star.
          const dx = Math.max(rect.left - p.x, 0, p.x - rect.right),
            dy = Math.max(rect.top - p.y, 0, p.y - rect.bottom);
          return dx * dx + dy * dy < (p.r + gap) ** 2;
        });
      }
      if (fits(previous)) next = previous;
      else
        for (let i = 0; i < options.length; i++)
          if (i !== previous && fits(i)) {
            next = i;
            break;
          }
      // A hidden caption only returns after a viable position stays open.
      // Brief openings during pass-bys don't make the name flicker on and off.
      if (next < 0) n.labelReady = 0;
      else if (next === n.labelCandidate) n.labelReady = (n.labelReady ?? 0) + 1;
      else n.labelReady = 1;
      n.labelCandidate = next;
      const visible = next >= 0 && (settle || n.labelVisible || n.labelReady >= 12);
      if (visible) {
        remaining--;
        reserved.push(rect);
        if (
          previous !== next ||
          n.caption.getAttribute('x') !== String(options[next][0]) ||
          n.caption.getAttribute('y') !== String(options[next][1])
        ) {
          n.caption.setAttribute('x', options[next][0]);
          n.caption.setAttribute('y', options[next][1]);
        }
        n.labelSlot = next;
      }
      if (n.labelVisible !== visible) n.caption.setAttribute('visibility', visible ? 'visible' : 'hidden');
      n.labelVisible = visible;
    }
  }
  return { paint, measure, setScale };
}

export function constellation(
  rows,
  edges,
  view,
  focus,
  open,
  refocus,
  enterGraph,
  ownerName,
  showCore,
  saveLayout,
  time,
  preferences,
  previous
) {
  const width = graphWidth,
    height = graphHeight;
  const { bounds, cores, nodes, index, connections, poolSize, relationCount } = graphLayout(rows, edges, {
    ...view,
    focus,
    orbitRows: time.allRows,
  });
  const graph = block('sl-graph'),
    bar = block('sl-row sl-graphbar'),
    stage = block('sl-stage');
  const legend = block(
    'sl-row sl-legend',
    el('span', '', '○ 普通'),
    el('span', '', '● 重要'),
    el('span', '', '◎ 珍贵'),
    el('span', '', '→ 方向关系'),
    el('span', '', '┄ 重要、珍贵归属常显，普通归属悬停查看')
  );
  const tooltip = el('div', 'sl-tooltip');
  tooltip.hidden = true;
  const counter = el('span', 'sl-sub'),
    layoutStatus = el('span', 'sl-sub sl-layout-status');
  layoutStatus.setAttribute('role', 'status');
  const [connected, checkLinked] = check('仅看有关联的记忆', view.connected);
  checkLinked.onchange = () => {
    view.connected = checkLinked.checked;
    refocus(focus, checkLinked.matches(':focus-visible') ? 'linked' : undefined);
  };
  const svg = (tag, attrs = {}) => {
    const n = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
    return n;
  };
  const { dx, dy } = bounds;
  const expansion = Math.max(1 + 2 * dx / width, 1 + 2 * dy / height);
  const viewBox = [-dx, -dy, width + 2 * dx, height + 2 * dy].join(' ');
  const plot = svg('svg', { viewBox, role: 'group', 'aria-label': '记忆星图' }),
    field = svg('g');
  const markerId = 'sl-arrow-' + Math.random().toString(36).slice(2);
  const defs = svg('defs'),
    arrow = svg('marker', {
      id: markerId,
      viewBox: '0 0 10 10',
      refX: 9,
      refY: 5,
      markerWidth: 6,
      markerHeight: 6,
      orient: 'auto',
    });
  arrow.append(svg('path', { d: 'M0 0L10 5L0 10Z', fill: 'currentColor' }));
  defs.append(arrow);
  plot.append(defs, field);
  // Membership is a temporary view, not an event relationship or a saved layout preference.
  const links = [], membership = svg('g', { 'aria-hidden': 'true', 'pointer-events': 'none' });
  field.append(membership);
  const permanent = b => b.m.tier === 'important' || b.m.tier === 'precious';
  function addLink(a, b, temp) {
    const el = svg('line', {
      class: temp ? 'sl-belongs sl-temp' : 'sl-belongs',
      'stroke-dasharray': '5 5',
      stroke: 'currentColor',
    });
    membership.append(el);
    links.push({ a, b, el });
  }
  for (const a of cores) for (const b of nodes) {
    if (permanent(b) && (b.key === a.key || b.key === 'shared')) addLink(a, b);
  }
  const persistentCount = links.length;
  let shown = null;
  function showLinks(target) {
    if (shown === target) return;
    shown = target;
    while (links.length > persistentCount) links.pop().el.remove();
    if (target) {
      for (const a of cores) {
        if (target.core && target.core !== a.key) continue;
        for (const b of nodes) {
          if (permanent(b) || (target.id && target.id !== b.m.id)) continue;
          if (b.key !== a.key && b.key !== 'shared') continue;
          addLink(a, b, true);
        }
      }
    }
    motion.linksChanged();
  }
  for (const e of connections) {
    e.el = svg('line', { class: `sl-edge sl-edge-${e.type}` });
    const cluster = e.a.orbit.cluster;
    if ((cluster || e.b.orbit.cluster) && cluster !== e.b.orbit.cluster) e.el.classList.add('sl-bridge');
    const label = svg('title');
    label.textContent = relations[e.type] || '关联记忆';
    e.el.append(label);
    if (['cause', 'next', 'supersedes'].includes(e.type))
      e.el.setAttribute('marker-end', `url(#${markerId})`);
    field.append(e.el);
  }
  const camera = { scale: view.scale, x: view.x, y: view.y },
    focal = index.get(focus);
  if (focal) Object.assign(camera, { scale: 1, x: width / 2 - focal.x, y: height / 2 - focal.y });
  let projectedScale;
  const dense = nodes.length > 32 || expansion > 1;
  function project() {
    if (dense && projectedScale !== camera.scale) {
      captions.setScale(camera.scale);
      if (projectedScale !== undefined) measureCaptions();
      projectedScale = camera.scale;
    }
    field.setAttribute('transform', `translate(${camera.x} ${camera.y}) scale(${camera.scale})`);
  }
  function place() {
    for (const n of nodes) n.el.setAttribute('transform', `translate(${n.x} ${n.y})`);
    placeEdges(links);
    placeEdges(connections);
  }
  function reset() {
    Object.assign(camera, { scale: 1, x: 0, y: 0 });
    project();
  }
  function zoom(factor, x = width / 2, y = height / 2) {
    const old = camera.scale;
    camera.scale = clamp(old * factor, 0.35, 5);
    camera.x = x + ((camera.x - x) * camera.scale) / old;
    camera.y = y + ((camera.y - y) * camera.scale) / old;
    project();
  }
  function at(evt) {
    const pt = plot.createSVGPoint();
    pt.x = evt.clientX;
    pt.y = evt.clientY;
    return pt.matrixTransform(plot.getScreenCTM().inverse());
  }
  let drag, click, hovered, focused;
  function highlight() {
    showLinks(hovered || focused || null);
    const active = hovered || focused || (focal ? { id: focus } : null);
    const { ids, cores: lit } = graphHighlight(nodes, connections, active);
    function tint(node, on, primary = false) {
      node.classList.toggle('sl-wash', !!active && !on);
      node.classList.toggle('sl-lit', !!active && on);
      node.classList.toggle('sl-emphasis', primary);
    }
    for (const n of nodes) tint(n.el, ids.has(n.m.id), active?.id === n.m.id);
    for (const c of cores) tint(c.el, lit.has(c.key), active?.core === c.key);
    for (const { a, b, el } of links) tint(el, lit.has(a.key) && ids.has(b.m.id));
    for (const e of connections)
      tint(
        e.el,
        active?.core ? ids.has(e.from) && ids.has(e.to) : e.from === active?.id || e.to === active?.id
      );
    const tip = hovered?.tip || focused?.tip;
    tooltip.textContent = tip || '';
    tooltip.hidden = !tip;
  }
  function interaction(node, target) {
    node.onpointerenter = (e) => {
      if (e.pointerType !== 'touch') {
        hovered = target;
        highlight();
      }
    };
    node.onpointerleave = () => {
      if (hovered === target) {
        hovered = null;
        highlight();
      }
    };
    node.onfocus = () => {
      if (node.matches(':focus-visible')) {
        focused = target;
        highlight();
      }
    };
    node.onblur = () => {
      if (focused === target) {
        focused = null;
        highlight();
      }
    };
  }
  for (const n of nodes) {
    const { m, radius } = n,
      special = m.id === focus;
    n.emphasis = special;
    const node = (n.el = svg('g', {
      class: 'sl-node',
      tabindex: 0,
      role: 'button',
      'aria-label': memoTitle(m),
    }));
    if (radius < 8) {
      node.append(svg('rect', { x: -8, y: -8, width: 16, height: 16, rx: 8, fill: 'transparent' }));
    }
    if (special) node.append(svg('circle', { r: radius + 9, class: 'sl-halo' }));
    if (m.tier === 'precious') node.append(svg('circle', { r: radius + 4 }));
    const shape = svg('circle', { r: radius });
    if (m.tier === 'important') shape.classList.add('sl-solid');
    if (!listed(m)) shape.setAttribute('stroke-dasharray', '3 3');
    if (m.status === 'fuzzy' || m.status === 'faded') shape.setAttribute('opacity', '.55');
    node.append(shape);
    const caption = (n.caption = svg('text', { class: 'sl-caption' }));
    caption.textContent = (m.pinned ? '★ ' : '') + cut(memoTitle(m), nodes.length > 24 ? 6 : 11);
    node.append(caption);
    interaction(node, {
      id: m.id,
      tip: (
        `${subjects[n.key]} · ${kinds[m.kind] || '记忆'} · ${memoTitle(m)}\n` +
        cut(m.sensitive ? '敏感内容 · 点击查看' : m.summary, 96)
      ).trim(),
    });
    node.onkeydown = (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        e.shiftKey ? refocus(m.id, 'node') : open(m);
      }
    };
    node.onpointerdown = (e) => begin(e, n);
    field.append(node);
  }
  for (const c of cores) {
    const self = c.key === 'self',
      name = self ? '自己' : ownerName,
      desc = self ? '自身记忆与共同经历' : '主人档案 · ' + name;
    const g = (c.el = svg('g', {
      class: `sl-node sl-core sl-core-${c.key}`,
      role: 'button',
      tabindex: 0,
      transform: `translate(${c.x} ${c.y})`,
      'aria-label': desc,
    }));
    const text = (c.caption = svg('text', { class: 'sl-caption', y: 51 }));
    text.textContent = cut(name, 10);
    const icon = svg('text', { class: 'sl-core-symbol', y: 8 });
    icon.textContent = self ? '我' : '你';
    g.append(
      svg('circle', { r: c.radius, class: 'sl-core-rim' }),
      svg('circle', { r: 25, class: 'sl-core-disc' }),
      icon
    );
    const avatar = readAvatar(preferences, c.key);
    if (avatar) {
      const clip = svg('clipPath', { id: `${markerId}-${c.key}` });
      clip.append(svg('circle', { r: 24 }));
      defs.append(clip);
      g.append(
        svg('image', {
          x: -24,
          y: -24,
          width: 48,
          height: 48,
          href: avatar,
          'clip-path': `url(#${markerId}-${c.key})`,
          'pointer-events': 'none',
        })
      );
    }
    g.append(text);
    interaction(g, { core: c.key, tip: desc });
    g.onpointerdown = (e) => e.stopPropagation();
    const inspectCore = () => showCore(c.key, rows);
    g.onclick = inspectCore;
    g.onkeydown = (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        inspectCore();
      }
    };
    field.append(g);
  }
  const captions = graphLabels(nodes, cores, bounds, expansion);
  function begin(e, node) {
    if (e.button !== 0 || drag) return;
    e.stopPropagation();
    const { x, y } = node ? motion.position(node) : camera;
    drag = {
      node,
      pointer: e.pointerId,
      from: at(e),
      x,
      y,
      base: node && [node.x, node.y, node.fixed],
      moved: false,
    };
    plot.setPointerCapture(e.pointerId);
  }
  plot.onpointerdown = (e) => begin(e, null);
  plot.onpointermove = (e) => {
    if (!drag || drag.pointer !== e.pointerId) return;
    const p = at(e),
      dx = p.x - drag.from.x,
      dy = p.y - drag.from.y;
    if (Math.hypot(dx, dy) > 4) drag.moved = true;
    if (!drag.moved) return;
    if (drag.node) {
      const node = drag.node;
      let [x, y] = boundNode(drag.x + dx / camera.scale, drag.y + dy / camera.scale, Math.max(bounds.dx, bounds.dy));
      x = clamp(x, 34 - bounds.dx, width - 34 + bounds.dx);
      y = clamp(y, 28 - bounds.dy, height - 28 + bounds.dy);
      for (const c of cores) {
        const ox = x - c.x,
          oy = y - c.y,
          d = Math.hypot(ox, oy),
          minDistance = c.radius + node.radius + 5;
        if (d < minDistance) {
          x = c.x + (d ? ox / d : 1) * minDistance;
          y = c.y + (d ? oy / d : 0) * minDistance;
        }
      }
      [node.x, node.y, node.fixed] = [x, y, true];
      motion.refresh();
    } else {
      camera.x = drag.x + dx;
      camera.y = drag.y + dy;
      project();
    }
  };
  plot.onpointerup = (e) => {
    if (!drag || drag.pointer !== e.pointerId) return;
    const { node, moved } = drag;
    drag = null;
    if (moved && node) {
      node.x = Math.round(node.x);
      node.y = Math.round(node.y);
      motion.refresh(true);
      view.points.delete(node.m.id);
      view.pad = Math.max(view.pad || 0, bounds.dx, bounds.dy);
      view.points.set(node.m.id, [node.x, node.y]);
      if (view.points.size > 1200) view.points.delete(view.points.keys().next().value);
      layoutStatus.textContent = saveLayout() ? '节点位置已保存在此设备。' : '节点位置仅在当前面板保留。';
    } else if (node) {
      if (click?.node === node) {
        clearTimeout(click.timeout);
        click = null;
        refocus(node.m.id);
      } else {
        clearTimeout(click?.timeout);
        click = {
          node,
          timeout: setTimeout(() => {
            click = null;
            open(node.m);
          }, 280),
        };
      }
    } else if (!moved) {
      clearTimeout(click?.timeout);
      click = null;
    }
  };
  plot.onpointercancel = plot.onlostpointercapture = (e) => {
    if (!drag || drag.pointer !== e.pointerId) return;
    if (drag.node) {
      [drag.node.x, drag.node.y, drag.node.fixed] = drag.base;
      motion.refresh(true);
    } else {
      camera.x = drag.x;
      camera.y = drag.y;
      project();
    }
    drag = null;
  };
  plot.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault();
      const p = at(e);
      zoom(e.deltaY < 0 ? 1.14 : 1 / 1.14, p.x, p.y);
    },
    { passive: false }
  );
  const full = btn('全屏', enterGraph);
  full.setAttribute('aria-haspopup', 'dialog');
  const save = btn('保存视角', () => {
    Object.assign(view, {
      scale: camera.scale,
      pad: Math.max(view.pad || 0, dx, dy),
      x: clamp(camera.x, -width * 5 - dx * 5, width + dx * 5),
      y: clamp(camera.y, -height * 5 - dy * 5, height + dy * 5),
    });
    layoutStatus.textContent = saveLayout() ? '视角已保存在此设备。' : '视角仅在当前面板保留。';
  });
  const clear = btn('重置', () => {
    if (view.points.size && !confirm('清除已保存的节点位置和视角，恢复默认布局？')) return;
    reset();
    Object.assign(view, camera);
    saveLayout(true);
    refocus('', 'reset');
  });
  clear.title = '清除已保存的节点位置和视角';
  bar.append(
    counter,
    connected,
    btn('−', () => zoom(0.8)),
    btn('＋', () => zoom(1.25)),
    btn('居中', reset),
    save,
    clear,
    full
  );
  counter.textContent = `${nodes.length} / ${poolSize} 条记忆 · ${connections.length}${relationCount > connections.length ? ` / ${relationCount}` : ''} 条关系`;
  stage.append(plot, tooltip);
  const marks =
      view.cutoff === null
        ? graphTimeMarks(time.allRows)
        : graphTimeMarks([...time.allRows, { occurredAt: view.cutoff }]),
    timeline = input('range');
  timeline.min = 0;
  timeline.max = marks.length;
  timeline.step = 1;
  timeline.setAttribute('aria-label', '按发生时间回看');
  timeline.disabled = !marks.length;
  const markIndex = marks.findIndex((n) => n >= view.cutoff);
  timeline.value =
    view.cutoff === null ? marks.length : markIndex < 0 ? Math.max(0, marks.length - 1) : markIndex;
  const value = el('p', 'sl-sub', view.cutoff === null ? '全部时间' : `截至 ${fmt(view.cutoff)}`);
  timeline.setAttribute('aria-valuetext', value.textContent);
  timeline.oninput = () => {
    const next = marks[Number(timeline.value)];
    value.textContent = next === undefined ? '全部时间' : `截至 ${fmt(next)}`;
    timeline.setAttribute('aria-valuetext', value.textContent);
  };
  timeline.onchange = () => time.update(marks[Number(timeline.value)] ?? null);
  const timelineBar = block(
    'sl-row sl-timeline',
    el('span', 'sl-h', '时间回看'),
    timeline,
    btn('回到全部时间', () => time.update(null))
  );
  timelineBar.lastElementChild.disabled = view.cutoff === null;
  let playback;
  const pause = () => {
    clearTimeout(playback);
    view.playing = false;
    play.textContent = '播放回看';
  };
  const advance = () => {
    if (document.hidden || !graph.isConnected || !view.playing) return pause();
    const next = view.cutoff === null ? 0 : Number(timeline.value) + 1;
    view.playing = next < marks.length;
    time.update(marks[next] ?? null, 'play');
  };
  const play = btn(view.playing ? '暂停回看' : '播放回看', () => {
    if (view.playing) return pause();
    view.playing = true;
    advance();
  });
  play.disabled = !marks.length;
  timelineBar.append(play, value);
  if (view.playing) playback = setTimeout(advance, 1600);
  const stopOnInput = (e) => {
    if (view.playing && !play.contains(e.target)) pause();
  };
  graph.addEventListener('pointerdown', stopOnInput, true);
  graph.addEventListener('keydown', stopOnInput, true);
  document.addEventListener('visibilitychange', pause);
  timelineBar.append(
    el('p', 'sl-sub', '按当前记忆的发生时间累积展示，不恢复旧内容或关系。无发生时间的记忆只在全部时间显示。')
  );
  const guidance =
    !nodes.length &&
    block(
      'sl-graph-guide',
      el(
        'strong',
        'sl-h',
        time.emptyLibrary ? '从第一颗星开始' : view.connected ? '没有匹配的关联' : '此视图没有匹配的记忆'
      ),
      el(
        'p',
        'sl-sub',
        time.emptyLibrary
          ? '「自己」与「主人」是两颗核心星，记忆会按主体在周围出现。'
          : view.connected
            ? '取消「仅看有关联的记忆」可查看未建立关系的星点。'
            : '试试重置筛选或回到全部时间。'
      ),
      ...(time.emptyLibrary
        ? [btn('创建第一条记忆', () => time.create.click(), 'sy-primary sl-primary')]
        : view.connected
          ? [
              btn('显示未关联记忆', () => {
                checkLinked.checked = false;
                checkLinked.onchange();
              }),
            ]
          : view.cutoff !== null
            ? []
            : [btn('重置筛选', () => time.clear.click())])
    );
  graph.append(
    bar,
    stage,
    timelineBar,
    ...(guidance ? [guidance] : []),
    legend,
    block(
      'sl-graph-note',
      el(
        'div',
        'sl-sub',
        '有关联的记忆优先结成小星座，拖动固定的星点不自动归组。悬停暂停并查看标题；滚轮放大查看更多标题，拖动平移或固定星点。单击打开详情，双击或 Shift+Enter 聚焦关联。最多显示 200 个节点。'
      ),
      layoutStatus
    )
  );
  place();
  project();
  captions.paint(undefined, true);
  highlight();
  const motion = mountMotion({
    graph,
    bar,
    plot,
    field,
    nodes,
    cores,
    links,
    connections,
    place,
    paintLabels: captions.paint,
    scope: preferences,
    persistentLinks: persistentCount,
    dragging: () => !!drag,
    previous,
  });
  const measureCaptions = () => {
    if (plot.isConnected) {
      captions.measure();
      captions.paint(motion.position, true);
    }
  };
  queueMicrotask(measureCaptions);
  document.fonts?.ready.then(measureCaptions);
  const control = (key) =>
    key === 'reset' ? clear : key === 'play'
      ? play
      : key === 'timeline'
        ? timeline
        : key === 'linked'
          ? checkLinked
          : key === 'node'
            ? focal?.el
            : undefined;
  return {
    graph,
    bar,
    full,
    control,
    dispose: (transition = false) => {
      clearTimeout(playback);
      document.removeEventListener('visibilitychange', pause);
      clearTimeout(click?.timeout);
      return motion(transition);
    },
  };
}
