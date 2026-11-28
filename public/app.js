/* Workers AI Chat — 前端逻辑 */

const LS = {
  convs: "cfchat.convs",
  active: "cfchat.active",
  collapsed: "cfchat.collapsed",
  model: "cfchat.model",
};

const $ = (id) => document.getElementById(id);

const els = {
  app: $("app"),
  sidebar: $("sidebar"),
  collapseBtn: $("collapseBtn"),
  expandBtn: $("expandBtn"),
  newChatBtn: $("newChatBtn"),
  convList: $("convList"),
  settingsBtn: $("settingsBtn"),
  messages: $("messages"),
  input: $("input"),
  sendBtn: $("sendBtn"),
  modelChip: $("modelChip"),
  modelChipText: $("modelChipText"),
  modelChipDot: document.querySelector("#modelChip .chip-dot"),
  settingsView: $("settingsView"),
  closeSettings: $("closeSettings"),
  closeSettings2: $("closeSettings2"),
  accountId: $("accountId"),
  apiToken: $("apiToken"),
  apiBase: $("apiBase"),
  aiPill: $("aiPill"),
  apiPill: $("apiPill"),
  bindWarn: $("bindWarn"),
  modelActions: $("modelActions"),
  testModelBtn: $("testModelBtn"),
  addModelBtn: $("addModelBtn"),
  fetchModelBtn: $("fetchModelBtn"),
  modelSelect: $("modelSelect"),
  bindStatus: $("bindStatus"),
  modeBadge: $("modeBadge"),
  saveBtn: $("saveBtn"),
  saveHint: $("saveHint"),
  clearCacheBtn: $("clearCacheBtn"),
  alsoClearApi: $("alsoClearApi"),
  cacheHint: $("cacheHint"),
  modal: $("modal"),
  modalTitle: $("modalTitle"),
  modalBody: $("modalBody"),
  modalFoot: $("modalFoot"),
  modalClose: $("modalClose"),
  toast: $("toast"),
};

/* ------------------------------------------------------- 本地存储 */

function load(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

function save(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* 忽略配额/隐私模式 */
  }
}

let convs = load(LS.convs, []);
let activeId = load(LS.active, null);
let selectedModel = load(LS.model, "");
let library = [];
let serverStatus = { kv: false, ai: false, apiBound: false, mode: "none", model: "" };
let sending = false;
let abortCtl = null;

const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);

let toastTimer = null;
function toast(text, ms = 2200) {
  els.toast.textContent = text;
  els.toast.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => els.toast.classList.remove("show"), ms);
}

const activeConv = () => convs.find((c) => c.id === activeId) || null;

function persist() {
  save(LS.convs, convs);
  save(LS.active, activeId);
  save(LS.model, selectedModel);
}

/* ------------------------------------------------------- 侧边栏 */

function renderConvList() {
  els.convList.innerHTML = "";

  if (convs.length === 0) {
    const hint = document.createElement("div");
    hint.className = "muted small";
    hint.style.padding = "6px 10px";
    hint.textContent = "还没有对话，点上方「新对话」开始。";
    els.convList.appendChild(hint);
    return;
  }

  const sorted = [...convs].sort((a, b) => b.updatedAt - a.updatedAt);

  for (const conv of sorted) {
    const row = document.createElement("button");
    row.className = "conv-item" + (conv.id === activeId ? " active" : "");
    row.type = "button";

    const title = document.createElement("span");
    title.className = "title";
    title.textContent = conv.title || "新对话";

    const del = document.createElement("span");
    del.className = "del";
    del.title = "删除";
    del.innerHTML = '<svg viewBox="0 0 24 24" width="14" height="14"><path d="M4 7h16M9 7V5h6v2M7 7l1 12h8l1-12" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>';
    del.addEventListener("click", (e) => {
      e.stopPropagation();
      removeConv(conv.id);
    });

    row.append(title, del);
    row.addEventListener("click", () => {
      if (sending) return toast("正在生成，先等这次回答结束");
      activeId = conv.id;
      persist();
      renderConvList();
      renderMessages();
      closeMobileSidebar();
    });

    els.convList.appendChild(row);
  }
}

function removeConv(id) {
  convs = convs.filter((c) => c.id !== id);
  if (activeId === id) activeId = convs[0]?.id ?? null;
  persist();
  renderConvList();
  renderMessages();
}

function newChat() {
  if (sending) return toast("正在生成，先等这次回答结束");

  const conv = { id: uid(), title: "新对话", createdAt: Date.now(), updatedAt: Date.now(), messages: [] };
  convs.push(conv);
  activeId = conv.id;
  persist();
  renderConvList();
  renderMessages();
  closeMobileSidebar();
  els.input.focus();
}

/* ------------------------------------------------------- 消息 */

function buildMessage(role, content, think) {
  const row = document.createElement("div");
  row.className = "msg " + (role === "user" ? "user" : "ai");

  const avatar = document.createElement("div");
  avatar.className = "avatar " + (role === "user" ? "me" : "ai");
  avatar.textContent = role === "user" ? "我" : "AI";

  const holder = document.createElement("div");
  holder.className = "msg-body";

  let thinkBox = null;
  if (role !== "user") {
    thinkBox = document.createElement("div");
    thinkBox.className = "think";
    thinkBox.textContent = think || "";
    holder.appendChild(thinkBox);
  }

  const bubble = document.createElement("div");
  bubble.className = "bubble";
  bubble.textContent = content || "";
  holder.appendChild(bubble);

  if (role !== "user") {
    const actions = document.createElement("div");
    actions.className = "msg-actions";
    const copy = document.createElement("button");
    copy.type = "button";
    copy.textContent = "复制";
    copy.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(bubble.textContent || "");
        toast("已复制");
      } catch {
        toast("复制失败，请手动选择");
      }
    });
    actions.appendChild(copy);
    holder.appendChild(actions);
  }

  row.append(avatar, holder);
  row._bubble = bubble;
  row._think = thinkBox;
  return row;
}

function renderMessages() {
  els.messages.innerHTML = "";
  const conv = activeConv();

  if (!conv || conv.messages.length === 0) {
    const wrap = document.createElement("div");
    wrap.className = "empty-state";
    wrap.innerHTML = `
      <div class="empty-icon">
        <svg viewBox="0 0 24 24" width="26" height="26"><path d="M4 5h16v10H9l-4 4V5z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>
      </div>
      <div class="empty-title">今天我能为你提供什么帮助？</div>
      <div class="muted">聊天记录只保存在本浏览器，换设备不同步。</div>`;
    els.messages.appendChild(wrap);
    return;
  }

  const inner = document.createElement("div");
  inner.className = "messages-inner";
  els.messages.appendChild(inner);

  for (const m of conv.messages) inner.appendChild(buildMessage(m.role, m.content, m.think));

  scrollToBottom(true);
}

function scrollToBottom(force) {
  const box = els.messages;
  const nearBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 120;
  if (force || nearBottom) box.scrollTop = box.scrollHeight;
}

/* ------------------------------------------------------- 发送 */

async function send() {
  if (sending) return;
  const text = els.input.value.trim();
  if (!text) return;

  let conv = activeConv();
  if (!conv) {
    conv = { id: uid(), title: "新对话", createdAt: Date.now(), updatedAt: Date.now(), messages: [] };
    convs.push(conv);
    activeId = conv.id;
  }

  conv.messages.push({ role: "user", content: text });
  conv.updatedAt = Date.now();
  if (!conv.title || conv.title === "新对话") conv.title = text.slice(0, 24) || "新对话";

  els.input.value = "";
  autoGrow();
  persist();
  renderConvList();
  renderMessages();

  const inner = els.messages.querySelector(".messages-inner");
  const aiRow = buildMessage("ai", "", "");
  const bubble = aiRow._bubble;
  const thinkBox = aiRow._think;
  const caret = document.createElement("span");
  caret.className = "caret";
  bubble.appendChild(caret);
  inner.appendChild(aiRow);
  scrollToBottom(true);

  setBusy(true);
  abortCtl = new AbortController();

  const history = conv.messages.map((m) => ({ role: m.role, content: m.content }));
  let acc = "";
  let thinkAcc = "";
  let errorMsg = "";

  try {
    const res = await fetch("/api/chat", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ messages: history, model: selectedModel || undefined, stream: true }),
      signal: abortCtl.signal,
    });

    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      throw new Error(data.error || `请求失败：HTTP ${res.status}`);
    }
    if (!res.body) throw new Error("浏览器不支持流式响应");

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      buffer += decoder.decode(value, { stream: true });

      let nl;
      while ((nl = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, nl).trim();
        buffer = buffer.slice(nl + 1);

        if (!line.startsWith("data:")) continue;
        const payload = line.slice(5).trim();
        if (!payload || payload === "[DONE]") continue;

        let obj;
        try {
          obj = JSON.parse(payload);
        } catch {
          continue;
        }

        if (obj.error) {
          errorMsg = String(obj.error);
          continue;
        }

        if (obj.think) {
          thinkAcc += obj.think;
          thinkBox.textContent = thinkAcc;
          thinkBox.scrollTop = thinkBox.scrollHeight;
          scrollToBottom(false);
        }

        if (obj.delta) {
          acc += obj.delta;
          bubble.textContent = acc;
          bubble.appendChild(caret);
          scrollToBottom(false);
        }
      }
    }
  } catch (err) {
    if (err.name === "AbortError") {
      acc += acc ? "\n\n（已停止）" : "（已停止）";
    } else {
      errorMsg = err.message || String(err);
    }
  } finally {
    caret.remove();
    setBusy(false);

    const finalText = errorMsg ? (acc ? `${acc}\n\n⚠️ ${errorMsg}` : `⚠️ ${errorMsg}`) : acc || "（没有收到内容）";

    conv.messages.push({ role: "assistant", content: finalText, think: thinkAcc });
    conv.updatedAt = Date.now();
    persist();

    bubble.textContent = finalText;

    if (errorMsg) {
      toast(errorMsg, 3600);
      if (/未填写 API 或未绑定 AI 调用/.test(errorMsg)) openSettings();
    }
  }
}

function setBusy(busy) {
  sending = busy;
  els.sendBtn.dataset.busy = busy ? "1" : "0";
  els.sendBtn.title = busy ? "停止生成" : "发送";
}

function stop() {
  if (abortCtl) {
    try {
      abortCtl.abort();
    } catch {
      /* noop */
    }
    abortCtl = null;
  }
}

/* ------------------------------------------------------- 弹窗 */

function openModal(title, bodyNodes, footNodes) {
  els.modalTitle.textContent = title;
  els.modalBody.innerHTML = "";
  els.modalFoot.innerHTML = "";

  (Array.isArray(bodyNodes) ? bodyNodes : [bodyNodes]).forEach((n) => n && els.modalBody.appendChild(n));
  (Array.isArray(footNodes) ? footNodes : [footNodes]).forEach((n) => n && els.modalFoot.appendChild(n));

  els.modal.hidden = false;
}

function closeModal() {
  els.modal.hidden = true;
  els.modalBody.innerHTML = "";
  els.modalFoot.innerHTML = "";
}

const emptyLine = (text) => {
  const d = document.createElement("div");
  d.className = "model-empty";
  d.textContent = text;
  return d;
};

/* ------------------------------------------------------- 设置：状态 */

function setPill(el, on) {
  el.className = "pill " + (on ? "on" : "off");
  el.innerHTML = `<i></i>${on ? "已绑定" : "未绑定"}`;
}

async function refreshStatus() {
  try {
    const s = await (await fetch("/api/status")).json();
    serverStatus = s;

    setPill(els.aiPill, s.ai);
    setPill(els.apiPill, s.apiBound);

    els.modelActions.hidden = !(s.ai || s.apiBound);
    els.bindWarn.hidden = !(s.ai && !s.apiBound);

    if (s.mode === "none") {
      els.modeBadge.textContent = "未配置";
      els.modeBadge.className = "badge err";
      els.modelChipDot.classList.add("off");
    } else {
      els.modeBadge.textContent = s.mode === "api" ? "接 API" : "绑定优先";
      els.modeBadge.className = "badge ok";
      els.modelChipDot.classList.remove("off");
    }

    els.bindStatus.textContent =
      `KV：${s.kv ? "已绑定" : "未绑定（模型库与 API 配置无法保存）"}　·　` +
      `调用方式：${s.mode === "api" ? "接 API" : s.mode === "binding" ? "绑定优先（失败才走 API）" : "未配置"}`;

    if (s.accountId && !els.accountId.value) els.accountId.placeholder = `已保存：${s.accountId}`;
    if (s.apiBase && !els.apiBase.value) els.apiBase.value = s.apiBase;

    await refreshLibrary();
  } catch {
    els.bindStatus.textContent = "无法读取服务端状态（Worker 是否已部署？）";
  }
}

async function refreshLibrary() {
  try {
    const data = await (await fetch("/api/library")).json();
    library = Array.isArray(data.models) ? data.models : [];
  } catch {
    library = [];
  }

  renderModelSelect();
  els.testModelBtn.disabled = library.length === 0;
  updateChip();
}

function renderModelSelect() {
  const prev = selectedModel;
  els.modelSelect.innerHTML = "";

  if (library.length === 0) {
    const opt = document.createElement("option");
    opt.value = "";
    opt.textContent = "尚未添加模型";
    els.modelSelect.appendChild(opt);
    if (!selectedModel) selectedModel = "";
    return;
  }

  for (const m of library) {
    const opt = document.createElement("option");
    opt.value = m.id;
    opt.textContent = m.label && m.label !== m.id ? `${m.label}` : m.id;
    els.modelSelect.appendChild(opt);
  }

  const keep = library.some((m) => m.id === prev) ? prev : library[0].id;
  selectedModel = keep;
  els.modelSelect.value = keep;
  persist();
}

function updateChip() {
  const label = selectedModel ? selectedModel.replace("@cf/", "") : "未添加模型";
  els.modelChipText.textContent = label;
  els.modelChip.classList.toggle("empty", !selectedModel);
}

/* 把当前选择的模型写进 KV，多设备一致 */
async function saveModelToKv(id) {
  if (!id) return;
  try {
    await fetch("/api/model", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: id }),
    });
  } catch {
    /* 离线或 KV 未绑定：本地已保存，不打断使用 */
  }
}

/* 聊天框里直接选模型，不用回设置页 */
function openModelPicker() {
  const body = document.createElement("div");

  if (serverStatus.ai && !serverStatus.apiBound) {
    const warn = document.createElement("div");
    warn.className = "warn";
    warn.textContent = "警告：只绑定无法获取完整模型列表，需绑定API";
    body.appendChild(warn);
  }

  if (library.length === 0) {
    body.appendChild(emptyLine("模型库是空的，先去设置里「获取模型」或「添加模型」。"));
    const foot = document.createElement("div");
    foot.style.marginTop = "12px";
    const go = document.createElement("button");
    go.className = "ghost strong";
    go.textContent = "去设置添加模型";
    go.onclick = () => {
      closeModal();
      openSettings();
    };
    foot.appendChild(go);
    body.appendChild(foot);
    openModal("选择模型", body, null);
    return;
  }

  for (const m of library) {
    const row = document.createElement("button");
    row.type = "button";
    row.className = "model-row" + (m.id === selectedModel ? " active" : "");

    const main = document.createElement("div");
    main.className = "m-main";
    const idEl = document.createElement("div");
    idEl.className = "m-id";
    idEl.textContent = m.label && m.label !== m.id ? `${m.label}` : m.id;
    main.appendChild(idEl);
    const note = document.createElement("div");
    note.className = "m-note";
    note.textContent = m.note || m.id;
    main.appendChild(note);
    row.appendChild(main);

    if (m.id === selectedModel) {
      const check = document.createElement("span");
      check.className = "m-check";
      check.textContent = "✓";
      row.appendChild(check);
    }

    row.onclick = () => pickModel(m.id);
    body.appendChild(row);
  }

  openModal(`选择模型（${library.length}）`, body, null);
}

function pickModel(id) {
  selectedModel = id;
  persist();
  updateChip();
  closeModal();
  toast(`已切换：${id.replace("@cf/", "")}`);
  saveModelToKv(id);
}

/* ------------------------------------------------------- 设置：模型库操作 */

async function addToLibrary(id, label, task) {
  const r = await fetch("/api/library", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ id, label, task }),
  });
  const data = await r.json();
  if (!r.ok) throw new Error(data.error || "添加失败");
  library = data.models || library;
  return data;
}

async function removeFromLibrary(id) {
  const r = await fetch(`/api/library?id=${encodeURIComponent(id)}`, { method: "DELETE" });
  const data = await r.json();
  if (!r.ok) throw new Error(data.error || "移除失败");
  library = data.models || library;
  return data;
}

function openFetchModal() {
  const body = document.createElement("div");
  body.appendChild(emptyLine("正在拉取模型列表…"));

  openModal("获取模型", body, null);

  (async () => {
    let data;
    try {
      const r = await fetch("/api/models/search?task=Text%20Generation");
      data = await r.json();
      if (!r.ok) throw new Error(data.error || `拉取失败：HTTP ${r.status}`);
    } catch (err) {
      body.innerHTML = "";
      body.appendChild(emptyLine(`拉取失败：${err.message}`));
      return;
    }

    const models = data.models || [];
    body.innerHTML = "";

    if (models.length === 0) {
      body.appendChild(emptyLine("没有拿到模型，检查 API Token 权限或稍后再试。"));
      return;
    }

    const hint = document.createElement("div");
    hint.className = "muted small";
    hint.style.marginBottom = "8px";
    hint.textContent = `共 ${models.length} 个（来源：${data.source === "api" ? "Cloudflare API" : "内置目录"}）·点 + 加入模型库，点 − 移出`;
    body.appendChild(hint);

    for (const m of models) {
      const row = document.createElement("div");
      row.className = "model-row";

      const main = document.createElement("div");
      main.className = "model-main";

      const idEl = document.createElement("div");
      idEl.className = "model-id";
      idEl.textContent = m.id;

      const sub = document.createElement("div");
      sub.className = "model-sub";
      sub.textContent = [m.task, m.label && m.label !== m.id ? m.label : ""].filter(Boolean).join(" · ");
      main.append(idEl, sub);

      const btn = document.createElement("button");
      btn.type = "button";
      const inLib = () => library.some((x) => x.id === m.id);
      const paint = () => {
        btn.className = "add-btn " + (inLib() ? "minus" : "plus");
        btn.textContent = inLib() ? "−" : "+";
        btn.title = inLib() ? "移出模型库" : "加入模型库";
      };
      paint();

      btn.addEventListener("click", async () => {
        btn.disabled = true;
        try {
          if (inLib()) await removeFromLibrary(m.id);
          else await addToLibrary(m.id, m.label || m.id, m.task || "");
          renderModelSelect();
          els.testModelBtn.disabled = library.length === 0;
          toast(inLib() ? "已移出" : "已添加");
        } catch (err) {
          toast(err.message, 3200);
        } finally {
          btn.disabled = false;
          paint();
        }
      });

      row.append(main, btn);
      body.appendChild(row);
    }
  })();
}

function openAddModal() {
  const wrap = document.createElement("div");

  const tip = document.createElement("p");
  tip.className = "muted small";
  tip.style.marginBottom = "10px";
  tip.textContent = "直接填 Cloudflare 的模型 ID，例如 @cf/zai-org/glm-4.7-flash";

  const row = document.createElement("div");
  row.className = "inline-field";

  const input = document.createElement("input");
  input.type = "text";
  input.placeholder = "@cf/...";
  input.spellcheck = false;

  const ok = document.createElement("button");
  ok.className = "primary";
  ok.textContent = "添加";

  row.append(input, ok);
  wrap.append(tip, row);

  const submit = async () => {
    const id = input.value.trim();
    if (!id) return toast("先填模型 ID");
    if (!id.startsWith("@cf/")) return toast("模型 ID 通常以 @cf/ 开头", 2600);

    ok.disabled = true;
    try {
      await addToLibrary(id, id, "Text Generation");
      renderModelSelect();
      els.testModelBtn.disabled = false;
      closeModal();
      toast("已添加");
    } catch (err) {
      toast(err.message, 3200);
    } finally {
      ok.disabled = false;
    }
  };

  ok.addEventListener("click", submit);
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") submit();
  });

  openModal("添加模型", wrap, null);
  setTimeout(() => input.focus(), 60);
}

function openTestModal() {
  if (library.length === 0) return toast("先添加模型再测试");

  const body = document.createElement("div");
  body.className = "test-list";

  const tip = document.createElement("div");
  tip.className = "muted small";
  tip.style.marginBottom = "10px";
  tip.textContent = "点一个模型发送一条极短测试请求，成功会显示耗时与回复。";
  body.appendChild(tip);

  const states = new Map();

  for (const m of library) {
    const row = document.createElement("div");
    row.className = "model-row";

    const main = document.createElement("div");
    main.className = "model-main";

    const idEl = document.createElement("div");
    idEl.className = "model-id";
    idEl.textContent = m.id;

    const sub = document.createElement("div");
    sub.className = "model-sub";
    sub.textContent = m.task || "";

    main.append(idEl, sub);

    const state = document.createElement("div");
    state.className = "test-state idle";
    state.textContent = "点击测试";
    states.set(m.id, state);

    row.append(main, state);

    row.addEventListener("click", async () => {
      if (row.dataset.busy === "1") return;
      row.dataset.busy = "1";
      state.className = "test-state run";
      state.textContent = "测试中…";

      try {
        const r = await fetch("/api/test", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ model: m.id }),
        });
        const data = await r.json();

        if (data.ok) {
          state.className = "test-state ok";
          state.textContent = `可用 · ${data.ms} ms`;
          sub.textContent = (data.sample || "").slice(0, 40);
        } else {
          state.className = "test-state bad";
          state.textContent = "不可用";
          sub.textContent = String(data.error || "未知错误").slice(0, 80);
          sub.title = String(data.error || "");
        }
      } catch (err) {
        state.className = "test-state bad";
        state.textContent = "请求失败";
        sub.textContent = err.message;
      } finally {
        row.dataset.busy = "0";
      }
    });

    body.appendChild(row);
  }

  openModal("测试模型", body, null);
}

/* ------------------------------------------------------- 设置：保存 / 清除 */

async function saveSettings() {
  const token = els.apiToken.value.trim();
  const account = els.accountId.value.trim();

  if (!serverStatus.apiBound && (!token || !account)) {
    els.saveHint.textContent = "未填写 API 或未绑定 AI 调用";
    toast("请填写账户 ID 与 API，或使用绑定模式", 3200);
    els.accountId.focus();
    return;
  }

  els.saveBtn.disabled = true;

  try {
    const r = await fetch("/api/settings", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        mode: serverStatus.ai && !(token && account) ? "binding" : "api",
        apiToken: token,
        accountId: account,
        apiBase: els.apiBase.value.trim(),
        model: els.modelSelect.value || selectedModel,
      }),
    });
    const data = await r.json();

    if (!r.ok) {
      els.saveHint.textContent = data.error || "保存失败";
      toast(data.error || "保存失败", 3600);
      return;
    }

    selectedModel = data.model || selectedModel;
    persist();
    els.saveHint.textContent = "已保存";
    els.apiToken.value = "";
    els.accountId.value = "";
    toast("已保存");
    await refreshStatus();
  } catch (err) {
    toast("保存失败：" + err.message, 3600);
  } finally {
    els.saveBtn.disabled = false;
  }
}

async function clearCache() {
  const alsoApi = els.alsoClearApi.checked;
  const tip = alsoApi ? "将清空本机全部对话，并清除服务器端 API 配置与模型库。" : "将清空本机保存的全部对话。";
  if (!confirm(`${tip}\n\n确定继续吗？`)) return;

  try {
    Object.values(LS).forEach((k) => localStorage.removeItem(k));
    convs = [];
    activeId = null;
    selectedModel = "";
    library = [];
    persist();

    if (alsoApi) {
      await fetch("/api/settings", { method: "DELETE" });
      await fetch("/api/library", { method: "DELETE" });
      serverStatus = { ...serverStatus, apiBound: false, mode: serverStatus.ai ? "binding" : "none" };
      setPill(els.apiPill, false);
    }

    renderConvList();
    renderMessages();
    renderModelSelect();
    updateChip();
    els.cacheHint.textContent = "已清除";
    toast("缓存已清除");
  } catch (err) {
    toast("清除失败：" + err.message, 3200);
  }
}

/* ------------------------------------------------------- 设置开关 */

function openSettings() {
  els.settingsView.hidden = false;
  document.body.style.overflow = "hidden";
  refreshStatus();
}

function closeSettingsView() {
  els.settingsView.hidden = true;
  document.body.style.overflow = "";
  els.input.focus();
}

/* ------------------------------------------------------- 事件绑定 */

function autoGrow() {
  els.input.style.height = "auto";
  els.input.style.height = Math.min(els.input.scrollHeight, 220) + "px";
}

els.input.addEventListener("input", autoGrow);
els.input.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    send();
  }
});

els.sendBtn.addEventListener("click", () => (sending ? stop() : send()));
els.newChatBtn.addEventListener("click", newChat);

els.collapseBtn.addEventListener("click", () => {
  els.app.classList.add("collapsed");
  save(LS.collapsed, true);
});

els.expandBtn.addEventListener("click", () => {
  if (window.innerWidth <= 720) els.app.classList.add("mobile-open");
  else {
    els.app.classList.remove("collapsed");
    save(LS.collapsed, false);
  }
});

els.settingsBtn.addEventListener("click", openSettings);
els.closeSettings.addEventListener("click", closeSettingsView);
els.closeSettings2.addEventListener("click", closeSettingsView);
els.modelChip.addEventListener("click", openModelPicker);

els.fetchModelBtn.addEventListener("click", openFetchModal);
els.addModelBtn.addEventListener("click", openAddModal);
els.testModelBtn.addEventListener("click", openTestModal);
els.saveBtn.addEventListener("click", saveSettings);
els.clearCacheBtn.addEventListener("click", clearCache);

els.modelSelect.addEventListener("change", () => {
  selectedModel = els.modelSelect.value;
  persist();
  updateChip();
  saveModelToKv(selectedModel);
});

els.modalClose.addEventListener("click", closeModal);
els.modal.addEventListener("click", (e) => {
  if (e.target === els.modal) closeModal();
});

document.addEventListener("keydown", (e) => {
  if (e.key !== "Escape") return;
  if (!els.modal.hidden) return closeModal();
  if (!els.settingsView.hidden) closeSettingsView();
});

document.addEventListener("click", (e) => {
  if (window.innerWidth > 720) return;
  if (!els.app.classList.contains("mobile-open")) return;
  if (els.sidebar.contains(e.target) || els.expandBtn.contains(e.target)) return;
  closeMobileSidebar();
});

function closeMobileSidebar() {
  els.app.classList.remove("mobile-open");
}

/* ------------------------------------------------------- 启动 */

(async function boot() {
  if (load(LS.collapsed, false) && window.innerWidth > 720) els.app.classList.add("collapsed");

  renderConvList();
  renderMessages();
  autoGrow();
  updateChip();

  try {
    const s = await (await fetch("/api/status")).json();
    serverStatus = s;
    els.modelChipDot.classList.toggle("off", s.mode === "none");
    await refreshLibrary();
    if (!selectedModel && s.model) {
      selectedModel = s.model;
      persist();
      updateChip();
    }
  } catch {
    updateChip();
  }
})();
