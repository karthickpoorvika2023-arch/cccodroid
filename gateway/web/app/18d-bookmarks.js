  // ══ 书签：在对话里某一处留个钩子（网关 gw/bookmarks.mjs）══════════════════
  // 入口是提问 / 回复底下那排键（不放长按，长按留给复制文段）；侧栏「书签」页统一管理。
  // 落点 = 消息 uuid + 第几段：长回复只记开头等于白记，点书签时视口顶部还在这条消息里就记那一段。
  // 另有一个不占按钮的「上次读到」：切走时不在底部就记下视口顶部那一段，切回来落回去；滑到底就作废。只存本机。
  const BMK = { sid: null, items: [] };   // 当前会话的书签，给按钮上色用
  async function loadMarks() {
    const sid = view.sessionId;
    const ok = latest("marks");
    BMK.sid = sid; BMK.items = [];
    if (!sid) return;
    try {
      const r = await api("/api/bookmarks?session=" + encodeURIComponent(sid));
      if (ok() && view.sessionId === sid) { BMK.items = r.items || []; paintMarks(); paintPins(); }
    } catch {}
  }
  const isUserMsg = (msg) => msg.classList.contains("user");
  // 一条消息里能落点的块：提问是气泡本身（uuid 挂在消息上），回复是各段正文（uuid 挂在 .txt 上）
  const markBoxes = (msg) => (isUserMsg(msg) ? [msg.querySelector(".bubble")] : [...msg.querySelectorAll(":scope > .bubble .txt")]);
  const boxUuid = (msg, box) => (isUserMsg(msg) ? msg.dataset.uuid : box.dataset.uuid) || "";
  const msgUuids = (msg) => markBoxes(msg).map((b) => boxUuid(msg, b)).filter(Boolean);
  // 同一条 assistant 事件可能拆成好几段正文，每段都盖同一个 uuid。para 记成「整条消息里第几段」，
  // 否则好几段共用一个 uuid 时书签 / 上次读到总是落回第一段（0.6.9 审计 200-15-11）
  function paraIndex(msg, box, para) {
    if (isUserMsg(msg)) return para;
    let n = 0;
    for (const b of markBoxes(msg)) {
      const ps = paraList(b);
      if (b === box) return n + Math.min(para, Math.max(0, ps.length - 1));
      n += ps.length;
    }
    return para;
  }
  // 块里的「段」：正文块分冻结区（一截截定稿）和尾巴，两边的子元素按顺序排起来
  function paraList(box) {
    if (!box.classList.contains("txt")) return [...box.children];
    const [frozen, tail] = box.children;
    return [...frozen.children].flatMap((c) => [...c.children]).concat([...tail.children]);
  }
  function paintMarks(root) {
    const set = new Set(BMK.items.map((b) => b.uuid));
    for (const btn of (root || chatEl).querySelectorAll('.msg-acts button[data-a="mark"]')) {
      const msg = btn.closest(".msg-acts").parentElement;
      btn.classList.toggle("on", msgUuids(msg).some((u) => set.has(u)));
    }
  }
  /** 视口顶部落在 msg 的哪一块第几段；msg 整条在视口顶部以下时给开头 */
  function topIn(msg) {
    const top = chatEl.getBoundingClientRect().top + 4, boxes = markBoxes(msg);
    for (const box of boxes) {
      const ps = paraList(box);
      for (let i = 0; i < ps.length; i++) if (ps[i].getBoundingClientRect().bottom > top) return { box, para: i, el: ps[i] };
    }
    return boxes.length ? { box: boxes[0], para: 0, el: paraList(boxes[0])[0] || null } : null;
  }
  /** 整个对话区视口顶部那一段（给「上次读到」）：第一条底边在视口顶部以下、有 uuid 的消息 */
  function viewTopMark() {
    const top = chatEl.getBoundingClientRect().top + 4;
    for (const msg of chatEl.querySelectorAll("#hist .msg.user, #hist .msg.bot, #live .msg.user, #live .msg.bot")) {
      if (msg.getBoundingClientRect().bottom <= top || !msgUuids(msg).length) continue;
      const tg = topIn(msg), uuid = tg && boxUuid(msg, tg.box);
      if (uuid) return { uuid, para: paraIndex(msg, tg.box, tg.para), off: Number(msg.closest(".page")?.dataset.from) || 0 };
    }
    return null;
  }

  // 点了书签键：那颗键弹一下（加上、取消都弹，颜色本身说明是哪个）
  const bmTick = (msg) => { const b = msg.querySelector(':scope > .msg-acts button[data-a="mark"]'); if (b) MO.play(b, "mo-tick", 900); };
  const bmBusy = new WeakSet();
  async function toggleMark(msg) {
    if (bmBusy.has(msg)) return;
    const sid = view.sessionId;
    if (!sid) return toast(t("这个会话还没存下来，答完一轮再加书签"), true);
    bmBusy.add(msg);
    try {
      const uu = msgUuids(msg), mine = BMK.items.filter((b) => uu.includes(b.uuid));
      if (mine.length) {   // 已经有：再点一下取消
        try { await post("/api/bookmarks/del", { ids: mine.map((b) => b.id) }); } catch (e) { return toast(e.message, true); }
        if (view.sessionId === sid) {
          const drop = new Set(mine.map((b) => b.id));
          BMK.items = BMK.items.filter((b) => !drop.has(b.id));
          paintMarks(msg); bmTick(msg);
        }
        return toast(t("已取消书签"));
      }
      const tg = topIn(msg);
      if (!tg) return;
      const user = isUserMsg(msg), uuid = boxUuid(msg, tg.box);
      const src = user ? userTextOf.get(msg) || "" : tg.box._src ? tg.box._src() : "";
      // 目标自己也可能属于失败且未落盘的一轮；只检查后方同文消息不够，不能认领到前一条已落盘消息。
      if (!uuid && liveTurnUnsureToast(msg)) return;
      // 没有 uuid 时网关从尾部按开头认领：同样的话后面又出现过几次，就跳过几次，免得认成后一条（审查 #50 S2-02）
      const head = src.trim().slice(0, 200);
      let nth = 0, unsure = false;
      if (!uuid && head) for (const m of chatEl.querySelectorAll(user ? ".msg.user" : ".msg.bot")) {
        if (m === msg || !(msg.compareDocumentPosition(m) & Node.DOCUMENT_POSITION_FOLLOWING)) continue;
        for (const b of markBoxes(m)) {
          const t2 = user ? userTextOf.get(m) || "" : b._src ? b._src() : "";
          if (!t2.trim().startsWith(head)) continue;
          // 后面那条同样的话还在跑、或者那一轮失败 / 被停了：说不准它进没进会话记录，数错了就认到别的消息上。
          // 宁可这次不加（审查 #52 S2-02）
          if (m.dataset.run && m.dataset.done !== "ok") unsure = true;
          nth++;
        }
      }
      if (unsure) return toast(t("后方有相同消息尚未落盘，请等当前轮次结束后再加书签"), true);
      try {
        const r = await post("/api/bookmarks", {
          session: sid, uuid, hint: Number(msg.closest(".page")?.dataset.from) || 0, para: paraIndex(msg, tg.box, tg.para),
          role: user ? "user" : "assistant", head, nth,
          excerpt: ((tg.el && tg.el.innerText) || src).trim().slice(0, 120),
        });
        // 刚答完的回复界面上没有 uuid：网关认领到了就补上，之后按钮状态、再点取消都靠它
        if (!uuid && r.item) (user ? msg : tg.box).dataset.uuid = r.item.uuid;
        if (sid === view.sessionId && r.item) {
          if (!BMK.items.some((x) => x.id === r.item.id)) BMK.items.push(r.item);
          paintMarks(msg); bmTick(msg);
        }
        toast(t("已加书签"));
      } catch (e) {
        toast(e.status === 409 ? t("这个会话的书签已满 {n} 个，先删掉一些", { n: (e.body && e.body.limit) || 50 })
          : e.status === 404 ? t("没在会话记录里找到这条消息，稍后再试") : e.message, true);
      }
    } finally { bmBusy.delete(msg); }
  }

  /** 落到书签：把那一段放到视口上三分之一（「上次读到」放在顶上、不闪） */
  function landOnMark(page, a) {
    // 一个 uuid 可能对应同一条回复里的好几段正文：把所有段按 DOM 顺序摊平，para 是摊平后的序号
    const els = [...page.querySelectorAll(`[data-uuid="${CSS.escape(a.uuid)}"]`)];
    if (!els.length) return null;
    const paras = els.flatMap((x) => paraList(x.classList.contains("txt") ? x : x.querySelector(".bubble") || x));
    const p = paras[Math.min(a.para || 0, Math.max(0, paras.length - 1))] || els[0];
    const y = p.getBoundingClientRect().top - chatEl.getBoundingClientRect().top + chatEl.scrollTop;
    chatEl.scrollTop = Math.max(0, y - (a.quiet ? 6 : chatEl.clientHeight / 3));
    if (!a.quiet) { p.classList.remove("bm-hit"); void p.offsetWidth; p.classList.add("bm-hit"); setTimeout(() => p.classList.remove("bm-hit"), 2400); }
    return p;
  }

  // ── 上次读到 ──
  const LR_KEY = "cc.lastRead";
  const lrMap = () => { try { return JSON.parse(localStorage.getItem(LR_KEY)) || {}; } catch { return {}; } };
  function saveLastRead() {
    const sid = view.sessionId;
    if (!sid || view.loading) return;
    const m = lrMap();
    if (stick && view.next == null) { if (!m[sid]) return; delete m[sid]; }
    else {
      const tg = viewTopMark();
      if (!tg) {
        // 视口顶部是刚推来的实时消息（还没有 uuid），记不成锚点；旧锚点必须清掉，
        // 不然切回来会跳到更早的旧位置（0.6.9 审计 195-K.5）
        if (m[sid]) { delete m[sid]; try { localStorage.setItem(LR_KEY, JSON.stringify(m)); } catch {} }
        return;
      }
      m[sid] = { ...tg, at: Date.now() };
      const ks = Object.keys(m);
      if (ks.length > 40) ks.sort((x, y) => m[x].at - m[y].at).slice(0, ks.length - 40).forEach((k) => delete m[k]);
    }
    try { localStorage.setItem(LR_KEY, JSON.stringify(m)); } catch {}
  }
  const lastReadOf = (sid) => { const r = lrMap()[sid]; return r && r.uuid ? { uuid: r.uuid, para: r.para || 0, off: r.off || 0, quiet: true } : null; };

  // ── 侧栏「Bookmarks / Pins」页（带自定义文件夹） ──
  const PIN_KEY = "cc.pins";
  const BM_FOLDERS_KEY = "cc.bmFolders";
  const PIN_FOLDERS_KEY = "cc.pinFolders";
  const BM_ASSIGN_KEY = "cc.bmAssign";
  const readJsonLS = (k, fb) => { try { const v = JSON.parse(localStorage.getItem(k) || ""); return v ?? fb; } catch { return fb; } };
  const writeJsonLS = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} };
  const loadPinsAll = () => { const v = readJsonLS(PIN_KEY, []); return Array.isArray(v) ? v : []; };
  const savePinsAll = (v) => writeJsonLS(PIN_KEY, v);
  const getFolders = (mode) => { const v = readJsonLS(mode === "pin" ? PIN_FOLDERS_KEY : BM_FOLDERS_KEY, []); return Array.isArray(v) ? v : []; };
  const setFolders = (mode, v) => writeJsonLS(mode === "pin" ? PIN_FOLDERS_KEY : BM_FOLDERS_KEY, v);
  const getAssign = () => { const v = readJsonLS(BM_ASSIGN_KEY, {}); return v && typeof v === "object" ? v : {}; };
  const setAssign = (v) => writeJsonLS(BM_ASSIGN_KEY, v);
  let bmViewMode = "bm";       // "bm" | "pin"
  let bmFolderFilter = "__all";

  function pinKeyOf(msg) {
    const sid = view.sessionId || "";
    const uu = msgUuids(msg)[0] || "";
    const txt = (isUserMsg(msg) ? (userTextOf.get(msg) || "") : (msg.querySelector(".bubble")?.innerText || "")).trim().slice(0, 120);
    return sid + "|" + (uu || txt);
  }
  function paintPins(root) {
    const pins = loadPinsAll();
    const keySet = new Set(pins.map((p) => p.key));
    for (const btn of (root || chatEl).querySelectorAll('.msg-acts button[data-a="pin"]')) {
      const msg = btn.closest(".msg-acts")?.parentElement;
      if (!msg) continue;
      btn.classList.toggle("on", keySet.has(pinKeyOf(msg)));
    }
  }
  function togglePin(msg) {
    const sid = view.sessionId || "";
    const key = pinKeyOf(msg);
    const pins = loadPinsAll();
    const idx = pins.findIndex((p) => p.key === key);
    if (idx >= 0) {
      pins.splice(idx, 1);
      savePinsAll(pins);
      paintPins(msg);
      toast("Unpinned");
      return;
    }
    const user = isUserMsg(msg);
    const uu = msgUuids(msg)[0] || "";
    const raw = user ? (userTextOf.get(msg) || "") : (msg.querySelector(".bubble")?.innerText || "");
    const title = ((state.sessions || []).find((s) => s.id === sid) || {}).title || "";
    pins.unshift({
      id: "pin_" + Date.now() + "_" + Math.random().toString(36).slice(2, 6),
      key, sid, uuid: uu, title, role: user ? "user" : "assistant",
      excerpt: raw.trim().slice(0, 140),
      at: Number(msg.dataset.ts) || Date.now(),
      folder: "",
    });
    savePinsAll(pins);
    paintPins(msg);
    const b = msg.querySelector(':scope > .msg-acts button[data-a="pin"]');
    if (b) MO.play(b, "mo-tick", 900);
    toast("Pinned");
  }

  const BM_DEL = '<path d="M6.5 6.5l11 11M17.5 6.5l-11 11"/>';
  async function loadBookmarks() {
    const box = $("tab-bookmarks"), ok = latest("bookmarks");
    let bmItems = [];
    let warn = "";
    if (bmViewMode === "bm") {
      try {
        const r = await api("/api/bookmarks");
        if (!ok()) return;
        bmItems = (r.items || []).sort((a, b) => b.at - a.at);
        if (r.unreadable) warn = `<div class="tiny" style="margin:0 0 10px;color:var(--warn)">${esc(t("部分会话目录暂时无法读取，相关书签已保留。"))}</div>`;
      } catch (e) {
        if (!ok()) return;
        if (box._items) toast(e.message, true);
        else box.innerHTML = `<div class="panel">${emptyRow(e.message)}</div>`;
        return;
      }
    }
    const pins = loadPinsAll().sort((a, b) => b.at - a.at);
    const assign = getAssign();
    const folders = getFolders(bmViewMode);
    if (bmFolderFilter !== "__all" && bmFolderFilter !== "__none" && !folders.includes(bmFolderFilter)) bmFolderFilter = "__all";

    const allList = bmViewMode === "bm" ? bmItems : pins;
    const filtered = allList.filter((it) => {
      const f = bmViewMode === "bm" ? (assign[it.id] || "") : (it.folder || "");
      if (bmFolderFilter === "__all") return true;
      if (bmFolderFilter === "__none") return !f;
      return f === bmFolderFilter;
    });

    setPageSub("bookmarks", `${bmItems.length} BM · ${pins.length} Pin`);
    const tabsHtml = `<div class="bm-tabs">
      <button type="button" class="bm-tab${bmViewMode === "bm" ? " on" : ""}" data-bmtab="bm">Bookmarks (${bmItems.length})</button>
      <button type="button" class="bm-tab${bmViewMode === "pin" ? " on" : ""}" data-bmtab="pin">Pins (${pins.length})</button>
    </div>`;
    const foldersHtml = `<div class="bm-folders">
      <button type="button" class="bm-fchip${bmFolderFilter === "__all" ? " on" : ""}" data-bmf="__all">All</button>
      <button type="button" class="bm-fchip${bmFolderFilter === "__none" ? " on" : ""}" data-bmf="__none">No folder</button>
      ${folders.map((fn) => `<button type="button" class="bm-fchip${bmFolderFilter === fn ? " on" : ""}" data-bmf="${esc(fn)}">${esc(fn)}</button>`).join("")}
      <button type="button" class="bm-fchip" data-bmnew="1">+ Folder</button>
    </div>`;

    if (!filtered.length) {
      box.innerHTML = tabsHtml + foldersHtml + warn + `<div class="panel">${emptyRow(bmViewMode === "bm" ? "No bookmarks yet. Tap the bookmark icon under any message." : "No pins yet. Tap the pin icon under any message.")}</div>`;
      box._items = allList;
      return;
    }
    const groups = new Map();
    for (const b of filtered) { const gKey = b.sid || "_"; if (!groups.has(gKey)) groups.set(gKey, []); groups.get(gKey).push(b); }
    const titleOf = (sid, fb) => ((state.sessions || []).find((s) => s.id === sid) || {}).title || fb || t("（无标题）");
    const folderSelHtml = (id, cur) => `<select class="bm-fsel" data-move="${esc(id)}" aria-label="Folder">
      <option value=""${!cur ? " selected" : ""}>Folder…</option>
      ${folders.map((fn) => `<option value="${esc(fn)}"${cur === fn ? " selected" : ""}>${esc(fn)}</option>`).join("")}
    </select>`;

    box.innerHTML = tabsHtml + foldersHtml + warn + [...groups].map(([sid, bs]) => `<div class="pj-sec"><span class="grow">${esc(titleOf(sid, bs[0].title))}</span></div>
      <div class="panel">${bs.map((b) => {
        const curF = bmViewMode === "bm" ? (assign[b.id] || "") : (b.folder || "");
        const tsStr = typeof fmtMsgTime === "function" ? fmtMsgTime(b.at) : relTime(b.at);
        return `<div class="row pj-row bm-row" data-bm="${esc(b.id)}"><div class="grow"><div class="t1 bm-ex">${esc(b.excerpt || "…")}</div>
          <div class="muted pj-sub">${esc((b.role === "user" ? "You" : "Claude") + " · " + tsStr + (curF ? " · " + curF : ""))}</div></div>
          ${folderSelHtml(b.id, curF)}
          <button class="bm-del" data-del="${esc(b.id)}" aria-label="${esc(t("删除"))}"><svg viewBox="0 0 24 24">${BM_DEL}</svg></button></div>`;
      }).join("")}</div>`).join("");
    box._items = allList;
  }
  /** 删掉一条：那行往旁边滑走淡掉，重画后其余的行从原位置顺势挪到新位置（只动 transform，不动高度） */
  async function bmDropRow(row) {
    const box = $("tab-bookmarks");
    if (!MO.on() || !row || !row.animate) return loadBookmarks();
    const before = new Map([...box.querySelectorAll("[data-bm], .pj-sec")].filter((el) => el !== row).map((el) => [el.dataset.bm || "sec:" + el.textContent, el.getBoundingClientRect().top]));
    const s = MO.rtl() ? -1 : 1;
    await row.animate([{ opacity: 1, transform: "none" }, { opacity: 0, transform: `translateX(${-24 * s}px)` }], { duration: Math.round(170 / 1.1), easing: "cubic-bezier(.4,0,1,1)", fill: "forwards" }).finished.catch(() => {});
    await loadBookmarks();
    for (const el of box.querySelectorAll("[data-bm], .pj-sec")) {
      const y0 = before.get(el.dataset.bm || "sec:" + el.textContent);
      const dy = y0 == null ? 0 : y0 - el.getBoundingClientRect().top;
      if (Math.abs(dy) > .5) MO.spring(el, "snap", (p) => ({ transform: `translateY(${dy * (1 - p)}px)` }));
    }
  }
  $("tab-bookmarks").addEventListener("change", (e) => {
    const sel = e.target.closest("[data-move]");
    if (!sel) return;
    e.stopPropagation();
    const id = sel.dataset.move, fn = sel.value;
    if (bmViewMode === "bm") {
      const a = getAssign();
      if (fn) a[id] = fn; else delete a[id];
      setAssign(a);
    } else {
      const pins = loadPinsAll();
      const it = pins.find((x) => x.id === id);
      if (it) { it.folder = fn; savePinsAll(pins); }
    }
    loadBookmarks();
  });
  $("tab-bookmarks").addEventListener("click", async (e) => {
    if (e.target.closest("select")) return;
    const tb = e.target.closest("[data-bmtab]");
    if (tb) { bmViewMode = tb.dataset.bmtab; bmFolderFilter = "__all"; return loadBookmarks(); }
    const fb = e.target.closest("[data-bmf]");
    if (fb) { bmFolderFilter = fb.dataset.bmf; return loadBookmarks(); }
    if (e.target.closest("[data-bmnew]")) {
      const name = (prompt("New folder name:") || "").trim().slice(0, 32);
      if (!name) return;
      const list = getFolders(bmViewMode);
      if (!list.includes(name)) { list.push(name); setFolders(bmViewMode, list); }
      bmFolderFilter = name;
      return loadBookmarks();
    }
    const box = $("tab-bookmarks"), items = box._items || [];
    const d = e.target.closest("[data-del]");
    if (d) {
      if (d.disabled) return;
      d.disabled = true;
      if (bmViewMode === "bm") {
        try { await post("/api/bookmarks/del", { id: d.dataset.del }); } catch (err) { d.disabled = false; return toast(err.message, true); }
        BMK.items = BMK.items.filter((b) => b.id !== d.dataset.del); paintMarks();
      } else {
        savePinsAll(loadPinsAll().filter((p) => p.id !== d.dataset.del));
        paintPins();
      }
      return bmDropRow(d.closest("[data-bm]"));
    }
    const row = e.target.closest("[data-bm]"); if (!row) return;
    const b = items.find((x) => x.id === row.dataset.bm); if (!b) return;
    closeDrawer();
    if (b.sid) openSession(b.sid, null, b.uuid ? { uuid: b.uuid, off: b.off, para: b.para } : null);
  });
