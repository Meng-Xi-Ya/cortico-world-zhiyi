import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mountMotion, orbitPoint, orbitTrack} from '../ui/motion.js';

// Small deterministic DOM/clock double. The real browser tests cover SVG hit targets and styles.
class Events {
  events = new Map();
  addEventListener(type, fn) {
    if (!this.events.has(type)) this.events.set(type, new Set());
    this.events.get(type).add(fn);
  }
  removeEventListener(type, fn) { this.events.get(type)?.delete(fn); }
  fire(type, event = {}) { for (const fn of this.events.get(type) ?? []) fn({type,target:this,...event}); }
  get listenerCount() { return [...this.events.values()].reduce((n,s) => n + s.size, 0); }
}

class Element extends Events {
  children = [];
  dataset = {};
  attrs = new Map();
  classList = new Set();
  constructor(tag, doc) {
    super(); this.tag = tag; this.ownerDocument = doc;
    this.classList.contains = this.classList.has;
    this.classList.remove = this.classList.delete;
    const vars = new Map();
    this.style = {setProperty:vars.set.bind(vars),removeProperty:vars.delete.bind(vars)};
  }
  set className(value) { this.setAttribute('class', value); }
  setAttribute(key, val) {
    this.attrs.set(key, String(val));
    if (key === 'class') {
      this.classList.clear();
      String(val).split(' ').forEach(c => this.classList.add(c));
    }
  }
  getAttribute(key) { return this.attrs.get(key) ?? null; }
  insertBefore(el, target) {
    if (typeof el === 'string') return;
    el.parent = this;
    this.children.splice(target === null ? this.children.length : this.children.indexOf(target), 0, el);
  }
  append(...els) { for (const el of els) this.insertBefore(el, null); }
  prepend(el) { this.insertBefore(el, this.children[0] ?? null); }
  remove() {
    if (this.parent) this.parent.children.splice(this.parent.children.indexOf(this), 1);
    this.parent = null;
  }
  matches(name) { return name === ':focus-visible' ? this.focusVisible : this.classList.has(name.slice(1)); }
  closest(name) { return this.matches(name) ? this : this.parent?.closest(name); }
  querySelector(name) { return this.find(el => name[0] === '.' ? el.matches(name) : el.tag === name); }
  find(match) {
    for (const el of this.children) { const result = match(el) ? el : el.find(match); if (result) return result; }
  }
  contains(el) { return this === el || !!el?.parent && this.contains(el.parent); }
  getRootNode() { return this.ownerDocument; }
  get isConnected() { return this.parent ? this.parent.isConnected : this.connected; }
}

function preferences() {
  const values = new Map();
  return {read:key => values.get(key), write:(key,value) => values.set(key,value)};
}

function fixture({count=3,relations=2,motion,prefs=preferences(),ids,previous,orbital=false,persistentLinks} = {}) {
  const win = new Events(), doc = new Events(), media = new Events();
  const callbacks = new Map();
  let next = 0, timestamp = 0, observer, dragging = false, placeCalls = 0;
  win.requestAnimationFrame = fn => { const id = next++; callbacks.set(id, fn); return id; };
  win.cancelAnimationFrame = id => callbacks.delete(id);
  win.IntersectionObserver = class {
    constructor(fn) { this.emit = fn; observer = this; }
    observe(target) { this.target = target; }
    disconnect() { this.target = null; }
  };
  win.matchMedia = query => { assert.equal(query, '(prefers-reduced-motion: reduce)'); return media; };
  doc.defaultView = win;
  doc.createElement = tag => new Element(tag, doc);
  doc.createElementNS = (_, tag) => doc.createElement(tag);
  if (motion) prefs.write('motion', motion);
  const graph = doc.createElement('section'), plot = doc.createElement('svg'), bar = doc.createElement('div');
  const field = doc.createElement('g'), note = doc.createElement('div');
  note.className = 'sl-graph-note';
  graph.append(bar,plot,note); plot.append(field); graph.connected = true;
  const nodes = Array.from({length:ids?.length ?? count}, (_, i) => ({
    m:{id:ids?.[i] ?? `M${i}`}, x:80 + i*65, y:82 + i*17, radius:6, el:doc.createElement('g'),
  }));
  const cores = [{x:60,y:20,radius:10,el:doc.createElement('g')}];
  if (orbital) {
    const track = orbitTrack(240, 220, 100, 100, 132000);
    nodes.forEach((node, i) => { node.orbit = { track, phase: i / nodes.length }; });
  }
  for (const {el} of [...nodes,...cores]) { el.className = 'sl-node'; field.append(el); }
  const links = nodes.map(b => ({a:cores[0],b,el:doc.createElement('line')}));
  const connections = !nodes.length ? [] : Array.from({length:relations}, (_, i) => ({
    a:nodes[i%nodes.length], b:nodes[(i+1)%nodes.length], el:doc.createElement('line'),
  }));
  for (const {el} of [...links, ...connections]) field.insertBefore(el, nodes[0]?.el ?? cores[0].el);
  function place() {
    placeCalls++;
    for (const {el,x,y} of nodes) el.setAttribute('transform',`translate(${x} ${y})`);
    for (const {a,b,el} of [...links,...connections]) {
      const dx=b.x-a.x, dy=b.y-a.y, d=Math.hypot(dx,dy)||1;
      el.setAttribute('x1',a.x+dx*a.radius/d); el.setAttribute('y1',a.y+dy*a.radius/d);
      el.setAttribute('x2',b.x-dx*(b.radius+2)/d); el.setAttribute('y2',b.y-dy*(b.radius+2)/d);
    }
  }
  place();
  const dispose = mountMotion({graph,bar,plot,field,nodes,cores,links,connections,place,scope:prefs,dragging:() => dragging,previous,persistentLinks});
  const select = note.querySelector('select');
  return {win,doc,media,observer,prefs,graph,plot,field,nodes,cores,links,connections,select,note,dispose,place,
    drag(value) { dragging = value; },
    get placeCalls() { return placeCalls; },
    get scheduled() { return callbacks.size; },
    visibility(intersectionRatio) { observer.emit([{intersectionRatio,isIntersecting:intersectionRatio > 0}]); },
    frames(count = 1, ms = 34) {
      for (let i = 0; i < count; i++) {
        timestamp += ms;
        for (const [id, tick] of [...callbacks]) { callbacks.delete(id); tick(timestamp); }
      }
    },
    choose(mode) { select.value = mode; select.fire('change'); },
  };
}

test('gentle projects floated stars and both line types without changing data', () => {
  const f = fixture();
  assert.equal(f.select.value, 'gentle');
  assert.equal(f.graph.dataset.motionEffective, 'gentle');
  assert.equal(f.scheduled, 0);
  f.visibility(1); f.frames(13);
  const n=f.nodes[0], [x,y] = n.el.getAttribute('transform').match(/[-\d.]+/g).map(Number);
  assert.deepEqual([n.x,n.y], [80,82]);
  assert.ok(Math.abs(x-n.x) + Math.abs(y-n.y) > .5);
  assert.ok(Math.abs(x-n.x) <= 2.7 && Math.abs(y-n.y) <= 2.7);
  const num = (edge, name) => Number(edge.el.getAttribute(name));
  assert.ok(Math.abs(Math.hypot(num(f.connections[0],'x1')-x,num(f.connections[0],'y1')-y)-n.radius) < .01);
  assert.ok(Math.abs(Math.hypot(num(f.links[0],'x2')-x,num(f.links[0],'y2')-y)-n.radius-2) < .01);
  f.dispose();
});

test('hover continues while keyboard, drag, visibility and viewport pause motion', async () => {
  const f = fixture(), [n] = f.nodes;
  f.visibility(1); f.frames(4);
  const initial = n.el.getAttribute('transform');
  f.plot.fire('pointerover',{target:n.el,pointerType:'mouse'});
  assert.equal(f.scheduled, 1); f.frames(3); assert.notEqual(n.el.getAttribute('transform'),initial);
  f.plot.fire('pointerout',{target:n.el,relatedTarget:f.plot,pointerType:'mouse'});
  assert.equal(f.scheduled, 1);
  n.el.focusVisible = true; f.doc.activeElement = n.el; f.plot.fire('focusin');
  assert.equal(f.scheduled, 0);
  f.doc.activeElement = null; f.plot.fire('focusout'); await Promise.resolve();
  assert.equal(f.scheduled, 1);
  f.plot.fire('pointerdown',{button:0,pointerId:9}); f.drag(true);
  assert.equal(f.scheduled, 0);
  n.x = 110; f.place(); f.frames(3); assert.equal(n.el.getAttribute('transform'),'translate(110 82)');
  f.drag(false); f.plot.fire('lostpointercapture',{pointerId:9}); assert.equal(f.scheduled, 1);
  f.doc.hidden = true; f.doc.fire('visibilitychange'); assert.equal(f.scheduled, 0);
  f.doc.hidden = false; f.doc.fire('visibilitychange'); assert.equal(f.scheduled, 1);
  f.visibility(0); assert.equal(f.scheduled, 0);
  f.visibility(.4); assert.equal(f.scheduled, 1);
  f.dispose();
});

test('mode persists per scope; reduced motion and dense graphs limit effects', () => {
  const f = fixture({relations:24});
  const anchor = f.connections[0].el.getAttribute('x1');
  f.visibility(1); f.choose('immersive'); f.frames(6);
  assert.equal(f.prefs.read('motion'),'immersive');
  const layer = f.field.querySelector('.sl-motion-layer');
  assert.equal(layer.children.length, 8);
  assert.ok(layer.children.some(dot => +dot.getAttribute('opacity') > 0));
  assert.equal(layer.getAttribute('pointer-events'),'none');
  assert.ok(f.cores[0].el.querySelector('.sl-motion-glow'));
  f.media.matches = true; f.media.fire('change');
  assert.equal(f.select.value,'immersive');
  assert.equal(f.graph.dataset.motionEffective,'static');
  assert.equal(f.field.querySelector('.sl-motion-layer'),undefined);
  assert.equal(f.scheduled,0);
  assert.equal(f.nodes[0].el.getAttribute('transform'),'translate(80 82)');
  assert.equal(f.connections[0].el.getAttribute('x1'), anchor);
  f.media.matches = false; f.media.fire('change');
  assert.equal(f.graph.dataset.motionEffective,'immersive');
  f.choose('static'); assert.equal(f.scheduled,0); assert.equal(f.graph.dataset.motionEffective,'static');
  f.choose('immersive');
  f.dispose();
  assert.equal(f.scheduled,0);
  for (const target of [f.win,f.doc,f.media,f.plot,f.select]) assert.equal(target.listenerCount,0);
  assert.equal(f.observer.target,null);
  assert.equal(f.note.querySelector('select'),undefined);
  const isolated = fixture(); assert.equal(isolated.select.value,'gentle'); isolated.dispose();
  for (const [setup,mode] of [[{count:85},'light'],[{count:161},'static'],[{relations:205},'light'],[{relations:380},'static']]) {
    const many = fixture({...setup,prefs:f.prefs});
    many.visibility(1);
    assert.equal(many.select.value, 'immersive');
    assert.equal(many.graph.dataset.motionEffective,mode);
    assert.equal(many.scheduled,0);
    many.dispose();
  }
});

test('all orbital densities use 30 FPS and preserve hover and static choices', () => {
  for (const [count, relations, step] of [[100, 140, 1], [101, 2, 2], [70, 171, 2], [200, 400, 3]]) {
    const f = fixture({ count, relations, orbital: true, motion: 'immersive' });
    assert.equal(f.graph.dataset.motionEffective, step === 1 ? 'immersive' : 'orbit');
    f.visibility(1);
    f.frames();
    const n = f.nodes[0], start = n.el.getAttribute('transform');
    f.frames(3, 8);
    assert.equal(n.el.getAttribute('transform'), start);
    f.frames(1, 10);
    const [x, y] = orbitPoint(n.orbit, 34);
    assert.equal(n.el.getAttribute('transform'), `translate(${x.toFixed(2)} ${y.toFixed(2)})`);
    f.plot.fire('pointerover', { target: n.el, pointerType: 'mouse' });
    assert.equal(f.scheduled, 1);
    f.plot.fire('pointerout', { target: n.el, relatedTarget: f.plot, pointerType: 'mouse' });
    assert.equal(f.scheduled, 1);
    f.choose('static');
    assert.equal(f.scheduled, 0);
    f.choose('gentle');
    assert.equal(f.scheduled, 1);
    f.media.matches = true;
    f.media.fire('change');
    assert.equal(f.scheduled, 0);
    f.dispose();
  }
});

test('temporary hover lines never shift the 240 and 450 tiers', () => {
  const moves = (f, frames) => {
    let count = 0;
    for (let i = 0; i < frames; i++) {
      const before = f.nodes[0].el.getAttribute('transform');
      f.frames(1);
      if (f.nodes[0].el.getAttribute('transform') !== before) count++;
    }
    return count;
  };
  const extra = (f, n) => {
    for (let i = 0; i < n; i++)
      f.links.push({a: f.cores[0], b: f.nodes[i % f.nodes.length], el: f.doc.createElement('line')});
  };
  // Exactly 240 steady edges: one hover line past the boundary must not demote
  // immersive to orbit, which would clear the flow layer and change the hint.
  const f = fixture({count: 100, relations: 140, orbital: true, motion: 'immersive', persistentLinks: 100});
  assert.equal(f.graph.dataset.motionEffective, 'immersive');
  f.visibility(1); f.frames(2);
  assert.equal(f.field.querySelector('.sl-motion-layer').children.length, 8);
  extra(f, 2); f.dispose.linksChanged();
  assert.equal(f.graph.dataset.motionEffective, 'immersive', 'hover lines must not cross the 240 tier');
  assert.equal(f.note.querySelector('.sl-sub').textContent, '');
  assert.equal(f.field.querySelector('.sl-motion-layer').children.length, 8, 'flows survive hover');
  f.links.pop(); f.links.pop(); f.dispose.linksChanged();
  assert.equal(f.graph.dataset.motionEffective, 'immersive');
  f.dispose();
  // Same guard for the non-orbital 200-edge tier.
  const g = fixture({count: 84, relations: 116, motion: 'immersive', persistentLinks: 84});
  assert.equal(g.graph.dataset.motionEffective, 'immersive');
  extra(g, 1); g.dispose.linksChanged();
  assert.equal(g.graph.dataset.motionEffective, 'immersive', 'hover lines must not cross the 200 tier');
  g.dispose();
  // Temporary lines must not change cadence.
  const h = fixture({count: 180, relations: 260, orbital: true, motion: 'immersive', persistentLinks: 180});
  assert.equal(h.graph.dataset.motionEffective, 'orbit');
  h.visibility(1);
  const cadence = moves(h, 8);
  assert.equal(cadence, 8, '440 steady edges repaint every 34ms');
  extra(h, 15); h.dispose.linksChanged();
  assert.equal(h.graph.dataset.motionEffective, 'orbit', 'hover lines must not cross the 450 tier');
  assert.equal(moves(h, 8), cadence, 'hover lines must not slow the repaint cadence');
  h.dispose();
});

test('144 Hz refresh keeps 30 orbital updates per second and resumes without a jump', () => {
  const f = fixture({ orbital: true, count: 200 });
  f.visibility(1);
  const read = () => f.nodes[0].el.getAttribute('transform');
  f.frames(1, 1000 / 144);
  let changes = 0;
  for (let i = 0; i < 144; i++) {
    const before = read();
    f.frames(1, 1000 / 144);
    if (read() !== before) changes++;
  }
  assert.equal(changes, 30);
  const frozen = read();
  f.dispose.selectStar(true);
  f.frames(10, 1000);
  f.dispose.selectStar(false);
  f.frames();
  assert.equal(read(), frozen);
  f.dispose();
});

test('timeline transition uses anonymous dots only and drops all transient DOM', () => {
  const before = fixture({ids:['a','b']});
  before.visibility(1); before.frames(3);
  const previous = before.dispose(true);
  assert.deepEqual([...previous.stars.keys()],['a','b']);
  assert.deepEqual(Object.keys(previous.stars.get('b')),['x','y','radius']);
  const after = fixture({ids:['a','c'],prefs:before.prefs,previous});
  after.visibility(1); after.frames();
  assert.deepEqual(after.nodes.map(n => n.el.classList.contains('sl-motion-enter')),[false,true]);
  assert.ok(after.field.querySelector('.sl-motion-exit'));
  after.frames(14);
  assert.ok(!after.nodes.some(n => n.el.classList.contains('sl-motion-enter')));
  assert.equal(after.field.querySelector('.sl-motion-exit'),undefined);
  assert.equal(after.field.querySelector('.sl-motion-layer'),undefined);
  const again = after.dispose(true);
  const empty = fixture({ids:[],prefs:before.prefs,previous:again});
  empty.visibility(1); empty.frames(16);
  assert.equal(empty.field.querySelector('.sl-motion-exit'),undefined);
  assert.equal(empty.scheduled,0);
  empty.dispose();
  const otherScope = fixture({ids:['x'],previous}); otherScope.visibility(1); otherScope.frames();
  assert.equal(otherScope.field.querySelector('.sl-motion-exit'),undefined);
  otherScope.dispose();
});
