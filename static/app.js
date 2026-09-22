/* EroPdf - slice a PDF into loose pages, shove them around, put it back together. */

(() => {
  "use strict";

  const EASE = "cubic-bezier(.2,.9,.25,1)";
  const FRAME_AR = 0.74;               // width / height of a card's picture frame
  const $ = (sel, root = document) => root.querySelector(sel);

  const ui = {
    grid: $("#grid"), stage: $("#stage"), empty: $("#empty"), count: $("#count"),
    hint: $("#hint"), veil: $("#veil"), picker: $("#picker"), toasts: $("#toasts"),
    progress: $("#progress"), bar: $("#progress span"), zoom: $("#zoom"),
    add: $("#add"), scramble: $("#scramble"), restore: $("#restore"), reverse: $("#reverse"),
    rotl: $("#rotl"), rotr: $("#rotr"), dup: $("#dup"), del: $("#del"),
    undo: $("#undo"), redo: $("#redo"), export: $("#export"),
  };

  const state = {
    session: null,
    pages: [],            // ordered, live
    byId: new Map(),      // every page ever seen, so undo can bring one back
    sel: new Set(),
    past: [], future: [],
    anchor: null,
    busy: false,
  };

  const nodes = new Map();  // page id -> card element

  /* ------------------------------------------------------------------ *
   * plumbing
   * ------------------------------------------------------------------ */

  async function api(path, options) {
    const res = await fetch(path, options);
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body.error || res.statusText);
    return body;
  }

  function toast(message, bad = false) {
    const node = document.createElement("div");
    node.className = "toast" + (bad ? " bad" : "");
    node.textContent = message;
    ui.toasts.append(node);
    setTimeout(() => {
      node.classList.add("out");
      setTimeout(() => node.remove(), 240);
    }, bad ? 4200 : 2400);
  }

  const buzz = (pattern) => { try { navigator.vibrate?.(pattern); } catch { /* ignore */ } };

  /** localStorage, but it never throws - blocked storage must not break the app. */
  function remembered(key, value) {
    try {
      if (value === undefined) return localStorage.getItem(key);
      localStorage.setItem(key, value);
    } catch { /* private mode, blocked cookies - not worth caring about */ }
    return null;
  }

  function tint(source) {
    let hash = 0;
    for (const ch of source) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
    return `hsl(${hash % 360} 72% 62%)`;
  }

  /** How much to shrink a quarter-turned thumbnail so it still fits the frame. */
  function fitScale(page, rot) {
    if (rot % 180 === 0) return 1;
    const fw = 1, fh = 1 / FRAME_AR;
    const contain = Math.min(fw / page.width, fh / page.height);
    const w = page.width * contain, h = page.height * contain;
    return Math.min(fw / h, fh / w);
  }

  /* ------------------------------------------------------------------ *
   * history
   * ------------------------------------------------------------------ */

  const snapshot = () => state.pages.map((p) => ({ id: p.id, rot: p.rot }));

  function applySnapshot(snap) {
    state.pages = snap.map(({ id, rot }) => {
      const page = state.byId.get(id);
      page.rot = rot;
      return page;
    });
    state.sel = new Set([...state.sel].filter((id) => state.pages.some((p) => p.id === id)));
  }

  function remember() {
    state.past.push(snapshot());
    if (state.past.length > 120) state.past.shift();
    state.future.length = 0;
  }

  function undo() {
    if (!state.past.length) return;
    state.future.push(snapshot());
    applySnapshot(state.past.pop());
    render();
  }

  function redo() {
    if (!state.future.length) return;
    state.past.push(snapshot());
    applySnapshot(state.future.pop());
    render();
  }

  /* ------------------------------------------------------------------ *
   * rendering
   * ------------------------------------------------------------------ */

  const OPS = [
    ["rotl", "Rotate left", '<path d="M4 8h9a5 5 0 0 1 5 5v7M4 8l4-4M4 8l4 4"/>'],
    ["rotr", "Rotate right", '<path d="M20 8h-9a5 5 0 0 0-5 5v7M20 8l-4-4M20 8l-4 4"/>'],
    ["dup", "Duplicate", '<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h8"/>'],
    ["del", "Delete", '<path d="M4 7h16M9 7V5h6v2M7 7l1 13h8l1-13M10 11v6M14 11v6"/>'],
  ];

  function buildCard(page) {
    const card = document.createElement("article");
    card.className = "card";
    card.dataset.id = page.id;
    card.style.setProperty("--tint", tint(page.source));
    card.innerHTML = `
      <div class="frame">
        <img class="shot" alt="" draggable="false"
             src="/api/session/${state.session}/thumb/${page.id}">
      </div>
      <div class="foot">
        <button class="pos" title="Click to type a new position"></button>
        <span class="tag"></span>
      </div>
      <div class="ops">
        ${OPS.map(([op, label, path]) =>
          `<button data-op="${op}" title="${label}"><svg viewBox="0 0 24 24">${path}</svg></button>`
        ).join("")}
      </div>`;
    card.querySelector(".tag").textContent = `${page.label} · p${page.origin}`;
    card.querySelector(".tag").title = `${page.label}, page ${page.origin}`;
    nodes.set(page.id, card);
    return card;
  }

  const cardFor = (page) => nodes.get(page.id) || buildCard(page);

  function paintCard(page, index) {
    const card = nodes.get(page.id);
    if (!card) return;
    const slot = card.querySelector(".pos");
    if (slot && slot.tagName === "BUTTON") slot.textContent = index + 1;
    card.classList.toggle("sel", state.sel.has(page.id));
    card.classList.remove("gone");   // in case a delete was undone mid-fade
    const shot = card.querySelector(".shot");
    shot.style.setProperty("--rot", `${page.rot}deg`);
    shot.style.setProperty("--fit", fitScale(page, page.rot).toFixed(4));
  }

  /** Re-sync the DOM to `state.pages`, animating anything that moved (FLIP). */
  function render({ duration = 360, chaos = 0 } = {}) {
    const before = new Map();
    for (const node of ui.grid.children) before.set(node, node.getBoundingClientRect());

    const wanted = state.pages.map(cardFor);
    const keep = new Set(wanted);
    for (const node of [...ui.grid.children]) if (!keep.has(node)) node.remove();
    for (const node of wanted) ui.grid.append(node);
    state.pages.forEach(paintCard);

    for (const node of ui.grid.children) {
      const was = before.get(node);
      if (!was) continue;
      const now = node.getBoundingClientRect();
      const dx = was.left - now.left, dy = was.top - now.top;
      if (Math.abs(dx) < 1 && Math.abs(dy) < 1) continue;
      node.animate(
        [{ transform: `translate(${dx}px, ${dy}px)` }, { transform: "none" }],
        { duration, easing: EASE, fill: "backwards", delay: chaos ? Math.random() * chaos : 0 },
      );
    }
    paintChrome();
  }

  function isScrambled() {
    return state.pages.some((p, i) => i > 0 && p.seq < state.pages[i - 1].seq);
  }

  function paintChrome() {
    const total = state.pages.length;
    const picked = state.sel.size;
    ui.empty.classList.toggle("hide", total > 0);

    const bits = [`<b>${total}</b> page${total === 1 ? "" : "s"}`];
    if (picked) bits.push(`<b>${picked}</b> selected`);
    if (total && isScrambled()) bits.push(`<span class="flag">order changed</span>`);
    ui.count.innerHTML = total ? bits.join(" &middot; ") : "no pages yet";

    for (const key of ["scramble", "restore", "reverse", "export", "rotl", "rotr"]) {
      ui[key].disabled = !total || state.busy;
    }
    ui.dup.disabled = ui.del.disabled = !picked || state.busy;
    ui.undo.disabled = !state.past.length;
    ui.redo.disabled = !state.future.length;

    ui.hint.textContent = picked
      ? `${picked} page${picked === 1 ? "" : "s"} selected · drag to move them together · [ ] rotates · Del removes`
      : "Drag a page to move it · click its number to type a new one · shift-click for a range";
  }

  /* ------------------------------------------------------------------ *
   * uploading
   * ------------------------------------------------------------------ */

  function upload(fileList) {
    const files = [...fileList].filter((f) => f.size > 0);
    if (!files.length || state.busy) return;

    const form = new FormData();
    for (const file of files) form.append("files", file, file.name);

    state.busy = true;
    paintChrome();
    ui.progress.classList.add("on");
    ui.bar.style.width = "4%";

    const xhr = new XMLHttpRequest();
    xhr.open("POST", `/api/session/${state.session}/files`);
    xhr.responseType = "json";

    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) ui.bar.style.width = `${8 + (e.loaded / e.total) * 72}%`;
    };
    xhr.onload = () => {
      ui.bar.style.width = "100%";
      const body = xhr.response || {};
      if (xhr.status >= 200 && xhr.status < 300) {
        absorb(body.pages || []);
      } else {
        toast(body.error || `upload failed (${xhr.status})`, true);
      }
      finish();
    };
    xhr.onerror = () => { toast("upload failed - is the app still running?", true); finish(); };
    xhr.send(form);

    function finish() {
      state.busy = false;
      setTimeout(() => {
        ui.progress.classList.remove("on");
        ui.bar.style.width = "0%";
      }, 320);
      paintChrome();
    }
  }

  function absorb(fresh) {
    if (!fresh.length) return;
    remember();
    for (const page of fresh) {
      page.rot = 0;
      state.byId.set(page.id, page);
      state.pages.push(page);
    }
    render();
    fresh.forEach((page, i) => {
      const card = nodes.get(page.id);
      if (!card) return;
      card.classList.add("enter");
      card.style.animationDelay = `${Math.min(i * 35, 600)}ms`;
      card.addEventListener("animationend", () => {
        card.classList.remove("enter");
        card.style.animationDelay = "";
      }, { once: true });
    });
    const files = new Set(fresh.map((p) => p.label)).size;
    toast(`+${fresh.length} page${fresh.length === 1 ? "" : "s"} from ${files} file${files === 1 ? "" : "s"}`);
  }

  /* ------------------------------------------------------------------ *
   * page operations
   * ------------------------------------------------------------------ */

  const selected = () => state.pages.filter((p) => state.sel.has(p.id));
  const targets = () => (state.sel.size ? selected() : state.pages);

  function scramble() {
    if (state.pages.length < 2) return;
    remember();
    const deck = state.pages;
    for (let i = deck.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [deck[i], deck[j]] = [deck[j], deck[i]];
    }
    render({ duration: 560, chaos: 180 });
    ui.grid.classList.remove("quake");
    void ui.grid.offsetWidth;
    ui.grid.classList.add("quake");
    setTimeout(() => ui.grid.classList.remove("quake"), 700);
    buzz([26, 40, 26, 40, 60]);
    toast("scrambled");
  }

  function unscramble() {
    if (!isScrambled()) { toast("already in original order"); return; }
    remember();
    state.pages.sort((a, b) => a.seq - b.seq);
    render({ duration: 520, chaos: 120 });
    toast("back to the original order");
  }

  function reverse() {
    if (state.pages.length < 2) return;
    remember();
    state.pages.reverse();
    render({ duration: 480, chaos: 90 });
  }

  function rotate(step) {
    const picked = targets();
    if (!picked.length) return;
    remember();
    for (const page of picked) page.rot = (page.rot + step + 360) % 360;
    render({ duration: 0 });
    buzz(12);
  }

  async function duplicate() {
    const picked = selected();
    if (!picked.length || state.busy) return;
    state.busy = true;
    paintChrome();
    try {
      const { pages } = await api(`/api/session/${state.session}/duplicate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ids: picked.map((p) => p.id) }),
      });
      remember();
      pages.forEach((clone, i) => {
        clone.rot = picked[i] ? picked[i].rot : 0;
        state.byId.set(clone.id, clone);
        const at = state.pages.findIndex((p) => p.id === picked[i].id);
        state.pages.splice(at + 1, 0, clone);
      });
      state.sel = new Set(pages.map((p) => p.id));
      render();
      pages.forEach((p) => nodes.get(p.id)?.classList.add("enter"));
      toast(`duplicated ${pages.length} page${pages.length === 1 ? "" : "s"}`);
    } catch (err) {
      toast(err.message, true);
    } finally {
      state.busy = false;
      paintChrome();
    }
  }

  function remove() {
    const picked = selected();
    if (!picked.length) return;
    remember();
    const doomed = new Set(picked.map((p) => p.id));
    state.pages = state.pages.filter((p) => !doomed.has(p.id));
    state.sel.clear();

    for (const id of doomed) nodes.get(id)?.classList.add("gone");
    paintChrome();
    // fixed delay rather than an animationend listener: if the animation never
    // fires the cards must still go, or the grid drifts out of sync with state.
    setTimeout(() => {
      const alive = new Set(state.pages.map((p) => p.id));
      for (const id of doomed) {
        if (alive.has(id)) continue;   // undone while it was fading out
        nodes.get(id)?.remove();
        nodes.delete(id);
      }
      render({ duration: 300 });
    }, 260);
    toast(`removed ${picked.length} page${picked.length === 1 ? "" : "s"}`);
  }

  function moveTo(id, position) {
    const from = state.pages.findIndex((p) => p.id === id);
    const to = Math.max(0, Math.min(state.pages.length - 1, position - 1));
    if (from < 0 || from === to) return false;
    remember();
    const [page] = state.pages.splice(from, 1);
    state.pages.splice(to, 0, page);
    render({ duration: 440 });
    thump(id);
    return true;
  }

  function nudge(step) {
    const picked = selected();
    if (!picked.length) return;
    const indices = picked.map((p) => state.pages.indexOf(p)).sort((a, b) => a - b);
    const edge = step < 0 ? indices[0] : indices[indices.length - 1];
    if (edge + step < 0 || edge + step > state.pages.length - 1) return;
    remember();
    const order = step < 0 ? indices : [...indices].reverse();
    for (const at of order) {
      const swap = at + step;
      [state.pages[at], state.pages[swap]] = [state.pages[swap], state.pages[at]];
    }
    render({ duration: 200 });
  }

  function thump(id) {
    const card = nodes.get(id);
    if (!card) return;
    card.classList.remove("thump");
    void card.offsetWidth;
    card.classList.add("thump");
    card.addEventListener("animationend", () => card.classList.remove("thump"), { once: true });
    buzz([14, 26, 14]);
  }

  /* ------------------------------------------------------------------ *
   * selection
   * ------------------------------------------------------------------ */

  function pick(id, event) {
    if (event.shiftKey && state.anchor) {
      const a = state.pages.findIndex((p) => p.id === state.anchor);
      const b = state.pages.findIndex((p) => p.id === id);
      if (a >= 0 && b >= 0) {
        if (!(event.ctrlKey || event.metaKey)) state.sel.clear();
        for (let i = Math.min(a, b); i <= Math.max(a, b); i++) state.sel.add(state.pages[i].id);
      }
    } else if (event.ctrlKey || event.metaKey) {
      state.sel.has(id) ? state.sel.delete(id) : state.sel.add(id);
      state.anchor = id;
    } else if (state.sel.size === 1 && state.sel.has(id)) {
      state.sel.clear();
      state.anchor = null;
    } else {
      state.sel = new Set([id]);
      state.anchor = id;
    }
    state.pages.forEach(paintCard);
    paintChrome();
  }

  /* ------------------------------------------------------------------ *
   * dragging pages around
   * ------------------------------------------------------------------ */

  let drag = null;
  let scroller = 0;

  ui.grid.addEventListener("pointerdown", (event) => {
    if (event.button !== 0) return;
    const card = event.target.closest(".card");
    if (!card || event.target.closest("button, input")) return;
    drag = {
      id: card.dataset.id, card, live: false,
      x0: event.clientX, y0: event.clientY, pointerId: event.pointerId,
    };
    ui.grid.setPointerCapture(event.pointerId);
  });

  ui.grid.addEventListener("pointermove", (event) => {
    if (!drag) return;
    if (!drag.live) {
      if (Math.hypot(event.clientX - drag.x0, event.clientY - drag.y0) < 5) return;
      liftOff(event);
    }
    haul(event);
  });

  ui.grid.addEventListener("pointerup", (event) => landing(event));
  ui.grid.addEventListener("pointercancel", () => landing(null));

  function liftOff(event) {
    drag.live = true;
    if (!state.sel.has(drag.id)) {
      state.sel = new Set([drag.id]);
      state.anchor = drag.id;
      state.pages.forEach(paintCard);
    }
    drag.ids = state.sel.size > 1 && state.sel.has(drag.id)
      ? state.pages.filter((p) => state.sel.has(p.id)).map((p) => p.id)
      : [drag.id];
    drag.before = snapshot();

    const box = drag.card.getBoundingClientRect();
    const ghost = drag.card.cloneNode(true);
    ghost.classList.add("ghost");
    ghost.classList.remove("enter", "thump");
    Object.assign(ghost.style, {
      left: "0px", top: "0px", width: `${box.width}px`, height: `${box.height}px`,
    });
    if (drag.ids.length > 1) {
      const badge = document.createElement("span");
      badge.className = "stack";
      badge.textContent = drag.ids.length;
      ghost.append(badge);
    }
    document.body.append(ghost);
    drag.ghost = ghost;
    drag.dx = event.clientX - box.left;
    drag.dy = event.clientY - box.top;

    for (const id of drag.ids) nodes.get(id)?.classList.add("lift");
    document.body.classList.add("dragging");
    scroller = requestAnimationFrame(autoScroll);
  }

  function haul(event) {
    drag.x = event.clientX;
    drag.y = event.clientY;
    drag.ghost.style.transform =
      `translate(${drag.x - drag.dx}px, ${drag.y - drag.dy}px) rotate(-2.2deg) scale(1.04)`;

    const slot = slotUnder(drag.x, drag.y);
    if (slot === null || slot === drag.slot) return;
    drag.slot = slot;
    const moving = new Set(drag.ids);
    const rest = state.pages.filter((p) => !moving.has(p.id));
    rest.splice(slot, 0, ...state.pages.filter((p) => moving.has(p.id)));
    state.pages = rest;
    render({ duration: 230 });
  }

  /** Where the pointer wants the dragged block to land, among the settled cards. */
  function slotUnder(x, y) {
    const settled = [...ui.grid.children].filter((n) => !n.classList.contains("lift"));
    if (!settled.length) return 0;
    let best = null, bestDist = Infinity, index = settled.length;
    settled.forEach((node, i) => {
      const r = node.getBoundingClientRect();
      const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
      const dist = (x - cx) ** 2 + (y - cy) ** 2;
      if (dist < bestDist) { bestDist = dist; best = r; index = i + (x > cx ? 1 : 0); }
    });
    return best ? index : 0;
  }

  function autoScroll() {
    if (!drag || !drag.live) return;
    const box = ui.stage.getBoundingClientRect();
    const margin = 90;
    if (drag.y < box.top + margin) ui.stage.scrollTop -= (box.top + margin - drag.y) / 6;
    else if (drag.y > box.bottom - margin) ui.stage.scrollTop += (drag.y - box.bottom + margin) / 6;
    scroller = requestAnimationFrame(autoScroll);
  }

  function landing(event) {
    if (!drag) return;
    const finished = drag;
    drag = null;
    cancelAnimationFrame(scroller);

    if (!finished.live) {
      if (event) pick(finished.id, event);
      return;
    }

    document.body.classList.remove("dragging");
    for (const id of finished.ids) nodes.get(id)?.classList.remove("lift");

    const home = nodes.get(finished.ids[0])?.getBoundingClientRect();
    const ghost = finished.ghost;
    if (home) {
      ghost.style.transition = `transform .24s ${EASE}, opacity .24s ease`;
      ghost.style.transform = `translate(${home.left}px, ${home.top}px) rotate(0deg) scale(1)`;
      ghost.style.opacity = "0";
      setTimeout(() => ghost.remove(), 260);
    } else {
      ghost.remove();
    }

    const moved = JSON.stringify(finished.before) !== JSON.stringify(snapshot());
    if (moved) { state.past.push(finished.before); state.future.length = 0; buzz(10); }
    paintChrome();
  }

  /* ------------------------------------------------------------------ *
   * per-card controls
   * ------------------------------------------------------------------ */

  ui.grid.addEventListener("click", (event) => {
    const card = event.target.closest(".card");
    if (!card) return;
    const page = state.byId.get(card.dataset.id);

    const op = event.target.closest("[data-op]");
    if (op) {
      event.stopPropagation();
      if (!state.sel.has(page.id)) { state.sel = new Set([page.id]); state.anchor = page.id; }
      ({ rotl: () => rotate(-90), rotr: () => rotate(90), dup: duplicate, del: remove })[op.dataset.op]();
      return;
    }

    if (event.target.closest(".pos")) {
      event.stopPropagation();
      editPosition(card, page);
    }
  });

  function editPosition(card, page) {
    const slot = card.querySelector(".pos");
    if (!slot || slot.tagName === "INPUT") return;

    const input = document.createElement("input");
    input.className = "pos";
    input.type = "text";
    input.inputMode = "numeric";
    input.value = state.pages.indexOf(page) + 1;
    slot.replaceWith(input);
    input.focus();
    input.select();

    let done = false;
    const close = (commit) => {
      if (done) return;
      done = true;
      const wanted = parseInt(input.value, 10);
      const button = document.createElement("button");
      button.className = "pos";
      button.title = "Click to type a new position";
      button.textContent = state.pages.indexOf(page) + 1;
      input.replaceWith(button);
      if (commit && Number.isFinite(wanted)) {
        if (!moveTo(page.id, wanted)) button.textContent = state.pages.indexOf(page) + 1;
      }
      paintChrome();
    };

    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") { e.preventDefault(); close(true); }
      else if (e.key === "Escape") { e.preventDefault(); close(false); }
      else if (e.key === "ArrowUp" || e.key === "ArrowDown") {
        e.preventDefault();
        const now = parseInt(input.value, 10) || 1;
        input.value = Math.max(1, Math.min(state.pages.length, now + (e.key === "ArrowUp" ? 1 : -1)));
      }
    });
    input.addEventListener("blur", () => close(true));
  }

  /* ------------------------------------------------------------------ *
   * export
   * ------------------------------------------------------------------ */

  function suggestName() {
    const first = state.pages[0];
    const base = first ? first.label.replace(/\.[^.]+$/, "") : "eropdf";
    return `${base} - remix.pdf`;
  }

  async function exportPdf() {
    if (!state.pages.length || state.busy) return;
    state.busy = true;
    paintChrome();
    ui.progress.classList.add("on");
    ui.bar.style.width = "35%";
    try {
      const res = await fetch(`/api/session/${state.session}/export`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          order: state.pages.map((p) => ({ id: p.id, rotation: p.rot })),
          name: suggestName(),
        }),
      });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || "export failed");
      ui.bar.style.width = "90%";
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = suggestName();
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 4000);
      ui.bar.style.width = "100%";
      toast(`exported ${state.pages.length} pages`);
    } catch (err) {
      toast(err.message, true);
    } finally {
      state.busy = false;
      setTimeout(() => { ui.progress.classList.remove("on"); ui.bar.style.width = "0%"; }, 320);
      paintChrome();
    }
  }

  /* ------------------------------------------------------------------ *
   * wiring
   * ------------------------------------------------------------------ */

  function wire() {
    const openPicker = () => ui.picker.click();
    ui.add.addEventListener("click", openPicker);
    ui.empty.addEventListener("click", (e) => { if (e.target.closest("[data-act=add]")) openPicker(); });
    ui.picker.addEventListener("change", () => { upload(ui.picker.files); ui.picker.value = ""; });

    ui.scramble.addEventListener("click", scramble);
    ui.restore.addEventListener("click", unscramble);
    ui.reverse.addEventListener("click", reverse);
    ui.rotl.addEventListener("click", () => rotate(-90));
    ui.rotr.addEventListener("click", () => rotate(90));
    ui.dup.addEventListener("click", duplicate);
    ui.del.addEventListener("click", remove);
    ui.undo.addEventListener("click", undo);
    ui.redo.addEventListener("click", redo);
    ui.export.addEventListener("click", exportPdf);

    ui.stage.addEventListener("pointerdown", (event) => {
      if (event.target === ui.stage || event.target === ui.grid) {
        state.sel.clear();
        state.anchor = null;
        state.pages.forEach(paintCard);
        paintChrome();
      }
    });

    const size = remembered("eropdf.card");
    if (size) ui.zoom.value = size;
    const applyZoom = () => {
      document.documentElement.style.setProperty("--card", `${ui.zoom.value}px`);
      remembered("eropdf.card", ui.zoom.value);
    };
    ui.zoom.addEventListener("input", applyZoom);
    applyZoom();

    // file drop anywhere
    const carriesFiles = (e) => [...(e.dataTransfer?.types || [])].includes("Files");
    let depth = 0;
    window.addEventListener("dragenter", (e) => {
      if (!carriesFiles(e)) return;
      e.preventDefault();
      if (++depth === 1) ui.veil.classList.add("on");
    });
    window.addEventListener("dragover", (e) => {
      if (!carriesFiles(e)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "copy";
    });
    window.addEventListener("dragleave", () => { if (--depth <= 0) { depth = 0; ui.veil.classList.remove("on"); } });
    window.addEventListener("drop", (e) => {
      if (!carriesFiles(e)) return;
      e.preventDefault();
      depth = 0;
      ui.veil.classList.remove("on");
      upload(e.dataTransfer.files);
    });

    document.addEventListener("keydown", (e) => {
      const tag = e.target && e.target.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      const mod = e.ctrlKey || e.metaKey;

      if (mod && e.key.toLowerCase() === "z") { e.preventDefault(); e.shiftKey ? redo() : undo(); return; }
      if (mod && e.key.toLowerCase() === "y") { e.preventDefault(); redo(); return; }
      if (mod && e.key.toLowerCase() === "s") { e.preventDefault(); exportPdf(); return; }
      if (mod && e.key.toLowerCase() === "a") {
        e.preventDefault();
        state.sel = new Set(state.pages.map((p) => p.id));
        state.pages.forEach(paintCard);
        paintChrome();
        return;
      }
      if (mod && (e.key === "ArrowLeft" || e.key === "ArrowRight")) {
        e.preventDefault();
        nudge(e.key === "ArrowLeft" ? -1 : 1);
        return;
      }
      if (mod) return;

      switch (e.key) {
        case "Delete": case "Backspace": e.preventDefault(); remove(); break;
        case "[": rotate(-90); break;
        case "]": rotate(90); break;
        case "Escape":
          state.sel.clear(); state.anchor = null;
          state.pages.forEach(paintCard); paintChrome();
          break;
        default:
          switch (e.key.toLowerCase()) {
            case "a": openPicker(); break;
            case "x": scramble(); break;
            case "u": unscramble(); break;
            case "d": duplicate(); break;
            case "r": reverse(); break;
          }
      }
    });

    window.addEventListener("beforeunload", (e) => {
      if (!state.pages.length) return;
      e.preventDefault();
      e.returnValue = "";
    });
  }

  /* ------------------------------------------------------------------ */

  (async function boot() {
    try {
      const { session } = await api("/api/session", { method: "POST" });
      state.session = session;
      wire();
      paintChrome();
    } catch (err) {
      toast(`could not start a workspace: ${err.message}`, true);
    }
  })();
})();
