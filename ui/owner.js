import { avatarEditor } from './avatar.js';
import { el, wrap as block } from './dom.js';
import { memorySubject } from './graph-layout.js';
import { subjects } from './labels.js';
import { btn, box, input, label, option, pill } from './library-controls.js';
import { localSearch, normalizeSearchText, presentation, validScope } from './library-shared.js';
import { cut, fmt, listed, memoTitle } from './memory-detail.js';

const ownerFields = [
  ['displayName', '显示名称'],
  ['preferredName', '偏好称呼'],
  ['preferences', '喜好', true],
  ['habits', '习惯', true],
  ['communication', '沟通偏好', true],
  ['boundaries', '边界', true],
  ['importantDates', '重要日期', true],
  ['notes', '备注', true],
];

export function ownerDetails(profile) {
  if (!profile) return el('p', 'sl-sub', '档案读取失败，请刷新重试。');
  const details = el('dl', 'sl-owner-values');
  for (const [key, name] of ownerFields) {
    const value = typeof profile[key] === 'string' ? profile[key] : '';
    details.append(
      block(
        'sl-owner-value',
        el('dt', 'sl-sub', name),
        el('dd', value ? 'sl-text' : 'sl-sub', value || '未填写')
      )
    );
  }
  return details;
}
const ownerMemories = (rows) => rows.filter((m) => listed(m) && memorySubject(m) !== 'self');
const personalSource = (m) =>
  !m.sensitive &&
  !m.localOnly &&
  !m.suppressed &&
  !['candidate', 'conflict', 'expired', 'faded'].includes(m.status);
const recentFirst = (a, b) => b.occurredAt - a.occurredAt || b.updatedAt - a.updatedAt;
export function recentRows(rows) {
  return ownerMemories(rows)
    .filter(m => m.kind === 'experience' && personalSource(m))
    .sort(recentFirst)
    .slice(0, 5);
}
export function ownerOverview(rows) {
  const memories = ownerMemories(rows);
  return {
    owner: memories.filter((m) => m.subject === 'owner').length,
    shared: memories.filter((m) => m.subject === 'shared').length,
    precious: memories.filter((m) => m.tier === 'precious').length,
    recent: recentRows(rows),
  };
}
export function ownerActivity(rows, open) {
  if (!rows) return el('p', 'sl-sub', '暂无法读取记忆统计和最近经历。');
  const { owner, shared, precious, recent } = ownerOverview(rows);
  const numbers = block(
    'sl-owner-numbers',
    ...[
      ['主人记忆', owner],
      ['共同记忆', shared],
      ['珍贵记忆', precious],
    ].map(([name, n]) => block('sl-owner-value', el('span', 'sl-sub', name), el('strong', 'sl-name', n)))
  );
  return block('sl-stack', box('记忆统计 · 不含已归档或替代', numbers), recentExperiences(recent, open));
}
export function recentExperiences(recent, open) {
  const experiences = block('sl-stack');
  for (const m of recent) {
    const name = memoTitle(m);
    const row = el('button', 'sl-owner-recent');
    row.type = 'button';
    row.setAttribute('aria-label', `查看最近经历：${name}`);
    row.onclick = () => open(m);
    row.append(el('strong', 'sl-h', name), el('span', 'sl-sub', `${subjects[m.subject]} · ${fmt(m.occurredAt)}`));
    experiences.append(row);
  }
  if (!recent.length)
    experiences.append(
      el('p', 'sl-sub', '暂无可展示的主人或共同经历。')
    );
  return box('最近经历', experiences);
}

export function mountOwner(ctx) {
  const base = el('section', 'sl-library sl-owner'),
    notice = el('div', 'sl-notice');
  notice.setAttribute('role', 'status');
  const profileCard = el('section', 'sl-owner-card'),
    sourceCard = el('section', 'sl-owner-card'),
    suggestionCard = el('section', 'sl-owner-card');
  const suggestionHeading = el('h3', 'sl-h', '待审核建议');
  suggestionHeading.tabIndex = -1;
  const refresh = btn('刷新', () => run());
  base.append(
    block('sl-row sl-top', el('h2', 'sl-title', '主人档案'), refresh),
    notice,
    profileCard,
    suggestionCard,
    sourceCard
  );
  ctx.root.append(base);

  let profile = null,
    suggestions = null,
    rows = null,
    editing = false,
    busy = false,
    stopped = false,
    scope,
    preferences = presentation(),
    sourceDraft = null;
  const inactive = () => stopped || ctx.signal?.aborted;
  const errorText = (e) => String(e?.message || e);
  const ownerValue = (key) => (typeof profile?.[key] === 'string' ? profile[key] : '');
  function tell(message, error = false) {
    notice.textContent = message;
    notice.dataset.error = String(error);
  }
  function controls() {
    refresh.disabled = busy || editing || !!sourceDraft;
    profileCard.inert = !!sourceDraft;
    for (const x of profileCard.querySelectorAll('input, textarea, button'))
      x.disabled = busy || !!sourceDraft || x.dataset.avatarDisabled === 'true';
    for (const x of sourceCard.querySelectorAll('input, textarea, select, button'))
      x.disabled = busy || editing || x.dataset.unavailable === 'true';
    for (const x of suggestionCard.querySelectorAll('button'))
      x.disabled = busy || editing || !!sourceDraft || !profile;
  }
  function profileView() {
    const heading = el('h3', 'sl-h', '档案内容');
    if (!profile) {
      profileCard.replaceChildren(heading, el('p', 'sl-sub', '暂无可显示的档案内容。'));
      return;
    }
    if (editing) {
      const form = el('form', 'sl-form sl-owner-form'),
        fields = [];
      for (const [key, name, multiline] of ownerFields) {
        const x = input(multiline ? 'textarea' : 'text', ownerValue(key));
        x.name = key;
        x.maxLength = 4000;
        if (multiline) x.rows = 3;
        fields.push({ key, x, initial: x.value });
        form.append(label(name, x));
      }
      const save = btn('保存档案', null, 'sy-primary sl-primary');
      save.type = 'submit';
      const cancel = btn('取消', () => {
        editing = false;
        tell('');
        profileView();
        controls();
        profileCard.querySelector('button')?.focus();
      });
      form.append(block('sl-row sl-wide sl-footer', cancel, save));
      form.onsubmit = (e) => {
        e.preventDefault();
        if (busy || inactive()) return;
        const entries = fields
          .filter(({ x, initial }) => x.value !== initial)
          .map(({ key, x }) => [key, x.value]);
        if (!entries.length) {
          editing = false;
          profileView();
          controls();
          tell('档案没有改动。');
          profileCard.querySelector('button')?.focus();
          return;
        }
        run('ownerSave', { patch: Object.fromEntries(entries) }, '已保存档案');
      };
      profileCard.replaceChildren(
        heading,
        el('p', 'sl-sub', '留空并保存可清除对应内容。请先保存或取消，再处理建议。'),
        form
      );
      return;
    }
    const edit = btn(
      '编辑档案',
      () => {
        editing = true;
        tell('');
        profileView();
        controls();
        profileCard.querySelector('input')?.focus();
      },
      'sy-primary sl-primary'
    );
    const configured = ownerFields.some(([key]) => ownerValue(key));
    profileCard.replaceChildren(
      block('sl-row sl-resultshead sl-owner-head', heading, edit),
      avatarEditor(preferences, 'owner', () => {}, inactive),
      ...(configured
        ? []
        : [
            el(
              'p',
              'sl-sub',
              '档案还没有内容。可以先填写一个显示名称，或从记忆库手选一条记录补充；不填写也可使用记忆库。'
            ),
          ]),
      ownerDetails(profile)
    );
  }
  let choiceFilter;
  function sourceView() {
    choiceFilter?.cancel();
    sourceCard.replaceChildren(
      el('h3', 'sl-h', '从记忆补充档案'),
      el(
        'p',
        'sl-sub',
        '只在此面板手选一条主人或共同记忆，内容不会自动加入档案。敏感、仅本地、禁止自动召回与不适用的记录不列出。'
      )
    );
    if (!profile || !rows) return sourceCard.append(el('p', 'sl-sub', '需要先读取档案和记忆，刷新后重试。'));
    const choices = ownerMemories(rows).filter(personalSource).sort(recentFirst);
    if (!choices.length)
      return sourceCard.append(
        el('p', 'sl-sub', '暂无可选记忆。可在记忆库新建一条主人记忆或共同经历后再回来。')
      );
    function cancel() {
      sourceDraft = null;
      tell('');
      sourceView();
      controls();
      sourceCard.querySelector('input')?.focus();
    }
    if (sourceDraft?.confirm) {
      const draft = sourceDraft,
        name = ownerFields.find(([key]) => key === draft.field)[1];
      sourceCard.append(
        el(
          'p',
          'sl-text',
          `确认将「${memoTitle(draft.memory)}」的选填内容用于档案字段「${name}」？档案在开启「读取主人档案」权限时可能提供给模型。`
        ),
        block(
          'sl-owner-values',
          block(
            'sl-owner-value',
            el('span', 'sl-sub', '当前内容'),
            el('p', 'sl-text', ownerValue(draft.field) || '未填写')
          ),
          block('sl-owner-value', el('span', 'sl-sub', '将保存的内容'), el('p', 'sl-text', draft.value))
        ),
        block(
          'sl-row sl-footer',
          btn('取消补充', cancel),
          btn('返回修改', () => {
            draft.confirm = false;
            sourceView();
            controls();
            sourceCard.querySelector('textarea')?.focus();
          }),
          btn(
            '确认补充并保存',
            () => run('ownerSave', { patch: { [draft.field]: draft.value } }, '已确认并补充档案', draft),
            'sy-primary sl-primary'
          )
        )
      );
      return;
    }
    if (sourceDraft) {
      const draft = sourceDraft,
        fields = Object.fromEntries(ownerFields.map(([key, name]) => [key, name]));
      const field = option('补充到字段', fields, draft.field),
        text = input('textarea', draft.value);
      text.rows = 5;
      text.maxLength = 4000;
      const existing = el('p', 'sl-sub'),
        updateExisting = () => {
          existing.textContent = `当前内容：${ownerValue(field.value) || '未填写'}`;
        };
      field.onchange = () => {
        draft.field = field.value;
        updateExisting();
      };
      text.oninput = () => {
        draft.value = text.value;
      };
      updateExisting();
      const append = btn('追加到当前内容', () => {
        const prior = ownerValue(draft.field),
          combined = prior + '\n' + text.value;
        if (prior && !text.value.startsWith(prior)) {
          if (combined.length > 4000) return tell('追加后超过 4000 字符，请手动精简。', true);
          text.value = combined;
        }
        draft.value = text.value;
        tell('');
        text.focus();
      });
      sourceCard.append(
        el('p', 'sl-text', `来源：${memoTitle(draft.memory)} · ${fmt(draft.memory.occurredAt)}`),
        label('补充到字段', field),
        existing,
        label('将保存的完整内容', text),
        block(
          'sl-row sl-footer',
          btn('取消补充', cancel),
          append,
          btn(
            '预览并确认',
            () => {
              draft.value = text.value.trim();
              if (!draft.value || draft.value.includes('\0') || draft.value.length > 4000)
                return tell('请填写有效的补充内容（最多 4000 字符）。', true);
              if (draft.value === ownerValue(draft.field)) return tell('这项内容没有变化。', true);
              draft.confirm = true;
              tell('');
              sourceView();
              controls();
              sourceCard.querySelector('button')?.focus();
            },
            'sy-primary sl-primary'
          )
        )
      );
      return;
    }
    const search = input('search', '', '搜索可用记忆（仅本地）'),
      list = block('sl-stack');
    search.setAttribute('aria-label', search.placeholder);
    function showChoices() {
      const query = normalizeSearchText(search.value).trim(),
        matches = choices.filter(
          (m) => !query || normalizeSearchText(`${memoTitle(m)} ${m.summary || ''} ${m.content || ''}`).includes(query)
        );
      list.replaceChildren();
      const choicesSelect = option('选择一条记忆', {
        '': '请选择…',
        ...Object.fromEntries(
          matches.slice(0, 100).map((m) => [m.id, `${cut(memoTitle(m), 36)} · ${fmt(m.occurredAt)}`])
        ),
      });
      const select = btn('使用所选记忆', () => {
        const memory = matches.find((m) => m.id === choicesSelect.value);
        if (!memory || busy || editing) return;
        const defaultField =
          { preference: 'preferences', profile: 'notes', relationship: 'notes' }[memory.kind] || 'notes';
        sourceDraft = {
          memory,
          field: defaultField,
          value: (memory.summary || memory.content || '').slice(0, 3900),
          confirm: false,
          initial: profile,
        };
        tell('');
        sourceView();
        controls();
        sourceCard.querySelector('textarea')?.focus();
      });
      const sync = () => {
        select.dataset.unavailable = String(!choicesSelect.value);
        controls();
      };
      choicesSelect.onchange = sync;
      list.append(label('选择一条记忆', choicesSelect), select);
      if (matches.length > 100)
        list.append(el('p', 'sl-sub', `先显示最近 100 条，共 ${matches.length} 条。可继续输入关键词。`));
      if (!matches.length) list.append(el('p', 'sl-sub', '没有匹配记忆。'));
      sync();
    }
    choiceFilter = localSearch(search, list, showChoices);
    sourceCard.append(search, list);
    showChoices();
  }
  function suggestionView() {
    const head = block('sl-row sl-owner-head', suggestionHeading);
    if (suggestions) head.append(pill(`${suggestions.length} 条`));
    const explanation = el(
      'p',
      'sl-sub',
      '建议不会自动写入档案。采纳会应用该条建议中的所有改动，拒绝不会改动档案。'
    );
    suggestionCard.replaceChildren(head, explanation);
    if (!suggestions?.length) {
      suggestionCard.append(el('p', 'sl-sub', suggestions ? '没有待审核的建议。' : '暂无可显示的建议。'));
      return;
    }
    const list = block('sl-stack');
    suggestionCard.append(list);
    for (const [index, suggestion] of suggestions.entries()) {
      const diff = el('dl', 'sl-owner-diff'),
        changes = ownerFields.filter(([key]) => typeof suggestion.patch?.[key] === 'string');
      for (const [key, name] of changes) {
        const current = ownerValue(key),
          proposed = suggestion.patch[key];
        const values = block(
          'sl-owner-values',
          block(
            'sl-owner-value',
            el('span', 'sl-sub', '当前'),
            el('div', current ? 'sl-text' : 'sl-sub', current || (profile ? '未填写' : '未能读取'))
          ),
          block(
            'sl-owner-value',
            el('span', 'sl-sub', '建议'),
            el('div', proposed ? 'sl-text' : 'sl-sub', proposed || '清空此项')
          )
        );
        const detail = el('dd');
        detail.append(values);
        diff.append(block('sl-owner-change', el('dt', 'sl-h', name), detail));
      }
      const args = { id: suggestion.id },
        reject = btn('拒绝此条', () => run('ownerReject', args, '已拒绝建议'));
      const approve = btn('采纳此条', () => run('ownerApprove', args, '已采纳建议'), 'sy-primary sl-primary');
      const hidden = Object.keys(suggestion.patch || {}).length !== changes.length;
      if (hidden) {
        approve.disabled = true;
        diff.append(el('p', 'sl-sub', '含未展示字段，无法直接采纳，请手动编辑档案。'));
      }
      const item = el('article', 'sl-owner-suggestion');
      item.append(
        block(
          'sl-row sl-owner-head',
          el('h4', 'sl-h', `建议 ${index + 1}`),
          el('span', 'sl-sub', fmt(suggestion.createdAt))
        ),
        changes.length ? diff : el('p', 'sl-sub', '这条建议没有可显示的档案改动。'),
        block('sl-row sl-footer', reject, ...(changes.length ? [approve] : []))
      );
      list.append(item);
    }
  }
  async function run(action, args, success = '', draft) {
    if (busy || inactive() || (editing && action !== 'ownerSave') || (sourceDraft && sourceDraft !== draft))
      return;
    busy = true;
    controls();
    tell(action ? '正在处理…' : '正在读取…');
    let committed = false;
    try {
      if (draft) {
        const [current, library] = await Promise.all([ctx.call('ownerRead', {}), ctx.call('list', {})]);
        if (inactive()) return;
        const nextScope = validScope(library.localScope) ? library.localScope : undefined;
        if (scope !== nextScope) {
          scope = nextScope;
          preferences = presentation(scope);
          rows = library.rows;
          profile = current;
          sourceDraft = null;
          profileView();
          sourceView();
          return tell('当前档案已切换，请重新选择记忆。', true);
        }
        const source = ownerMemories(library.rows).find((m) => m.id === draft.memory.id && personalSource(m));
        if (!source || source.updatedAt !== draft.memory.updatedAt) {
          rows = library.rows;
          profile = current;
          sourceDraft = null;
          profileView();
          sourceView();
          return tell('来源记忆已更新或不可用，请重新选择。', true);
        }
        if (current?.[draft.field] !== draft.initial?.[draft.field]) {
          profile = current;
          draft.initial = current;
          draft.confirm = false;
          profileView();
          sourceView();
          return tell('该字段已在别处更新，请重新比较并确认。', true);
        }
      }
      if (action) {
        await ctx.call(action, args);
        committed = true;
        if (inactive()) return;
        editing = false;
        sourceDraft = null;
      }
      const [record, queue, library] = await Promise.allSettled(
        ['ownerRead', 'ownerSuggestions', 'list'].map(async (method) => ctx.call(method, {}))
      );
      if (inactive()) return;
      profile = record.status === 'fulfilled' ? record.value : null;
      suggestions = queue.status === 'fulfilled' ? queue.value : null;
      rows = library.status === 'fulfilled' ? library.value.rows : null;
      const nextScope =
        library.status === 'fulfilled' && validScope(library.value.localScope)
          ? library.value.localScope
          : undefined;
      if (nextScope !== scope) {
        scope = nextScope;
        preferences = presentation(scope);
      }
      const failures = [
        record.status === 'rejected' && `档案读取失败：${errorText(record.reason)}`,
        queue.status === 'rejected' && `建议读取失败：${errorText(queue.reason)}`,
        library.status === 'rejected' && `记忆读取失败：${errorText(library.reason)}`,
      ].filter(Boolean);
      profileView();
      sourceView();
      suggestionView();
      tell([success, ...failures].filter(Boolean).join('。'), !!failures.length);
    } catch (e) {
      if (!inactive())
        tell(
          (committed ? '改动已提交，请刷新查看：' : action ? '未能完成操作：' : '读取失败：') + errorText(e),
          true
        );
    } finally {
      busy = false;
      if (!inactive()) {
        controls();
        if (draft)
          sourceCard
            .querySelector(sourceDraft?.confirm ? 'button:last-child' : sourceDraft ? 'textarea' : 'input')
            ?.focus({ preventScroll: true });
        else if (action === 'ownerSave')
          profileCard
            .querySelector(editing ? 'button[type="submit"]' : 'button')
            ?.focus({ preventScroll: true });
        else if (action && committed) suggestionHeading.focus({ preventScroll: true });
      }
    }
  }
  run();
  const dispose = () => {
    stopped = true;
    choiceFilter?.cancel();
    base.remove();
  };
  ctx.signal?.addEventListener('abort', dispose, { once: true });
  return { dispose };
}
