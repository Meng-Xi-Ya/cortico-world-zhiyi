import { DatabaseSync } from 'node:sqlite';
import { Store } from '../src/store.js';
import { tools } from '../src/tools.js';

export function jobFixture(t, cfg, now, stop) {
  const db = new DatabaseSync(':memory:');
  t.after(() => {
    try { stop(); } finally { db.close(); }
  });
  const store = new Store(db, () => cfg);
  db.exec('CREATE TABLE writes(ts INTEGER,evidence TEXT,exempt INTEGER);');
  const events = [], pushed = [];
  const host = {
    store: {
      latestCursor: () => events.length,
      get: (cursor) => events[cursor - 1],
      range: ({ fromCursor, toCursor, source, origin }) =>
        events.filter((e) => fromCursor <= e.cursor && e.cursor <= toCursor && e.source === source && e.origin === origin),
    },
    pushDeferred: (event, opts) => pushed.push({ source: 'zhiyi', ...event, opts }),
  };
  function add(text, fields = {}) {
    const event = {
      source: 'console', type: 'console.message', origin: 'internal', cursor: events.length + 1,
      ts: new Date(now()).toISOString(), text, ...fields,
    };
    events.push(event);
    return event.cursor;
  }
  return { db, store, host, add, pushed };
}

export function toolCaller(world) {
  const handlers = new Map(tools(world).map(({ name, handler }) => [name, handler]));
  return async (name, args, context) => {
    const res = await handlers.get(`public_memory_${name}`)(args, context);
    if (res?.failed) throw Error(res.text);
    return JSON.parse(res);
  };
}
