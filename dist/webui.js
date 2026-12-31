// src/time.js
var MINUTE = 6e4;
var DAY = 1440 * MINUTE;
var BEIJING_OFFSET = 480 * MINUTE;

// ui/dom.js
var textError = (e) => e instanceof Error ? e.message : "操作失败，请重试";
function el(tag, cls = "", text) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text != null) node.textContent = String(text);
  return node;
}
function wrap(cls, ...children) {
  const node = el("div", cls);
  node.append(...children);
  return node;
}
var hint = (text) => el("p", "sy-hint", text);
var bar = (...children) => wrap("sa-bar", ...children);
function button(label2, onClick, primary = false) {
  const node = el("button", primary ? "sy-btn sy-primary" : "sy-btn", label2);
  node.type = "button";
  if (onClick) node.addEventListener("click", onClick);
  return node;
}
var minuteFormat = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "UTC",
  hourCycle: "h23",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit"
});
var secondFormat = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "UTC",
  hourCycle: "h23",
  year: "numeric",
  month: "numeric",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit"
});
function formatBeijingTime(ts, missing = "—", precision = "seconds") {
  if (!Number.isFinite(ts) || ts <= 0) return missing;
  const local = new Date(ts + BEIJING_OFFSET);
  if (!Number.isFinite(+local)) return missing;
  return (precision === "minutes" ? minuteFormat : secondFormat).format(local);
}
var latestFieldTime = Date.UTC(9999, 11, 31, 23, 59, 59, 999) - BEIJING_OFFSET;
function beijingFieldValue(ts, withSeconds = false) {
  if (!Number.isFinite(ts) || ts <= 0 || ts > latestFieldTime) return "";
  return new Date(ts + BEIJING_OFFSET).toISOString().slice(0, withSeconds ? 19 : 16);
}
function parseBeijingField(value, withSeconds = false) {
  const matches = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2})(?::(\d{2}))?$/.exec(value);
  if (!matches || matches[0] !== value || !withSeconds && matches[2]) throw Error("请填写有效的北京时间。");
  const [, minute, second = "00"] = matches;
  const canonical = `${minute}:${second}`;
  const ts = Date.parse(`${canonical}+08:00`);
  if (beijingFieldValue(ts, true) !== canonical) throw Error("请填写有效的北京时间。");
  return ts;
}
var reminderStates = {
  none: "未设置",
  scheduled: "已排程",
  queued: "已入队",
  rendered: "已交给会话渲染",
  failed: "失败",
  unknown: "送达未知",
  cancelled: "已取消"
};
var reminderReasons = {
  disabled: "提醒已关闭",
  "permission-revoked": "授权已撤回",
  "commitment-ineligible": "约定已不符合提醒条件",
  "superseded-missed": "只补最近一次有效漏提醒",
  "stale-missed": "已超过漏提醒补发时限",
  "unconfirmed-restart": "重启后无法确认送达",
  "unconfirmed-timeout": "无法确认送达",
  "host-failed": "宿主投递失败"
};
var reminderState = (state) => reminderStates[state] ?? "状态未知";
var reminderReason = (reason) => reason ? reminderReasons[reason] ?? "未提供详细原因" : "";

// ui/labels.js
var jobModes = Object.freeze({
  auto: "自动",
  cognition: "独立认知",
  main: "主会话",
  manual: "手动",
  reflection: "记忆反思",
  reminisce: "自主回忆"
});
var jobStates = Object.freeze({
  completed: "已完成",
  pending: "待处理",
  failed: "失败",
  reminded: "已提醒",
  deferred: "已延后",
  skipped: "已跳过",
  cancelled: "已取消"
});
var kinds = Object.freeze({
  profile: "个人资料",
  preference: "喜好习惯",
  experience: "经历",
  relationship: "人际关系",
  emotion: "情绪感受",
  commitment: "待办约定",
  self: "自我经历"
});
var subjects = Object.freeze({ self: "自己", owner: "主人", shared: "共同经历" });
var tiers = Object.freeze({ normal: "普通", important: "重要", precious: "珍贵" });
var states = Object.freeze({
  active: "活跃",
  fuzzy: "模糊",
  faded: "淡出",
  candidate: "待确认",
  conflict: "有冲突",
  expired: "已到期",
  superseded: "已替代",
  archived: "已归档"
});
var relations = Object.freeze({
  related: "关联",
  cause: "导致",
  next: "后续",
  conflict: "矛盾",
  supports: "印证",
  supersedes: "替代"
});
var protections = Object.freeze({
  pinned: "置顶",
  locked: "锁定",
  suppressed: "禁止自动召回",
  localOnly: "仅本地处理",
  sensitive: "敏感"
});

// ui/library-controls.js
function label(text, x) {
  const l = el(x.tagName === "DIV" ? "div" : "label", "sl-field");
  l.append(el("span", "", text), x);
  return l;
}
function option(name2, options, value) {
  const s = el("select", "sy-input sl-input");
  s.setAttribute("aria-label", name2);
  for (const [k, v] of Object.entries(options)) s.add(new Option(v, k));
  s.value = value ?? s.options[0]?.value ?? "";
  return s;
}
function input(type, value = "", hint2 = "") {
  const e = el(type === "textarea" ? "textarea" : "input", "sy-input sl-input");
  if (type !== "textarea") e.type = type;
  e.value = value ?? "";
  e.placeholder = hint2;
  return e;
}
function btn(text, fn, cls = "") {
  const b = button(text, fn);
  b.className += ` sl-btn ${cls}`;
  return b;
}
function check(text, checked = false) {
  const x = input("checkbox");
  x.className = "";
  x.checked = !!checked;
  const l = el("label", "sl-check");
  l.append(x, text);
  return [l, x];
}
function pill(value, strong = false) {
  return el("span", "sl-pill" + (strong ? " sl-contrast" : ""), value);
}
function box(title, ...nodes) {
  return wrap("sl-box", el("h3", "sl-h", title), ...nodes);
}
function memoryDrawer(inactive) {
  const dialog = el("dialog", "sl-dialog");
  dialog.setAttribute("aria-label", "记忆详情");
  const feedback = el("div", "sl-notice");
  feedback.setAttribute("role", "status");
  let revision = 0;
  function tell(message = "", isError = false) {
    feedback.textContent = message;
    feedback.dataset.error = String(isError);
  }
  function close() {
    revision++;
    tell();
    if (dialog.open) dialog.close();
  }
  dialog.oncancel = (event) => {
    event.preventDefault();
    if (!dialog.inert) close();
  };
  dialog.onclick = (event) => {
    if (event.target === dialog && !dialog.inert) close();
  };
  function show(name2, ...parts) {
    if (inactive()) return;
    revision++;
    tell();
    const heading = wrap("sl-row sl-dialoghead", el("h2", "sl-title", name2), btn("关闭", close));
    dialog.replaceChildren(wrap("sl-inside", heading, feedback, ...parts));
    if (!dialog.open) dialog.showModal();
    dialog.scrollTop = 0;
    return revision;
  }
  function editForm(title, fields, onSave, onBack) {
    const form = el("form", "sl-form");
    form.append(...fields);
    const submit = btn("保存", null, "sy-primary sl-primary");
    submit.type = "submit";
    form.onsubmit = (event) => {
      event.preventDefault();
      try {
        onSave();
      } catch (error) {
        tell(error.message, true);
      }
    };
    form.append(wrap("sl-row sl-wide sl-footer", btn("取消", onBack), submit));
    show(title, form);
    form.querySelector("input, textarea, select")?.focus({ preventScroll: true });
  }
  function confirmAction(title, message, onSave, onBack) {
    const back = btn("返回详情", onBack);
    show(
      title,
      el("p", "sl-text", message),
      wrap("sl-row sl-footer", back, btn("确认" + title, onSave, "sy-primary sl-primary"))
    );
    back.focus();
  }
  return {
    dialog,
    close,
    show,
    tell,
    editForm,
    confirmAction,
    get revision() {
      return revision;
    },
    isCurrent: (seq) => seq === revision && !inactive()
  };
}

// src/trust.js
function isUnverifiedBackfill(m) {
  return m?.backfill === true && (m.status === "candidate" || m.status === "archived" && m.previous === "candidate");
}
var recordedStatuses = /* @__PURE__ */ new Set(["active", "fuzzy", "faded", "expired", "superseded", "archived"]);
var hasText = (value) => typeof value === "string" && !!value.trim();
var checkedSource = /^可信原话核实的补记 · (console|desktop-pet):[1-9]\d*$/u;
function trustLabel(m) {
  if (isUnverifiedBackfill(m)) return "未核实补记";
  const status = m?.status === "archived" ? m.previous : m?.status;
  if (status === "conflict") return "争议";
  if (status === "candidate") return "推测";
  if (!recordedStatuses.has(m?.status) || !hasText(m.source) || m.confirmationStale === true) return "可信度未明";
  const provider = checkedSource.exec(m.source)?.[1];
  const checked = m.source === "主人面板确认的补记" || m.confirmCount > 0 && (hasText(m.lastEvidence) || provider && provider === m.provider && hasText(m.evidence));
  if (m.confirmedAt > 0 || m.confirmCount > 0 || checked) {
    return checked && Number.isSafeInteger(m.confirmedAt) && m.confirmedAt > 0 && m.confirmedAt === m.updatedAt ? "有确认依据" : "可信度未明";
  }
  return "普通记录";
}

// ui/memory-detail.js
var pct = (n) => `${Math.round((n ?? 0) * 100)}%`;
function fmt(ms) {
  const time2 = formatBeijingTime(ms, "", "minutes");
  return time2 ? `${time2}（北京时间）` : "—";
}
var cut = (s, n) => {
  const a = Array.from(s || "");
  return a.length > n ? a.slice(0, n).join("") + "…" : a.join("");
};
var unverified = (m) => m.status === "candidate" && isUnverifiedBackfill(m);
var historical = (m) => m.historicalEntry === true || m.backfill === true;
var occurred = (m) => historical(m) && !m.occurredAt ? "未知" : fmt(m.occurredAt);
function badge(m) {
  return wrap(
    "sl-pills",
    pill(subjects[m.subject] || subjects.self),
    pill(kinds[m.kind] || "记忆"),
    pill(tiers[m.tier], m.tier === "precious"),
    ...m.status === "active" ? [] : [pill(states[m.status])],
    pill(trustLabel(m), isUnverifiedBackfill(m) || m.status === "conflict"),
    ...m.eventRoot ? [pill(m.eventRelation === "conflict" ? "事件子条 · 说法有矛盾" : "事件子条")] : [],
    ...m.done ? [pill("已完成")] : [],
    ...Object.entries(protections).filter(([k]) => m[k]).map(([, s]) => pill(s))
  );
}
function memoTitle(m) {
  return m.title || m.summary || cut(m.content, 38) || "无标题";
}
function listed(m) {
  return m.status !== "archived" && m.status !== "superseded";
}
function sourceText(m) {
  return m.source?.trim() || "未标注";
}
function detailInfo(m, extended = true) {
  const info = el("dl", "sl-data");
  for (const [key, value] of [
    ["发生", occurred(m)],
    ["录入", historical(m) ? fmt(m.createdAt) : ""],
    ...extended ? [
      ["到期", fmt(m.expiresAt)],
      ["更新", fmt(m.updatedAt)],
      ["强度", m.permanent ? "不衰减" : pct(m.strength)],
      ["最近确认", fmt(m.confirmedAt)],
      ["确认次数", m.confirmCount],
      ["召回次数", m.recallCount],
      ["情绪", m.mood]
    ] : [],
    ["来源", sourceText(m)],
    ["来源渠道", m.provider || "未标注"],
    ["证据摘录", m.evidence || "未记录"],
    ["最近一次确认依据", m.lastEvidence || "未记录"],
    ["可信度评分（不代表已确认）", Number.isFinite(m.confidence) ? pct(m.confidence) : "未记录"],
    ["标签", m.tags?.join(" · ")],
    ["编号", m.id]
  ]) {
    if (value != null && value !== "") info.append(el("dt", "", key), el("dd", "sl-text", value));
  }
  return info;
}
function detailHeader(m) {
  return [
    badge(m),
    el("h3", "sl-name", memoTitle(m)),
    ...isUnverifiedBackfill(m) ? [el("p", "sl-sub", "没有可核实的原话，这只是补记的印象。")] : [],
    el("p", "sl-text", m.content)
  ];
}
function detailHistory(ctx, m, current, restore) {
  const versions = el("details", "sl-box");
  versions.append(el("summary", "sl-h", "修订历史"));
  loadDetail(ctx, versions, "history", { id: m.id }, current, (items) => {
    const body = wrap("sl-stack");
    if (!items.length) body.textContent = "暂无修订。";
    for (const [index, row] of items.entries()) {
      const item = wrap(
        "sl-version",
        el("strong", "", row.title),
        el("span", "sl-sub", fmt(row.updatedAt)),
        el("div", "sl-text", row.content)
      );
      if (restore && !m.locked) {
        item.append(btn("还原此版本", () => {
          if (confirm("用这份历史版本替换当前记忆？当前版本仍可在修订历史中查看。")) restore(index);
        }));
      }
      body.append(item);
    }
    return body;
  });
  return versions;
}
function loadDetail(ctx, details, action, args, current, drawContent) {
  let loaded = false;
  const body = wrap("sl-stack");
  details.append(body);
  async function read() {
    if (loaded || !current()) return;
    loaded = true;
    body.replaceChildren(el("p", "sl-sub", "读取中…"));
    try {
      const data = await ctx.call(action, args);
      if (current()) body.replaceChildren(drawContent(data));
    } catch (error) {
      if (!current()) return;
      loaded = false;
      body.replaceChildren(el("p", "sl-sub", error.message || error), btn("重新读取", read));
    }
  }
  details.ontoggle = () => {
    if (details.open) void read();
  };
}
function backfillActions(m, { editForm, confirmAction, mutate, back, updated = back, checkUpdatedAt = false }) {
  if (m.locked || !unverified(m)) return [];
  return [
    btn("纠正补记", correctBackfill, "sy-primary sl-primary"),
    btn("确认补记", () => confirmAction(
      "补记为正式记忆",
      "只有你已核实当前说法时才应确认，它将不再标为未核实。原说法仍可在修订历史查看。",
      () => mutate("confirmBackfill", { id: m.id, expectedUpdatedAt: m.updatedAt }, updated, "补记已确认为正式记忆。"),
      back
    ))
  ];
  function correctBackfill() {
    const title = input("text", m.title), content = input("textarea", m.content);
    const when = input("datetime-local", beijingFieldValue(m.occurredAt));
    title.maxLength = 256;
    content.maxLength = 16e3;
    content.rows = 6;
    content.required = true;
    const body = label("正文 · 必填", content);
    body.classList.add("sl-wide");
    editForm("纠正补记", [
      el("p", "sl-sub sl-wide", "修改后仍是未核实补记，原说法会保留在修订历史中。"),
      label("标题", title),
      label("发生时间（北京时间，留空表示未知）", when),
      body
    ], () => {
      if (!content.value.trim()) throw Error("正文不能为空");
      const occurredAt = when.value === beijingFieldValue(m.occurredAt) ? m.occurredAt : when.value ? parseBeijingField(when.value) : 0;
      const args = { id: m.id, title: title.value, content: content.value, occurredAt };
      if (checkUpdatedAt) args.expectedUpdatedAt = m.updatedAt;
      void mutate("update", args, updated, "补记已纠正，仍待确认。");
    }, back);
  }
}
var eventHelp = "确认是同一件事时可聚合，允许跨记忆主体、类型；各条原文、来源和可信度独立保留，可撤销。";
var eventAvailable = (m) => ["active", "fuzzy", "conflict"].includes(m.status) || unverified(m);
function eventBlock(left, right, hasChildren) {
  if (left.locked || right.locked) return "条目已锁定；需先解锁才能聚合。";
  if (left.eventRoot || right.eventRoot) return "已有同事件子条归属；如要重新聚合，请先撤销原归属。";
  if (!eventAvailable(left) || !eventAvailable(right)) return "当前记忆状态不可聚合。";
  if (hasChildren(left.id) && hasChildren(right.id)) return "两条均为事件主条，不能直接互为子条。";
  return "";
}
function eventPreview(left, right, { back, merge, hasChildren = () => false }) {
  const panel = wrap("sl-stack");
  const relation = option("事件子条与主条的关系", { supplement: "补充细节", conflict: "说法有矛盾（并列原文）" });
  const cancel = btn("返回详情", back);
  if (hasChildren(right.id)) [left, right] = [right, left];
  function preview() {
    const originals = wrap("sl-event-preview", ...[left, right].map((m, i) => wrap(
      "sl-version",
      el("strong", "", `${i ? "子条" : "主条"}候选 · ${memoTitle(m)}`),
      badge(m),
      el("p", "sl-text", m.content),
      detailInfo(m, false)
    )));
    const controls = wrap("sl-row", cancel);
    const blocked = eventBlock(left, right, hasChildren);
    let swap;
    if (!blocked) {
      if (!hasChildren(left.id)) {
        swap = btn("交换主条和子条", () => {
          [left, right] = [right, left];
          preview()?.focus();
        });
        controls.append(swap);
      }
      controls.append(relation, btn(
        "确认同事件聚合",
        () => merge({ id: left.id, to: right.id, relation: relation.value }),
        "sy-primary sl-primary"
      ));
    }
    panel.replaceChildren(el("p", "sl-sub", [eventHelp, blocked].filter(Boolean).join(" ")), originals, controls);
    return swap;
  }
  preview();
  return { panel, cancel };
}
function createLibraryDetail(ctx, {
  lookup,
  view: view2,
  hasChildren,
  drawer,
  isCurrent,
  mutate,
  confirmAction,
  editForm,
  confirmDelete,
  memoryForm,
  locate
}) {
  function memoryDetail(id, expandReminder = false, focusLink) {
    const m = lookup(id);
    if (!m) return;
    const actions = wrap("sl-row sl-actions"), links = wrap("sl-stack");
    const run = (action, payload = {}, ok) => mutate(action, { id, ...payload }, () => memoryDetail(id), ok);
    const modify = (patch) => run("update", patch);
    actions.append(btn(m.locked ? "解锁" : "锁定", () => modify({ locked: !m.locked })));
    if (!m.locked) {
      if (unverified(m)) {
        const [correct, confirmBackfill] = backfillActions(m, {
          editForm,
          confirmAction,
          mutate,
          back: () => memoryDetail(id)
        });
        actions.prepend(correct);
        actions.append(confirmBackfill);
      } else {
        actions.prepend(btn("编辑", () => memoryForm(m), "sy-primary sl-primary"));
        actions.append(btn(m.pinned ? "取消置顶" : "置顶", () => modify({ pinned: !m.pinned })));
      }
      actions.append(
        btn(m.suppressed ? "允许自动召回" : "禁止自动召回", () => modify({ suppressed: !m.suppressed }))
      );
      if (m.status === "archived") actions.append(btn("恢复", () => run("restore")));
      else actions.append(btn("归档", () => run("archive")));
      if (listed(m)) {
        if (m.kind === "commitment" && !m.done && !unverified(m)) {
          actions.append(
            btn("标记完成", () => run("complete")),
            btn("取消约定", () => confirmAction(
              "取消约定",
              "这会归档约定并停止关联提醒，不是仅取消提醒。",
              () => run("cancel", {}, "已取消约定。"),
              () => memoryDetail(id)
            ))
          );
        }
        if (m.status === "active") actions.append(btn("替代", () => memoryForm(m, true)));
        if (!unverified(m)) {
          const evidence = input("textarea", "", "说明这次确认的新依据");
          evidence.required = true;
          evidence.maxLength = 2e3;
          actions.append(
            btn(
              "确认并强化",
              () => editForm(
                "确认并强化",
                [label("独立确认依据", evidence)],
                () => run("confirm", { evidence: evidence.value }),
                () => memoryDetail(id)
              )
            )
          );
        }
      }
      actions.append(
        btn("永久删除", () => {
          confirmDelete(
            "永久删除记忆",
            `删除「${memoTitle(m)}」及其修订记录和关联？此操作无法撤销。`,
            () => mutate("purge", { id }, null, "已永久删除"),
            () => memoryDetail(id)
          );
        })
      );
    }
    actions.append(btn("在星图中定位", () => locate(id)));
    const previewed = /* @__PURE__ */ new Set();
    let focusPreview;
    for (const edge of view2().edges.filter((e) => e.from === id || e.to === id)) {
      const other = lookup(edge.from === id ? edge.to : edge.from);
      if (!other) continue;
      const row = wrap(
        "sl-row",
        btn(
          (edge.from === id ? "→ " : "← ") + relations[edge.type] + " · " + memoTitle(other),
          () => memoryDetail(other.id)
        )
      );
      if (edge.jobId && edge.reason) row.append(el("span", "sl-sub", `整理连线 · ${edge.reason}`));
      if (edge.type !== "supersedes" && !m.locked && !other.locked)
        row.append(btn("解除", () => mutate("unlink", edge, () => memoryDetail(id), "已解除关联")));
      if (edge.type !== "supersedes" && !previewed.has(other.id)) {
        previewed.add(other.id);
        const sameGroup = (m.eventRoot || id) === (other.eventRoot || other.id);
        const blocked = eventBlock(m, other, hasChildren);
        if (sameGroup) row.append(el("span", "sl-sub", "已在同一事件中"));
        else if (blocked) row.append(el("span", "sl-sub", blocked));
        else {
          const previewButton = btn("预览同事件聚合", () => {
            const preview = eventPreview(m, other, {
              hasChildren,
              back: () => memoryDetail(id, false, other.id),
              merge: (args) => mutate(
                "mergeEvent",
                args,
                () => memoryDetail(id),
                "已聚合，可展开同事件原文或撤销。原有关联不变。"
              )
            });
            drawer("同事件聚合预览", preview.panel);
            preview.cancel.focus();
          });
          if (focusLink === other.id) focusPreview = previewButton;
          row.append(previewButton);
        }
      }
      links.append(row);
    }
    if (!links.childElementCount) links.append(el("p", "sl-sub", "尚无关联记忆。"));
    if (!m.locked) {
      const choices = view2().rows.filter((x) => x.id !== id && !x.locked);
      if (choices.length) {
        const target = option(
          "目标记忆",
          Object.fromEntries(choices.map((x) => [x.id, `${cut(memoTitle(x), 40)} · ${x.id.slice(-5)}`]))
        );
        const type = option(
          "关系类型",
          Object.fromEntries(Object.entries(relations).filter(([k]) => k !== "supersedes"))
        );
        links.append(
          wrap(
            "sl-linker",
            type,
            target,
            btn(
              "添加关联",
              () => mutate(
                "link",
                { from: id, to: target.value, type: type.value, requireNewEdge: true },
                () => memoryDetail(id),
                "已添加关联。"
              )
            )
          )
        );
      }
    }
    const current = () => isCurrent(seq);
    const versions = detailHistory(ctx, m, current, (index) => run("restoreVersion", { index }, "已还原历史版本"));
    const events = m.eventRoot || hasChildren(id) ? el("details", "sl-box") : null;
    events?.append(el("summary", "sl-h", "展开同事件原文"));
    const reminder = m.kind === "commitment" && !unverified(m) ? el("details", "sl-box") : null;
    reminder?.append(el("summary", "sl-h", "会话提醒与截止时间"));
    const seq = drawer(
      "记忆详情",
      ...detailHeader(m),
      actions,
      detailInfo(m),
      ...[events, reminder].filter(Boolean),
      box("关联记忆", el("p", "sl-sub", "普通关联只连接条目，不改正文。" + eventHelp), links),
      versions
    );
    focusPreview?.focus();
    if (events) loadDetail(ctx, events, "eventDetails", { id }, current, (report) => drawEvent(report, id));
    if (reminder) {
      loadDetail(ctx, reminder, "reminderStatus", { id }, current, (report) => drawReminder(report, m));
      reminder.open = expandReminder;
    }
  }
  function drawEvent(report, id) {
    const note = el("p", "sl-sub", "各条的原文、主体、可信度独立保留；矛盾说法并列展示。");
    const rows = wrap("sl-stack", note);
    const main = report.items.find((item) => item.id === report.id);
    if (report.items.length < 2) note.textContent = "这项同事件聚合已不存在，请刷新记忆库。";
    for (const item of report.items) {
      const root = item.id === report.id;
      const role = root ? "事件主条" : item.eventRelation === "conflict" ? "子条 · 说法有矛盾" : "子条 · 补充细节";
      const row = wrap(
        "sl-version",
        el("strong", "", `${role} · ${memoTitle(item)}`),
        badge(item),
        el("p", "sl-sub", `${item.id} · 发生 ${occurred(item)} · 来源：${sourceText(item)}`),
        el("p", "sl-text", item.content)
      );
      if (item.id !== id) row.append(btn("查看条目详情", () => memoryDetail(item.id)));
      if (!root && item.eventVersion && !item.locked && !main?.locked) {
        row.append(btn("撤销同事件聚合", () => confirmAction(
          "撤销同事件聚合",
          `将「${memoTitle(item)}」从此事件移出。各条原文和其他关联不变。`,
          () => mutate(
            "unmergeEvent",
            { id: report.id, to: item.id, version: item.eventVersion },
            () => memoryDetail(id),
            "已撤销同事件聚合。"
          ),
          () => memoryDetail(id)
        )));
      }
      rows.append(row);
    }
    return rows;
  }
  function drawReminder(report, m) {
    const rows = wrap(
      "sl-stack",
      el("p", "sl-sub", "按北京时间设置单次会话提醒。入队或会话渲染不代表主人已收到。"),
      el("p", "sl-text", `提醒状态：${reminderState(report.status)}`),
      el("p", "sl-text", `提醒：${formatBeijingTime(report.remindAt, "未设置")}`),
      el("p", "sl-text", `截止：${formatBeijingTime(report.dueAt, "未设置")}`)
    );
    if (report.reason) rows.append(el("p", "sl-sub", reminderReason(report.reason)));
    if (!report.enabled) rows.append(el("p", "sl-sub", "请先在「系统设置」开启会话约定提醒。"));
    const controls = wrap("sl-row");
    const eligible = ["active", "fuzzy"].includes(m.status) && !m.done && !m.locked && !m.backfill && !m.sensitive && !m.localOnly && !m.suppressed && (!m.expiresAt || m.expiresAt > Date.now());
    const exists = !["none", "cancelled"].includes(report.status);
    if (report.enabled && eligible) {
      controls.append(btn(exists ? "修改提醒与截止时间" : "设置提醒", () => reminderForm(m, report), "sy-primary"));
      if (exists) controls.append(btn("稍后提醒", () => reminderForm(m, report, true)));
    } else if (report.enabled) rows.append(el("p", "sl-sub", "当前约定的状态或保护设置不允许安排提醒。"));
    if (["scheduled", "queued"].includes(report.status) && !m.locked) {
      controls.append(btn("取消提醒", () => confirmAction(
        "取消提醒",
        "仅停止这项会话提醒，不会取消或完成待办约定。",
        () => mutate(
          "cancelReminder",
          { id: m.id, version: report.version },
          () => memoryDetail(m.id, true),
          "提醒已取消，约定不变。"
        ),
        () => memoryDetail(m.id, true)
      )));
    }
    if (controls.childElementCount) rows.append(controls);
    rows.append(el("p", "sl-sub", "提醒历史可在「操作日志」查看。"));
    return rows;
  }
  function reminderForm(m, report, snooze = false) {
    const future = Math.max(Date.now(), report.remindAt ?? 0) + 36e5;
    const initial = !snooze && report.remindAt;
    const remindAt = input("datetime-local", beijingFieldValue(initial || future, true));
    const dueAt = input("datetime-local", beijingFieldValue(report.dueAt, true));
    remindAt.step = dueAt.step = "1";
    const originalReminder = remindAt.value;
    const originalDeadline = dueAt.value;
    remindAt.required = true;
    const fields = [
      el("p", "sl-sub sl-wide", "使用北京时间。会话提醒只安排一次，不是系统闹钟。"),
      label("提醒时间（北京时间）", remindAt),
      label("截止时间（北京时间，可留空）", dueAt)
    ];
    editForm(snooze ? "稍后提醒" : "设置会话提醒", fields, () => {
      const time2 = initial && remindAt.value === originalReminder ? initial : parseBeijingField(remindAt.value, true);
      if (time2 <= Date.now()) throw Error("提醒时间应晚于现在。");
      if (snooze && time2 <= report.remindAt) throw Error("延期后的提醒时间应晚于原提醒。");
      const args = { id: m.id, remindAt: time2, version: report.version };
      if (dueAt.value !== originalDeadline) {
        args.dueAt = dueAt.value ? parseBeijingField(dueAt.value, true) : null;
      }
      const deadline = Object.hasOwn(args, "dueAt") ? args.dueAt : report.dueAt;
      if (deadline !== null && deadline !== void 0 && time2 > deadline)
        throw Error("提醒不能晚于截止时间，请同步修改截止时间。");
      void mutate(
        snooze ? "snoozeReminder" : "setReminder",
        args,
        () => memoryDetail(m.id, true),
        `已排程：${formatBeijingTime(time2)}（北京时间）。`
      );
    }, () => memoryDetail(m.id, true));
  }
  return memoryDetail;
}

// ui/quality.js
var groups = [
  ["duplicates", "疑似重复", "归并仅用于同主体、同类型的重复记忆。跨主体的同一件事请使用「同事件聚合」。"],
  ["conflicts", "矛盾与待核实", "明确标记与本地猜测分开显示；时间变化、不同场景都可能解释差异。"],
  ["attribution", "主体归属", "可能有说话人或归属混淆，请结合证据核对。不会自动更改归属。"],
  ["sources", "来源与证据", "缺少标注或证据摘录不等于信息失实；可在记忆库补充。"]
];
var time = (ts) => {
  const value = formatBeijingTime(ts, "");
  return value ? `${value}（北京时间）` : "未标注";
};
var anchors = (m) => [m.id, subjects[m.subject], kinds[m.kind], tiers[m.tier], states[m.status]].filter(Boolean).join(" · ");
var name = (m) => m.title || m.id;
var candidateLabel = { same: "疑似同一事件", related: "建议关联", next: "建议后续（从早到晚）" };
var candidateLimit = 5;
function record(m, label2) {
  const plain = (title, value) => {
    const p = el("p", "", value || "未填写");
    p.style.whiteSpace = "pre-wrap";
    return wrap("sa-row", el("strong", "", title), p);
  };
  const flags = Object.entries(protections).filter(([key]) => m[key]).map(([, label3]) => label3);
  return wrap(
    "sa-list",
    el("strong", "", `${label2} · ${name(m)}`),
    hint(anchors(m)),
    hint(
      `发生 ${time(m.occurredAt)}${m.expiresAt ? " · 到期 " + time(m.expiresAt) : ""} · ${trustLabel(m)}`
    ),
    hint(
      `保护：${flags.join("、") || "无"}${m.kind === "commitment" ? " · " + (m.done ? "已完成" : "未完成") : ""}`
    ),
    hint(`标签：${m.tags?.join("、") || "无"}`),
    plain("正文", m.content),
    plain("摘要", m.summary),
    plain("来源", sourceText(m)),
    plain("来源渠道", m.provider),
    plain("证据摘录", m.evidence),
    plain("最近一次确认依据", m.lastEvidence)
  );
}
function mountQuality(ctx) {
  const page = el("section", "sa-page"), head = el("header", "sa-head"), feedback = el("div", "sa-status");
  const overview = el("dl", "sa-stats"), coverage = hint(""), reviewRows = el("div", "sa-list"), history = el("div", "sa-list"), candidates = el("div", "sa-list"), candidateRows = el("div", "sa-list"), linkReceipt = el("div", "sa-list");
  const sections = /* @__PURE__ */ new Map();
  let dead = false, busy = false, full = false, historyOffset = 0, queueDirty = false;
  const inactive = () => dead || ctx.signal?.aborted;
  const detail = memoryDrawer(inactive);
  feedback.setAttribute("role", "status");
  feedback.hidden = true;
  function tell(text = "", error = false) {
    if (!inactive()) {
      feedback.hidden = !text;
      feedback.textContent = text;
      feedback.dataset.error = String(error);
    }
  }
  async function task(fn) {
    if (busy || inactive()) return;
    busy = true;
    page.setAttribute("aria-busy", "true");
    tell("正在处理…");
    try {
      const message = await fn();
      tell(message);
    } catch (e) {
      tell(e?.message || "操作未完成，请刷新重试。", true);
    } finally {
      busy = false;
      page.removeAttribute("aria-busy");
    }
  }
  function card(title, description, list) {
    const heading = el("h3", "", title);
    const box2 = el("section", "sy-card");
    box2.append(wrap("sa-title", heading), wrap("sa-body", hint(description), list));
    page.append(box2);
    return heading;
  }
  function refresh(complete) {
    void task(async () => {
      tell(complete ? "正在完整扫描，请稍候…" : "正在快速检查…");
      await load(0, complete);
      return "本地检查已更新。";
    });
  }
  head.append(
    wrap("", el("h2", "", "记忆质量"), hint("本地规则只提供线索，不调用模型或外部服务，不自动删改。")),
    wrap("sa-bar", button("快速检查", () => refresh(false)), button("完整扫描", () => refresh(true), true))
  );
  page.append(head, feedback, overview, coverage);
  const readQueue = button("读取待整理清单", () => void task(loadReviewQueue));
  card(
    "待整理清单",
    "每组最多列出 20 项。可直接查看原文；未核实的补记可在详情中纠正或确认，并查看修订历史。",
    wrap("sa-list", wrap("sa-bar", readQueue), reviewRows)
  );
  const findCandidates = button("查找候选关联", () => void task(() => loadCandidates()), true);
  candidates.append(
    wrap("sa-bar", findCandidates),
    candidateRows,
    linkReceipt
  );
  card(
    "候选关联",
    "跨记忆主体和类型查找线索，使用本地文本与已有向量，不请求外部服务或自动修改。主题相同不等于同一事件。普通关联只连接条目；已关联的同事件也可从记忆详情发起聚合。主体为「主人」的记忆不是主人档案字段。",
    candidates
  );
  for (const [key, label2, note] of groups) {
    const list = el("div", "sa-list"), title = card(label2, note, list);
    sections.set(key, { list, title, label: label2 });
  }
  card(
    "归并记录与撤销",
    "可撤销本库中仍匹配的归并。备份包含记忆、原有关系和版本，不包含本面板的撤销流水。",
    history
  );
  page.append(detail.dialog);
  ctx.root.append(page);
  detail.dialog.onclose = () => {
    if (!queueDirty || inactive()) return;
    queueDirty = false;
    readQueue.focus({ preventScroll: true });
    void task(loadReviewQueue);
  };
  async function loadReviewQueue() {
    const openGroups = new Set([...reviewRows.querySelectorAll("details[open]")].map((item) => item.dataset.group));
    reviewRows.replaceChildren(hint("正在读取待整理清单…"));
    try {
      const groups2 = await ctx.call("reviewQueue", {});
      if (inactive()) return;
      reviewRows.replaceChildren(...groups2.map((group) => {
        const details = el("details", "sa-row");
        details.dataset.group = group.label;
        details.open = openGroups.has(group.label) || group.label === "待确认与冲突" && group.count > 0;
        details.append(el("summary", "", `${group.label} · ${group.count}`));
        if (group.scanned != null) {
          details.append(hint(`已检查 ${group.scanned} 条活跃或模糊记忆。`));
          if (group.nearScanned < group.scanned)
            details.append(hint(`近似比较覆盖 ${group.nearScanned} 条，可使用上方「完整扫描」检查其余条目。`));
          else if (group.truncated) details.append(hint("可在「完整扫描」结果中翻页查看疑似重复。"));
        }
        if (group.count > group.items.length)
          details.append(hint(`仅显示前 ${group.items.length} 项。`));
        for (const row of group.items) {
          const item = wrap("sa-row", el("strong", "", row.title || row.id), hint(row.id));
          const ids = row.from && row.to ? [row.from, row.to] : [row.id];
          const actions = ids.filter((id) => /^M[a-f0-9]{16}$/.test(id)).map((id, index) => {
            const open = button(ids.length === 1 ? "查看记忆详情" : `查看条目 ${index + 1}`, () => void task(async () => {
              const m = await ctx.call("qualityInspect", { id });
              if (!inactive() && m) reviewDetail(m);
            }));
            return open;
          });
          item.append(wrap("sa-bar", ...actions));
          details.append(item);
        }
        if (!group.count) details.append(hint("暂无待处理事项。"));
        return details;
      }));
      if (!groups2.length) reviewRows.append(hint("暂无待处理事项。"));
    } catch (error) {
      if (!inactive()) reviewRows.replaceChildren(hint("未能读取待整理清单，请重试。"));
      throw error;
    }
  }
  function reviewDetail(m) {
    const { dialog, show, tell: tellDetail, editForm, confirmAction, isCurrent } = detail;
    const back = () => reviewDetail(m);
    const actions = backfillActions(m, {
      editForm,
      confirmAction,
      mutate,
      back,
      updated: reviewDetail,
      checkUpdatedAt: true
    });
    const history2 = detailHistory(ctx, m, () => isCurrent(seq));
    const seq = show("记忆详情", ...detailHeader(m), wrap("sl-row", ...actions), detailInfo(m), history2);
    async function mutate(action, args, after, message) {
      if (dialog.inert || inactive()) return;
      const trigger = document.activeElement;
      dialog.inert = true;
      dialog.setAttribute("aria-busy", "true");
      try {
        const next = await ctx.call(action, args);
        if (inactive()) return;
        queueDirty = true;
        after(next);
        tellDetail(message);
      } catch (error) {
        if (!inactive()) tellDetail(error.message || "未保存，请重试。", true);
      } finally {
        dialog.inert = false;
        dialog.removeAttribute("aria-busy");
        if (!inactive()) {
          const focus = dialog.contains(trigger) ? trigger : dialog.querySelector("button");
          focus?.focus({ preventScroll: true });
        }
      }
    }
  }
  async function loadCandidates(offset = 0, snapshot) {
    let data;
    try {
      data = await ctx.call("relationCandidates", { offset, snapshot, limit: candidateLimit });
    } catch (error) {
      if (!inactive()) candidateRows.replaceChildren(hint("请重新查找候选关联。"));
      throw error;
    }
    if (inactive()) return;
    const { items, total, next, semanticCount } = data;
    const move = (target) => void task(() => loadCandidates(target, data.snapshot));
    const nav = wrap("sa-bar");
    if (offset) nav.append(button("上一页候选关联", () => move(Math.max(0, offset - candidateLimit))));
    if (items.length) nav.append(hint(`第 ${offset + 1}～${offset + items.length} 对，共 ${total} 对`));
    if (next != null) nav.append(button("下一页候选关联", () => move(next)));
    candidateRows.replaceChildren(hint(semanticCount ? `本地文本结合已有向量 · ${semanticCount} 条记忆有可用语义向量。` : "仅使用本地文本 · 没有可用的同模型语义向量。"));
    if (items.length) candidateRows.append(nav, ...items.map(drawCandidate));
    else candidateRows.append(hint("本次未发现候选关联。"));
  }
  async function candidateChanged(message) {
    if (inactive()) return;
    candidateRows.replaceChildren(hint("候选关联已失效，正在重新查找…"));
    try {
      await loadCandidates();
    } catch {
      if (!inactive()) candidateRows.replaceChildren(hint("未能更新候选。请重新查找。"));
      return message + " 请重新查找候选。";
    }
    return message;
  }
  function drawCandidate(item) {
    const { from, to, type, reasons, fromTitle, toTitle } = item;
    const details = el("details", "sa-row"), panel = el("div", "sa-body");
    const pair = { from, to };
    const controls = wrap("sa-bar");
    const preview = button(type === "same" ? "预览同事件聚合" : "查看候选原文", () => void task(async () => {
      const action = type === "same" ? "eventDetails" : "qualityInspect";
      const ids = [from, to];
      const data = await Promise.all(ids.map((id) => ctx.call(action, { id })));
      if (inactive()) return;
      const docs = type === "same" ? data.map((event, i) => event.items.find((m) => m.id === ids[i])) : data;
      if (docs.some((m) => !m)) throw Error("候选条目已变更，请重新查找。");
      const groups2 = new Set(type === "same" ? data.filter((event) => event.items.length > 1).map((event) => event.id) : []);
      drawPreview(...docs, (id) => groups2.has(id));
      panel.querySelector("button")?.focus();
    }), type === "same");
    const ignore = button("忽略这一对", () => {
      question("之后的候选扫描将跳过这一对；这不会删除记忆或改变已有关系。", "确认忽略", async () => {
        await ctx.call("ignoreRelation", pair);
        const message = await candidateChanged("已忽略这一对。");
        if (!inactive()) findCandidates.focus({ preventScroll: true });
        return message;
      });
    });
    ignore.title = "仅从后续候选中隐藏这一对；不会删除或更改记忆。";
    controls.append(preview);
    if (type === "related" || type === "next") {
      const label2 = type === "next" ? "建立后续" : "建立关联";
      controls.append(button(label2, () => question(
        type === "next" ? `确认建立 ${from} → ${to} 的后续关系，不改正文？` : "确认建立关联，不改正文？",
        "确认" + label2,
        async () => {
          const edge = await ctx.call("link", { ...pair, type, requireNew: true });
          const message = await candidateChanged("已" + label2 + "。");
          if (!inactive()) drawLinkReceipt(edge, { ...pair, type });
          return message;
        }
      ), true));
    }
    controls.append(ignore);
    const arrow = type === "next" ? " → " : " ↔ ";
    details.append(
      el("summary", "", `${candidateLabel[type]} · ${fromTitle || from}${arrow}${toTitle || to}`),
      hint(`${from}${arrow}${to}`),
      el("strong", "", "为什么推荐这对？"),
      ...reasons.length ? [el("ul", "sa-reasons")] : [hint("本次未提供具体理由，请先核对原文。")],
      hint("这些理由只提示两条可能有关，不代表任何一条已被证实。"),
      controls,
      panel
    );
    details.querySelector(".sa-reasons")?.append(...reasons.map((reason) => el("li", "", reason)));
    return details;
    function reset() {
      panel.replaceChildren();
      controls.hidden = false;
      preview.focus();
    }
    function question(message, label2, run) {
      controls.hidden = true;
      const cancel = button("取消", reset);
      panel.replaceChildren(wrap(
        "sa-confirm",
        el("span", "", message),
        cancel,
        button(label2, () => void task(run), true)
      ));
      cancel.focus();
    }
    function drawPreview(main, child, hasChildren) {
      controls.hidden = true;
      if (type !== "same") {
        panel.replaceChildren(
          wrap("sa-grid", record(main, "条目 1"), record(child, "条目 2")),
          wrap("sa-bar", button("收起候选原文", reset))
        );
        return;
      }
      const preview2 = eventPreview(main, child, {
        hasChildren,
        back: reset,
        merge: (args) => void task(async () => {
          await ctx.call("mergeEvent", args);
          return candidateChanged("已聚合，可在记忆详情中展开原文或撤销。");
        })
      });
      preview2.cancel.textContent = "收起候选原文";
      panel.replaceChildren(preview2.panel);
    }
  }
  function drawLinkReceipt(edge, pair) {
    const receipt = wrap("sa-bar", hint(`已建立${relations[pair.type]}：${pair.from} → ${pair.to}`));
    if (edge?.version != null) {
      receipt.append(button("撤销本次关联", () => void task(async () => {
        await ctx.call("unlink", { ...pair, version: edge.version });
        if (!inactive()) receipt.replaceChildren(hint(`已撤销：${pair.from} → ${pair.to}`));
        return candidateChanged("已撤销本次关联。");
      })));
    }
    linkReceipt.prepend(receipt);
  }
  function drawFinding(group, item) {
    const d = el("details", "sa-row"), panel = el("div", "sa-body");
    const caption = item.rows.map(name).join(" ↔ ");
    d.append(
      el("summary", "", `${item.score ? item.score + "% · " : ""}${caption}`),
      hint(group === "conflicts" ? (item.explicit ? "已有标记 · " : "疑似 · ") + item.reason : item.reason)
    );
    if (item.expected)
      d.append(hint(`当前：${subjects[item.rows[0].subject]} · 建议核对：${subjects[item.expected]}`));
    for (const m of item.rows) d.append(hint(`${anchors(m)} · 来源：${sourceText(m)}`));
    if (item.blocked) d.append(hint(item.blocked));
    let controls;
    function reset() {
      panel.replaceChildren();
      controls.hidden = false;
      controls.firstElementChild.focus();
    }
    const inspect = button(
      "查看正文和来源",
      () => void task(async () => {
        const docs = await Promise.all(item.rows.map((m) => ctx.call("qualityInspect", { id: m.id })));
        if (inactive()) return;
        panel.replaceChildren(
          wrap(docs.length > 1 ? "sa-grid" : "sa-body", ...docs.map((m, i) => record(m, `条目 ${i + 1}`))),
          wrap("sa-bar", button("收起正文", reset), ...mergeButtons())
        );
        controls.hidden = true;
        panel.querySelector("button").focus();
      })
    );
    const mergeButtons = () => group === "duplicates" && !item.blocked ? [button("预览归并", () => void task(() => openPreview(item.rows[0].id, item.rows[1].id)), true)] : [];
    controls = wrap("sa-bar", inspect, ...mergeButtons());
    d.append(controls, panel);
    return d;
    async function openPreview(keepId, duplicateId) {
      const p = await ctx.call("qualityPreview", { keepId, duplicateId });
      if (inactive()) return;
      const match = el(
        "p",
        "sa-note",
        `相似度 ${p.score}%（不代表可信度）。不拼接或改写正文；重复条目将标为「已替代」，可在归并记录中撤销。请核对两条原文。`
      );
      const edges = el("details", "sa-row");
      edges.append(el("summary", "", `保留 ${p.edgeCount} 条原有关联，新增 1 条替代关系`));
      edges.append(hint(`新增：${p.adds.from} → ${p.adds.to}（替代）`));
      for (const e of p.edges) edges.append(hint(`${e.from} → ${e.to}（${relations[e.type] ?? e.type}）`));
      if (p.edgeCount > p.edges.length)
        edges.append(hint(`仅预览前 ${p.edges.length} 条；其余原关系同样保留。`));
      const cancel = button("取消归并", reset);
      const swap = button("交换主条目", () => void task(() => openPreview(duplicateId, keepId)));
      const confirm2 = button(
        "确认归并",
        () => void task(async () => {
          await ctx.call("qualityMerge", { token: p.token, confirm: true });
          if (inactive()) return;
          panel.replaceChildren(hint("已归并；可在归并记录中撤销。"));
          try {
            await load(0);
          } catch {
            throw Error("已归并，但列表未能更新。请刷新查看归并记录。");
          }
          return "已归并：原正文与原有关系均保留。";
        }),
        true
      );
      controls.hidden = true;
      panel.replaceChildren(
        match,
        wrap("sa-grid", record(p.keep, "保留为主条目"), record(p.duplicate, "退为历史的原条目")),
        edges,
        wrap("sa-bar", cancel, swap, confirm2)
      );
      cancel.focus();
    }
  }
  function renderReport(r) {
    const stat = (key, value) => {
      const d = wrap("sa-stat", el("dt", "", key), el("dd", "", value));
      return d;
    };
    overview.replaceChildren(
      stat("已检查", r.scanned),
      ...groups.map(([key, label2]) => stat(label2, r.totals[key]))
    );
    const remaining = r.scanned - r.nearScanned;
    const range = r.complete ? `近似比较已覆盖全部 ${r.nearScanned} 条。` : `近似比较仅覆盖最近入库的 ${r.nearScanned} 条，还有 ${remaining} 条未做近似比较。可选择「完整扫描」。`;
    coverage.textContent = `已核对 ${r.scanned} 条未归档且未被替代的记忆，包括全文一致性、主体、来源和冲突。${range}相似度仅供参考。`;
    for (const [key, section] of sections) {
      const items = r[key], count = r.totals[key];
      section.title.textContent = `${section.label} · ${count}`;
      section.list.replaceChildren(...items.map((item) => drawFinding(key, item)));
      if (!count) section.list.append(hint("本次检查范围内未发现这类线索。"));
      else if (key === "duplicates" && (r.offset || r.next !== null)) {
        const move = (offset) => void task(() => load(historyOffset, full, offset, r.snapshot));
        const nav = wrap("sa-bar");
        if (r.offset) nav.append(button("上一页疑似重复", () => move(Math.max(0, r.offset - r.pageSize))));
        nav.append(hint(`第 ${r.offset + 1}～${r.offset + items.length} 对，共 ${count} 对`));
        if (r.next !== null) nav.append(button("下一页疑似重复", () => move(r.next)));
        section.list.prepend(nav);
      } else if (count > items.length) section.list.append(hint(`展示前 ${items.length} 条。`));
    }
  }
  function drawHistory(data, offset) {
    historyOffset = offset;
    history.replaceChildren();
    if (!data.items.length) history.append(hint("暂无归并记录。"));
    for (const row of data.items) {
      const line = wrap(
        "sa-row",
        el("strong", "", `${name(row.keep)} ← ${name(row.duplicate)}`),
        hint(`${time(row.mergedAt)} · ${row.keep.id} ← ${row.duplicate.id}`)
      );
      if (row.restoredAt) line.append(hint(`已撤销 · ${time(row.restoredAt)}`));
      else if (row.blocked) line.append(hint(row.blocked));
      else {
        const begin = button("撤销归并", () => {
          begin.hidden = true;
          ask.hidden = false;
          cancel.focus();
        });
        const cancel = button("取消", () => {
          ask.hidden = true;
          begin.hidden = false;
          begin.focus();
        });
        const yes = button(
          "确认撤销归并",
          () => void task(async () => {
            await ctx.call("qualityRestore", { id: row.id, confirm: true });
            if (inactive()) return;
            ask.replaceChildren(hint("归并已撤销。"));
            try {
              await load(historyOffset);
            } catch {
              throw Error("已撤销，但列表未能更新。请刷新查看。");
            }
            return "归并已撤销，原条目已退出替代状态。";
          }),
          true
        );
        const ask = wrap(
          "sa-confirm",
          el("span", "", "撤销将恢复原条目，并移除本次新增的替代关系（如仍存在）；不修改主条目。"),
          cancel,
          yes
        );
        ask.hidden = true;
        line.append(wrap("sa-bar", begin, ask));
      }
      history.append(line);
    }
    if (offset || data.next !== null)
      history.append(
        wrap(
          "sa-bar",
          ...offset ? [button("上一页归并记录", () => void task(() => loadHistory(Math.max(0, offset - 25))))] : [],
          ...data.next !== null ? [button("下一页归并记录", () => void task(() => loadHistory(data.next)))] : []
        )
      );
  }
  async function loadHistory(offset) {
    const data = await ctx.call("qualityHistory", { offset });
    if (!inactive()) drawHistory(data, offset);
  }
  async function load(offset, complete = full, pairOffset = 0, snapshot) {
    const [r, log] = await Promise.all([
      ctx.call("qualityScan", { full: complete, offset: pairOffset, snapshot, cooperative: true }),
      ctx.call("qualityHistory", { offset })
    ]);
    if (!inactive()) {
      if (pairOffset && !r.duplicates.length) return load(offset, complete);
      full = complete;
      renderReport(r);
      drawHistory(log, offset);
    }
  }
  function dispose() {
    if (dead) return;
    dead = true;
    ctx.signal?.removeEventListener("abort", dispose);
    detail.close();
    page.remove();
  }
  ctx.signal?.addEventListener("abort", dispose, { once: true });
  if (ctx.signal?.aborted) dispose();
  else void task(() => load(0));
  return { dispose };
}

// ui/avatar.js
var avatarSize = 128;
var avatarLimit = 4 * 1024 * 1024;
var avatarPrefix = "data:image/png;base64,";
var pngSignature = [137, 80, 78, 71, 13, 10, 26, 10];
function rasterInfo(bytes) {
  const n = bytes.length;
  if (n > avatarLimit) return null;
  if (n >= 33 && pngSignature.every((b, i2) => bytes[i2] === b) && bytes[8] === 0 && bytes[9] === 0 && bytes[10] === 0 && bytes[11] === 13 && bytes[12] === 73 && bytes[13] === 72 && bytes[14] === 68 && bytes[15] === 82) {
    const view2 = new DataView(bytes.buffer, bytes.byteOffset, n);
    return { mime: "image/png", width: view2.getUint32(16), height: view2.getUint32(20) };
  }
  if (n < 4 || bytes[0] !== 255 || bytes[1] !== 216) return null;
  const frames = /* @__PURE__ */ new Set([192, 193, 194, 195, 197, 198, 199, 201, 202, 203, 205, 206, 207]);
  let i = 2;
  while (i < n) {
    if (bytes[i++] !== 255) return null;
    while (bytes[i] === 255) i++;
    const marker = bytes[i++];
    if (marker === 218 || marker === 217 || marker === 0 || i + 2 > n) return null;
    if (marker === 1 || marker >= 208 && marker <= 215) continue;
    const length = bytes[i] * 256 + bytes[i + 1];
    if (length < 2 || i + length > n) return null;
    if (frames.has(marker))
      return length >= 8 ? {
        mime: "image/jpeg",
        width: bytes[i + 5] * 256 + bytes[i + 6],
        height: bytes[i + 3] * 256 + bytes[i + 4]
      } : null;
    i += length;
  }
  return null;
}
function readAvatar(preferences, subject) {
  const value = preferences.read(`avatar.${subject}`);
  if (typeof value !== "string" || value.length > 12e4 || !value.startsWith(avatarPrefix)) return "";
  const binary = value.slice(avatarPrefix.length);
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(binary) || binary.length % 4 || binary.length < 44) return "";
  try {
    const header = Uint8Array.from(atob(binary.slice(0, 44)), (s) => s.charCodeAt(0)), info = rasterInfo(header);
    return info?.mime === "image/png" && info.width === avatarSize && info.height === avatarSize ? value : "";
  } catch {
    return "";
  }
}
async function encodeAvatar(file) {
  if (!file || file.size > avatarLimit) throw Error("请选择不超过 4 MB 的 PNG 或 JPEG 图片。");
  const bytes = new Uint8Array(await file.arrayBuffer()), info = rasterInfo(bytes);
  if (!info?.width || !info.height || info.width > 4096 || info.height > 4096 || info.width * info.height > 12e6)
    throw Error("仅接受尺寸合适的 PNG 或 JPEG 图片（边长最多 4096 像素，总像素不超过 1200 万）。");
  let image;
  try {
    image = await createImageBitmap(new Blob([bytes], { type: info.mime }));
  } catch {
    throw Error("无法读取这张图片，请尝试其他本地图片。");
  }
  try {
    const canvas = el("canvas");
    canvas.width = canvas.height = avatarSize;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw Error("当前面板无法处理图片。");
    const edge = Math.min(image.width, image.height);
    ctx.drawImage(
      image,
      (image.width - edge) / 2,
      (image.height - edge) / 2,
      edge,
      edge,
      0,
      0,
      avatarSize,
      avatarSize
    );
    const result = canvas.toDataURL("image/png");
    if (!result.startsWith(avatarPrefix) || result.length > 12e4) throw Error("图片无法转换为本地头像。");
    return result;
  } finally {
    image.close();
  }
}
function avatarEditor(preferences, subject, onChange = () => {
}, inactive = () => false) {
  const area = wrap("sl-avatar"), preview = wrap("sl-avatar-preview"), status = el("p", "sl-sub");
  status.setAttribute("role", "status");
  const upload = input("file");
  upload.removeAttribute("placeholder");
  upload.accept = "image/png,image/jpeg,.png,.jpg,.jpeg";
  const clear = btn("移除本地头像", () => {
    const saved = preferences.write(`avatar.${subject}`, null);
    draw();
    onChange();
    status.textContent = saved ? "已移除本地头像。" : "已在当前面板移除头像，未能更新设备存储。";
  });
  const describe = el(
    "p",
    "sl-sub",
    "仅在当前设备和档案显示。请选择本地 PNG 或 JPEG（最多 4 MB），不上传，也不随档案导出。"
  );
  let processing = false;
  function draw() {
    const url = readAvatar(preferences, subject);
    if (url) {
      const img = el("img");
      img.alt = "";
      img.src = url;
      preview.replaceChildren(img);
    } else preview.replaceChildren(el("span", "", subject === "owner" ? "你" : "我"));
    upload.disabled = processing;
    clear.disabled = processing || !url;
    clear.dataset.avatarDisabled = String(clear.disabled);
    upload.dataset.avatarDisabled = String(upload.disabled);
  }
  upload.onchange = async () => {
    const file = upload.files?.item(0);
    upload.value = "";
    if (!file || processing) return;
    processing = true;
    draw();
    status.textContent = "正在处理本地图片…";
    try {
      const png = await encodeAvatar(file);
      if (inactive() || !area.isConnected) return;
      const saved = preferences.write(`avatar.${subject}`, png);
      onChange();
      status.textContent = saved ? "已保存本地头像。" : "设备存储不可用，头像仅在当前面板显示。";
    } catch (e) {
      if (!inactive()) status.textContent = String(e.message || e);
    } finally {
      processing = false;
      if (!inactive()) draw();
    }
  };
  area.append(
    preview,
    wrap(
      "sl-avatar-fields",
      el("h4", "sl-h", subject === "owner" ? "主人核心头像" : "自身核心头像"),
      describe,
      label("选择本地头像", upload),
      clear,
      status
    )
  );
  draw();
  return area;
}

// ui/motion.js
var modes = { static: "静态", gentle: "柔和", immersive: "沉浸" };
var initialScopes = /* @__PURE__ */ new WeakSet();
var svgNS = "http://www.w3.org/2000/svg";
var presenceDuration = 300;
var maxPresence = 24;
var tau = 2 * Math.PI;
function orbitTrack(cx, cy, rx, ry, period) {
  const arc = rx === ry ? null : [0];
  if (arc) {
    const steps = 128;
    let x = rx, y = 0;
    for (let i = 1; i <= steps; i++) {
      const angle = tau * i / steps, nextX = rx * Math.cos(angle), nextY = ry * Math.sin(angle);
      arc.push(arc[i - 1] + Math.hypot(nextX - x, nextY - y));
      x = nextX;
      y = nextY;
    }
  }
  return { cx, cy, rx, ry, period, arc };
}
function orbitPoint({ track, phase, spin }, elapsed = 0) {
  const { cx, cy, rx, ry, period, arc } = track;
  let fraction = ((phase + elapsed / period) % 1 + 1) % 1;
  if (arc) {
    let lo = 0, hi = arc.length - 1;
    const target = fraction * arc[hi];
    while (hi - lo > 1) {
      const mid = lo + hi >> 1;
      if (arc[mid] <= target) lo = mid;
      else hi = mid;
    }
    fraction = (lo + (target - arc[lo]) / (arc[hi] - arc[lo])) / (arc.length - 1);
  }
  const angle = fraction * tau;
  const x = cx + rx * Math.cos(angle), y = cy + ry * Math.sin(angle);
  if (!spin) return [x, y];
  const turn = spin.angle + tau * (elapsed % 18e4) / 18e4;
  return [x + spin.radius * Math.cos(turn), y + spin.radius * Math.sin(turn)];
}
function modeFor(preference, reduced, nodes, edges, orbital) {
  if (reduced || preference === "static") return "static";
  if (orbital) return nodes > 100 || edges > 240 ? "orbit" : preference;
  if (nodes > 160 || edges > 380) return "static";
  if (nodes > 84 || edges > 200) return "light";
  return preference;
}
function placeEdges(edges, position = (node) => node) {
  for (const { a, b, el: el2 } of edges) {
    const p = position(a), q = position(b);
    const dx = q.x - p.x, dy = q.y - p.y, d = Math.hypot(dx, dy) || 1;
    const ux = dx / d, uy = dy / d;
    el2.setAttribute("x1", p.x + ux * a.radius);
    el2.setAttribute("y1", p.y + uy * a.radius);
    el2.setAttribute("x2", q.x - ux * (b.radius + 2));
    el2.setAttribute("y2", q.y - uy * (b.radius + 2));
  }
}
function phaseFor(id) {
  let seed = 0;
  for (const ch of id) seed = Math.imul(seed, 31) + ch.codePointAt(0) >>> 0;
  return seed % 1021 / 1021;
}
function mountMotion({
  graph,
  bar: bar2,
  plot,
  field: field2,
  nodes,
  cores,
  links,
  connections,
  place,
  paintLabels,
  scope,
  persistentLinks,
  dragging,
  previous
}) {
  const doc = plot.ownerDocument;
  const win = doc.defaultView;
  const reduced = win.matchMedia?.("(prefers-reduced-motion: reduce)");
  const stored = scope?.read?.("motion");
  let preference = Object.hasOwn(modes, stored) ? stored : "gentle";
  let effective, disposed = false, selected = false, pointer = null;
  let inView = !win.IntersectionObserver, frame = null, last = null, nextPaint = 0, elapsed = 0, placed = false;
  let observer, layer, glows = [], flows = [], entry = [], presence = null, canPresent = true;
  const listeners = [];
  const steadyEdges = () => (persistentLinks ?? links.length) + connections.length;
  const watch = (target, name2, fn, options) => {
    if (!target?.addEventListener) return;
    target.addEventListener(name2, fn, options);
    listeners.push(() => target.removeEventListener(name2, fn, options));
  };
  const control = doc.createElement("div");
  control.className = "sl-motion-controls";
  const label2 = doc.createElement("label");
  const select = doc.createElement("select");
  select.className = "sy-input sl-input";
  select.setAttribute("aria-label", "星图动效");
  for (const [value, text] of Object.entries(modes)) {
    const option2 = doc.createElement("option");
    option2.value = value;
    option2.textContent = text;
    select.append(option2);
  }
  select.value = preference;
  const status = doc.createElement("span");
  status.className = "sl-sub";
  status.setAttribute("role", "status");
  label2.append("星图动效", select);
  control.append(label2, status);
  (graph.querySelector(".sl-graph-note") || bar2).append(control);
  const stars = nodes.map((node) => ({
    node,
    id: node.m.id,
    phase: phaseFor(node.m.id),
    x: node.x,
    y: node.y
  }));
  const points = new Map(stars.map((s) => [s.node, s]));
  const orbital = nodes.some((node) => node.orbit);
  const initially = scope && typeof scope === "object" && !initialScopes.has(scope);
  if (initially) initialScopes.add(scope);
  const incoming = previous?.scope === scope ? previous?.stars : null;
  const orbitStart = incoming && orbital ? previous.elapsed ?? 0 : 0;
  const arrivals = incoming ? stars.filter((s) => !incoming.has(s.id)) : initially ? stars : [];
  const present = incoming && new Set(stars.map((s) => s.id));
  const departures = incoming ? [...incoming].filter(([id]) => !present.has(id)).slice(0, maxPresence) : [];
  function svg(tag, cls, attrs = {}) {
    const el2 = doc.createElementNS(svgNS, tag);
    el2.setAttribute("class", cls);
    for (const [name2, value] of Object.entries(attrs)) el2.setAttribute(name2, value);
    return el2;
  }
  function ensureLayer() {
    if (!layer) {
      layer = svg("g", "sl-motion-layer", { "aria-hidden": "true", "pointer-events": "none" });
      field2.insertBefore(layer, nodes[0]?.el || cores[0]?.el || null);
    }
    return layer;
  }
  function configureFlow() {
    const count = Math.min(8, connections.length);
    for (let i = 0; i < count; i++) {
      const edge = connections[Math.floor(i * connections.length / count)];
      const dot = svg("circle", "sl-motion-flow", { r: 2.25, opacity: 0 });
      ensureLayer().append(dot);
      flows.push({ edge, dot, phase: i * 0.618 % 1, speed: 4200 + i * 240 });
    }
    for (const core of cores) {
      const glow = svg("circle", "sl-motion-glow", {
        r: core.radius + 4,
        "aria-hidden": "true",
        "pointer-events": "none"
      });
      core.el.prepend(glow);
      glows.push(glow);
    }
  }
  function clearPresence() {
    for (const el2 of entry) el2.classList.remove("sl-motion-enter");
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
      node.el.classList.add("sl-motion-enter");
      entry.push(node.el);
    }
    if (!departures.length) return;
    presence = svg("g", "sl-motion-exits");
    for (const [, { x, y, radius }] of departures)
      presence.append(svg("circle", "sl-motion-exit", { cx: x, cy: y, r: radius }));
    ensureLayer().append(presence);
  }
  function stopFrame() {
    if (frame !== null) win.cancelAnimationFrame(frame);
    frame = null;
    last = null;
  }
  const hasGeometry = () => effective === "gentle" || effective === "immersive" || effective === "orbit";
  let restoredFocus;
  function blocksMotion() {
    if (disposed || doc.hidden || !inView || !plot.isConnected || selected || pointer !== null || dragging?.())
      return true;
    const focus = plot.getRootNode()?.activeElement;
    return focus !== restoredFocus && plot.contains(focus) && focus?.matches(":focus-visible");
  }
  function sync() {
    if (disposed) return;
    const paused = effective === "static" || !!blocksMotion();
    const value = String(paused);
    if (graph.dataset.motionPaused !== value) graph.dataset.motionPaused = value;
    if (paused) stopFrame();
    else if (hasGeometry() && (stars.some((s) => !s.node.fixed) || flows.length || presence || canPresent && (arrivals.length || departures.length)) && frame === null) {
      frame = win.requestAnimationFrame(tick);
    }
  }
  function resetProjection() {
    if (placed) place();
    placed = false;
  }
  function configure() {
    const next = modeFor(preference, reduced?.matches, nodes.length, steadyEdges(), orbital);
    status.textContent = preference === "static" ? "" : reduced?.matches ? "跟随系统「减少动态效果」" : next === "static" ? "节点或连线较多，已停用动效" : next === "orbit" ? "星图较密，已简化装饰，保留旋转" : next === "light" ? "节点或连线较多，仅保留呼吸效果" : "";
    if (effective !== next) {
      stopFrame();
      if (!orbital) resetProjection();
      clearPresence();
      for (const glow of glows) glow.remove();
      layer?.remove();
      layer = null;
      flows = [];
      glows = [];
      effective = next;
      graph.dataset.motionEffective = next;
      if (next === "immersive") configureFlow();
    }
    sync();
  }
  function position(node) {
    const star = points.get(node);
    return placed && star && !node.fixed && node.x === star.baseX && node.y === star.baseY ? star : node;
  }
  function projectVisuals(settle = false) {
    const amplitude = (effective === "immersive" ? 5 : 2.7) * Math.min(1, elapsed / 350);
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
        const angle = elapsed * (7e-4 + phase * 25e-5) + phase * tau;
        star.x = node.x + amplitude * 0.72 * Math.sin(angle);
        star.y = node.y + amplitude * Math.cos(angle * 0.83 + phase * 3);
      }
      node.el.setAttribute("transform", `translate(${star.x.toFixed(2)} ${star.y.toFixed(2)})`);
    }
    placeEdges(connections, position);
    placeEdges(links, position);
    for (const { edge, dot, phase, speed } of flows) {
      if (edge.el.classList.contains("sl-wash")) {
        dot.setAttribute("opacity", 0);
        continue;
      }
      const p = points.get(edge.a) || edge.a, q = points.get(edge.b) || edge.b;
      const distance = Math.hypot(q.x - p.x, q.y - p.y);
      const span = distance - edge.a.radius - edge.b.radius - 2;
      if (span < 14) {
        dot.setAttribute("opacity", 0);
        continue;
      }
      const progress = (phase + elapsed / speed) % 1;
      const t = (edge.a.radius + span * progress) / distance;
      dot.setAttribute("cx", p.x + (q.x - p.x) * t);
      dot.setAttribute("cy", p.y + (q.y - p.y) * t);
      dot.setAttribute("opacity", 0.8 * Math.sin(Math.PI * progress));
    }
    paintLabels?.(position, settle);
  }
  function tick(now) {
    frame = null;
    if (blocksMotion()) {
      sync();
      return;
    }
    const interval = 1e3 / 30;
    if (last === null || now >= nextPaint - 0.5) {
      if (last === null || now - nextPaint >= interval) nextPaint = now;
      nextPaint += interval;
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
  function release(event) {
    if (pointer === event.pointerId) {
      pointer = null;
      sync();
    }
  }
  watch(select, "change", () => {
    if (!Object.hasOwn(modes, select.value)) return;
    preference = select.value;
    scope?.write?.("motion", preference);
    canPresent = false;
    configure();
  });
  watch(
    plot,
    "pointerdown",
    (event) => {
      if (event.button === 0 && pointer === null) {
        pointer = event.pointerId;
        sync();
      }
    },
    true
  );
  for (const event of ["pointerup", "pointercancel", "lostpointercapture"]) watch(plot, event, release);
  watch(win, "pointerup", release);
  watch(win, "pointercancel", release);
  watch(win, "blur", () => {
    pointer = null;
    sync();
  });
  watch(plot, "focusin", sync);
  watch(plot, "focusout", () => {
    restoredFocus = null;
    queueMicrotask(sync);
  });
  watch(reduced, "change", () => {
    canPresent = false;
    configure();
  });
  watch(doc, "visibilitychange", sync);
  if (win.IntersectionObserver) {
    observer = new win.IntersectionObserver(
      ([item]) => {
        inView = item.isIntersecting && item.intersectionRatio >= 0.01;
        sync();
      },
      { threshold: 0.01 }
    );
    observer.observe(plot);
  } else queueMicrotask(sync);
  for (const { node, phase } of stars) node.el.style.setProperty("--sl-motion-phase", `${-phase * 3700}ms`);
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
        )
      };
    }
    disposed = true;
    stopFrame();
    observer?.disconnect();
    for (const remove of listeners) remove();
    clearPresence();
    resetProjection();
    for (const { node } of stars) node.el.style.removeProperty("--sl-motion-phase");
    for (const glow of glows) glow.remove();
    layer?.remove();
    control.remove();
    delete graph.dataset.motionPaused;
    delete graph.dataset.motionEffective;
    return snapshot;
  }
  return Object.assign(dispose, {
    animating: () => frame !== null,
    position,
    selectStar(value) {
      if (selected && !value) restoredFocus = plot.getRootNode()?.activeElement;
      selected = value;
      sync();
    },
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
    }
  });
}

// ui/graph-layout.js
var graphWidth = 960;
var graphHeight = 540;
var graphCap = 200;
var clamp = (n, min, max) => Math.max(min, Math.min(max, n));
var memorySubject = (m) => m.subject === "owner" || m.subject === "shared" ? m.subject : "self";
var storedPoint = (point) => Array.isArray(point) && point.length === 2 && point.every(Number.isFinite);
function graphPreview(targets, ranked, position, matrix, cursor, focused) {
  const distances = /* @__PURE__ */ new Map();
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
  const near = ranked.filter((node) => distances.has(node) || active?.star === node);
  near.sort((a, b) => (distances.get(a) ?? -1) - (distances.get(b) ?? -1));
  if (near.length > 5) near.length = 5;
  return { nearest, near };
}
function boundNode(x, y, pad = 0) {
  return [clamp(x, 34 - pad, graphWidth - 34 + pad), clamp(y, 28 - pad, graphHeight - 43 + pad)];
}
function parseGraphLayout(raw) {
  let state;
  try {
    state = typeof raw === "string" && raw.length <= 6e4 ? JSON.parse(raw) : null;
  } catch {
    state = null;
  }
  const viewport = state?.viewport;
  const pad = Number.isFinite(state?.pad) ? clamp(state.pad, 0, 1400) : 0;
  const points = /* @__PURE__ */ new Map();
  if (Array.isArray(state?.points))
    for (const entry of state.points.slice(-1200)) {
      if (!Array.isArray(entry) || entry.length !== 2) continue;
      const [id, point] = entry;
      if (typeof id === "string" && /^M[a-f0-9]{16}$/.test(id) && storedPoint(point))
        points.set(id, boundNode(...point, pad));
    }
  return {
    scale: Number.isFinite(viewport?.scale) ? clamp(viewport.scale, 0.35, 5) : 1,
    x: Number.isFinite(viewport?.x) ? clamp(viewport.x, -graphWidth * 5 - pad * 5, graphWidth + pad * 5) : 0,
    y: Number.isFinite(viewport?.y) ? clamp(viewport.y, -graphHeight * 5 - pad * 5, graphHeight + pad * 5) : 0,
    ...pad ? { pad } : {},
    points
  };
}
var dated = (n) => Number.isSafeInteger(n) && n > 0 && n <= 864e13;
function graphTimeMarks(rows) {
  return [...new Set(rows.map((m) => m.occurredAt).filter(dated))].sort((a, b) => a - b);
}
function rowsAt(rows, cutoff) {
  return cutoff === null ? rows : rows.filter((m) => dated(m.occurredAt) && m.occurredAt <= cutoff);
}
function capacities(count, shared) {
  const sizes = [];
  while (count > 0) {
    const capacity = shared ? 12 + sizes.length * 2 : 7 + sizes.length * 3;
    sizes.push(Math.min(count, capacity));
    count -= capacity;
  }
  return sizes;
}
var personalRings = [
  [105, 105],
  [73, 73],
  [134, 134],
  [52, 52],
  [160, 160]
];
var sharedRings = [
  [400, 210],
  [374, 184],
  [425, 225],
  [350, 161],
  [440, 226]
];
function constellations(pool, edges, points) {
  const adj = /* @__PURE__ */ new Map();
  for (const { from, to } of edges) {
    if (from === to || !pool.has(from) || !pool.has(to) || points.has(from) || points.has(to)) continue;
    for (const [a, b] of [[from, to], [to, from]]) {
      if (!adj.has(a)) adj.set(a, /* @__PURE__ */ new Set());
      adj.get(a).add(b);
    }
  }
  const used = /* @__PURE__ */ new Set(), clusters = [];
  const order = (a, b) => adj.get(b).size - adj.get(a).size || a.localeCompare(b);
  for (const root of [...adj.keys()].sort(order)) {
    let visit = function(id) {
      if (ids.includes(id) || !queue.includes(id)) return;
      ids.push(id);
      for (const other of [...adj.get(id)].sort(order)) visit(other);
    };
    if (used.has(root)) continue;
    const queue = [root];
    for (let i = 0; i < queue.length && queue.length < 6; i++) {
      for (const id of [...adj.get(queue[i])].sort(order)) {
        if (!used.has(id) && !queue.includes(id)) queue.push(id);
        if (queue.length === 6) break;
      }
    }
    if (queue.length < 2) continue;
    queue.forEach((id) => used.add(id));
    const keys = new Set(queue.map((id) => memorySubject(pool.get(id))));
    const key = keys.size === 1 ? [...keys][0] : "mixed";
    const radius = [0, 0, 24, 30, 36, 41, 48][queue.length];
    const ids = [];
    visit(root);
    clusters.push({ key, ids, radius });
  }
  const byId = /* @__PURE__ */ new Map();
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
function anchor(group, track, phase, orbits) {
  const { ids, radius } = group;
  const turn = [...ids[0]].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 359, 0);
  ids.forEach((id, i) => {
    const angle = turn + 2 * Math.PI * i / ids.length;
    orbits.set(id, {
      track,
      phase,
      cluster: ids[0],
      spin: { radius, angle }
    });
  });
}
var spanOf = (item) => 2 * item.radius + 54;
function spreadRing(items, length) {
  const groups2 = items.filter((item) => item.radius);
  if (groups2.length < 2 || groups2.length === items.length) return items;
  const singles = items.filter((item) => !item.radius);
  const ordered = [];
  const stride = length / groups2.length;
  let used = 0, cursor = 0;
  for (const [i, group] of groups2.entries()) {
    ordered.push(group);
    used += spanOf(group);
    const next = groups2[(i + 1) % groups2.length];
    const target = (i + 1) * stride + groups2[0].radius - next.radius;
    while (cursor < singles.length && used + spanOf(singles[cursor]) / 2 <= target) {
      used += spanOf(singles[cursor]);
      ordered.push(singles[cursor++]);
    }
  }
  return ordered.concat(singles.slice(cursor));
}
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
function graphLayout(rows, edges, { focus = "", connected = false, points = /* @__PURE__ */ new Map(), orbitRows = rows } = {}) {
  const sid = new Set(rows.map((m) => m.id));
  const graphEdges = edges.filter((e) => sid.has(e.from) && sid.has(e.to));
  const neighbors = /* @__PURE__ */ new Map();
  for (const { from, to } of graphEdges) {
    if (!neighbors.has(from)) neighbors.set(from, /* @__PURE__ */ new Set());
    if (!neighbors.has(to)) neighbors.set(to, /* @__PURE__ */ new Set());
    neighbors.get(from).add(to);
    neighbors.get(to).add(from);
  }
  const near = neighbors.get(focus) || /* @__PURE__ */ new Set();
  const score = (m) => m.id === focus ? 100 : near.has(m.id) ? 50 : m.pinned ? 4 : m.tier === "precious" ? 3 : m.tier === "important" ? 2 : 1;
  const pool = rows.filter((m) => !connected || neighbors.has(m.id));
  const included = pool.sort((a, b) => score(b) - score(a)).slice(0, graphCap);
  const cores = [
    { key: "self", x: 285, y: 270, radius: 31 },
    { key: "owner", x: 675, y: 270, radius: 31 }
  ];
  const orbitPool = new Map(included.map((m) => [m.id, m]));
  for (const m of orbitRows) {
    if (orbitPool.size >= graphCap) break;
    orbitPool.set(m.id, m);
  }
  const dense = orbitPool.size > 32;
  const groups2 = { self: [], owner: [], shared: [] }, orbits = /* @__PURE__ */ new Map();
  const { clusters, used } = constellations(orbitPool, edges, points);
  const clustered = clusters.length > 0;
  for (const m of orbitPool.values()) if (!used.has(m.id)) groups2[memorySubject(m)].push(m.id);
  const sizes = Object.fromEntries(Object.entries(groups2).map(([key, ids]) => [key, capacities(ids.length, key === "shared")]));
  const rank = (id) => {
    const m = orbitPool.get(id);
    return m.pinned ? 4 : m.tier === "precious" ? 3 : m.tier === "important" ? 2 : 1;
  };
  const mixed = clusters.find((c) => c.key === "mixed");
  function itemsFor(key) {
    const singles = groups2[key].slice().sort().map((id) => ({ ids: [id], radius: 0 }));
    const sets = clusters.filter((c) => c !== mixed && (c.key === key || key === "shared" && c.key === "mixed"));
    const items = [];
    for (let i = 0; i < Math.max(singles.length, sets.length); i++) {
      if (sets[i]) items.push(sets[i]);
      if (singles[i]) items.push(singles[i]);
    }
    const priority = (item) => Math.max(...item.ids.map(rank));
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
  const major = separation + personal + (clustered ? 90 : 62);
  let minor = personal + (clustered ? 90 : 72);
  while (major ** 2 - minor ** 2 > separation * major && minor * Math.sqrt(1 - separation ** 2 / (major ** 2 - minor ** 2)) < personal + (clustered ? 78 : 42)) minor += 4;
  let halfWidth = graphWidth / 2, halfHeight = graphHeight / 2;
  if (dense || clustered) {
    cores[0].x = graphWidth / 2 - separation;
    cores[1].x = graphWidth / 2 + separation;
  }
  if (clustered) {
    for (const { core, layers } of local)
      assignLayers(layers, core.x, core.y, 115, 115, 145e3, orbits);
    if (mixed) anchor(mixed, orbitTrack(480, 270, 30, 56, 112e3), 0.13, orbits);
    const outer = pack(itemsFor("shared"), major, minor);
    assignLayers(outer, 480, 270, major, minor, 21e4, orbits);
    const last = outer.at(-1);
    const margin = last ? last.step + last.radius + 38 : 0;
    halfWidth = Math.max(halfWidth, separation + personal + 46, last ? major + margin : 0);
    halfHeight = Math.max(halfHeight, personal + 46, last ? minor + margin : 0);
  }
  if (!clustered) for (const [key, ids] of Object.entries(groups2)) {
    if (!ids.length) continue;
    ids.sort();
    const shared = key === "shared", owner = key === "owner";
    const { x, y } = shared ? { x: graphWidth / 2, y: graphHeight / 2 } : cores[owner ? 1 : 0];
    if (dense) {
      let first = 0;
      sizes[key].forEach((count, i) => {
        const rx = shared ? major + 44 * i : 105 + 40 * i;
        const ry = shared ? minor + 34 * i : rx;
        halfWidth = Math.max(halfWidth, Math.abs(x - graphWidth / 2) + rx + 42);
        halfHeight = Math.max(halfHeight, ry + 46);
        const track = orbitTrack(x, y, rx, ry, shared ? 21e4 : owner ? 145e3 : 132e3);
        const start2 = (shared ? 0.025 : owner ? 0.82 : 0.59) + i * 0.381966;
        for (let slot = 0; slot < count; slot++) {
          orbits.set(ids[first++], { phase: start2 + slot / count, track });
        }
      });
      continue;
    }
    const rings = shared ? sharedRings : personalRings;
    const perRing = shared ? 9 : 7, layers = Math.min(rings.length, Math.ceil(ids.length / perRing));
    const slots = Math.ceil(ids.length / layers), period = shared ? 21e4 : owner ? 145e3 : 132e3;
    const tracks = rings.slice(0, layers).map(([rx, ry]) => orbitTrack(x, y, rx, ry, period));
    ids.forEach((id, i) => {
      const offset = i / layers;
      const phase = offset / slots + (shared ? 0.025 : owner ? 0.82 : 0.59);
      orbits.set(id, { phase, track: tracks[i % layers] });
    });
  }
  const nodes = included.map((m) => {
    const key = memorySubject(m), orbit = orbits.get(m.id), baseRadius = m.tier === "precious" ? 13 : m.tier === "important" ? 11 : 8, radius = dense ? baseRadius - 2 : baseRadius - 1;
    const point = points.get(m.id), fixed = storedPoint(point);
    const [x, y] = fixed ? boundNode(...point, 1400) : orbitPoint(orbit);
    if (fixed) {
      halfWidth = Math.max(halfWidth, Math.abs(x - graphWidth / 2) + 34);
      halfHeight = Math.max(halfHeight, Math.abs(y - graphHeight / 2) + 28);
    }
    return { m, key, radius, x, y, fixed, orbit };
  });
  const index = new Map(nodes.map((n) => [n.m.id, n]));
  const possible = graphEdges.filter((e) => index.has(e.from) && index.has(e.to));
  const connections = (focus ? possible.sort(
    (a, b) => Number(b.from === focus || b.to === focus) - Number(a.from === focus || a.to === focus)
  ) : possible).slice(0, 900).map((e) => ({ ...e, a: index.get(e.from), b: index.get(e.to) }));
  const bounds = { dx: halfWidth - graphWidth / 2, dy: halfHeight - graphHeight / 2 };
  return { bounds, cores, nodes, index, connections, poolSize: pool.length, relationCount: possible.length };
}
function graphHighlight(nodes, connections, active) {
  const ids = /* @__PURE__ */ new Set(), cores = /* @__PURE__ */ new Set();
  if (!active) return { ids, cores };
  if (active.core) {
    cores.add(active.core);
    for (const n of nodes) if (n.key === active.core || n.key === "shared") ids.add(n.m.id);
  } else {
    ids.add(active.id);
    for (const e of connections) {
      if (e.from === active.id) ids.add(e.to);
      if (e.to === active.id) ids.add(e.from);
    }
    for (const n of nodes)
      if (ids.has(n.m.id)) {
        if (n.key !== "owner") cores.add("self");
        if (n.key !== "self") cores.add("owner");
      }
  }
  return { ids, cores };
}

// ui/constellation.js
function graphLabels(nodes, cores, { dx: padX, dy: padY }) {
  const all = [...nodes, ...cores];
  for (const n of all) {
    const size = n.m ? 14 : 17;
    const width = Array.from(n.m ? memoTitle(n.m) : n.key).reduce(
      (sum, ch) => sum + (/^[\u0020-\u007e]$/.test(ch) ? 0.58 : 1) * size,
      0
    );
    n.captionBox = { left: -width / 2 - 3, right: width / 2 + 3, top: -size - 1, bottom: 5 };
  }
  function measure(changed, reset) {
    for (const n of changed) {
      if (reset) n.shortBox = n.fullBox = null;
      const key = n.near ? "fullBox" : "shortBox";
      if (n[key]) {
        n.captionBox = n[key];
        continue;
      }
      const { caption } = n;
      const box2 = caption.getBBox();
      if (!(box2.width > 0 && box2.height > 0)) continue;
      const x = Number(caption.getAttribute("x")), y = Number(caption.getAttribute("y"));
      n.captionBox = n[key] = {
        left: box2.x - x - 3,
        right: box2.x + box2.width - x + 3,
        top: box2.y - y - 3,
        bottom: box2.y + box2.height - y + 3
      };
    }
  }
  const rectangle = (box2, x, y) => ({
    left: x + box2.left,
    right: x + box2.right,
    top: y + box2.top,
    bottom: y + box2.bottom
  });
  const intersects = (a, b, gap) => a.left < b.right + gap && a.right > b.left - gap && a.top < b.bottom + gap && a.bottom > b.top - gap;
  const occupied = all.map((n) => ({ n, x: 0, y: 0, r: 0 }));
  function paint(position, ordered, settle, remaining) {
    const reserved = cores.map((c) => rectangle(c.captionBox, c.x, c.y + 51));
    for (const point of occupied) {
      const n = point.n, pos = position(n);
      point.x = pos.x;
      point.y = pos.y;
      point.r = n.radius + (n.emphasis ? 9 : n.m?.tier === "precious" ? 4 : 0) + 3;
    }
    for (const n of ordered) {
      let fits = function(slot) {
        if (!options[slot]) return false;
        const [dx, dy] = options[slot];
        rect = rectangle(b, x + dx, y + dy);
        if (rect.left < 4 - padX || rect.top < 4 - padY || rect.right > graphWidth + padX - 4 || rect.bottom > graphHeight + padY - 4)
          return false;
        if (reserved.some((other) => intersects(rect, other, gap))) return false;
        for (const p of occupied) {
          const radius = p.r + gap;
          if (p.y <= rect.top - radius || p.y >= rect.bottom + radius || p.n === n) continue;
          const dx2 = Math.max(rect.left - p.x, 0, p.x - rect.right);
          const dy2 = Math.max(rect.top - p.y, 0, p.y - rect.bottom);
          if (dx2 * dx2 + dy2 * dy2 < radius * radius) return false;
        }
        return true;
      };
      if (!n.near && remaining <= 0) {
        if (n.labelVisible !== false) n.caption.setAttribute("visibility", "hidden");
        n.labelVisible = false;
        continue;
      }
      const { x, y } = position(n), b = n.captionBox, r = n.radius + (n.emphasis ? 9 : n.m.tier === "precious" ? 4 : 0) + 6;
      const midY = -(b.top + b.bottom) / 2;
      const down = [0, r - b.top], up = [0, -r - b.bottom], right = [r - b.left, midY], left = [-r - b.right, midY];
      const options = [
        down,
        up,
        right,
        left,
        [right[0] * 0.7, down[1]],
        [left[0] * 0.7, down[1]],
        [right[0] * 0.7, up[1]],
        [left[0] * 0.7, up[1]]
      ];
      const primary = n.near && n === ordered[0];
      if (primary) {
        const step = (b.bottom - b.top) * 0.65;
        for (const d of [step, -step, 2 * step, -2 * step]) {
          options.push([right[0], midY + d], [left[0], midY + d]);
          options.push([d, down[1]], [d, up[1]]);
        }
      }
      const previous = n.labelSlot, gap = n.labelVisible ? 1 : 5;
      let next = -1, rect;
      if (fits(previous)) next = previous;
      else
        for (let i = 0; i < options.length; i++)
          if (i !== previous && fits(i)) {
            next = i;
            break;
          }
      if (primary && next < 0) {
        next = options.findIndex(([dx, dy]) => {
          rect = rectangle(b, x + dx, y + dy);
          return rect.left >= 4 - padX && rect.right <= graphWidth + padX - 4 && rect.top >= 4 - padY && rect.bottom <= graphHeight + padY - 4 && !reserved.some((other) => intersects(rect, other, gap));
        });
      }
      if (next < 0) n.labelReady = 0;
      else if (next === n.labelCandidate) n.labelReady = (n.labelReady ?? 0) + 1;
      else n.labelReady = 1;
      n.labelCandidate = next;
      const visible = next >= 0 && (n.near || settle || n.labelVisible || n.labelReady >= 12);
      if (visible) {
        if (!n.near) remaining--;
        reserved.push(rect);
        if (previous !== next || n.caption.getAttribute("x") !== String(options[next][0]) || n.caption.getAttribute("y") !== String(options[next][1])) {
          n.caption.setAttribute("x", options[next][0]);
          n.caption.setAttribute("y", options[next][1]);
        }
        n.labelSlot = next;
      }
      if (n.labelVisible !== visible) n.caption.setAttribute("visibility", visible ? "visible" : "hidden");
      n.labelVisible = visible;
    }
  }
  return { paint, measure };
}
function constellation(rows, edges, view2, focus, open, refocus, enterGraph, ownerName, showCore, saveLayout, time2, preferences, previous) {
  const width = graphWidth, height = graphHeight;
  const { bounds, cores, nodes, index, connections, poolSize, relationCount } = graphLayout(rows, edges, {
    ...view2,
    focus,
    orbitRows: time2.allRows
  });
  const graph = wrap("sl-graph"), bar2 = wrap("sl-row sl-graphbar"), stage = wrap("sl-stage");
  const legend = wrap(
    "sl-row sl-legend",
    el("span", "", "○ 普通"),
    el("span", "", "● 重要"),
    el("span", "", "◎ 珍贵"),
    el("span", "", "→ 方向关系"),
    el("span", "", "┄ 重要、珍贵归属常显，普通归属悬停查看")
  );
  const tooltip = el("div", "sl-tooltip");
  tooltip.hidden = true;
  const counter = el("span", "sl-sub"), layoutStatus = el("span", "sl-sub sl-layout-status");
  layoutStatus.setAttribute("role", "status");
  const [connected, checkLinked] = check("仅看有关联的记忆", view2.connected);
  checkLinked.onchange = () => {
    view2.connected = checkLinked.checked;
    refocus(focus, checkLinked.matches(":focus-visible") ? "linked" : void 0);
  };
  const svg = (tag, attrs = {}) => {
    const n = document.createElementNS("http://www.w3.org/2000/svg", tag);
    for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
    return n;
  };
  const { dx, dy } = bounds;
  const viewBox = [-dx, -dy, width + 2 * dx, height + 2 * dy].join(" ");
  const plot = svg("svg", { viewBox, role: "group", "aria-label": "记忆星图" }), field2 = svg("g");
  const markerId = "sl-arrow-" + Math.random().toString(36).slice(2);
  const defs = svg("defs"), arrow = svg("marker", {
    id: markerId,
    viewBox: "0 0 10 10",
    refX: 9,
    refY: 5,
    markerWidth: 6,
    markerHeight: 6,
    orient: "auto"
  });
  arrow.append(svg("path", { d: "M0 0L10 5L0 10Z", fill: "currentColor" }));
  defs.append(arrow);
  plot.append(defs, field2);
  const links = [], membership = svg("g", { "aria-hidden": "true", "pointer-events": "none" });
  field2.append(membership);
  const permanent = (b) => b.m.tier === "important" || b.m.tier === "precious";
  function addLink(a, b, temp) {
    const el2 = svg("line", {
      class: temp ? "sl-belongs sl-temp" : "sl-belongs",
      "stroke-dasharray": "5 5",
      stroke: "currentColor"
    });
    membership.append(el2);
    links.push({ a, b, el: el2 });
  }
  for (const a of cores) for (const b of nodes) {
    if (permanent(b) && (b.key === a.key || b.key === "shared")) addLink(a, b);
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
          if (permanent(b) || target.id && target.id !== b.m.id) continue;
          if (b.key !== a.key && b.key !== "shared") continue;
          addLink(a, b, true);
        }
      }
    }
    motion.linksChanged();
  }
  for (const e of connections) {
    e.el = svg("line", { class: `sl-edge sl-edge-${e.type}` });
    const cluster = e.a.orbit.cluster;
    if ((cluster || e.b.orbit.cluster) && cluster !== e.b.orbit.cluster) e.el.classList.add("sl-bridge");
    const label2 = svg("title");
    label2.textContent = relations[e.type] || "关联记忆";
    e.el.append(label2);
    if (["cause", "next", "supersedes"].includes(e.type))
      e.el.setAttribute("marker-end", `url(#${markerId})`);
    field2.append(e.el);
  }
  const camera = { scale: view2.scale, x: view2.x, y: view2.y }, focal = index.get(focus);
  if (focal) Object.assign(camera, { scale: 1, x: width / 2 - focal.x, y: height / 2 - focal.y });
  const ranked = [...nodes].sort((a, b) => Number(b === focal) - Number(a === focal) || Number(!!b.m.pinned) - Number(!!a.m.pinned) || b.radius - a.radius || (b.m.strength ?? 1) - (a.m.strength ?? 1));
  const expansion = Math.max(1 + 2 * dx / width, 1 + 2 * dy / height);
  let labelScale;
  let ready = false, budget;
  const labels = graphLabels(nodes, cores, bounds);
  function project() {
    if (labelScale !== camera.scale) {
      labelScale = camera.scale;
      const base = nodes.length <= 32 ? nodes.length : 20;
      budget = labelScale < 1 ? Math.max(8, Math.round(base * labelScale ** 1.5)) : Math.round(base + (nodes.length - base) * Math.min(1, labelScale - 1));
      const size = 12 * expansion / Math.sqrt(Math.max(1, labelScale));
      ranked.forEach((n) => {
        n.caption.style.fontSize = size + "px";
        dirty = true;
      });
    }
    field2.setAttribute("transform", `translate(${camera.x} ${camera.y}) scale(${camera.scale})`);
    if (ready) preview(motion.position, true);
  }
  function place() {
    for (const n of nodes) n.el.setAttribute("transform", `translate(${n.x} ${n.y})`);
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
    camera.x = x + (camera.x - x) * camera.scale / old;
    camera.y = y + (camera.y - y) * camera.scale / old;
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
    const active = focal ? { id: focus } : focused;
    const { ids, cores: lit } = graphHighlight(nodes, connections, active);
    function tint(node, on, primary = false) {
      node.classList.toggle("sl-wash", !!active && !on);
      node.classList.toggle("sl-lit", !!active && on);
      node.classList.toggle("sl-emphasis", primary);
    }
    for (const n of nodes) tint(n.el, ids.has(n.m.id), active?.id === n.m.id);
    for (const c of cores) tint(c.el, lit.has(c.key), active?.core === c.key);
    for (const { a, b, el: el2 } of links) tint(el2, lit.has(a.key) && ids.has(b.m.id));
    for (const e of connections)
      tint(
        e.el,
        active?.core ? ids.has(e.from) && ids.has(e.to) : e.from === active?.id || e.to === active?.id
      );
    const target = hovered || focused;
    const tip = target?.core && target.tip;
    tooltip.textContent = tip || "";
    tooltip.hidden = !tip;
  }
  let cursor, dirty = true, pointerChanged = false;
  const changed = [];
  function preview(position, settle = true) {
    settle ||= pointerChanged;
    pointerChanged = false;
    changed.length = 0;
    const matrix = cursor || focused ? field2.getScreenCTM() : null;
    const scale = matrix ? Math.hypot(matrix.a, matrix.b) : 1;
    const pointer = drag || click || time2.dialog?.open ? null : cursor;
    const { nearest, near } = graphPreview(targets, ranked, position, matrix, pointer, focused);
    if (hovered !== nearest) {
      hovered = nearest;
      highlight();
    }
    const active = hovered || focused;
    for (const n of ranked) {
      const close = near.includes(n);
      if (close !== n.near) {
        n.near = close;
        n.el.classList.toggle("sl-near", close);
        n.caption.textContent = close ? n.target.tip : n.shortTitle;
        changed.push(n);
      }
    }
    if (plot.isConnected && (dirty || changed.length)) {
      labels.measure(dirty ? targets : changed, dirty);
      dirty = false;
    }
    labels.paint(position, near.length ? near.concat(ranked.filter((n) => !n.near)) : ranked, settle, budget);
    if (!active?.core) return;
    const { x, y } = position(active.star);
    const rect = stage.getBoundingClientRect();
    const left = matrix.a * x + matrix.e - rect.left - tooltip.offsetWidth / 2;
    const top = matrix.d * y + matrix.f - rect.top;
    const gap = active.star.radius * scale + 10;
    tooltip.style.left = clamp(left, 4, rect.width - tooltip.offsetWidth - 6) + "px";
    tooltip.style.top = clamp(
      top > tooltip.offsetHeight + gap ? top - tooltip.offsetHeight - gap : top + gap,
      4,
      rect.height - tooltip.offsetHeight - 6
    ) + "px";
  }
  const targets = [...nodes, ...cores];
  plot.onpointerleave = () => {
    cursor = null;
    preview(motion.position);
  };
  function interaction(node, target, star) {
    star.target = target;
    target.star = star;
    node.onfocus = () => {
      if (node.matches(":focus-visible")) {
        focused = target;
        highlight();
        preview(motion.position);
      }
    };
    node.onblur = () => {
      if (focused === target) {
        focused = null;
        highlight();
        preview(motion.position, true);
      }
    };
  }
  for (const n of nodes) {
    const { m, radius } = n, special = m.id === focus;
    n.emphasis = special;
    const node = n.el = svg("g", {
      class: "sl-node",
      tabindex: 0,
      role: "button",
      "aria-label": memoTitle(m)
    });
    if (radius < 8) {
      node.append(svg("rect", { x: -8, y: -8, width: 16, height: 16, rx: 8, fill: "transparent" }));
    }
    if (special) node.append(svg("circle", { r: radius + 9, class: "sl-halo" }));
    if (m.tier === "precious") node.append(svg("circle", { r: radius + 4 }));
    const shape = svg("circle", { r: radius });
    if (m.tier === "important") shape.classList.add("sl-solid");
    if (!listed(m)) shape.setAttribute("stroke-dasharray", "3 3");
    if (m.status === "fuzzy" || m.status === "faded") shape.setAttribute("opacity", ".55");
    node.append(shape);
    n.caption = svg("text", { class: "sl-caption", "aria-hidden": "true" });
    n.shortTitle = cut(memoTitle(m), nodes.length > 24 ? 6 : 11);
    n.caption.textContent = n.shortTitle;
    node.append(n.caption);
    if (m.pinned) {
      const pin = svg("text", { y: -radius - 6, "text-anchor": "middle", "pointer-events": "none" });
      pin.textContent = "★";
      node.append(pin);
    }
    interaction(node, { id: m.id, tip: memoTitle(m) }, n);
    node.onkeydown = (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        e.shiftKey ? refocus(m.id, "node") : inspect(m);
      }
    };
    node.onpointerdown = (e) => begin(e, n);
    field2.append(node);
  }
  for (const c of cores) {
    const self = c.key === "self", name2 = self ? "自己" : ownerName, desc = self ? "自身记忆与共同经历" : "主人档案 · " + name2;
    const g = c.el = svg("g", {
      class: `sl-node sl-core sl-core-${c.key}`,
      role: "button",
      tabindex: 0,
      transform: `translate(${c.x} ${c.y})`,
      "aria-label": desc
    });
    const text = c.caption = svg("text", { class: "sl-caption", y: 51 });
    text.textContent = cut(name2, 10);
    const icon = svg("text", { class: "sl-core-symbol", y: 8 });
    icon.textContent = self ? "我" : "你";
    g.append(
      svg("circle", { r: c.radius, class: "sl-core-rim" }),
      svg("circle", { r: 25, class: "sl-core-disc" }),
      icon
    );
    const avatar = readAvatar(preferences, c.key);
    if (avatar) {
      const clip = svg("clipPath", { id: `${markerId}-${c.key}` });
      clip.append(svg("circle", { r: 24 }));
      defs.append(clip);
      g.append(
        svg("image", {
          x: -24,
          y: -24,
          width: 48,
          height: 48,
          href: avatar,
          "clip-path": `url(#${markerId}-${c.key})`,
          "pointer-events": "none"
        })
      );
    }
    g.append(text);
    interaction(g, { core: c.key, tip: desc }, c);
    g.onpointerdown = (e) => e.stopPropagation();
    const inspectCore = () => showCore(c.key, rows);
    g.onclick = inspectCore;
    g.onkeydown = (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        inspectCore();
      }
    };
    field2.append(g);
  }
  function inspect(m) {
    motion.selectStar(true);
    cursor = null;
    preview(motion.position);
    try {
      open(m);
    } finally {
      if (!time2.dialog?.open) motion.selectStar(false);
    }
  }
  function resume() {
    if (time2.dialog.open) return;
    focused = hovered = cursor = null;
    highlight();
    preview(motion.position, true);
    motion.selectStar(false);
  }
  function begin(e, node) {
    if (e.button !== 0 || drag) return;
    e.stopPropagation();
    const { x, y } = node ? motion.position(node) : camera;
    drag = {
      node,
      pointer: e.pointerId,
      from: at(e),
      clientX: e.clientX,
      clientY: e.clientY,
      x,
      y,
      base: node && [node.x, node.y, node.fixed],
      moved: false
    };
    plot.setPointerCapture(e.pointerId);
  }
  plot.onpointerdown = (e) => {
    const matrix = field2.getScreenCTM();
    let nearest = null, best = e.pointerType === "touch" ? 14 : 8;
    if (matrix) for (const n of nodes) {
      const { x, y } = motion.position(n);
      const distance = Math.hypot(matrix.a * x + matrix.e - e.clientX, matrix.d * y + matrix.f - e.clientY);
      if (distance < best) {
        nearest = n;
        best = distance;
      }
    }
    begin(e, nearest);
  };
  plot.onpointermove = (e) => {
    if (e.pointerType !== "touch") {
      cursor = { x: e.clientX, y: e.clientY };
      pointerChanged = true;
      if (!motion.animating()) preview(motion.position);
    }
    if (!drag || drag.pointer !== e.pointerId) return;
    const p = at(e), dx2 = p.x - drag.from.x, dy2 = p.y - drag.from.y;
    const threshold = e.pointerType === "touch" ? 9 : 5;
    if (Math.hypot(e.clientX - drag.clientX, e.clientY - drag.clientY) > threshold) drag.moved = true;
    if (!drag.moved) return;
    if (drag.node) {
      const node = drag.node;
      let [x, y] = boundNode(drag.x + dx2 / camera.scale, drag.y + dy2 / camera.scale, Math.max(bounds.dx, bounds.dy));
      x = clamp(x, 34 - bounds.dx, width - 34 + bounds.dx);
      y = clamp(y, 28 - bounds.dy, height - 28 + bounds.dy);
      for (const c of cores) {
        const ox = x - c.x, oy = y - c.y, d = Math.hypot(ox, oy), minDistance = c.radius + node.radius + 5;
        if (d < minDistance) {
          x = c.x + (d ? ox / d : 1) * minDistance;
          y = c.y + (d ? oy / d : 0) * minDistance;
        }
      }
      [node.x, node.y, node.fixed] = [x, y, true];
      motion.refresh();
    } else {
      camera.x = drag.x + dx2;
      camera.y = drag.y + dy2;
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
      view2.points.delete(node.m.id);
      view2.pad = Math.max(view2.pad || 0, bounds.dx, bounds.dy);
      view2.points.set(node.m.id, [node.x, node.y]);
      if (view2.points.size > 1200) view2.points.delete(view2.points.keys().next().value);
      layoutStatus.textContent = saveLayout() ? "节点位置已保存在此设备。" : "节点位置仅在当前面板保留。";
    } else if (node) {
      motion.selectStar(true);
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
            inspect(node.m);
          }, 280)
        };
      }
    } else if (!moved) {
      clearTimeout(click?.timeout);
      click = null;
      motion.selectStar(false);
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
    "wheel",
    (e) => {
      e.preventDefault();
      const p = at(e);
      zoom(e.deltaY < 0 ? 1.14 : 1 / 1.14, p.x, p.y);
    },
    { passive: false }
  );
  const full = btn("全屏", enterGraph);
  full.setAttribute("aria-haspopup", "dialog");
  const save = btn("保存视角", () => {
    Object.assign(view2, {
      scale: camera.scale,
      pad: Math.max(view2.pad || 0, dx, dy),
      x: clamp(camera.x, -width * 5 - dx * 5, width + dx * 5),
      y: clamp(camera.y, -height * 5 - dy * 5, height + dy * 5)
    });
    layoutStatus.textContent = saveLayout() ? "视角已保存在此设备。" : "视角仅在当前面板保留。";
  });
  const clear = btn("重置", () => {
    if (view2.points.size && !confirm("清除已保存的节点位置和视角，恢复默认布局？")) return;
    reset();
    Object.assign(view2, camera);
    saveLayout(true);
    refocus("", "reset");
  });
  clear.title = "清除已保存的节点位置和视角";
  bar2.append(
    counter,
    connected,
    btn("−", () => zoom(0.8)),
    btn("＋", () => zoom(1.25)),
    btn("居中", reset),
    save,
    clear,
    full
  );
  counter.textContent = `${nodes.length} / ${poolSize} 条记忆 · ${connections.length}${relationCount > connections.length ? ` / ${relationCount}` : ""} 条关系`;
  stage.append(plot, tooltip);
  const marks = view2.cutoff === null ? graphTimeMarks(time2.allRows) : graphTimeMarks([...time2.allRows, { occurredAt: view2.cutoff }]), timeline = input("range");
  timeline.min = 0;
  timeline.max = marks.length;
  timeline.step = 1;
  timeline.setAttribute("aria-label", "按发生时间回看");
  timeline.disabled = !marks.length;
  const markIndex = marks.findIndex((n) => n >= view2.cutoff);
  timeline.value = view2.cutoff === null ? marks.length : markIndex < 0 ? Math.max(0, marks.length - 1) : markIndex;
  const value = el("p", "sl-sub", view2.cutoff === null ? "全部时间" : `截至 ${fmt(view2.cutoff)}`);
  timeline.setAttribute("aria-valuetext", value.textContent);
  timeline.oninput = () => {
    const next = marks[Number(timeline.value)];
    value.textContent = next === void 0 ? "全部时间" : `截至 ${fmt(next)}`;
    timeline.setAttribute("aria-valuetext", value.textContent);
  };
  timeline.onchange = () => time2.update(marks[Number(timeline.value)] ?? null);
  const timelineBar = wrap(
    "sl-row sl-timeline",
    el("span", "sl-h", "时间回看"),
    timeline,
    btn("回到全部时间", () => time2.update(null))
  );
  timelineBar.lastElementChild.disabled = view2.cutoff === null;
  let playback;
  const pause = () => {
    clearTimeout(playback);
    view2.playing = false;
    play.textContent = "播放回看";
  };
  const advance = () => {
    if (document.hidden || !graph.isConnected || !view2.playing) return pause();
    const next = view2.cutoff === null ? 0 : Number(timeline.value) + 1;
    view2.playing = next < marks.length;
    time2.update(marks[next] ?? null, "play");
  };
  const play = btn(view2.playing ? "暂停回看" : "播放回看", () => {
    if (view2.playing) return pause();
    view2.playing = true;
    advance();
  });
  play.disabled = !marks.length;
  timelineBar.append(play, value);
  if (view2.playing) playback = setTimeout(advance, 1600);
  const stopOnInput = (e) => {
    if (view2.playing && !play.contains(e.target)) pause();
  };
  graph.addEventListener("pointerdown", stopOnInput, true);
  graph.addEventListener("keydown", stopOnInput, true);
  document.addEventListener("visibilitychange", pause);
  timelineBar.append(
    el("p", "sl-sub", "按当前记忆的发生时间累积展示，不恢复旧内容或关系。无发生时间的记忆只在全部时间显示。")
  );
  const guidance = !nodes.length && wrap(
    "sl-graph-guide",
    el(
      "strong",
      "sl-h",
      time2.emptyLibrary ? "从第一颗星开始" : view2.connected ? "没有匹配的关联" : "此视图没有匹配的记忆"
    ),
    el(
      "p",
      "sl-sub",
      time2.emptyLibrary ? "「自己」与「主人」是两颗核心星，记忆会按主体在周围出现。" : view2.connected ? "取消「仅看有关联的记忆」可查看未建立关系的星点。" : "试试重置筛选或回到全部时间。"
    ),
    ...time2.emptyLibrary ? [btn("创建第一条记忆", () => time2.create.click(), "sy-primary sl-primary")] : view2.connected ? [
      btn("显示未关联记忆", () => {
        checkLinked.checked = false;
        checkLinked.onchange();
      })
    ] : view2.cutoff !== null ? [] : [btn("重置筛选", () => time2.clear.click())]
  );
  graph.append(
    bar2,
    stage,
    timelineBar,
    ...guidance ? [guidance] : [],
    legend,
    wrap(
      "sl-graph-note",
      el(
        "div",
        "sl-sub",
        "靠近星点直接显示完整标题，空间不足时优先显示最近的标题。单击暂停并查看详情，双击或 Shift+Enter 聚焦关联。滚轮放大查看更多标题。最多显示 200 个节点。"
      ),
      layoutStatus
    )
  );
  place();
  project();
  highlight();
  preview((n) => n, true);
  const motion = mountMotion({
    graph,
    bar: bar2,
    plot,
    field: field2,
    nodes,
    cores,
    links,
    connections,
    place,
    paintLabels: preview,
    scope: preferences,
    persistentLinks: persistentCount,
    dragging: () => !!drag,
    previous
  });
  ready = true;
  const measureTitles = () => {
    if (!ready || !plot.isConnected) return;
    dirty = true;
    preview(motion.position, true);
  };
  queueMicrotask(measureTitles);
  document.fonts?.ready.then(measureTitles);
  time2.dialog?.addEventListener("close", resume);
  const control = (key) => key === "reset" ? clear : key === "play" ? play : key === "timeline" ? timeline : key === "linked" ? checkLinked : key === "node" ? focal?.el : void 0;
  return {
    graph,
    bar: bar2,
    full,
    control,
    dispose: (transition = false) => {
      ready = false;
      clearTimeout(playback);
      document.removeEventListener("visibilitychange", pause);
      clearTimeout(click?.timeout);
      time2.dialog?.removeEventListener("close", resume);
      return motion(transition);
    }
  };
}

// ui/library-shared.js
var normalizeSearchText = (v) => String(v ?? "").normalize("NFKC").toLowerCase();
var validScope = (value) => typeof value === "string" && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value);
function presentation(scope) {
  const local = /* @__PURE__ */ new Map(), prefix = validScope(scope) ? `shiyi-public:${scope}:v1:` : "";
  return {
    read(key) {
      if (local.has(key)) return local.get(key);
      if (prefix)
        try {
          return globalThis.localStorage?.getItem(prefix + key) ?? null;
        } catch {
        }
      return null;
    },
    write(key, value) {
      if (prefix)
        try {
          const storage = globalThis.localStorage;
          if (storage) {
            if (value === null) storage.removeItem(prefix + key);
            else storage.setItem(prefix + key, value);
            local.delete(key);
            return true;
          }
        } catch {
        }
      local.set(key, value);
      return false;
    }
  };
}
function localSearch(field2, results, apply, invalidate = () => {
}) {
  let timer;
  let composing = false;
  function cancel() {
    clearTimeout(timer);
    results.inert = false;
  }
  function schedule(event) {
    clearTimeout(timer);
    invalidate();
    results.inert = true;
    if (composing || event.isComposing) return;
    const commit = () => {
      cancel();
      if (field2.isConnected) apply();
    };
    if (!field2.value) commit();
    else timer = setTimeout(commit, 180);
  }
  field2.oncompositionstart = (event) => {
    composing = true;
    schedule(event);
  };
  field2.oncompositionend = (event) => {
    composing = false;
    schedule(event);
  };
  field2.oninput = schedule;
  return {
    cancel,
    get composing() {
      return composing;
    }
  };
}

// ui/organize.js
var jobTrigger = { manual: "手动整理", scheduled: "定时整理" };
var jobOutcome = (r) => [jobStates[r.status] ?? r.status, r.reason].filter(Boolean).join(" · ");
var jobCounts = (r) => [
  `来源 ${r.count ?? "—"}`,
  `新增 ${r.creates ?? "—"}`,
  `修订 ${r.updates ?? "—"}`,
  Number.isFinite(r.checked) && `回顾 ${r.checked}`,
  Number.isFinite(r.links) && `连线 ${r.links}`
].filter(Boolean).join(" · ");
function organization(ctx, inactive) {
  const dialog = el("dialog", "sl-dialog");
  dialog.setAttribute("aria-label", "记忆整理");
  let status, timer, confirmationId, logsKey;
  let readVersion = 0, actionVersion = 0, readingLogs = false, running = false, cancelling = false;
  const active = () => dialog.open && !inactive();
  const trigger = btn("立即整理", () => {
    if (dialog.open || inactive()) return;
    renderStatus(null, "正在读取整理状态…");
    dialog.showModal();
    void refresh();
  });
  const dismiss = () => {
    if (!dialog.open) return;
    dialog.close();
    clearTimeout(timer);
    readVersion++;
    showCancelQuestion();
  };
  dialog.oncancel = (event) => {
    event.preventDefault();
    dismiss();
  };
  dialog.onclick = (event) => {
    if (event.target === dialog) dismiss();
  };
  const close = btn("关闭", dismiss);
  const update = btn("刷新整理状态", () => void refresh());
  const run = btn("确认立即整理", () => void perform("runNow"), "sy-primary");
  run.disabled = true;
  const cancel = btn("取消任务", () => showCancelQuestion(status?.pending?.id));
  cancel.hidden = true;
  const back = btn("返回", () => {
    showCancelQuestion();
    cancel.focus();
  });
  const confirm2 = btn("确认取消任务", () => {
    const jobId = confirmationId;
    showCancelQuestion();
    if (jobId && status?.pending?.id === jobId) void perform("cancelJob", { jobId });
  }, "sy-primary");
  const question = wrap(
    "sl-stack sl-version",
    el("p", "sl-text", "取消当前整理任务？已完成的写入仍会保留。"),
    wrap("sl-row", back, confirm2)
  );
  question.hidden = true;
  const feedback = el("div", "sl-notice");
  feedback.setAttribute("role", "status");
  const state = el("p", "sl-text", "正在读取整理状态…");
  const next = el("p", "sl-sub");
  const usage = el("p", "sl-sub");
  const latest = el("p", "sl-text");
  latest.hidden = true;
  const history = el("p", "sl-sub", "完整整理记录可在「操作日志」查看。");
  dialog.append(wrap(
    "sl-inside",
    wrap("sl-row sl-dialoghead", el("h2", "sl-title", "记忆整理"), close),
    wrap(
      "sl-stack",
      state,
      next,
      usage,
      el("p", "sl-sub", "手动整理不要求开启定时；仍须有相应授权，且可能调用当前模型并产生费用。"),
      wrap("sl-row", run, cancel, update),
      question,
      feedback
    ),
    latest,
    history
  ));
  function showCancelQuestion(jobId) {
    confirmationId = jobId;
    question.hidden = !jobId;
    if (jobId) back.focus();
  }
  function renderStatus(s, message) {
    status = s;
    const job = s?.pending;
    if (confirmationId && confirmationId !== job?.id) showCancelQuestion();
    run.disabled = !s || !!job || !!s.busy || running || cancelling;
    cancel.hidden = !job?.id || !!job.reflection;
    cancel.disabled = cancelling;
    state.textContent = message ?? (job ? ["进行中", job.reflection ? "每日反思" : jobTrigger[job.trigger], jobModes[job.mode], jobCounts(job)].filter(Boolean).join(" · ") : s?.busy ? "主会话或整理任务忙碌中。" : "当前没有进行中的整理任务。");
    const nextAt = s && (Object.hasOwn(s, "organizeNextAt") ? s.organizeNextAt : s.nextAt);
    next.textContent = s ? `下次定时整理：${formatBeijingTime(nextAt, "未安排")}${nextAt ? "（北京时间）" : ""}` : "";
    usage.textContent = s ? [
      `进度游标 ${s.cursor ?? "—"}`,
      `今日整理 ${s.today ?? "—"} / ${s.limit ?? "—"}`,
      `新增 ${s.creates ?? "—"}`,
      `修订 ${s.updates ?? "—"}`,
      `自主回忆 ${s.reminisced ?? "—"}`
    ].join(" · ") : "";
  }
  function renderLogs(rows) {
    const key = JSON.stringify(rows);
    if (key === logsKey) return;
    logsKey = key;
    const result = rows.find((row) => row.status !== "pending" && !row.action?.endsWith("Reflection"));
    latest.hidden = !result;
    latest.textContent = result ? `最近结果：${jobOutcome(result)}` : "";
  }
  function refresh(polling = false) {
    clearTimeout(timer);
    if (!active()) return;
    const version = ++readVersion;
    const current = () => active() && readVersion === version;
    async function readStatus() {
      try {
        const s = await ctx.call("jobStatus", {});
        if (!s || typeof s !== "object" || Array.isArray(s)) throw Error();
        if (current()) renderStatus(s);
      } catch {
        if (current()) renderStatus(null, "暂时无法读取整理状态，请刷新重试。");
      } finally {
        if (current())
          timer = setTimeout(() => refresh(true), running || status?.busy || status?.pending ? 1200 : 5e3);
      }
    }
    async function readLogs() {
      const loading = {};
      readingLogs = loading;
      try {
        const rows = await ctx.call("jobLogs", { limit: 2 });
        if (!Array.isArray(rows)) throw Error();
        if (active() && readingLogs === loading) renderLogs(rows);
      } catch {
        if (!active() || readingLogs !== loading) return;
        logsKey = void 0;
        latest.hidden = false;
        latest.textContent = "暂时无法读取最近结果，请刷新重试。";
      } finally {
        if (readingLogs === loading) readingLogs = false;
      }
    }
    void readStatus();
    if (!polling || !readingLogs) void readLogs();
  }
  async function perform(action, args = {}) {
    if (!active()) return;
    const isRun = action === "runNow";
    if (isRun ? run.disabled : cancelling) return;
    const version = ++actionVersion;
    if (isRun) running = true;
    else cancelling = true;
    feedback.textContent = isRun ? "正在请求整理…" : "正在取消任务…";
    feedback.dataset.error = "false";
    renderStatus(status);
    try {
      const request = ctx.call(action, args);
      refresh();
      const result = await request;
      if (!inactive() && version === actionVersion)
        feedback.textContent = isRun ? jobOutcome(result) : result.reason || "任务已取消。";
    } catch (error) {
      if (!inactive() && version === actionVersion) {
        feedback.textContent = error?.message || "操作未完成，请刷新重试。";
        feedback.dataset.error = "true";
      }
    } finally {
      if (isRun) running = false;
      else cancelling = false;
      if (!inactive()) refresh();
    }
  }
  return { trigger, dialog, dispose: dismiss };
}

// ui/owner.js
var ownerFields = [
  ["displayName", "显示名称"],
  ["preferredName", "偏好称呼"],
  ["preferences", "喜好", true],
  ["habits", "习惯", true],
  ["communication", "沟通偏好", true],
  ["boundaries", "边界", true],
  ["importantDates", "重要日期", true],
  ["notes", "备注", true]
];
function ownerDetails(profile) {
  if (!profile) return el("p", "sl-sub", "档案读取失败，请刷新重试。");
  const details = el("dl", "sl-owner-values");
  for (const [key, name2] of ownerFields) {
    const value = typeof profile[key] === "string" ? profile[key] : "";
    details.append(
      wrap(
        "sl-owner-value",
        el("dt", "sl-sub", name2),
        el("dd", value ? "sl-text" : "sl-sub", value || "未填写")
      )
    );
  }
  return details;
}
var ownerMemories = (rows) => rows.filter((m) => listed(m) && memorySubject(m) !== "self");
var personalSource = (m) => !m.sensitive && !m.localOnly && !m.suppressed && !["candidate", "conflict", "expired", "faded"].includes(m.status);
var recentFirst = (a, b) => b.occurredAt - a.occurredAt || b.updatedAt - a.updatedAt;
function recentRows(rows) {
  return ownerMemories(rows).filter((m) => m.kind === "experience" && personalSource(m)).sort(recentFirst).slice(0, 5);
}
function ownerOverview(rows) {
  const memories = ownerMemories(rows);
  return {
    owner: memories.filter((m) => m.subject === "owner").length,
    shared: memories.filter((m) => m.subject === "shared").length,
    precious: memories.filter((m) => m.tier === "precious").length,
    recent: recentRows(rows)
  };
}
function ownerActivity(rows, open) {
  if (!rows) return el("p", "sl-sub", "暂无法读取记忆统计和最近经历。");
  const { owner, shared, precious, recent } = ownerOverview(rows);
  const numbers = wrap(
    "sl-owner-numbers",
    ...[
      ["主人记忆", owner],
      ["共同记忆", shared],
      ["珍贵记忆", precious]
    ].map(([name2, n]) => wrap("sl-owner-value", el("span", "sl-sub", name2), el("strong", "sl-name", n)))
  );
  return wrap("sl-stack", box("记忆统计 · 不含已归档或替代", numbers), recentExperiences(recent, open));
}
function recentExperiences(recent, open) {
  const experiences = wrap("sl-stack");
  for (const m of recent) {
    const name2 = memoTitle(m);
    const row = el("button", "sl-owner-recent");
    row.type = "button";
    row.setAttribute("aria-label", `查看最近经历：${name2}`);
    row.onclick = () => open(m);
    row.append(el("strong", "sl-h", name2), el("span", "sl-sub", `${subjects[m.subject]} · ${fmt(m.occurredAt)}`));
    experiences.append(row);
  }
  if (!recent.length)
    experiences.append(
      el("p", "sl-sub", "暂无可展示的主人或共同经历。")
    );
  return box("最近经历", experiences);
}
function mountOwner(ctx) {
  const base = el("section", "sl-library sl-owner"), notice = el("div", "sl-notice");
  notice.setAttribute("role", "status");
  const profileCard = el("section", "sl-owner-card"), sourceCard = el("section", "sl-owner-card"), suggestionCard = el("section", "sl-owner-card");
  const suggestionHeading = el("h3", "sl-h", "待审核建议");
  suggestionHeading.tabIndex = -1;
  const refresh = btn("刷新", () => run());
  base.append(
    wrap("sl-row sl-top", el("h2", "sl-title", "主人档案"), refresh),
    notice,
    profileCard,
    suggestionCard,
    sourceCard
  );
  ctx.root.append(base);
  let profile = null, suggestions = null, rows = null, editing = false, busy = false, stopped = false, scope, preferences = presentation(), sourceDraft = null;
  const inactive = () => stopped || ctx.signal?.aborted;
  const errorText = (e) => String(e?.message || e);
  const ownerValue = (key) => typeof profile?.[key] === "string" ? profile[key] : "";
  function tell(message, error = false) {
    notice.textContent = message;
    notice.dataset.error = String(error);
  }
  function controls() {
    refresh.disabled = busy || editing || !!sourceDraft;
    profileCard.inert = !!sourceDraft;
    for (const x of profileCard.querySelectorAll("input, textarea, button"))
      x.disabled = busy || !!sourceDraft || x.dataset.avatarDisabled === "true";
    for (const x of sourceCard.querySelectorAll("input, textarea, select, button"))
      x.disabled = busy || editing || x.dataset.unavailable === "true";
    for (const x of suggestionCard.querySelectorAll("button"))
      x.disabled = busy || editing || !!sourceDraft || !profile;
  }
  function profileView() {
    const heading = el("h3", "sl-h", "档案内容");
    if (!profile) {
      profileCard.replaceChildren(heading, el("p", "sl-sub", "暂无可显示的档案内容。"));
      return;
    }
    if (editing) {
      const form = el("form", "sl-form sl-owner-form"), fields = [];
      for (const [key, name2, multiline] of ownerFields) {
        const x = input(multiline ? "textarea" : "text", ownerValue(key));
        x.name = key;
        x.maxLength = 4e3;
        if (multiline) x.rows = 3;
        fields.push({ key, x, initial: x.value });
        form.append(label(name2, x));
      }
      const save = btn("保存档案", null, "sy-primary sl-primary");
      save.type = "submit";
      const cancel = btn("取消", () => {
        editing = false;
        tell("");
        profileView();
        controls();
        profileCard.querySelector("button")?.focus();
      });
      form.append(wrap("sl-row sl-wide sl-footer", cancel, save));
      form.onsubmit = (e) => {
        e.preventDefault();
        if (busy || inactive()) return;
        const entries = fields.filter(({ x, initial }) => x.value !== initial).map(({ key, x }) => [key, x.value]);
        if (!entries.length) {
          editing = false;
          profileView();
          controls();
          tell("档案没有改动。");
          profileCard.querySelector("button")?.focus();
          return;
        }
        run("ownerSave", { patch: Object.fromEntries(entries) }, "已保存档案");
      };
      profileCard.replaceChildren(
        heading,
        el("p", "sl-sub", "留空并保存可清除对应内容。请先保存或取消，再处理建议。"),
        form
      );
      return;
    }
    const edit = btn(
      "编辑档案",
      () => {
        editing = true;
        tell("");
        profileView();
        controls();
        profileCard.querySelector("input")?.focus();
      },
      "sy-primary sl-primary"
    );
    const configured = ownerFields.some(([key]) => ownerValue(key));
    profileCard.replaceChildren(
      wrap("sl-row sl-resultshead sl-owner-head", heading, edit),
      avatarEditor(preferences, "owner", () => {
      }, inactive),
      ...configured ? [] : [
        el(
          "p",
          "sl-sub",
          "档案还没有内容。可以先填写一个显示名称，或从记忆库手选一条记录补充；不填写也可使用记忆库。"
        )
      ],
      ownerDetails(profile)
    );
  }
  let choiceFilter;
  function sourceView() {
    choiceFilter?.cancel();
    sourceCard.replaceChildren(
      el("h3", "sl-h", "从记忆补充档案"),
      el(
        "p",
        "sl-sub",
        "只在此面板手选一条主人或共同记忆，内容不会自动加入档案。敏感、仅本地、禁止自动召回与不适用的记录不列出。"
      )
    );
    if (!profile || !rows) return sourceCard.append(el("p", "sl-sub", "需要先读取档案和记忆，刷新后重试。"));
    const choices = ownerMemories(rows).filter(personalSource).sort(recentFirst);
    if (!choices.length)
      return sourceCard.append(
        el("p", "sl-sub", "暂无可选记忆。可在记忆库新建一条主人记忆或共同经历后再回来。")
      );
    function cancel() {
      sourceDraft = null;
      tell("");
      sourceView();
      controls();
      sourceCard.querySelector("input")?.focus();
    }
    if (sourceDraft?.confirm) {
      const draft = sourceDraft, name2 = ownerFields.find(([key]) => key === draft.field)[1];
      sourceCard.append(
        el(
          "p",
          "sl-text",
          `确认将「${memoTitle(draft.memory)}」的选填内容用于档案字段「${name2}」？档案在开启「读取主人档案」权限时可能提供给模型。`
        ),
        wrap(
          "sl-owner-values",
          wrap(
            "sl-owner-value",
            el("span", "sl-sub", "当前内容"),
            el("p", "sl-text", ownerValue(draft.field) || "未填写")
          ),
          wrap("sl-owner-value", el("span", "sl-sub", "将保存的内容"), el("p", "sl-text", draft.value))
        ),
        wrap(
          "sl-row sl-footer",
          btn("取消补充", cancel),
          btn("返回修改", () => {
            draft.confirm = false;
            sourceView();
            controls();
            sourceCard.querySelector("textarea")?.focus();
          }),
          btn(
            "确认补充并保存",
            () => run("ownerSave", { patch: { [draft.field]: draft.value } }, "已确认并补充档案", draft),
            "sy-primary sl-primary"
          )
        )
      );
      return;
    }
    if (sourceDraft) {
      const draft = sourceDraft, fields = Object.fromEntries(ownerFields.map(([key, name2]) => [key, name2]));
      const field2 = option("补充到字段", fields, draft.field), text = input("textarea", draft.value);
      text.rows = 5;
      text.maxLength = 4e3;
      const existing = el("p", "sl-sub"), updateExisting = () => {
        existing.textContent = `当前内容：${ownerValue(field2.value) || "未填写"}`;
      };
      field2.onchange = () => {
        draft.field = field2.value;
        updateExisting();
      };
      text.oninput = () => {
        draft.value = text.value;
      };
      updateExisting();
      const append = btn("追加到当前内容", () => {
        const prior = ownerValue(draft.field), combined = prior + "\n" + text.value;
        if (prior && !text.value.startsWith(prior)) {
          if (combined.length > 4e3) return tell("追加后超过 4000 字符，请手动精简。", true);
          text.value = combined;
        }
        draft.value = text.value;
        tell("");
        text.focus();
      });
      sourceCard.append(
        el("p", "sl-text", `来源：${memoTitle(draft.memory)} · ${fmt(draft.memory.occurredAt)}`),
        label("补充到字段", field2),
        existing,
        label("将保存的完整内容", text),
        wrap(
          "sl-row sl-footer",
          btn("取消补充", cancel),
          append,
          btn(
            "预览并确认",
            () => {
              draft.value = text.value.trim();
              if (!draft.value || draft.value.includes("\0") || draft.value.length > 4e3)
                return tell("请填写有效的补充内容（最多 4000 字符）。", true);
              if (draft.value === ownerValue(draft.field)) return tell("这项内容没有变化。", true);
              draft.confirm = true;
              tell("");
              sourceView();
              controls();
              sourceCard.querySelector("button")?.focus();
            },
            "sy-primary sl-primary"
          )
        )
      );
      return;
    }
    const search = input("search", "", "搜索可用记忆（仅本地）"), list = wrap("sl-stack");
    search.setAttribute("aria-label", search.placeholder);
    function showChoices() {
      const query = normalizeSearchText(search.value).trim(), matches = choices.filter(
        (m) => !query || normalizeSearchText(`${memoTitle(m)} ${m.summary || ""} ${m.content || ""}`).includes(query)
      );
      list.replaceChildren();
      const choicesSelect = option("选择一条记忆", {
        "": "请选择…",
        ...Object.fromEntries(
          matches.slice(0, 100).map((m) => [m.id, `${cut(memoTitle(m), 36)} · ${fmt(m.occurredAt)}`])
        )
      });
      const select = btn("使用所选记忆", () => {
        const memory = matches.find((m) => m.id === choicesSelect.value);
        if (!memory || busy || editing) return;
        const defaultField = { preference: "preferences", profile: "notes", relationship: "notes" }[memory.kind] || "notes";
        sourceDraft = {
          memory,
          field: defaultField,
          value: (memory.summary || memory.content || "").slice(0, 3900),
          confirm: false,
          initial: profile
        };
        tell("");
        sourceView();
        controls();
        sourceCard.querySelector("textarea")?.focus();
      });
      const sync = () => {
        select.dataset.unavailable = String(!choicesSelect.value);
        controls();
      };
      choicesSelect.onchange = sync;
      list.append(label("选择一条记忆", choicesSelect), select);
      if (matches.length > 100)
        list.append(el("p", "sl-sub", `先显示最近 100 条，共 ${matches.length} 条。可继续输入关键词。`));
      if (!matches.length) list.append(el("p", "sl-sub", "没有匹配记忆。"));
      sync();
    }
    choiceFilter = localSearch(search, list, showChoices);
    sourceCard.append(search, list);
    showChoices();
  }
  function suggestionView() {
    const head = wrap("sl-row sl-owner-head", suggestionHeading);
    if (suggestions) head.append(pill(`${suggestions.length} 条`));
    const explanation = el(
      "p",
      "sl-sub",
      "建议不会自动写入档案。采纳会应用该条建议中的所有改动，拒绝不会改动档案。"
    );
    suggestionCard.replaceChildren(head, explanation);
    if (!suggestions?.length) {
      suggestionCard.append(el("p", "sl-sub", suggestions ? "没有待审核的建议。" : "暂无可显示的建议。"));
      return;
    }
    const list = wrap("sl-stack");
    suggestionCard.append(list);
    for (const [index, suggestion] of suggestions.entries()) {
      const diff = el("dl", "sl-owner-diff"), changes = ownerFields.filter(([key]) => typeof suggestion.patch?.[key] === "string");
      for (const [key, name2] of changes) {
        const current = ownerValue(key), proposed = suggestion.patch[key];
        const values = wrap(
          "sl-owner-values",
          wrap(
            "sl-owner-value",
            el("span", "sl-sub", "当前"),
            el("div", current ? "sl-text" : "sl-sub", current || (profile ? "未填写" : "未能读取"))
          ),
          wrap(
            "sl-owner-value",
            el("span", "sl-sub", "建议"),
            el("div", proposed ? "sl-text" : "sl-sub", proposed || "清空此项")
          )
        );
        const detail = el("dd");
        detail.append(values);
        diff.append(wrap("sl-owner-change", el("dt", "sl-h", name2), detail));
      }
      const args = { id: suggestion.id }, reject = btn("拒绝此条", () => run("ownerReject", args, "已拒绝建议"));
      const approve = btn("采纳此条", () => run("ownerApprove", args, "已采纳建议"), "sy-primary sl-primary");
      const hidden = Object.keys(suggestion.patch || {}).length !== changes.length;
      if (hidden) {
        approve.disabled = true;
        diff.append(el("p", "sl-sub", "含未展示字段，无法直接采纳，请手动编辑档案。"));
      }
      const item = el("article", "sl-owner-suggestion");
      item.append(
        wrap(
          "sl-row sl-owner-head",
          el("h4", "sl-h", `建议 ${index + 1}`),
          el("span", "sl-sub", fmt(suggestion.createdAt))
        ),
        changes.length ? diff : el("p", "sl-sub", "这条建议没有可显示的档案改动。"),
        wrap("sl-row sl-footer", reject, ...changes.length ? [approve] : [])
      );
      list.append(item);
    }
  }
  async function run(action, args, success = "", draft) {
    if (busy || inactive() || editing && action !== "ownerSave" || sourceDraft && sourceDraft !== draft)
      return;
    busy = true;
    controls();
    tell(action ? "正在处理…" : "正在读取…");
    let committed = false;
    try {
      if (draft) {
        const [current, library2] = await Promise.all([ctx.call("ownerRead", {}), ctx.call("list", {})]);
        if (inactive()) return;
        const nextScope2 = validScope(library2.localScope) ? library2.localScope : void 0;
        if (scope !== nextScope2) {
          scope = nextScope2;
          preferences = presentation(scope);
          rows = library2.rows;
          profile = current;
          sourceDraft = null;
          profileView();
          sourceView();
          return tell("当前档案已切换，请重新选择记忆。", true);
        }
        const source = ownerMemories(library2.rows).find((m) => m.id === draft.memory.id && personalSource(m));
        if (!source || source.updatedAt !== draft.memory.updatedAt) {
          rows = library2.rows;
          profile = current;
          sourceDraft = null;
          profileView();
          sourceView();
          return tell("来源记忆已更新或不可用，请重新选择。", true);
        }
        if (current?.[draft.field] !== draft.initial?.[draft.field]) {
          profile = current;
          draft.initial = current;
          draft.confirm = false;
          profileView();
          sourceView();
          return tell("该字段已在别处更新，请重新比较并确认。", true);
        }
      }
      if (action) {
        await ctx.call(action, args);
        committed = true;
        if (inactive()) return;
        editing = false;
        sourceDraft = null;
      }
      const [record2, queue, library] = await Promise.allSettled(
        ["ownerRead", "ownerSuggestions", "list"].map(async (method) => ctx.call(method, {}))
      );
      if (inactive()) return;
      profile = record2.status === "fulfilled" ? record2.value : null;
      suggestions = queue.status === "fulfilled" ? queue.value : null;
      rows = library.status === "fulfilled" ? library.value.rows : null;
      const nextScope = library.status === "fulfilled" && validScope(library.value.localScope) ? library.value.localScope : void 0;
      if (nextScope !== scope) {
        scope = nextScope;
        preferences = presentation(scope);
      }
      const failures = [
        record2.status === "rejected" && `档案读取失败：${errorText(record2.reason)}`,
        queue.status === "rejected" && `建议读取失败：${errorText(queue.reason)}`,
        library.status === "rejected" && `记忆读取失败：${errorText(library.reason)}`
      ].filter(Boolean);
      profileView();
      sourceView();
      suggestionView();
      tell([success, ...failures].filter(Boolean).join("。"), !!failures.length);
    } catch (e) {
      if (!inactive())
        tell(
          (committed ? "改动已提交，请刷新查看：" : action ? "未能完成操作：" : "读取失败：") + errorText(e),
          true
        );
    } finally {
      busy = false;
      if (!inactive()) {
        controls();
        if (draft)
          sourceCard.querySelector(sourceDraft?.confirm ? "button:last-child" : sourceDraft ? "textarea" : "input")?.focus({ preventScroll: true });
        else if (action === "ownerSave")
          profileCard.querySelector(editing ? 'button[type="submit"]' : "button")?.focus({ preventScroll: true });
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
  ctx.signal?.addEventListener("abort", dispose, { once: true });
  return { dispose };
}

// ui/library.js
var viewNames = { graph: "星图", list: "列表" };
var limit = 24;
var arr = (s) => [
  ...new Set(
    s.split(/[,，、\n]/).map((x) => x.trim()).filter(Boolean)
  )
];
function mountLibrary(ctx) {
  const base = el("section", "sl-library");
  ctx.root.append(base);
  let data = { rows: [], edges: [] }, byId = /* @__PURE__ */ new Map(), eventChildren = /* @__PURE__ */ new Map();
  let stopped = false, request = 0, searchVersion = 0, writing = false, page = 0, tab = "graph", focusId = "", rank = null, uncertainHits = [];
  const graphView = { ...parseGraphLayout(), connected: false, cutoff: null };
  let graphMount, loaded = false, scope, preferences = presentation();
  const selected = /* @__PURE__ */ new Set();
  const inactive = () => stopped || ctx.signal?.aborted;
  const top = wrap("sl-row sl-top"), toolbar = wrap("sl-toolbar"), notice = el("div", "sl-notice"), output = el("div", "sl-results");
  const stats = wrap("sl-stats"), sub = el("span", "sl-sub"), views = wrap("sl-row sl-tabs");
  const detail = memoryDrawer(inactive);
  const { dialog, close, show: drawer, editForm, confirmAction, isCurrent } = detail;
  const overlay = el("dialog", "sl-graph-overlay"), expandedGraph = wrap("sl-graph-main");
  overlay.setAttribute("aria-label", "记忆星图全屏");
  const exitFull = btn("退出全屏", () => exitGraph());
  exitFull.autofocus = true;
  overlay.append(wrap("sl-row sl-graph-header", el("h2", "sl-title", "记忆星图"), exitFull), expandedGraph);
  overlay.oncancel = (e) => {
    e.preventDefault();
    exitGraph();
  };
  notice.setAttribute("role", "status");
  const title = el("h2", "sl-title", "记忆库");
  const create = btn("＋ 新建记忆", () => memoryForm(), "sy-primary sl-primary");
  const organize = organization(ctx, inactive);
  top.append(
    wrap("sl-head", title, sub),
    wrap(
      "sl-row",
      views,
      btn("刷新", () => refresh()),
      wrap("sl-row sl-library-actions", create, organize.trigger)
    )
  );
  const search = input("search", "", "搜索记忆、标签或编号");
  search.setAttribute("aria-label", search.placeholder);
  const kind = option("类型", { "": "全部类型", ...kinds }), tier = option("等级", { "": "全部等级", ...tiers }), subject = option("记忆主体", { "": "全部主体", ...subjects }), state = option("状态", { "": "未归档", all: "全部状态", ...states }), sort = option("排序", { recent: "最近更新", time: "发生时间", strength: "记忆强度", recall: "召回次数" });
  const semantic = btn("相关检索", searchRelated);
  semantic.title = "按当前检索设置查找相关记忆；启用云端向量检索后，查询词可能发给配置的服务";
  const clear = btn("重置筛选", () => {
    resetFilters();
    refreshResults();
  });
  toolbar.append(
    wrap("sl-row sl-search", search, semantic, clear),
    wrap("sl-filters", kind, tier, subject, state, sort)
  );
  for (const [key, name2] of Object.entries(viewNames)) {
    const button2 = btn(name2, () => {
      if (tab !== key) {
        searchVersion++;
        if (notice.textContent === "正在检索…") tell("");
      }
      tab = key;
      if (output.inert && !filter.composing) refreshResults();
      else draw();
    });
    button2.dataset.view = key;
    views.append(button2);
  }
  base.append(top, stats, toolbar, notice, output, overlay, dialog, organize.dialog);
  const recentCard = el("section", "sl-owner-card");
  base.append(recentCard);
  const resetFilters = () => {
    filter.cancel();
    appliedQuery = "";
    for (const x of [search, kind, tier, subject, state]) x.value = "";
    sort.value = "recent";
    rank = null;
    uncertainHits = [];
    focusId = "";
    selected.clear();
    page = 0;
    searchVersion++;
  };
  function commitQuery() {
    if (filter.composing) return;
    filter.cancel();
    appliedQuery = search.value;
  }
  const refreshResults = () => {
    commitQuery();
    page = 0;
    selected.clear();
    focusId = "";
    rank = null;
    uncertainHits = [];
    searchVersion++;
    tell("");
    draw();
  };
  let appliedQuery = "";
  const filter = localSearch(search, output, refreshResults, () => {
    searchVersion++;
    tell("");
  });
  for (const x of [kind, tier, subject, state, sort]) x.onchange = refreshResults;
  function tell(message, isError = false) {
    if (dialog.open) return detail.tell(message, isError);
    notice.textContent = message;
    notice.dataset.error = String(isError);
  }
  function expandMount() {
    graphMount.full.hidden = true;
    exitFull.before(graphMount.bar);
    expandedGraph.append(graphMount.graph);
  }
  function enterGraph() {
    if (overlay.open || !graphMount || inactive()) return;
    expandMount();
    overlay.showModal();
  }
  function exitGraph(restoreFocus = true) {
    if (!overlay.open) return;
    overlay.close();
    if (!graphMount) return;
    graphMount.graph.prepend(graphMount.bar);
    graphMount.full.hidden = false;
    output.append(graphMount.graph);
    if (restoreFocus) graphMount.full.focus({ preventScroll: true });
  }
  function removeGraph(transition = false) {
    const previous = graphMount?.dispose(transition);
    graphMount?.bar.remove();
    graphMount?.graph.remove();
    graphMount = void 0;
    return previous;
  }
  function saveLayout(all = false) {
    if (all) {
      graphView.points.clear();
      return preferences.write("layout", null);
    }
    return preferences.write(
      "layout",
      JSON.stringify({
        viewport: { scale: graphView.scale, x: graphView.x, y: graphView.y },
        pad: graphView.pad || 0,
        points: [...graphView.points].slice(-1200)
      })
    );
  }
  let profile = null;
  function showCore(key, visible) {
    if (key === "self") {
      const items = wrap("sl-inside");
      const memories = visible.filter((m) => memorySubject(m) !== "owner");
      for (const m of memories.slice(0, 30))
        items.append(btn(`${subjects[memorySubject(m)]} · ${memoTitle(m)}`, () => memoryDetail(m.id)));
      if (!items.childElementCount)
        items.append(
          el("p", "sl-sub", "暂无自身记忆或共同经历。可以创建一条记忆，让它成为新的星点。"),
          createMemoryButton("self")
        );
      else if (memories.length > 30)
        items.append(el("p", "sl-sub", `还有 ${memories.length - 30} 项，请使用记忆库筛选查看。`));
      drawer("自身记忆与共同经历", avatarEditor(preferences, "self", draw, inactive), items);
      return;
    }
    drawer(
      "主人档案",
      avatarEditor(preferences, "owner", draw, inactive),
      ownerDetails(profile),
      ownerActivity(data.rows, (m) => memoryDetail(m.id)),
      el("p", "sl-sub", "可在「主人档案」面板编辑资料，或手选记忆补充档案。")
    );
  }
  function createMemoryButton(subject2) {
    return btn("＋ 新建记忆", () => memoryForm(void 0, false, subject2), "sy-primary sl-primary");
  }
  async function load() {
    const seq = ++request;
    searchVersion++;
    const [view2, owner] = await Promise.all([
      ctx.call("list", {}),
      Promise.resolve().then(() => ctx.call("ownerRead", {})).catch(() => null)
    ]);
    if (seq !== request || inactive()) return false;
    profile = owner;
    loaded = true;
    const nextScope = validScope(view2.localScope) ? view2.localScope : void 0;
    if (scope !== nextScope) {
      scope = nextScope;
      preferences = presentation(scope);
      focusId = "";
      Object.assign(graphView, parseGraphLayout(preferences.read("layout")), { cutoff: null });
    }
    data = view2;
    recentCard.replaceChildren(recentExperiences(recentRows(data.rows), (m) => memoryDetail(m.id)));
    commitQuery();
    byId = new Map(data.rows.map((m) => [m.id, m]));
    eventChildren = /* @__PURE__ */ new Map();
    for (const m of data.rows) {
      if (!m.eventRoot || !byId.has(m.eventRoot)) continue;
      if (!eventChildren.has(m.eventRoot)) eventChildren.set(m.eventRoot, []);
      eventChildren.get(m.eventRoot).push(m);
    }
    rank = null;
    uncertainHits = [];
    searchVersion++;
    selected.clear();
    draw();
    return true;
  }
  async function refresh() {
    tell("正在读取…");
    try {
      if (await load()) tell("");
    } catch (e) {
      if (!inactive()) tell("读取失败：" + String(e.message || e), true);
    }
  }
  async function searchRelated() {
    if (filter.composing) return;
    if (output.inert) refreshResults();
    const query = search.value.trim();
    if (!query) return search.focus();
    const id = ++searchVersion;
    tell("正在检索…");
    try {
      const res = await ctx.call("search", {
        query,
        includeArchived: ["all", "archived", "superseded"].includes(state.value),
        limit: 50,
        ...kind.value && { kind: kind.value },
        ...tier.value && { tier: tier.value },
        ...subject.value && { subject: subject.value }
      });
      if (inactive() || id !== searchVersion) return;
      uncertainHits = (res.uncertain ?? []).flatMap(({ id: id2 }) => {
        const row = byId.get(id2);
        return row && unverified(row) && (!state.value || state.value === "all" || state.value === "candidate") ? [row] : [];
      });
      const unverifiedIds = new Set(uncertainHits.map((m) => m.id));
      rank = new Map(res.rows.flatMap((m, i) => unverifiedIds.has(m.id) ? [] : [[m.id, i]]));
      page = 0;
      selected.clear();
      focusId = "";
      draw();
      tell("按相关度展示 · 最多 50 条，另列相关的未核实补记。修改检索条件后恢复本地筛选。");
    } catch (e) {
      if (!inactive() && id === searchVersion) tell("检索失败：" + String(e.message || e), true);
    }
  }
  async function mutate(action, args, after, ok = "已保存") {
    if (writing || inactive()) return;
    writing = true;
    dialog.inert = true;
    base.setAttribute("aria-busy", "true");
    tell("正在保存…");
    let committed = false;
    try {
      const result = await ctx.call(action, args);
      committed = true;
      if (inactive()) return;
      close();
      const closedSeq = detail.revision;
      if (!await load() || !isCurrent(closedSeq)) return;
      after?.(result);
      tell(result?.duplicate ? "已存在相同记忆，已打开原条目。" : ok);
    } catch (e) {
      if (!inactive())
        tell((committed ? "写入已完成，请刷新查看：" : "未保存：") + String(e.message || e), true);
    } finally {
      writing = false;
      dialog.inert = false;
      base.removeAttribute("aria-busy");
    }
  }
  function rows() {
    const terms = normalizeSearchText(appliedQuery).trim().split(/\s+/).filter(Boolean);
    const matches = data.rows.filter((m) => {
      if (state.value ? state.value !== "all" && m.status !== state.value : !listed(m)) return false;
      if (kind.value && m.kind !== kind.value || tier.value && m.tier !== tier.value || subject.value && (m.subject || "self") !== subject.value)
        return false;
      if (rank) return rank.has(m.id);
      if (!terms.length) return true;
      const str = normalizeSearchText(
        [m.title, m.summary, m.content, m.id, m.mood, subjects[m.subject] || subjects.self, ...m.tags].join(
          " "
        )
      );
      return terms.every((t) => str.includes(t));
    });
    const key = { recent: "updatedAt", time: "occurredAt", strength: "strength", recall: "recallCount" }[sort.value];
    return matches.sort(
      (a, b) => rank ? rank.get(a.id) - rank.get(b.id) : Number(b.pinned) - Number(a.pinned) || b[key] - a[key] || b.updatedAt - a.updatedAt
    );
  }
  function draw(backTo) {
    const offsets = [];
    if (graphMount && tab === "graph" && ["timeline", "play", "reset"].includes(backTo)) {
      for (let el2 = graphMount.graph.parentElement; el2; el2 = el2.parentElement) {
        if (el2.scrollTop) offsets.push([el2, el2.scrollTop]);
      }
    }
    if (backTo !== "play") graphView.playing = false;
    const previous = removeGraph(backTo === "timeline" || backTo === "play");
    output.replaceChildren();
    stats.replaceChildren();
    let list = rows();
    sub.textContent = `${data.rows.length} 条记忆 · ${data.edges.length} 条关联`;
    if (tab !== "graph") exitGraph(false);
    for (const b of views.children) b.setAttribute("aria-pressed", String(tab === b.dataset.view));
    const totals = [
      ["未归档", data.rows.filter(listed).length, "", ""],
      ["珍贵", data.rows.filter((m) => listed(m) && m.tier === "precious").length, "", "precious"],
      ["待确认", data.rows.filter((m) => m.status === "candidate").length, "candidate", ""],
      ["已归档", data.rows.filter((m) => m.status === "archived").length, "archived", ""]
    ];
    for (const [name2, n, k, t] of totals) {
      const x = btn(
        "",
        () => {
          resetFilters();
          state.value = k;
          tier.value = t;
          refreshResults();
        },
        "sl-stat"
      );
      x.append(el("span", "", name2), el("strong", "", n));
      x.setAttribute("aria-pressed", String(k === state.value && tier.value === t));
      stats.append(x);
    }
    if (uncertainHits.length) {
      const matches = uncertainHits.map((m) => btn("", () => memoryDetail(m.id), "sl-line"));
      matches.forEach((button2, i) => {
        const m = uncertainHits[i];
        button2.append(badge(m), el("strong", "sl-name", memoTitle(m)), listSource(m));
      });
      output.append(box(
        "相关但未核实的补记",
        el("p", "sl-sub", "这些印象未经确认，不视为已核实的记忆。"),
        wrap("sl-lines", ...matches)
      ));
    }
    if (tab === "graph" && loaded) {
      const current2 = rowsAt(list, graphView.cutoff);
      graphMount = constellation(
        current2,
        data.edges,
        graphView,
        focusId,
        (m) => memoryDetail(m.id),
        (id, restore2) => {
          focusId = id;
          draw(restore2);
        },
        enterGraph,
        profile?.displayName || profile?.preferredName || "主人",
        showCore,
        saveLayout,
        {
          dialog,
          allRows: list,
          emptyLibrary: !data.rows.length,
          create,
          clear,
          update: (cutoff, source = "timeline") => {
            graphView.cutoff = cutoff;
            focusId = "";
            draw(source);
          }
        },
        preferences,
        previous
      );
      if (overlay.open) expandMount();
      else output.append(graphMount.graph);
      graphMount.control(backTo)?.focus({ preventScroll: true });
      for (const [el2, top2] of offsets) el2.scrollTop = top2;
      return;
    }
    const matching = new Set(list.map((m) => m.id));
    const grouped = /* @__PURE__ */ new Map();
    if (!rank) {
      for (const m of list) {
        const children = eventChildren.get(m.id)?.filter((child) => matching.has(child.id));
        if (children?.length) grouped.set(m.id, children);
      }
      list = list.filter((m) => !m.eventRoot || !grouped.has(m.eventRoot));
    }
    if (!list.length) {
      const empty = !data.rows.length;
      output.append(
        wrap(
          "sl-empty",
          el("h3", "sl-h", empty ? "还没有记忆" : "没有匹配项"),
          el("p", "sl-sub", empty ? "从一件值得记住的事开始。" : "试试其他关键词或重置筛选。"),
          btn(empty ? create.textContent : "重置筛选", () => empty ? create.click() : clear.click())
        )
      );
      return;
    }
    page = Math.max(0, Math.min(page, Math.ceil(list.length / limit) - 1));
    const current = list.slice(page * limit, (page + 1) * limit);
    const next = btn("下一页", () => {
      page++;
      draw();
    }), prev = btn("上一页", () => {
      page--;
      draw();
    });
    next.disabled = (page + 1) * limit >= list.length;
    prev.disabled = !page;
    const pager = wrap(
      "sl-row",
      el("span", "sl-sub", `${list.length} 条 · 第 ${page + 1} / ${Math.ceil(list.length / limit)} 页`)
    );
    if (list.length > limit) pager.append(prev, next);
    const tools = wrap("sl-row sl-resultshead", pager);
    output.append(tools);
    const [all, toggle] = check("本页全选");
    const restore = state.value === "archived";
    const batch = btn("", () => batchChange(restore));
    const checks = /* @__PURE__ */ new Map();
    function syncSelection() {
      const count = current.filter((m) => selected.has(m.id)).length;
      toggle.checked = count === current.length;
      toggle.indeterminate = count > 0 && !toggle.checked;
      batch.textContent = (restore ? "恢复" : "归档") + "所选 (" + selected.size + ")";
      batch.disabled = !selected.size;
    }
    toggle.onchange = () => {
      for (const [id, checkbox] of checks) {
        checkbox.checked = toggle.checked;
        if (toggle.checked) selected.add(id);
        else selected.delete(id);
      }
      syncSelection();
    };
    syncSelection();
    tools.append(wrap("sl-row", all, batch));
    const lines = wrap("sl-lines");
    output.append(lines);
    for (const m of current) {
      const x = btn("", () => memoryDetail(m.id), "sl-line");
      const when = occurred(m);
      x.append(badge(m), el("strong", "sl-name", memoTitle(m)));
      x.append(
        wrap(
          "sl-meta",
          el("span", "", when === "未知" ? "发生未知" : when),
          el("span", "", m.permanent ? "不衰减" : "强度 " + pct(m.strength)),
          listSource(m)
        )
      );
      const [label2, checkbox] = check("", selected.has(m.id));
      checks.set(m.id, checkbox);
      checkbox.setAttribute("aria-label", "选择 " + memoTitle(m));
      checkbox.onchange = () => {
        checkbox.checked ? selected.add(m.id) : selected.delete(m.id);
        syncSelection();
      };
      const children = grouped.get(m.id);
      if (children?.length) {
        const event = el("details", "sl-box");
        const members = wrap("sl-stack");
        event.append(el("summary", "sl-h", `展开同事件子条 · ${children.length} 条`), members);
        for (const child of children) {
          const item = btn("", () => memoryDetail(child.id), "sl-line");
          item.append(badge(child), el("strong", "sl-name", memoTitle(child)), listSource(child));
          members.append(item);
        }
        lines.append(wrap("sl-entry", label2, wrap("sl-stack sl-event-list", x, event)));
      } else lines.append(wrap("sl-entry", label2, x));
    }
  }
  function listSource(m) {
    return el("span", "sl-sub sl-list-source", "来源：" + cut(sourceText(m), 38));
  }
  async function batchChange(restore) {
    const subset = [...selected].map((id) => byId.get(id)).filter((m) => m && !m.locked && m.status === "archived" === restore);
    if (!subset.length) return tell("所选项已锁定或状态不适用。", true);
    const verb = restore ? "恢复" : "归档";
    if (writing || !confirm(
      `确认${verb} ${subset.length} 条？另有 ${selected.size - subset.length} 条锁定或状态不适用，将跳过。`
    ))
      return;
    writing = true;
    base.inert = true;
    let done = 0;
    try {
      for (const m of subset) {
        if (inactive()) return;
        await ctx.call(restore ? "restore" : "archive", { id: m.id });
        done++;
      }
    } catch (e) {
      tell(`已${verb} ${done} 条，后续操作中止：${e.message}`, true);
    } finally {
      writing = false;
      base.inert = false;
      if (!inactive()) {
        if (done === subset.length) tell(`已${verb} ${done} 条`);
        try {
          await load();
        } catch (e) {
          tell("请刷新查看保存结果：" + e.message, true);
        }
      }
    }
  }
  function confirmDelete(title2, message, onDelete, onBack) {
    drawer(
      title2,
      el("p", "sl-text", message),
      wrap("sl-row sl-footer", btn("取消", onBack), btn("确认删除", onDelete, "sy-primary sl-primary"))
    );
  }
  function memoryForm(m, replace = false, initialSubject = "self") {
    const editing = m && !replace;
    const title2 = input("text", editing ? m.title : "", "留空时取正文开头"), summary = input("textarea", editing ? m.summary : "", "留空时自动摘取"), content = input("textarea", editing ? m.content : "", "写下一件值得记住的事…");
    const type = option("类型", kinds, m?.kind || "experience"), tier2 = option("等级", tiers, m?.tier || "normal");
    const memorySubject2 = option("记忆主体", subjects, m?.subject || initialSubject);
    memorySubject2.name = "subject";
    const tags = input("text", m?.tags.join("，"), "用逗号分隔"), mood = input("text", editing ? m.mood : ""), source = input("text", editing ? m.source : "手动录入"), evidence = input("textarea", editing ? m.evidence : "");
    const confidence = input("number", Math.round((editing ? m.confidence : 0.6) * 100));
    confidence.min = 0;
    confidence.max = 100;
    const when = input("datetime-local", beijingFieldValue(editing ? m.occurredAt : Date.now(), true));
    const until = input("datetime-local", beijingFieldValue(editing ? m.expiresAt : 0, true));
    when.step = until.step = "1";
    const originalWhen = when.value;
    const originalUntil = until.value;
    content.required = true;
    content.rows = 6;
    content.maxLength = 16e3;
    title2.maxLength = 256;
    summary.maxLength = 1200;
    evidence.maxLength = 2e3;
    confidence.required = true;
    when.required = !editing || Boolean(originalWhen);
    const flags = wrap("sl-pills sl-checks"), guards = /* @__PURE__ */ new Map();
    for (const [k, v] of Object.entries(protections)) {
      const [l, x] = check(v, m?.[k]);
      guards.set(k, x);
      flags.append(l);
    }
    const body = [
      label("标题", title2),
      label("正文 · 必填", content),
      label("摘要", summary),
      label("记忆保护", flags),
      label("依据", evidence)
    ];
    body.forEach((l) => l.classList.add("sl-wide"));
    const fields = [
      body[0],
      label("类型", type),
      label("等级", tier2),
      body[1],
      body[2],
      label("记忆主体", memorySubject2),
      label("标签", tags),
      label("情绪", mood),
      label("来源", source),
      label("发生时间（北京时间）", when),
      label("到期时间（北京时间）", until),
      label("可信度 (%)", confidence),
      body[4],
      body[3]
    ];
    if (replace)
      fields.unshift(el("p", "sl-sub sl-wide", "新记忆将替代「" + memoTitle(m) + "」，保留原记录。"));
    editForm(
      replace ? "替代记忆" : m ? "编辑记忆" : "新建记忆",
      fields,
      () => {
        if (!content.value.trim()) throw Error("正文不能为空");
        const payload = {
          ...m && { id: m.id },
          title: title2.value,
          content: content.value,
          summary: summary.value,
          kind: type.value,
          tier: tier2.value,
          subject: memorySubject2.value,
          tags: arr(tags.value),
          mood: mood.value,
          source: source.value,
          evidence: evidence.value,
          confidence: confidence.valueAsNumber / 100,
          occurredAt: editing && when.value === originalWhen ? m.occurredAt : parseBeijingField(when.value, true),
          expiresAt: editing && until.value === originalUntil ? m.expiresAt : until.value ? parseBeijingField(until.value, true) : 0,
          ...Object.fromEntries([...guards].map(([key, x]) => [key, x.checked]))
        };
        mutate(replace ? "supersede" : m ? "update" : "create", payload, (x) => memoryDetail(x.id));
      },
      m ? () => memoryDetail(m.id) : close
    );
  }
  const memoryDetail = createLibraryDetail(ctx, {
    lookup: (id) => byId.get(id),
    view: () => data,
    hasChildren: (id) => eventChildren.has(id),
    drawer,
    isCurrent,
    mutate,
    confirmAction,
    editForm,
    confirmDelete,
    memoryForm,
    locate(id) {
      close();
      resetFilters();
      state.value = "all";
      tab = "graph";
      graphView.connected = false;
      graphView.cutoff = null;
      focusId = id;
      draw();
    }
  });
  refresh();
  const dispose = () => {
    stopped = true;
    filter.cancel();
    organize.dispose();
    removeGraph();
    close();
    exitGraph(false);
    base.remove();
  };
  ctx.signal?.addEventListener("abort", dispose, { once: true });
  return { dispose };
}

// ui/log-view.js
var logModes = { hybrid: "混合检索", local: "本地检索", fallback: "已回退本地" };
var rerankModes = { applied: "重排序已应用", fallback: "重排序已回退", skipped: "未执行重排序" };
var rerankReasons = {
  local: "本次仅使用本地检索",
  automatic: "自动召回不执行重排序",
  "empty-query": "检索词为空",
  "insufficient-candidates": "符合发送条件的候选不足 2 条",
  permission: "重排序未开启或授权已变更",
  configuration: "请检查重排序地址、模型和密钥",
  concurrency: "请求并发已满",
  quota: "已用完今日模型请求额度",
  timeout: "重排序请求超时",
  request: "重排序接口请求失败",
  response: "重排序接口响应无效",
  "data-changed": "检索期间数据已变更"
};
var logCategories = {
  memory: "记忆",
  owner: "主人档案",
  system: "系统",
  recall: "召回",
  reminder: "约定提醒",
  job: "整理"
};
var logSources = { owner: "主人", model: "模型", system: "系统", unknown: "未知来源" };
var recallChannels = { panel: "记忆库", tool: "模型工具", local: "本地" };
var logActions = {
  recall: "召回",
  search: "查询记忆",
  read: "读取记忆",
  history: "读取修订历史",
  recent: "列出近期记忆",
  range: "按时段查找",
  stats: "读取统计",
  related: "查找关联",
  organize: "整理",
  manualOrganize: "手动整理",
  scheduledOrganize: "定时整理",
  manualReflection: "手动反思",
  scheduledReflection: "定时反思",
  runNow: "手动整理",
  cancelJob: "取消整理",
  reminisce: "自主回忆",
  create: "新增记忆",
  update: "修订记忆",
  backfill: "补记",
  verify_backfill: "核实补记",
  archive: "归档记忆",
  restore: "恢复记忆",
  restoreVersion: "还原历史版本",
  confirm: "确认记忆",
  confirmBackfill: "核实补记",
  supersede: "标记取代",
  supplement: "补充记忆",
  complete: "完成约定",
  cancel: "取消约定",
  link: "添加关联",
  unlink: "移除关联",
  suppress: "修改召回限制",
  purge: "永久删除",
  mergeEvent: "整合同事件",
  unmergeEvent: "撤销同事件整合",
  ignoreRelation: "忽略关联候选",
  merge_event: "整合同事件",
  unmerge_event: "撤销同事件整合",
  ignore_relation: "忽略关联候选",
  duplicates: "检查重复",
  conflicts: "检查冲突",
  fading: "检查淡忘记忆",
  expired: "检查过期记忆",
  commitments: "检查待办约定",
  relation_candidates: "查找关联候选",
  find_existing: "查找已有记忆",
  qualityScan: "检查记忆质量",
  qualityMerge: "合并重复记忆",
  qualityRestore: "撤销质量合并",
  ownerSave: "编辑档案",
  ownerRead: "读取主人档案",
  ownerSuggest: "建议修改档案",
  suggest: "建议修改档案",
  ownerApprove: "采纳档案建议",
  ownerReject: "拒绝档案建议",
  setReminder: "设置或改期",
  snoozeReminder: "稍后提醒",
  cancelReminder: "取消提醒",
  set_reminder: "设置或改期",
  snooze_reminder: "稍后提醒",
  cancel_reminder: "取消提醒",
  reminder_status: "读取提醒状态",
  dispatch: "请求投递",
  render: "会话渲染",
  reconcile: "状态核对",
  saveSettings: "保存设置",
  storeKey: "保存向量密钥",
  storeRerankKey: "保存重排序密钥",
  backup: "备份",
  restoreBackup: "恢复备份",
  import: "导入数据",
  export: "导出数据",
  reindex: "更新向量索引",
  clear: "清空数据",
  clearAll: "清空数据"
};
var logStates = {
  success: "成功",
  ok: "成功",
  done: "已完成",
  active: "生效",
  archived: "已归档",
  candidate: "待确认",
  conflict: "冲突",
  fuzzy: "模糊",
  faded: "淡出",
  expired: "已过期",
  approved: "已采纳",
  rejected: "已拒绝",
  ...jobStates
};
function rerankDiagnostics(data) {
  const box2 = el("div", "sa-rerank");
  box2.dataset.rerankStatus = data.status;
  const meta = [
    Number.isInteger(data.candidates) ? `${data.candidates} 条候选` : "",
    Number.isFinite(data.elapsedMs) ? `${data.elapsedMs} ms` : ""
  ].filter(Boolean);
  box2.append(
    bar(el("span", "sy-pill", rerankModes[data.status] ?? "重排序状态未知"), hint(meta.join(" · ")))
  );
  if (data.status === "fallback") box2.append(hint("保留原检索排序，不影响本次结果。"));
  if (data.reason && data.reason !== "ok")
    box2.append(hint(rerankReasons[data.reason] ?? "当前未能执行重排序。"));
  if (data.status !== "applied") return box2;
  const changes = data.changes ?? [];
  if (!changes.length) {
    box2.append(hint("本次重排序未改变位次。"));
    return box2;
  }
  const table = el("table", "sa-rerank-table");
  table.append(el("caption", "", "位次变化（未列出的候选位次不变）"));
  const head = table.createTHead().insertRow();
  for (const label2 of ["记忆编号", "重排序前", "重排序后"]) {
    const cell = el("th", "", label2);
    cell.scope = "col";
    head.append(cell);
  }
  const rows = table.createTBody();
  for (const { id, before, after } of changes) {
    const row = rows.insertRow();
    row.append(el("td", "", id), el("td", "", before), el("td", "", after));
  }
  box2.append(table);
  return box2;
}
function logHistory(ctx, id, parent, current) {
  if (!/^M[a-f0-9]{16}$/.test(id)) return;
  const history = el("details", "sa-advanced sa-log-history");
  const content = el("div", "sa-body");
  history.append(el("summary", "", `查看修订历史 · ${id}`), content);
  parent.append(history);
  let loaded = false;
  history.ontoggle = async () => {
    if (!history.open || loaded || !current(history)) return;
    loaded = true;
    content.replaceChildren(hint("正在读取修订历史…"));
    try {
      const rows = await ctx.call("history", { id });
      if (!current(history)) return;
      const nodes = document.createDocumentFragment();
      for (const row of rows) {
        const revision = el("article", "sa-log-revision");
        revision.append(el("strong", "", row.title), hint(formatBeijingTime(row.updatedAt)), el("div", "", row.content));
        nodes.append(revision);
      }
      if (!rows.length) nodes.append(hint("暂无修订，或这条记忆已被永久删除。"));
      content.replaceChildren(nodes);
    } catch (e) {
      if (!current(history)) return;
      loaded = false;
      content.replaceChildren(hint(`${textError(e)} · 重新展开可重试`));
    }
  };
}
function recallLog(ctx, detail, status, box2, current) {
  const mode = logModes[status];
  const metadata = [
    detail.auto === true ? "记忆注入" : detail.auto === false ? "主动查询" : "",
    recallChannels[detail.channel],
    Number.isFinite(detail.returned) && Number.isFinite(detail.candidates) ? `返回 ${detail.returned}/${detail.candidates} 条` : "",
    mode && `${detail.rerank ? "初始排序：" : ""}${mode}`,
    Number.isFinite(detail.chars) ? `${detail.chars} 字符` : "",
    Number.isFinite(detail.elapsedMs) ? `${detail.elapsedMs} ms` : ""
  ].filter(Boolean);
  if (metadata.length) box2.append(hint(metadata.join(" · ")));
  if (status === "fallback") box2.append(hint("混合检索未完成，已回退至本地检索。"));
  if (detail.rerank) box2.append(rerankDiagnostics(detail.rerank));
  for (const hit of detail.hits ?? []) {
    const row = el("div", "sa-log-hit");
    const score = Number.isFinite(hit.score) ? `得分 ${hit.score.toFixed(3)}` : "";
    row.append(hint([hit.id, score, hit.reasons?.join("、")].filter(Boolean).join(" · ")));
    logHistory(ctx, hit.id, row, current);
    box2.append(row);
  }
  const reasons = Object.entries(detail.excluded ?? {}).map(([key, count]) => `${key} ${count}`);
  if (reasons.length) box2.append(hint("排除：" + reasons.join(" · ")));
}
function operationRow(ctx, row, current) {
  const entry = el("details", "sa-row sa-log-entry");
  const title = el("summary");
  const details = el("div", "sa-log-detail");
  const category = logCategories[row.category] ?? "其他分类";
  const action = row.category === "owner" && row.action === "read" ? "读取主人档案" : logActions[row.action];
  const status = row.category === "reminder" ? reminderState(row.status) : row.category === "recall" ? logModes[row.status] ?? logStates[row.status] : logStates[row.status];
  title.append(
    el("strong", "", action ?? category + "操作"),
    el("span", "sy-pill", category),
    el("span", "sy-pill", logSources[row.source] ?? logSources.unknown)
  );
  if (row.status) title.append(el("span", "sy-pill", status ?? "状态未知"));
  title.append(el("span", "sy-hint sa-log-time", formatBeijingTime(row.at)));
  entry.append(title, details);
  if (row.id) details.append(hint(`关联编号：${row.id}`));
  const data = row.detail ?? {};
  if (row.category === "recall") recallLog(ctx, data, row.status, details, current);
  if (row.category === "job") {
    const fields = [
      jobModes[data.mode],
      data.trigger === "manual" ? "主人手动发起" : data.trigger === "scheduled" ? "定时发起" : "",
      Number.isFinite(data.count) ? `来源 ${data.count} 条` : "",
      Number.isFinite(data.creates) ? `新增 ${data.creates} 条` : "",
      Number.isFinite(data.updates) ? `修订 ${data.updates} 条` : "",
      Number.isFinite(data.reviewed) ? `回顾 ${data.reviewed} 条` : "",
      Number.isFinite(data.links) ? `连线 ${data.links} 条` : "",
      data.reflection && !row.action?.endsWith("Reflection") && "含反思"
    ];
    if (fields.some(Boolean)) details.append(hint(fields.filter(Boolean).join(" · ")));
    if (row.id && row.status === "completed" && ["manualReflection", "scheduledReflection"].includes(row.action)) {
      const summary = el("div", "sa-body");
      details.append(el("strong", "", "反思总结"), summary);
      let generation = 0;
      entry.ontoggle = async () => {
        const request = ++generation;
        summary.textContent = "";
        if (!entry.open || !current(entry)) return;
        summary.textContent = "正在读取…";
        const active = () => request === generation && entry.open && current(entry);
        try {
          const value = await ctx.call("reflectionSummary", { id: row.id });
          if (active()) summary.textContent = value || "本次没有保存总结。";
        } catch {
          if (active()) summary.textContent = "读取失败，请收起后重新展开。";
        }
      };
    }
  }
  if (row.category === "reminder") {
    if (data.reason) details.append(hint(reminderReason(data.reason)));
    for (const [label2, from, to] of [
      ["提醒", data.fromRemindAt, data.remindAt],
      ["截止", data.fromDueAt, data.dueAt]
    ]) {
      if (from !== to) details.append(hint(`${label2}：${formatBeijingTime(from, "未设置")} → ${formatBeijingTime(to, "未设置")}`));
      else if (Number.isFinite(to) && to > 0) details.append(hint(`${label2}：${formatBeijingTime(to)}`));
    }
  }
  logHistory(ctx, row.id, details, current);
  if (!details.childElementCount) details.append(hint("此操作没有更多详情。"));
  return entry;
}

// ui/settings-form.js
var writes = Promise.resolve();
function waitForSettingsWrites() {
  return writes;
}
function field(parent, label2, input2, wide = false) {
  const wrap2 = el("label", "sa-field" + (wide ? " sa-wide" : ""));
  input2.setAttribute("aria-label", label2);
  wrap2.append(el("span", "", label2), input2);
  parent.append(wrap2);
  return wrap2;
}
var selectOptions = (choices, value) => {
  const input2 = el("select", "sy-input");
  for (const [key, name2] of choices) input2.add(new Option(name2, key));
  input2.value = value;
  return input2;
};
async function settings(ctx, page) {
  let saved = await ctx.call("readSettings", {});
  const fields = [], after = [], dirty = /* @__PURE__ */ new Map();
  let sequence = 0;
  const savedNotice = el("span", "sy-pill", "自动保存");
  page.actions.append(savedNotice);
  function report() {
    savedNotice.textContent = dirty.size ? "待保存 " + dirty.size + " 项" : "已自动保存";
  }
  function valueOf(key) {
    return key.startsWith("halfLives.") ? saved.halfLives[key.split(".")[1]] : saved[key];
  }
  function add(parent, key, title, options = {}) {
    const initial = valueOf(key), flag = typeof initial === "boolean", numeric = options.min !== void 0;
    const node = options.choices ? selectOptions(options.choices, initial) : el("input", flag ? "" : "sy-input");
    node.name = key;
    const wrap2 = field(parent, title, node, options.wide);
    if (flag) {
      node.type = "checkbox";
      node.checked = initial;
      wrap2.className = "sa-switch" + (options.wide ? " sa-wide" : "");
    } else if (!options.choices) {
      node.type = numeric ? "number" : "text";
      node.value = initial ?? "";
      if (numeric) {
        node.min = String(options.min);
        node.max = String(options.max);
        node.step = "1";
        node.required = true;
      } else {
        node.maxLength = options.maxLength ?? 512;
        node.placeholder = options.placeholder ?? "";
        node.spellcheck = false;
        node.autocomplete = "off";
      }
    }
    if (options.description) {
      const detail = el("span", "sy-hint sa-field-description", options.description);
      detail.id = "sy-setting-description-" + key;
      node.setAttribute("aria-describedby", detail.id);
      wrap2.firstElementChild.append(detail);
    }
    const err = el("span", "sa-error");
    err.hidden = true;
    err.setAttribute("role", "alert");
    wrap2.append(err);
    let timer, revision = 0, composing = false;
    const read = () => flag ? node.checked : numeric ? node.valueAsNumber : node.value.trim();
    const error = (message) => {
      err.textContent = message;
      err.hidden = !message;
      node.setAttribute("aria-invalid", String(!!message));
    };
    function flush() {
      if (!timer) return;
      clearTimeout(timer);
      timer = void 0;
      const id = revision, value = read();
      if (!node.validity.valid || numeric && !Number.isSafeInteger(value)) {
        error(`请输入 ${node.min}～${node.max} 的整数`);
        return;
      }
      const patch = key.startsWith("halfLives.") ? { halfLives: { [key.split(".")[1]]: value } } : { [key]: value };
      const scope = value === true && options.enableScope;
      const target = scope ? scope(saved, dirty) : null;
      function revert(message = "") {
        node.checked = !!valueOf(key);
        dirty.delete(key);
        report();
        error(message);
      }
      if (scope && !target) {
        revert("请先保存接口地址和模型名");
        return;
      }
      if (value === true && options.confirm) {
        void ask(options.confirm).then((ok) => {
          if (id !== revision) return;
          if (!ok) {
            revert();
            return;
          }
          commit();
        });
      } else commit();
      function commit() {
        writes = writes.then(async () => {
          if (id !== revision) return;
          if (scope && target !== scope(saved, dirty)) {
            revert("接口或模型已变更，请重新确认");
            return;
          }
          if (value !== valueOf(key)) {
            saved = await ctx.call("saveSettings", patch);
          }
          if (id !== revision) return;
          dirty.delete(key);
          error("");
          report();
          if (!flag && document.activeElement !== node) node.value = String(valueOf(key));
          if (!page.dead) for (const cb of after) cb(saved, key);
        }).catch((e) => {
          if (id === revision) {
            error("未保存 · " + textError(e));
            savedNotice.textContent = "有未保存的设置";
            if (flag || options.choices) {
              if (flag) node.checked = !!valueOf(key);
              else node.value = valueOf(key);
              dirty.delete(key);
            }
          }
        });
      }
    }
    function ask(note) {
      return new Promise((resolve) => {
        if (page.dead || ctx.signal?.aborted) {
          resolve(false);
          return;
        }
        node.disabled = true;
        const holder = el("div", "sa-confirm sa-wide");
        const done = (ok) => {
          ctx.signal?.removeEventListener("abort", cancel);
          node.disabled = false;
          holder.remove();
          resolve(ok);
        };
        const cancel = () => done(false);
        holder.append(
          el("span", "", note),
          button("取消", cancel),
          button("确认开启", () => done(true), true)
        );
        ctx.signal?.addEventListener("abort", cancel, { once: true });
        wrap2.after(holder);
      });
    }
    function mark(immediate) {
      clearTimeout(timer);
      revision = ++sequence;
      dirty.set(key, revision);
      error("");
      report();
      timer = setTimeout(flush, 500);
      if (immediate) flush();
    }
    if (flag || options.choices) node.addEventListener("change", () => mark(true));
    else {
      node.addEventListener("compositionstart", () => {
        composing = true;
        clearTimeout(timer);
        timer = void 0;
      });
      node.addEventListener("compositionend", () => {
        composing = false;
        mark(false);
      });
      node.addEventListener("input", (e) => {
        if (!composing && !e.isComposing) mark(false);
      });
      node.addEventListener("blur", flush);
      node.addEventListener("keydown", (e) => {
        if (!e.isComposing && e.key === "Enter") {
          e.preventDefault();
          flush();
        }
      });
    }
    fields.push(flush);
    return node;
  }
  const flushAll = () => fields.forEach((flush) => flush());
  page.setLeave(flushAll);
  return {
    add,
    after,
    get saved() {
      return saved;
    },
    async settled() {
      flushAll();
      await writes;
      if (dirty.size) throw Error("请先修正未保存的设置");
      return saved;
    }
  };
}
function grid(parent) {
  const box2 = el("div", "sa-grid");
  parent.append(box2);
  return box2;
}
function advanced(parent, label2, description) {
  const panel = el("details", "sa-advanced"), body = el("div", "sa-body");
  panel.append(el("summary", "", label2), body);
  if (description) body.append(hint(description));
  parent.append(panel);
  return body;
}
function number(add, box2, key, label2, min, max) {
  return add(box2, key, label2, { min, max });
}
function featureState(editor, parent, key, label2, requirements) {
  const state = hint("");
  state.classList.add("sa-feature-state");
  state.dataset.feature = key;
  const update = (cfg) => {
    const pending = requirements.filter(([setting]) => !cfg[setting]).map(([, name2]) => name2);
    state.textContent = label2 + "：" + (pending.length ? "需开启" + pending.join("、") : "所需开关已全部开启");
  };
  parent.append(state);
  update(editor.saved);
  editor.after.push(update);
}
function statusReader(ctx, page, method, show, fail) {
  let version = 0;
  return async () => {
    if (page.dead) return false;
    const request = ++version;
    let timer;
    try {
      const deadline = new Promise((_, reject) => {
        timer = setTimeout(() => reject(Error("读取超时")), 8e3);
      });
      const data = await Promise.race([ctx.call(method, {}), deadline]);
      if (page.dead || request !== version) return false;
      show(data);
      return true;
    } catch {
      if (!page.dead && request === version) fail();
      return false;
    } finally {
      clearTimeout(timer);
    }
  };
}
function reflectionCard(ctx, page, editor) {
  const box2 = page.card("每日反思");
  const fields = grid(box2);
  fields.classList.add("sa-compact");
  editor.add(fields, "dailyReflectionEnabled", "启用每日反思", {
    description: "定时回顾当天经历，手动和定时合计每天可完成一次。",
    confirm: "每日按北京时间独立调用模型回顾当天的对话和记忆，可能产生费用。"
  });
  const state = hint("正在读取反思状态…");
  const today = hint("");
  state.setAttribute("role", "status");
  const refresh = statusReader(ctx, page, "reflectionStatus", (s) => {
    today.textContent = s.pending ? "反思中" : s.completedToday ? "今日已完成" : "今日未完成";
    const next = formatBeijingTime(s.nextAt, "未安排", "minutes");
    const date = formatBeijingTime(Date.now(), "", "minutes").slice(0, -5).trim();
    state.textContent = `新增 ${s.createsToday}/${s.createLimit} · 下次反思 ${next.replace(date, "今日")}`;
    const outcome = s.lastReason || jobStates[s.lastStatus] || s.lastStatus;
    if (outcome) state.textContent += ` · 最近结果：${outcome}`;
  }, () => {
    today.textContent = "";
    state.textContent = "读取反思状态失败，请刷新重试。";
  });
  const run = page.action("立即反思", async () => {
    await editor.settled();
    if (page.dead) return;
    try {
      const result = await ctx.call("runReflection", {});
      return [jobStates[result.status] ?? result.status, result.reason].filter(Boolean).join(" · ");
    } finally {
      await refresh();
    }
  }, { inlineLabel: "确认反思", message: "将调用模型，可能产生费用。" });
  const actions = bar(run, today);
  actions.classList.add("sa-reflection-actions");
  fields.append(actions);
  const options = grid(advanced(box2, "高级设置 · 反思时间和新增上限"));
  editor.add(options, "reflectionTime", "反思时间（北京时间）", { placeholder: "22:00", maxLength: 5 });
  number(editor.add, options, "reflectionCreates", "每日反思新增上限", 1, 2);
  fields.after(state);
  editor.after.push((_, key) => {
    if (key === "dailyReflectionEnabled" || key.startsWith("reflection") || key === "memoryRead" || key === "memoryWrite") void refresh();
  });
  return refresh;
}
function systemSettings(page, editor, ctx) {
  const { add } = editor;
  if (editor.saved.migrationWarning) page.card("升级设置提示", editor.saved.migrationWarning);
  const permissionCard = page.card("模型权限");
  const permissions = grid(permissionCard);
  add(permissions, "memoryRead", "读取记忆", {
    description: "允许模型查询和读取已存记忆，不等于开启记忆注入。"
  });
  add(permissions, "memoryWrite", "写入记忆", { description: "允许模型记录和修订记忆。" });
  add(permissions, "memoryManage", "管理记忆", {
    description: "允许模型管理记忆状态和关联，不含永久删除。"
  });
  add(permissions, "ownerRead", "读取主人档案", { description: "允许模型查看已保存的主人档案。" });
  add(permissions, "ownerSuggest", "建议修改主人档案", {
    description: "模型只可提交建议，由你在主人档案页审核。"
  });
  add(permissions, "reminderEnabled", "启用会话约定提醒", {
    description: "按设定时间提醒未完成的约定。关闭后停止待处理的提醒。",
    confirm: "允许织忆为可管理的待办约定请求会话提醒。提醒可能进入会话上下文，不能保证主人收到。"
  });
  const writing = grid(
    advanced(permissionCard, "高级设置 · 记忆写入限额", "记录的来源与确认依据会保留。")
  );
  number(add, writing, "maxNewHour", "每小时新增上限", 1, 1e3);
  number(add, writing, "maxNewDay", "每日新增上限", 1, 1e4);
  const schedule = page.card("定时整理");
  const plan = grid(schedule);
  add(plan, "scheduleEnabled", "启用定时整理", {
    description: "有新经历时自动整理，关闭后仍可手动整理。"
  });
  add(plan, "jobLinkRemote", "允许整理连线使用外部模型", {
    description: "手动和定时整理共用。关闭后只在本地核验连线，不影响搜索和写入查重。",
    confirm: "手动和定时整理核对普通关联时，可向模型设置中已启用的向量检索和重排序服务发送原话摘录。向量服务还可能收到缺少向量的记忆标题和摘要，重排序服务会收到两条记忆的标题和摘要。即使关闭自动索引也可能发送。外部服务可能记录输入并收费。"
  });
  const scheduleRequirements = [
    ["memoryRead", "读取记忆"],
    ["scheduleEnabled", "定时整理"]
  ];
  const states2 = el("div", "sa-job-states");
  plan.append(states2);
  featureState(editor, states2, "schedule", "定时整理", scheduleRequirements);
  featureState(editor, states2, "scheduleWrite", "定时整理写入", [
    ...scheduleRequirements,
    ["memoryWrite", "写入记忆"]
  ]);
  featureState(editor, states2, "jobLinks", "整理连线", [["memoryRead", "读取记忆"], ["memoryManage", "管理记忆"]]);
  const scheduleFields = grid(
    advanced(schedule, "高级设置 · 整理方式、时段和上限", "指定时刻和休眠区间按北京时间填写。")
  );
  scheduleFields.classList.add("sa-compact");
  const organizeModes = ["auto", "cognition", "main", "manual"];
  add(scheduleFields, "jobMode", "整理方式", { choices: organizeModes.map((key) => [key, jobModes[key]]) });
  add(scheduleFields, "scheduleMode", "时间模式", {
    choices: [
      ["random", "随机间隔"],
      ["fixed", "固定间隔"],
      ["clock", "指定时刻"]
    ]
  });
  number(add, scheduleFields, "intervalMinutes", "间隔（分钟）", 1, 10080);
  number(add, scheduleFields, "jitterPercent", "随机偏移（±%）", 0, 90);
  add(scheduleFields, "clockTimes", "指定时刻（逗号分隔）", { placeholder: "08:00,20:00" });
  add(scheduleFields, "sleep", "休眠时段（留空不休眠）", { placeholder: "00:00~07:00" });
  number(add, scheduleFields, "dailyJobs", "每日整理上限", 1, 100);
  number(add, scheduleFields, "jobCreates", "单次新增上限", 1, 100);
  number(add, scheduleFields, "jobUpdates", "单次修订上限", 1, 100);
  number(add, scheduleFields, "jobLinks", "单次连线上限", 1, 3);
  const refreshReflection = reflectionCard(ctx, page, editor);
  const reminisce = page.card("自主回忆");
  const revisit = grid(reminisce);
  add(revisit, "reminisceEnabled", "允许随会话静默回忆", {
    description: "在本地筛选记忆，供后续会话参考。",
    confirm: "允许织忆在启用的场景中回顾记忆，结果可供模型参考。它不会由织忆主动向外部渠道发送。"
  });
  number(add, revisit, "reminisceDaily", "每日自主回忆上限", 1, 24);
  featureState(editor, reminisce, "reminisce", "自主回忆", [
    ["memoryRead", "读取记忆"],
    ["reminisceEnabled", "自主回忆"]
  ]);
  const triggers = grid(reminisce);
  add(triggers, "reminisceContext", "情境回忆", { description: "只参考近期可信的控制台或桌宠消息。" });
  add(triggers, "reminisceEmotion", "情绪回忆", {
    description: "只匹配近期可信的控制台或桌宠消息中明确表达的正向情绪。"
  });
  add(triggers, "reminisceAnniversary", "纪念日回忆", {
    description: "按北京时间，匹配往年同一天发生且有「纪念日」或 anniversary 标签的记忆。"
  });
  add(triggers, "reminisceCommitments", "约定回忆", {
    description: "近期可信消息中提到相关线索时，回顾尚未完成的约定。"
  });
  reminisce.append(
    hint("四种场景均关闭时，自主回忆仍可随机回顾较早的普通记忆；关闭「允许随会话静默回忆」即可完全停用。")
  );
  const revisitLimits = grid(
    advanced(reminisce, "高级设置 · 回忆冷却与去重", "填 0 表示不限制相应间隔。")
  );
  number(add, revisitLimits, "reminisceCooldownMinutes", "两次回忆最短间隔（分钟）", 0, 10080);
  number(add, revisitLimits, "reminisceRepeatDays", "同一条记忆去重（天）", 0, 3650);
  const recallCard = page.card("记忆注入");
  const recall = grid(recallCard);
  add(recall, "autoRecall", "启用记忆注入", {
    description: "重建提示词时加入置顶摘要，交接后提醒未完成的约定。"
  });
  number(add, recall, "recallLimit", "召回条数上限（交接最多 3 条）", 1, 50);
  const recallLimits = grid(advanced(recallCard, "高级设置 · 注入预算"));
  number(add, recallLimits, "recallChars", "总字符预算", 100, 16e3);
  number(add, recallLimits, "summaryChars", "单条摘要上限", 20, 2e3);
  number(add, recallLimits, "coreChars", "置顶记忆预算", 0, 8e3);
  number(add, recallLimits, "repeatMinutes", "重复抑制（分钟）", 0, 1440);
  const decayCard = page.card("自然遗忘");
  add(grid(decayCard), "decayEnabled", "启用自然遗忘", {
    description: "普通记忆逐渐淡忘，缓冲期后归档，不会删除。"
  });
  const decay = grid(advanced(
    decayCard,
    "高级设置 · 遗忘速度",
    "各类记忆的基础半衰期以天为单位，数值越大，遗忘越慢。珍贵、锁定的记忆和未完成的约定不会自然衰减。"
  ));
  number(add, decay, "graceDays", "淡出后缓冲天数", 0, 3650);
  for (const [kind, label2] of Object.entries(kinds))
    number(add, decay, "halfLives." + kind, label2, 1, 3650);
  const clean = grid(advanced(decayCard, "高级设置 · 永久清理"));
  add(clean, "autoClean", "永久清理过期归档", {
    confirm: "开启后，超过保留天数且不受保护的归档记忆可能被永久删除。请先备份。"
  });
  number(add, clean, "cleanDays", "归档保留（天）", 1, 36500);
  return refreshReflection;
}

// ui/key-card.js
function keyCard(ctx, page, editor, parent, {
  label: label2,
  placeholder,
  configured,
  missing,
  keySetField,
  resetOn,
  method,
  failure,
  switched,
  success,
  spellcheck,
  save,
  extraActions = []
}) {
  const input2 = el("input", "sy-input sa-grow");
  input2.type = "password";
  input2.autocomplete = "new-password";
  input2.maxLength = 2048;
  if (spellcheck !== void 0) input2.spellcheck = spellcheck;
  input2.setAttribute("aria-label", label2);
  const info = hint("");
  function showKeyState(set) {
    input2.placeholder = set ? "已配置 · 留空保持不变" : placeholder;
    info.textContent = set ? configured : missing;
  }
  async function storeKey(value, binding, isCurrent) {
    try {
      const result = await ctx.call(method, { key: value, ...binding });
      if (!result?.keySet) throw Error();
    } catch {
      throw Error(failure);
    }
    input2.value = "";
    if (!isCurrent()) return switched;
    showKeyState(true);
    return success;
  }
  showKeyState(editor.saved[keySetField]);
  editor.after.push((cfg, name2) => {
    if (resetOn.includes(name2)) {
      input2.value = "";
      showKeyState(cfg[keySetField]);
    }
  });
  const saveButton = page.action("保存密钥", () => save(input2, storeKey), "", true);
  const row = wrap("sa-key-bar", input2, saveButton, ...extraActions);
  parent.append(row, info);
  return input2;
}

// ui/model-settings.js
var rebuildQuestion = (count) => `将向当前向量接口发送全库 ${count} 条符合条件的记忆标题和摘要，包含已索引的记忆，可能产生费用。`;
function rebuildOutcome(result) {
  const outcome = result.ok && result.pending === 0 ? "重建完成" : "未全部完成";
  return `${outcome} · 已索引 ${result.indexed} · 待处理 ${result.pending}${result.lastError ? " · " + result.lastError : ""}`;
}
async function modelSettings(ctx, page) {
  const editor = await settings(ctx, page), { add } = editor;
  const connection = page.card("向量检索");
  const vectorSwitch = add(connection, "embeddingEnabled", "启用向量检索", {
    description: "也用于 AI 写入查重。整理连线外发需在「系统设置 → 定时整理」中另行授权。",
    enableScope: (c, d) => c.baseUrl && c.model && !["provider", "baseUrl", "model"].some((k) => d.has(k)) ? JSON.stringify([c.provider, c.baseUrl, c.model]) : "",
    confirm: "检索词、AI 写入查重的待存标题和摘要（缺省时取正文开头）会发往该接口，可能产生费用。自动索引或重建索引时，符合条件的记忆标题和摘要也会发往该接口。另行授权整理连线后，可能发送原话摘录及缺少向量的记忆标题、摘要。关闭自动索引仍可能临时计算向量。"
  });
  const fields = el("div", "sa-grid sa-model-embed-grid");
  connection.append(fields);
  add(fields, "provider", "协议", {
    choices: [
      ["openai", "OpenAI 兼容"],
      ["ollama", "Ollama"]
    ]
  });
  add(fields, "model", "向量模型", { placeholder: "模型 ID", maxLength: 200 });
  const endpoint = add(fields, "baseUrl", "接口地址", {
    placeholder: "https://… 或 http://localhost:…"
  });
  const head = connection, overview = hint(""), details = hint(""), result = el("output", "sa-probe-result");
  const probe = page.action(
    "测试连接",
    async () => {
      await editor.settled();
      const r = await ctx.call("probe", {});
      await page.refresh();
      if (!r.ok) throw Error("连接测试失败");
      return `连接正常 · ${r.dimensions} 维 · ${r.elapsedMs} ms`;
    },
    "将向已保存的接口发送测试文本，可能产生费用。",
    false,
    result
  );
  const reindex = page.action(
    "重建向量",
    async ({ confirmation }) => {
      await editor.settled();
      if (page.dead) return;
      const r = await ctx.call("reindex", { confirmation });
      await page.refresh();
      return rebuildOutcome(r);
    },
    async () => {
      await editor.settled();
      if (page.dead) return;
      const confirmation = await ctx.call("vectorStatus", { rebuild: true });
      if (!confirmation) throw Error("请先启用向量检索。");
      return { message: rebuildQuestion(confirmation.eligible), confirmation };
    }
  );
  keyCard(ctx, page, editor, connection, {
    label: "接口密钥",
    placeholder: "粘贴 API 密钥",
    configured: "当前接口已配置密钥，不会回显。",
    missing: "未配置密钥（仅免鉴权服务可留空）。",
    keySetField: "keySet",
    resetOn: ["provider", "baseUrl"],
    method: "storeKey",
    failure: "保存密钥失败，请检查密钥格式或宿主权限",
    switched: "接口已切换，请重新保存密钥",
    success: "密钥已绑定当前接口",
    extraActions: [probe],
    async save(key, storeKey) {
      const cfg = await editor.settled();
      if (!cfg.baseUrl || !endpoint.value.trim()) throw Error("请先填写接口地址");
      const value = key.value.trim();
      if (!value) throw Error("请先输入密钥");
      key.disabled = true;
      try {
        return await storeKey(
          value,
          { url: cfg.baseUrl, provider: cfg.provider },
          () => editor.saved.baseUrl === cfg.baseUrl && editor.saved.provider === cfg.provider
        );
      } finally {
        key.disabled = false;
      }
    }
  });
  head.append(result);
  add(connection, "autoIndex", "自动补齐向量索引", {
    description: "与向量检索同时开启时，自动发送符合条件的标题和摘要补齐索引。"
  });
  const indexMeta = el("div", "sa-meta-line");
  indexMeta.append(reindex, overview);
  head.append(indexMeta);
  featureState(editor, indexMeta, "autoIndex", "自动索引", [
    ["embeddingEnabled", "向量检索"],
    ["autoIndex", "自动补齐向量索引"]
  ]);
  head.append(details);
  rerankSettings(ctx, page, editor);
  const budget = page.card(
    "请求预算",
    "向量检索与重排序共用每日请求上限和并发额度；每日额度按北京时间计算。"
  );
  const limits = el("div", "sa-grid sa-budget-grid");
  budget.append(limits);
  number(add, limits, "dailyRequests", "每日请求上限", 1, 1e5);
  number(add, limits, "batchSize", "每批条数", 1, 128);
  number(add, limits, "concurrency", "并发请求数", 1, 8);
  number(add, limits, "timeoutMs", "请求超时（毫秒）", 100, 6e4);
  page.setRefresh(async () => {
    const s = await ctx.call("vectorStatus", {});
    overview.textContent = "向量索引 " + s.indexed + " / " + s.eligible + " · 待处理 " + s.pending + " · " + (s.dimensions || "—") + " 维 · 今日请求 " + s.today + " / " + s.dailyRequests;
    details.textContent = s.lastError || "";
    details.hidden = !s.lastError;
  });
  editor.after.push((cfg, k) => {
    if (["baseUrl", "model", "provider", "embeddingEnabled"].includes(k)) {
      vectorSwitch.checked = cfg.embeddingEnabled;
      result.textContent = k !== "embeddingEnabled" && cfg.model && cfg.baseUrl && !cfg.embeddingEnabled ? "请重新开启向量检索，并重建或自动补齐向量索引。" : "";
    }
  });
  editor.after.push(() => {
    void page.refresh().catch((e) => page.status(textError(e), true));
  });
}
function rerankSettings(ctx, page, editor) {
  const { add } = editor;
  const body = page.card("重排序");
  const destination = (cfg) => cfg.rerankUrl && cfg.rerankModel ? JSON.stringify([cfg.rerankUrl, cfg.rerankModel]) : "";
  const rankSwitch = add(body, "rerankEnabled", "启用重排序", {
    description: "配合向量检索用于 AI 写入查重。整理连线外发需在「系统设置 → 定时整理」中另行授权。",
    confirm: "开启后，主动检索词、向量查重时的待存标题和摘要（缺省时取正文开头）及候选标题、摘要可能发往当前重排序接口。另行授权整理连线后，即使向量检索关闭，也可能发送原话摘录和两条记忆的标题、摘要。外部服务可能记录输入或产生费用。",
    enableScope: (cfg, dirty) => dirty.has("rerankUrl") || dirty.has("rerankModel") ? "" : destination(cfg)
  });
  const fields = el("div", "sa-grid sa-model-rerank-grid");
  body.append(fields);
  add(fields, "rerankModel", "重排序模型", { placeholder: "模型 ID", maxLength: 200 });
  const url = add(fields, "rerankUrl", "重排序接口完整地址", {
    placeholder: "填写完整接口地址（含路径）"
  });
  const feedback = el("output", "sa-probe-result");
  const probe = page.action(
    "测试排序",
    async ({ scope }) => {
      const cfg = await editor.settled();
      if (page.dead) return;
      if (scope !== destination(cfg)) throw Error("重排序接口或模型已变更，请重新确认");
      let r;
      try {
        r = await ctx.call("probeRerank", {});
      } catch {
        throw Error("重排序连接测试失败，请检查地址、模型和密钥");
      }
      void page.refresh().catch(() => {
      });
      if (!r?.ok)
        throw Error(
          `重排序连接测试失败${Number.isFinite(r?.elapsedMs) ? " · " + r.elapsedMs + " ms" : ""}，请检查连接配置和请求额度`
        );
      return `重排序连接正常 · ${r.elapsedMs} ms`;
    },
    () => {
      const scope = destination(editor.saved);
      if (!scope) throw Error("请先保存重排序接口地址和模型名");
      return { scope, message: "将向已保存的重排序接口发送合成测试文本，不使用检索词或记忆；可能产生费用。" };
    },
    false,
    feedback
  );
  const input2 = keyCard(ctx, page, editor, body, {
    label: "重排序接口密钥",
    placeholder: "粘贴重排序 API 密钥",
    configured: "当前重排序接口已配置密钥，不会回显。",
    missing: "未配置密钥（非本机接口须配置；免鉴权本机接口可留空）。",
    keySetField: "rerankKeySet",
    resetOn: ["rerankUrl"],
    method: "storeRerankKey",
    failure: "保存重排序密钥失败，请检查密钥格式或宿主权限",
    switched: "重排序密钥已保存至原地址，请为当前地址单独配置",
    success: "重排序密钥已绑定当前接口",
    spellcheck: false,
    extraActions: [probe],
    async save(input3, storeKey) {
      const value = input3.value.trim();
      if (!value) throw Error("请先输入重排序密钥");
      const requested = url.value.trim();
      input3.disabled = true;
      try {
        const cfg = await editor.settled();
        if (page.dead) return;
        if (!cfg.rerankUrl || requested !== cfg.rerankUrl) throw Error("请先保存重排序接口地址");
        return await storeKey(value, { url: cfg.rerankUrl }, () => editor.saved.rerankUrl === cfg.rerankUrl);
      } finally {
        input3.disabled = false;
      }
    }
  });
  input2.oninput = () => feedback.textContent = "";
  editor.after.push((cfg, name2) => {
    if (["rerankUrl", "rerankModel", "rerankEnabled"].includes(name2)) {
      rankSwitch.checked = cfg.rerankEnabled;
      feedback.textContent = name2 !== "rerankEnabled" && destination(cfg) && !cfg.rerankEnabled ? "请确认配置后重新开启重排序。" : "";
    }
  });
  body.append(feedback);
  const tuning = grid(
    advanced(
      body,
      "高级设置 · 重排序范围与超时",
      "与向量服务共用每日请求和并发额度；可在下方「请求预算」调整。"
    )
  );
  number(add, tuning, "rerankCandidates", "最多送入重排序（条）", 2, 100);
  number(add, tuning, "rerankLimit", "最多提到前面（条）", 1, 50);
  number(add, tuning, "rerankTimeoutMs", "重排序超时（毫秒）", 100, 6e4);
  const compare = advanced(
    body,
    "检索对照测试",
    "运行一次主动检索，查看返回结果和重排序前后的位次变化。不需要关闭再开启重排序来做对照。"
  );
  const query = el("input", "sy-input sa-grow");
  query.type = "search";
  query.autocomplete = "off";
  query.maxLength = 16e3;
  query.placeholder = "输入不含秘密的检索词";
  query.setAttribute("aria-label", "重排序对照检索词");
  const result = el("div", "sa-rerank-results");
  const signature = (cfg) => JSON.stringify([cfg.rerankEnabled, destination(cfg), cfg.embeddingEnabled, cfg.provider, cfg.baseUrl]);
  const run = page.action(
    "运行对照检索",
    async ({ term, scope }) => {
      const cfg = await editor.settled();
      if (page.dead) return;
      if (signature(cfg) !== scope || query.value.trim() !== term)
        throw Error("检索词或模型设置已更改，请重新确认");
      result.replaceChildren();
      let r;
      try {
        r = await ctx.call("search", { query: term });
      } catch {
        throw Error("对照检索失败，请重试");
      }
      if (page.dead) return;
      if (logModes[r.mode])
        result.append(hint(`初始排序：${logModes[r.mode]}${r.notice ? " · " + r.notice : ""}`));
      if (r.rerank) result.append(rerankDiagnostics(r.rerank));
      else
        result.append(
          hint(cfg.rerankEnabled ? "本次检索未返回重排序诊断。" : "重排序未开启，本次仅使用初始排序。")
        );
      const rows = r.rows ?? [];
      result.append(el("h4", "", "返回结果（按本次检索排序）"));
      if (!rows.length) result.append(hint("没有匹配的记忆。"));
      else {
        const list = el("ol", "sa-rerank-order");
        for (const { title, id } of rows) {
          const item = el("li", "", title || "未命名记忆");
          item.append(hint(id));
          list.append(item);
        }
        result.append(list);
      }
      void page.refresh().catch(() => {
      });
      return `对照检索完成 · 返回 ${rows.length} 条`;
    },
    () => {
      const term = query.value.trim();
      if (!term) {
        query.focus();
        throw Error("请先输入检索词");
      }
      const cfg = editor.saved;
      const destinations = [
        cfg.rerankEnabled ? "候选记忆标题和摘要可能连同检索词发往重排序接口。" : "",
        cfg.embeddingEnabled ? "检索词可能发往向量检索接口，若启用了自动索引，符合条件的记忆标题和摘要也可能发往该接口。" : ""
      ].filter(Boolean);
      return {
        term,
        scope: signature(cfg),
        message: destinations.length ? destinations.join("") + "可能产生费用，确认继续？" : "当前未开启向量检索或重排序，本次仅在本地检索。"
      };
    },
    true
  );
  query.onkeydown = (e) => {
    if (!e.isComposing && e.key === "Enter") {
      e.preventDefault();
      run.click();
    }
  };
  compare.append(bar(query, run), result);
}

// ui/data-management.js
function dataManagement(ctx, page, editor) {
  const section = page.card(
    "数据管理",
    "管理织忆的数据。导出和本机备份都是明文 JSON，内含记忆、关联、修订、主人档案和档案建议；不含密钥、设置或质量撤销流水。请妥善保管。"
  );
  const edgeReport = (r) => `关联：新增 ${r.addedEdges} 条，重复 ${r.duplicateEdges} 条，冲突跳过 ${r.skippedEdges} 条。`;
  const transfer = el("div", "sa-data-group");
  transfer.append(
    el("h4", "", "导出与导入"),
    hint("追加导入不覆盖已有记忆。同 ID 的正文、类型和归属一致时可补充关联。主人档案仅填充空白字段。")
  );
  const backups = el("div", "sa-data-group");
  backups.append(
    el("h4", "", "本机备份与恢复"),
    hint("恢复会用所选本机备份替换当前数据，操作前会自动备份。")
  );
  const cleanup = el("div", "sa-data-group sa-data-danger");
  cleanup.append(
    el("h4", "", "清空数据"),
    hint(
      "清空当前记忆库、主人档案、索引和日志。会先创建本机备份，保留已有备份、宿主历史、设置、API 密钥，以及浏览器中的头像和视图偏好。"
    )
  );
  section.append(transfer, backups, cleanup);
  const indexNotice = el("div", "sa-bar");
  indexNotice.setAttribute("role", "status");
  async function showIndexNotice(parent) {
    indexNotice.remove();
    if (page.dead) return;
    try {
      const status = await ctx.call("vectorStatus", { afterTransfer: true });
      if (!status || page.dead) return;
      const rebuild = page.action(
        "重建向量",
        () => change(async () => {
          try {
            const result = await ctx.call("reindex", { afterTransfer: status });
            return rebuildOutcome(result);
          } finally {
            await showIndexNotice(parent);
          }
        }),
        rebuildQuestion(status.eligible)
      );
      indexNotice.replaceChildren(
        hint(`全库还有 ${status.pending} 条记忆待索引。自动补齐已关闭，手动重建将处理全部 ${status.eligible} 条符合条件的记忆。`),
        rebuild
      );
    } catch {
      indexNotice.replaceChildren(hint("暂时无法读取向量索引状态，请在「模型设置」中查看。"));
    }
    if (!page.dead) parent.append(indexNotice);
  }
  let changing = false;
  async function change(fn) {
    if (changing) throw Error("另一项数据操作正在进行，请稍后重试");
    changing = true;
    try {
      return await fn();
    } finally {
      changing = false;
    }
  }
  const selector = el("select", "sy-input sa-grow");
  selector.setAttribute("aria-label", "选择备份");
  selector.add(new Option("正在读取备份…", ""));
  const refresh = statusReader(ctx, page, "backups", (rows) => {
    const selected = selector.value;
    selector.replaceChildren(new Option(rows.length ? "请选择备份" : "暂无备份", ""));
    for (const name2 of rows) {
      const [kind, ts] = name2.split("-");
      const label2 = { legacy: "旧版记忆", manual: "手动", before: "操作前", auto: "自动" }[kind] ?? kind;
      selector.add(
        new Option(
          `${formatBeijingTime(Number(ts))}（北京时间） · ${label2} · ${name2.slice(-13, -5)}`,
          name2
        )
      );
    }
    selector.value = rows.includes(selected) ? selected : "";
  }, () => selector.replaceChildren(new Option("读取备份失败，请刷新重试", "")));
  async function refreshed(message, select = "") {
    try {
      if (!await refresh()) return message + "（备份列表未刷新，可手动刷新。）";
      if (select) selector.value = select;
      return message;
    } catch {
      return message + "（备份列表未刷新，可手动刷新。）";
    }
  }
  const backup = page.action(
    "立即备份",
    () => change(async () => {
      const r = await ctx.call("backup", {});
      return refreshed("备份已保存：" + r.name, r.name);
    })
  );
  const restore = page.action(
    "恢复备份",
    ({ name: name2 }) => change(async () => {
      await ctx.call("restoreBackup", { name: name2 });
      resetImport();
      await showIndexNotice(backups);
      return refreshed("已恢复所选备份");
    }),
    () => {
      const name2 = selector.value;
      if (!name2) throw Error("请先选择备份");
      return {
        name: name2,
        message: `用此备份替换当前数据：${selector.selectedOptions[0].textContent}。恢复前会自动备份当前数据。`
      };
    }
  );
  const reminderNotice = hint();
  reminderNotice.append(el("strong", "", "备份不含提醒计划和提醒日志，恢复备份或清空数据后，两者都会被删除，无法从备份找回。"));
  backups.append(bar(backup, selector, restore), reminderNotice);
  const backupFields = grid(advanced(backups, "高级设置 · 自动备份"));
  editor.add(backupFields, "backupEnabled", "每天自动备份");
  number(editor.add, backupFields, "backupKeep", "自动备份保留份数", 1, 100);
  const clearPhrase = "清空织忆数据";
  cleanup.append(
    bar(
      page.action(
        "清空织忆数据",
        ({ phrase }) => change(async () => {
          await ctx.call("clearData", { confirm: phrase });
          resetImport();
          indexNotice.remove();
          return refreshed("已清空织忆数据。操作前的备份仍可用于恢复。");
        }),
        {
          phrase: clearPhrase,
          message: "这会删除当前的记忆和修订、关联、主人档案及建议，并清除索引和日志。若需找回数据，请恢复操作前的本机备份。"
        }
      )
    )
  );
  const file = el("input", "sy-input sa-grow");
  file.type = "file";
  file.accept = "application/json,.json";
  file.setAttribute("aria-label", "选择织忆文件");
  const preview = el("div");
  let revision = 0;
  function resetImport() {
    revision++;
    preview.replaceChildren();
    file.value = "";
  }
  file.onchange = async () => {
    const current = ++revision;
    preview.replaceChildren();
    const f = file.files?.[0];
    if (!f) return;
    try {
      if (f.size > 20 * 1024 * 1024) throw Error("导入文件超过 20 MB");
      let data;
      try {
        data = JSON.parse(await f.text());
      } catch {
        throw Error("文件不是有效的 JSON");
      }
      const report = await ctx.call("import", { data, preview: true });
      if (current !== revision || page.dead) return;
      preview.append(
        hint(
          `预计新增 ${report.added} 条记忆，跳过 ${report.skipped} 条；导入 ${report.ownerFields} 个主人档案字段、${report.ownerSuggestions} 条档案建议。`
        ),
        hint(edgeReport(report)),
        bar(
          page.action(
            "导入数据",
            () => change(async () => {
              if (current !== revision) throw Error("文件已改变，请重新选择");
              file.disabled = true;
              try {
                const r = await ctx.call("import", { data, preview: false });
                resetImport();
                await showIndexNotice(transfer);
                return refreshed(
                  `已新增 ${r.added} 条记忆，跳过 ${r.skipped} 条；已导入 ${r.ownerFields} 个主人档案字段、${r.ownerSuggestions} 条档案建议。${edgeReport(r)}`
                );
              } finally {
                file.disabled = false;
              }
            }),
            "导入会追加数据，且只填充空白的主人档案字段。操作前自动备份。",
            true
          )
        )
      );
    } catch (e) {
      if (current === revision) preview.replaceChildren(el("p", "sa-error", textError(e)));
    }
  };
  const download = page.action(
    "导出 JSON",
    async () => {
      const data = await ctx.call("export", {});
      const url = URL.createObjectURL(
        new Blob([JSON.stringify(data, null, 2)], { type: "application/json" })
      );
      const a = el("a");
      a.href = url;
      a.download = "织忆-" + Date.now() + ".json";
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 3e4);
      return "已发起下载";
    },
    "导出文件为明文，含完整记忆正文及修订、主人档案和档案建议。请妥善保管。"
  );
  transfer.append(bar(download, file), preview);
  return refresh;
}

// ui/admin.js
function view(ctx, title, subtitle) {
  const host = el("div", "sa-page"), header = el("header", "sa-head"), heading = el("div"), actions = bar();
  heading.append(el("h2", "", title), hint(subtitle));
  header.append(heading, actions);
  const feedback = el("div", "sa-status"), message = el("span");
  feedback.setAttribute("role", "status");
  feedback.hidden = true;
  feedback.append(message);
  host.append(header, feedback);
  ctx.root.append(host);
  let serial = 0, dead = false, leave = () => {
  }, refresh = async () => {
  }, confirmationSerial = 0, activeConfirmation;
  function status(text, bad = false) {
    if (dead) return;
    feedback.hidden = !text;
    feedback.dataset.error = String(bad);
    message.textContent = text;
  }
  function card(name2, desc) {
    const section = el("section", "sy-card"), title2 = el("div", "sa-title"), body = el("div", "sa-body");
    title2.append(el("span", "sa-number", String(++serial).padStart(2, "0")), el("h3", "", name2));
    section.append(title2, body);
    if (desc) body.append(hint(desc));
    host.append(section);
    return body;
  }
  function action(label2, fn, question = "", primary = false, output = null) {
    function report(msg, bad = false) {
      if (!output) return status(msg, bad);
      output.textContent = msg;
      output.classList.toggle("sa-error", bad);
    }
    const run = async (details) => {
      if (dead || btn2.disabled) return;
      btn2.disabled = true;
      const original = btn2.textContent;
      btn2.textContent = "处理中…";
      if (output) report("测试中…");
      try {
        const msg = await fn(details);
        if (msg) report(msg);
      } catch (e) {
        report(textError(e), true);
      } finally {
        btn2.textContent = original;
        btn2.disabled = false;
      }
    };
    const btn2 = button(
      label2,
      async () => {
        if (!question) {
          void run();
          return;
        }
        const toggled = activeConfirmation?.button === btn2 && activeConfirmation.node.isConnected;
        const confirmed = toggled && activeConfirmation.inline;
        activeConfirmation?.close();
        const serial2 = ++confirmationSerial;
        if (confirmed) return run(confirmed);
        if (toggled) return;
        let details;
        try {
          details = typeof question === "function" ? question() : question;
          if (typeof details?.then === "function") details = await details;
        } catch (e) {
          if (serial2 === confirmationSerial) report(textError(e), true);
          return;
        }
        if (!details || dead || !btn2.isConnected || serial2 !== confirmationSerial) return;
        if (typeof details === "string") details = { message: details };
        if (details.inlineLabel && !details.phrase) {
          const note = hint(details.message);
          const close2 = () => {
            cancel2.remove();
            note.remove();
            btn2.textContent = label2;
            btn2.setAttribute("aria-expanded", "false");
            btn2.removeEventListener("keydown", escape);
            activeConfirmation = void 0;
          };
          const cancel2 = button("取消", () => {
            close2();
            btn2.focus();
          });
          const escape = (e) => {
            if (e.key === "Escape") {
              e.stopPropagation();
              cancel2.click();
            }
          };
          btn2.textContent = details.inlineLabel;
          btn2.setAttribute("aria-expanded", "true");
          btn2.after(cancel2, note);
          btn2.addEventListener("keydown", escape);
          cancel2.addEventListener("keydown", escape);
          activeConfirmation = { button: btn2, node: cancel2, close: close2, inline: details };
          return;
        }
        const confirm2 = el("div", "sa-confirm");
        confirm2.setAttribute("role", "group");
        confirm2.setAttribute("aria-label", label2 + "确认");
        const close = () => {
          confirm2.remove();
          btn2.setAttribute("aria-expanded", "false");
          if (activeConfirmation?.node === confirm2) activeConfirmation = void 0;
        };
        const cancel = button("取消", () => {
          close();
          btn2.focus();
        });
        const ok = button(
          "确认" + label2,
          () => {
            if (input2 && input2.value !== details.phrase) return;
            close();
            void run(details);
          },
          true
        );
        confirm2.append(el("span", "", details.message));
        let input2;
        if (details.phrase) {
          input2 = el("input", "sy-input");
          input2.type = "text";
          input2.autocomplete = "off";
          input2.spellcheck = false;
          field(confirm2, `输入「${details.phrase}」以确认`, input2, true).classList.add("sa-confirm-field");
          ok.disabled = true;
          input2.oninput = () => {
            ok.disabled = input2.value !== details.phrase;
          };
        }
        confirm2.append(cancel, ok);
        btn2.after(confirm2);
        btn2.setAttribute("aria-expanded", "true");
        confirm2.onkeydown = (e) => {
          if (e.key === "Escape") {
            e.stopPropagation();
            close();
            btn2.focus();
          }
        };
        activeConfirmation = { button: btn2, node: confirm2, close };
        (input2 ?? cancel).focus();
      },
      primary
    );
    if (question) btn2.setAttribute("aria-expanded", "false");
    return btn2;
  }
  function dispose() {
    if (dead) return;
    leave();
    dead = true;
    activeConfirmation?.close();
  }
  ctx.signal?.addEventListener("abort", dispose, { once: true });
  const page = {
    host,
    actions,
    card,
    status,
    action,
    dispose,
    get dead() {
      return dead;
    },
    setLeave: (f) => leave = f,
    refresh: () => refresh(),
    setRefresh: (f) => {
      refresh = f;
      actions.append(action("刷新", f));
    }
  };
  return page;
}
function start(ctx, title, subtitle, build) {
  const page = view(ctx, title, subtitle);
  async function load() {
    page.status("正在读取…");
    try {
      await waitForSettingsWrites();
      if (page.dead) return;
      await build(page);
      if (!page.dead) {
        page.status("");
        await page.refresh();
      }
    } catch (e) {
      page.status(textError(e), true);
    }
  }
  void load();
  return { dispose: page.dispose };
}
function mountLogs(ctx) {
  return start(ctx, "操作日志", "从新到旧查看操作；时间按北京时间显示。日志不保存记忆正文。", async (page) => {
    const editor = await settings(ctx, page);
    if (page.dead) return;
    const body = page.card("操作记录");
    const list = el("div", "sa-list");
    const filters = el("div", "sa-log-filters");
    const category = selectOptions([["all", "全部分类"], ...Object.entries(logCategories)], "all");
    const source = selectOptions([["all", "全部来源"], ...Object.entries(logSources)], "all");
    field(filters, "筛选分类", category);
    field(filters, "筛选来源", source);
    const indicator = hint("");
    indicator.setAttribute("role", "status");
    let generation = 0;
    let clearing = false;
    let position = 0;
    let cursors = [null];
    let nextCursor = null;
    const previous = button("上一页", () => void load(position - 1));
    const next = button("下一页", () => {
      if (nextCursor == null) return;
      cursors[position + 1] = nextCursor;
      void load(position + 1);
    });
    body.append(filters, list, bar(previous, indicator, next));
    const controls = page.card("日志管理", "默认保留 30 天。超过保留期限的日志会自动清理。");
    editor.add(grid(controls), "logDays", "操作日志保留（天）", { min: 1, max: 3650 });
    const clear = page.action(
      "清空操作日志",
      async () => {
        clearing = true;
        ++generation;
        previous.disabled = next.disabled = true;
        try {
          await ctx.call("clearOperationLogs", { confirm: true });
        } finally {
          clearing = false;
          await reload();
        }
        return "操作日志已清空";
      },
      "此操作将清空全部操作日志和反思总结，不能撤销。不会删除记忆及其修订历史。"
    );
    controls.append(bar(clear));
    async function load(index) {
      if (page.dead || clearing) return;
      const request = ++generation;
      const args = { limit: 30, category: category.value, source: source.value };
      if (cursors[index] != null) args.cursor = cursors[index];
      const current = () => request === generation && !page.dead;
      previous.disabled = next.disabled = true;
      indicator.textContent = "正在读取…";
      list.replaceChildren();
      try {
        const { items, nextCursor: upcoming } = await ctx.call("operationLogs", args);
        if (!current()) return;
        if (!items.length && index > 0) return reload();
        const active = (node) => current() && list.contains(node);
        list.replaceChildren(...items.map((row) => operationRow(ctx, row, active)));
        if (!items.length) list.append(el("div", "sa-empty", "暂无匹配的操作日志。"));
        position = index;
        nextCursor = upcoming;
        indicator.textContent = `第 ${index + 1} 页`;
        previous.disabled = index === 0;
        next.disabled = nextCursor == null;
      } catch (e) {
        if (!current()) return;
        indicator.textContent = "读取失败";
        list.replaceChildren(el("p", "sa-error", textError(e)), bar(button("重试", () => void load(index))));
      }
    }
    function reload() {
      cursors = [null];
      return load(0);
    }
    category.onchange = source.onchange = reload;
    editor.after.push((_, key) => {
      if (key === "logDays") void reload();
    });
    page.setRefresh(reload);
  });
}
function mountModel(ctx) {
  return start(
    ctx,
    "模型设置",
    "两项功能可独立开启。外部服务可能记录检索词和符合条件的记忆标题、摘要并产生费用，请勿输入秘密。",
    (page) => modelSettings(ctx, page)
  );
}
function mountSettings(ctx) {
  return start(
    ctx,
    "系统设置",
    "修改后自动保存。新装启用后，模型可以读取、写入和管理记忆，三项权限可分别关闭。",
    async (page) => {
      const editor = await settings(ctx, page);
      const reflection = systemSettings(page, editor, ctx);
      const backups = dataManagement(ctx, page, editor);
      page.setRefresh(async () => {
        await Promise.all([reflection(), backups()]);
      });
    }
  );
}

// <stdin>
var mounts = { library: mountLibrary, owner: mountOwner, quality: mountQuality, settings: mountSettings, model: mountModel, logs: mountLogs };
var stdin_default = { panels: Object.fromEntries(Object.entries(mounts).map(([id, mount]) => [id, {
  async mount(ctx) {
    const root = document.createElement("div");
    root.className = "sy";
    root.dataset.panel = id;
    ctx.root.append(root);
    const controller = new AbortController(), abort = () => controller.abort();
    ctx.signal?.addEventListener("abort", abort, { once: true });
    const call = (action, args = {}) => ctx.invoke(action, [args]);
    const child = await mount({ root, signal: controller.signal, call });
    return { dispose() {
      abort();
      child?.dispose?.();
      ctx.signal?.removeEventListener("abort", abort);
      root.remove();
    } };
  }
}])) };
export {
  stdin_default as default
};
