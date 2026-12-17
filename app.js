/* Golf Pool — everything the website does.
   Viewers: read data/league.json (people + teams) and data/golf.json (PGA Tour money).
   Organizer: same pages with edit buttons; changes are saved to GitHub with a repo key. */
(function () {
  "use strict";

  // ------------------------------------------------------------------ state
  const KEY_TOKEN = "golfpool.key", KEY_REPO = "golfpool.repo", KEY_EDIT = "golfpool.edit";
  const S = {
    league: null, golf: null, loadError: null,
    sha: null,              // GitHub file version of league.json (organizer)
    saving: false, dirty: false, saveError: null, saveTimer: null, pendingMsg: [],
    undo: [],
    picker: null,           // person id while choosing a golfer for that person
    golferFilter: "available", golferSort: "money", golferSearch: "", golferView: "four", colShow: {},
  };
  const ls = {
    get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch (e) { /* ignore */ } },
    del(k) { try { localStorage.removeItem(k); } catch (e) { /* ignore */ } },
  };
  const token = () => ls.get(KEY_TOKEN);
  if (ls.get("golfpool.view") === "one") S.golferView = "one";
  const isOrg = () => !!token() && ls.get(KEY_EDIT) !== "off";

  // ------------------------------------------------------------------ helpers
  // Let el.append(a, null, b) skip empty parts instead of printing the word "null".
  const nativeAppend = Element.prototype.append;
  Element.prototype.append = function (...kids) {
    return nativeAppend.apply(this, kids.flat(Infinity).filter((k) => k != null && k !== false));
  };
  function h(tag, attrs, ...kids) {
    const el = document.createElement(tag);
    if (attrs) for (const k in attrs) {
      const v = attrs[k];
      if (v == null || v === false) continue;
      if (k === "class") el.className = v;
      else if (k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2), v);
      else if (k === "html") throw new Error("no html");
      else el.setAttribute(k, v === true ? "" : v);
    }
    for (const kid of kids.flat(Infinity)) {
      if (kid == null || kid === false) continue;
      el.appendChild(typeof kid === "object" ? kid : document.createTextNode(String(kid)));
    }
    return el;
  }
  const $ = (id) => document.getElementById(id);
  const fmt$ = (n) => (n < 0 ? "−$" : "$") + Math.abs(Math.round(n || 0)).toLocaleString("en-US");
  const plus$ = (n) => (n > 0 ? "+" : "") + fmt$(n);
  function ordinal(n) {
    const s = ["th", "st", "nd", "rd"], v = n % 100;
    return n + (s[(v - 20) % 10] || s[v] || s[0]);
  }
  function parseDate(iso) {
    const [y, m, d] = String(iso || "").split("-").map(Number);
    return y ? new Date(y, (m || 1) - 1, d || 1) : null;
  }
  function niceDate(iso, withYear) {
    const d = parseDate(iso);
    if (!d) return "";
    return d.toLocaleDateString("en-CA", { month: "long", day: "numeric", year: withYear ? "numeric" : undefined });
  }
  function niceDateTime(isoTs) {
    const d = new Date(isoTs);
    if (isNaN(d)) return "";
    return d.toLocaleDateString("en-CA", { weekday: "long", month: "long", day: "numeric" });
  }
  function monthYear(iso) {
    const d = parseDate(iso);
    return d ? d.toLocaleDateString("en-CA", { month: "short", year: "numeric" }).replace(".", "") : "";
  }
  function shortDate(iso) {
    const d = parseDate(iso);
    return d ? d.toLocaleDateString("en-CA", { month: "short", day: "numeric" }).replace(".", "") : "";
  }
  const latest = (C) => C.last ? "Latest week (" + shortDate(C.last.date) + ")" : "";
  const seasonRange = () => monthYear(S.league.season.start) + " – " + monthYear(S.league.season.end);
  const norm = (s) => String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
  const uid = (p) => p + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  function toast(msg) {
    const t = h("div", { class: "toast", role: "status" }, msg);
    document.body.appendChild(t);
    setTimeout(() => t.remove(), 3500);
  }

  // big, friendly yes/no box (instead of the browser's tiny confirm box)
  function ask(message, yesText, noText, danger) {
    return new Promise((resolve) => {
      const close = (v) => { back.remove(); resolve(v); };
      const yes = h("button", { class: danger ? "danger solid" : "", onclick: () => close(true) }, yesText || "Yes");
      const back = h("div", { class: "modal-back", role: "dialog", "aria-modal": "true" },
        h("div", { class: "modal" },
          h("p", null, message),
          h("div", { class: "btn-row" },
            yes,
            h("button", { class: "light", onclick: () => close(false) }, noText || "No, go back"))));
      document.body.appendChild(back);
      yes.focus();
    });
  }
  function askText(message, initial, okText, inputType) {
    return new Promise((resolve) => {
      const input = h("input", { type: inputType || "text", value: initial || "" });
      const close = (v) => { back.remove(); resolve(v); };
      const ok = () => close(input.value.trim());
      input.addEventListener("keydown", (e) => { if (e.key === "Enter") ok(); });
      const back = h("div", { class: "modal-back", role: "dialog", "aria-modal": "true" },
        h("div", { class: "modal" },
          h("p", null, message), input,
          h("div", { class: "btn-row" },
            h("button", { onclick: ok }, okText || "OK"),
            h("button", { class: "light", onclick: () => close(null) }, "Cancel"))));
      document.body.appendChild(back);
      input.focus(); input.select();
    });
  }

  // ------------------------------------------------------------------ data
  function cleanLeague(L) {
    L = L || {};
    L.title = L.title || "Golf Pool";
    L.season = L.season || {};
    L.season.name = L.season.name || "";
    L.season.start = L.season.start || "2026-09-01";
    L.season.end = L.season.end || "2027-08-31";
    L.teamSize = Number(L.teamSize) || 10;
    L.countBest = Number(L.countBest) || 9;
    for (const k of ["people", "banned", "adjustments", "customGolfers", "pastSeasons"]) if (!Array.isArray(L[k])) L[k] = [];
    L.people.forEach((p) => { if (!Array.isArray(p.golfers)) p.golfers = []; p.golfers = p.golfers.map(String); p.dreg = p.dreg ? String(p.dreg) : null; });
    L.banned = L.banned.map(String);
    return L;
  }

  async function fetchJSON(url) {
    const r = await fetch(url + (url.includes("?") ? "&" : "?") + "t=" + Date.now(), { cache: "no-store" });
    if (!r.ok) throw new Error(url + " " + r.status);
    return r.json();
  }

  function repoName() {
    const saved = ls.get(KEY_REPO);
    if (saved) return saved;
    const host = location.hostname;
    const m = host.match(/^([^.]+)\.github\.io$/i);
    if (m) {
      const first = location.pathname.split("/").filter(Boolean)[0];
      return m[1] + "/" + (first || host);
    }
    return "";
  }
  const api = (path) => "https://api.github.com/repos/" + repoName() + path;
  function ghHeaders() {
    return { Authorization: "Bearer " + token(), Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28" };
  }
  const b64decode = (s) => new TextDecoder().decode(Uint8Array.from(atob(s.replace(/\s/g, "")), (c) => c.charCodeAt(0)));
  function b64encode(str) {
    const bytes = new TextEncoder().encode(str);
    let bin = "";
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(bin);
  }
  async function ghGetLeague() {
    const r = await fetch(api("/contents/data/league.json") + "?t=" + Date.now(), { headers: ghHeaders(), cache: "no-store" });
    if (r.status === 401 || r.status === 403) throw Object.assign(new Error("key"), { code: "key" });
    if (r.status === 404) throw Object.assign(new Error("repo"), { code: "repo" });
    if (!r.ok) throw new Error("GitHub " + r.status);
    const j = await r.json();
    return { sha: j.sha, league: JSON.parse(b64decode(j.content)) };
  }
  async function ghPutLeague(message) {
    const body = JSON.stringify(S.league, null, 2) + "\n";
    const put = () => fetch(api("/contents/data/league.json"), {
      method: "PUT", headers: Object.assign({ "Content-Type": "application/json" }, ghHeaders()),
      body: JSON.stringify({ message: message, content: b64encode(body), sha: S.sha || undefined }),
    });
    let r = await put();
    if (r.status === 409 || r.status === 422) {        // file changed elsewhere: get its version and try again
      const cur = await ghGetLeague();
      S.sha = cur.sha;
      r = await put();
    }
    if (r.status === 401 || r.status === 403) throw Object.assign(new Error("key"), { code: "key" });
    if (!r.ok) throw new Error("GitHub " + r.status);
    const j = await r.json();
    S.sha = j.content && j.content.sha;
  }

  async function load() {
    S.loadError = null;
    try {
      const golfP = fetchJSON("data/golf.json");
      let league;
      if (token()) {
        try { const g = await ghGetLeague(); league = g.league; S.sha = g.sha; }
        catch (e) { league = await fetchJSON("data/league.json"); if (e.code === "key") S.saveError = "key"; }
      } else {
        league = await fetchJSON("data/league.json");
      }
      S.league = cleanLeague(league);
      S.golf = await golfP;
      S.golf.golfers = S.golf.golfers || {};
      S.golf.weeks = S.golf.weeks || [];
    } catch (e) {
      S.loadError = e;
    }
    render();
  }

  // ------------------------------------------------------------------ money math
  const TOURS = [["pga", "PGA Tour"], ["champions", "PGA Tour Champions"], ["lpga", "LPGA Tour"], ["nonmember", "PGA Tour non-members"]];
  const TOUR_NAME = Object.fromEntries(TOURS);
  const TOUR_SHORT = { pga: "PGA Tour", champions: "Champions", lpga: "LPGA", nonmember: "Non-member" };
  function isoOf(d) {
    return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
  }
  function sundayOf(iso) {
    const d = parseDate(iso);
    if (!d) return iso;
    d.setDate(d.getDate() + ((7 - d.getDay()) % 7));
    return isoOf(d);
  }
  function seasonWeeks() {
    const { start, end } = S.league.season;
    return S.golf.weeks.filter((w) => w.date >= start && w.date <= end).sort((a, b) => (a.date < b.date ? -1 : 1));
  }
  // All tournaments that finished in the same week (PGA Tour, Champions, LPGA) are grouped together.
  function weekGroups(weeks) {
    const map = new Map();
    for (const w of weeks) {
      const key = sundayOf(w.date);
      let g = map.get(key);
      if (!g) { g = { date: key, parts: [], gains: {}, check: [] }; map.set(key, g); }
      g.parts.push((TOUR_SHORT[w.tour] || "PGA Tour") + ": " + w.label);
      for (const id in w.gains) g.gains[id] = (g.gains[id] || 0) + w.gains[id];
      if (w.check) g.check.push(...w.check);
    }
    const out = [...map.values()].sort((a, b) => (a.date < b.date ? -1 : 1));
    out.forEach((g) => { g.label = g.parts.join(" · "); });
    return out;
  }
  function golferInfo(id) {
    const g = S.golf.golfers[id];
    if (g) return g;
    const c = S.league.customGolfers.find((x) => x.id === id);
    if (c) return { name: c.name, country: "", custom: true, tour: c.tour || "pga" };
    return { name: "Unknown golfer (" + id + ")", country: "", tour: "pga" };
  }
  const tourOf = (id) => golferInfo(id).tour || "pga";
  function calYear(g) {
    let y = 0;
    for (const k in g.cal || {}) y = Math.max(y, g.cal[k].year || 0);
    return y;
  }
  function calMoney(g) {             // money this calendar year, all tours together (for sorting only)
    const y = calYear(g);
    let t = 0;
    for (const k in g.cal || {}) if (g.cal[k].year === y) t += g.cal[k].money || 0;
    return t;
  }
  function rankRows(rows, nWeeks, hasLast) {
    const rank = (key) => {
      const sorted = rows.slice().sort((a, b) => b[key] - a[key]);
      const out = new Map();
      sorted.forEach((r, i) => out.set(r.p.id, i > 0 && sorted[i - 1][key] === r[key] ? out.get(sorted[i - 1].p.id) : i + 1));
      return out;
    };
    rows.forEach((r) => { r.before = r.total - r.week; });
    const now = rank("total"), before = rank("before");
    rows.forEach((r) => {
      r.rank = now.get(r.p.id);
      r.tie = rows.filter((x) => x.total === r.total).length > 1;
      r.move = hasLast && nWeeks > 1 ? before.get(r.p.id) - r.rank : 0;
    });
    return rows.sort((a, b) => a.rank - b.rank || a.p.name.localeCompare(b.p.name));
  }
  function computeAll() {
    const raw = seasonWeeks();
    const money = {};                         // golfer id -> money this pool season (Sept–Aug)
    const paid = {};                          // golfer id -> tournaments with prize money this season
    for (const w of raw) for (const id in w.gains) {
      money[id] = (money[id] || 0) + w.gains[id];
      if (w.gains[id] > 0) paid[id] = (paid[id] || 0) + 1;
    }
    for (const a of S.league.adjustments) money[a.golferId] = (money[a.golferId] || 0) + (Number(a.amount) || 0);
    const weeks = weekGroups(raw);
    const last = weeks[weeks.length - 1] || null;
    const owners = {}, dregOwners = {};       // golfer id -> [person]
    for (const p of S.league.people) {
      for (const id of p.golfers) (owners[id] = owners[id] || []).push(p);
      if (p.dreg) (dregOwners[p.dreg] = dregOwners[p.dreg] || []).push(p);
    }
    const teamOf = (p, src) => p.golfers.reduce((s, id) => s + (src[id] || 0), 0);
    // A team's total = its best 9 golfers (the lowest earner is left out; he stays on the team and counts again if he moves up).
    const N = S.league.countBest;
    const best = (p, src) => {
      const order = p.golfers.map((id, i) => ({ id, i, m: src[id] || 0 })).sort((a, b) => b.m - a.m || a.i - b.i);
      const counted = order.slice(0, N), dropped = order.slice(N).map((x) => x.id);
      return { total: counted.reduce((t, x) => t + x.m, 0), dropped };
    };
    const before = {};                        // money before the latest week
    for (const id in money) before[id] = money[id] - (last ? last.gains[id] || 0 : 0);
    // week-by-week change in each team's best-9 total
    const weekly = new Map();
    for (const p of S.league.people) {
      const cum = {};
      for (const a of S.league.adjustments) if (p.golfers.includes(a.golferId)) cum[a.golferId] = (cum[a.golferId] || 0) + (Number(a.amount) || 0);
      let prev = best(p, cum).total;
      weekly.set(p.id, weeks.map((w) => {
        for (const id of p.golfers) if (w.gains[id]) cum[id] = (cum[id] || 0) + w.gains[id];
        const now = best(p, cum).total, d = now - prev;
        prev = now;
        return d;
      }));
    }
    const dropped = {};
    const rows = rankRows(S.league.people.map((p) => {
      const b = best(p, money);
      dropped[p.id] = b.dropped;
      return { p, total: b.total, all: teamOf(p, money), week: last ? b.total - best(p, before).total : 0 };
    }), weeks.length, !!last);
    const dregRows = rankRows(S.league.people.filter((p) => p.dreg).map((p) => ({
      p, total: money[p.dreg] || 0, week: last ? last.gains[p.dreg] || 0 : 0 })), weeks.length, !!last);
    return { weeks, money, paid, last, owners, dregOwners, rows, dregRows, dropped, weekly, N };
  }
  const isFree = (id, C) => !(C.owners[id] || []).length && !(C.dregOwners[id] || []).length && !S.league.banned.includes(id);

  // ------------------------------------------------------------------ organizer: changes + saving
  function change(desc, fn) {
    S.undo.push(JSON.stringify(S.league));
    if (S.undo.length > 40) S.undo.shift();
    fn(S.league);
    S.pendingMsg.push(desc);
    queueSave();
    render();
  }
  function queueSave() {
    S.dirty = true;
    clearTimeout(S.saveTimer);
    S.saveTimer = setTimeout(saveNow, 700);
    renderOrgBar();
  }
  async function saveNow() {
    if (S.saving) { S.saveTimer = setTimeout(saveNow, 500); return; }
    if (!S.dirty) return;
    S.saving = true; S.dirty = false; S.saveError = null;
    const msg = "Organizer: " + (S.pendingMsg.join("; ").slice(0, 300) || "update");
    S.pendingMsg = [];
    renderOrgBar();
    try { await ghPutLeague(msg); }
    catch (e) { S.saveError = e.code === "key" ? "key" : "net"; S.dirty = true; }
    S.saving = false;
    renderOrgBar();
    if (S.dirty && !S.saveError) saveNow();
  }
  async function undoLast() {
    if (!S.undo.length) return;
    S.league = cleanLeague(JSON.parse(S.undo.pop()));
    S.pendingMsg.push("undo");
    queueSave();
    render();
    toast("Undone.");
  }
  window.addEventListener("beforeunload", (e) => {
    if (S.dirty || S.saving) { e.preventDefault(); e.returnValue = ""; }
  });

  function renderOrgBar() {
    const bar = $("orgbar");
    bar.textContent = "";
    if (!isOrg()) { bar.className = ""; return; }
    bar.className = "orgbar no-print";
    let status, cls = "status";
    if (S.saveError === "key") { status = "⚠ Cannot save: the organizer key is not working. Ask Harling to check it."; cls += " bad"; }
    else if (S.saveError) { status = "⚠ Not saved yet (no internet?)"; cls += " bad"; }
    else if (S.saving || S.dirty) status = "⏳ Saving…";
    else status = "✔ All changes saved";
    bar.append(
      h("span", null, "✏️ Organizer mode"),
      h("span", { class: cls, role: "status" }, status),
      S.saveError === "net" ? h("button", { class: "small-btn", onclick: () => { S.saveError = null; saveNow(); } }, "Try saving again") : null,
      h("button", { class: "small-btn light", onclick: undoLast, disabled: !S.undo.length }, "↶ Undo last change"));
  }

  // ------------------------------------------------------------------ routing + layout
  const NAV = [
    ["standings", "🏆", "Standings"],
    ["teams", "👥", "Teams"],
    ["dregs", "🎲", "The Dregs"],
    ["golfers", "⛳", "Golfers"],
    ["weeks", "📅", "Week by Week"],
    ["past", "📚", "Past Years"],
    ["rules", "📖", "Rules"],
  ];
  function route() {
    const parts = (location.hash || "#standings").slice(1).split("/");
    return { page: parts[0] || "standings", arg: decodeURIComponent(parts[1] || "") };
  }
  function go(hash) { if (location.hash === hash) render(); else location.hash = hash; }
  window.addEventListener("hashchange", () => { render(); window.scrollTo(0, 0); });

  function renderChrome(page) {
    document.title = S.league ? S.league.title : "Golf Pool";
    $("title").textContent = S.league ? S.league.title : "Golf Pool";
    $("season").textContent = S.league ? S.league.season.name + " · " + seasonRange() : "";
    const th = $("through");
    if (S.golf) {
      const last = weekGroups(seasonWeeks()).slice(-1)[0];
      th.textContent = last ? "Money counted through the week of " + niceDate(last.date) : "No tournaments counted yet this season";
    } else th.textContent = "";
    const nav = $("nav");
    nav.textContent = "";
    const items = NAV.slice();
    if (isOrg()) items.push(["organizer", "⚙️", "Organizer"]);
    const active = page === "team" ? "teams" : page;
    for (const [id, ico, label] of items) {
      nav.appendChild(h("a", { href: "#" + id, class: id === "organizer" ? "org" : null, "aria-current": active === id ? "page" : null },
        h("span", { class: "ico", "aria-hidden": "true" }, ico), label));
    }
    const f = $("footer");
    f.textContent = "";
    f.append(
      h("p", null, "Prize money comes from the official money lists of the PGA Tour, PGA Tour non-members and PGA Tour Champions (pgatour.com) and the LPGA Tour (lpga.com). It updates by itself every day."),
      S.golf && S.golf.checked ? h("p", null, "Last checked: " + niceDateTime(S.golf.checked)) : null,
      h("p", null, isOrg() ? null : h("a", { href: "#organizer" }, "Organizer sign-in")));
    renderOrgBar();
  }

  function render() {
    const r = route();
    const app = $("app");
    app.textContent = "";
    if (S.loadError) {
      renderChrome(r.page);
      app.append(
        h("div", { class: "notice err" }, h("p", null, "Sorry, the standings could not be loaded. Please check that you are connected to the internet.")),
        h("button", { class: "wide", onclick: load }, "Try again"));
      return;
    }
    if (!S.league || !S.golf) return;
    renderChrome(r.page);
    const C = computeAll();
    const pages = { standings: pageStandings, teams: pageTeams, team: pageTeam, dregs: pageDregs, golfers: pageGolfers,
      weeks: pageWeeks, past: pagePast, rules: pageRules, organizer: pageOrganizer };
    (pages[r.page] || pageStandings)(app, C, r.arg);
  }

  // ------------------------------------------------------------------ page: standings
  function personRow(r, C, showWeek) {
    const medal = r.rank === 1 ? "🥇" : r.rank === 2 ? "🥈" : r.rank === 3 ? "🥉" : "";
    let move = null;
    if (r.move > 0) move = h("span", { class: "up" }, "▲ up " + r.move);
    else if (r.move < 0) move = h("span", { class: "down" }, "▼ down " + -r.move);
    return h("li", { class: r.rank === 1 && r.total > 0 ? "first" : null },
      h("button", { class: "row-btn", onclick: () => go("#team/" + encodeURIComponent(r.p.id)), "aria-label": ordinal(r.rank) + " place, " + r.p.name + ", " + fmt$(r.total) + ". Tap to see the team." },
        h("span", { class: "place num" }, medal ? h("span", { "aria-hidden": "true" }, medal) : null, h("span", null, ordinal(r.rank)), r.tie ? h("small", null, "tie") : null),
        h("span", { class: "who" }, r.p.name,
          h("span", { class: "sub" }, r.p.golfers.length + " golfers" + (r.p.golfers.length > C.N ? " · best " + C.N + " count" : ""), move ? " · " : "", move, " · See team ›")),
        h("span", { class: "total num" }, fmt$(r.total),
          showWeek && C.last ? h("span", { class: "sub" }, latest(C) + ": " + (r.week ? plus$(r.week) : "$0")) : null)));
  }

  function pageStandings(app, C) {
    app.append(h("h2", null, "🏆 Standings"));
    if (!S.league.people.length) {
      app.append(h("div", { class: "notice" }, h("p", null, "No teams have been entered yet for this season."),
        h("p", null, isOrg() ? "Tap the button below to add the first person." : "The organizer will add everyone's teams soon.")));
      if (isOrg()) app.append(addPersonButton());
      return;
    }
    if (C.last) {
      const best = C.rows.slice().sort((a, b) => b.week - a.week)[0];
      app.append(h("div", { class: "notice" },
        h("p", null, h("strong", null, "Totals count every tournament from " + seasonRange() + ". ")),
        h("p", null, h("strong", null, "Last week counted (" + niceDate(C.last.date) + "): "), C.last.label),
        best && best.week > 0 ? h("p", null, h("strong", null, "Best in the latest week (" + shortDate(C.last.date) + "): "), best.p.name + " earned " + fmt$(best.week)) : null));
    }
    app.append(h("p", { class: "lead no-print" }, "Tap a name to see that person's golfers. The bonus game is on ", h("a", { href: "#dregs" }, "The Dregs"), " page."));
    app.append(h("ol", { class: "board", "aria-label": "Standings" }, C.rows.map((r) => personRow(r, C, true))));
    app.append(h("div", { class: "btn-row" },
      h("button", { class: "light", onclick: () => window.print() }, "🖨 Print the standings"),
      isOrg() ? addPersonButton() : null));
  }

  function addPersonButton(label) {
    return h("button", { class: "gold", onclick: async () => {
      const name = await askText("Type the new person's name:", "", "Add person");
      if (!name) return;
      const id = uid("p");
      S.picker = null;
      change("added " + name, (L) => L.people.push({ id, name, golfers: [] }));
      go("#team/" + id);
    } }, label || "＋ Add a person");
  }

  // ------------------------------------------------------------------ page: teams
  function pageTeams(app, C) {
    app.append(h("h2", null, "👥 Teams"), h("p", { class: "lead" }, "Tap a name to see that person's golfers."));
    if (!S.league.people.length) {
      app.append(h("div", { class: "notice" }, "No teams have been entered yet."));
      if (isOrg()) app.append(addPersonButton());
      return;
    }
    const byName = C.rows.slice().sort((a, b) => a.p.name.localeCompare(b.p.name));
    app.append(h("ul", { class: "grid-people" }, byName.map((r) =>
      h("li", null, h("button", { class: "row-btn", onclick: () => go("#team/" + encodeURIComponent(r.p.id)) },
        h("span", { class: "who" }, r.p.name,
          h("span", { class: "sub" }, ordinal(r.rank) + " place · " + fmt$(r.total))))))));
    if (isOrg()) app.append(h("div", { class: "btn-row" }, addPersonButton()));
  }

  // ------------------------------------------------------------------ page: one team
  function calLines(g) {
    const parts = (cal) => {
      const out = [];
      const y = calYear({ cal });
      const fmtWins = (n) => (n || 0) + ((n || 0) === 1 ? " win" : " wins");
      if (cal.pga && cal.pga.year === y && cal.pga.money) out.push("PGA Tour " + fmt$(cal.pga.money) + " (" + fmtWins(cal.pga.wins) + ", " + (cal.pga.top10 || 0) + " top-10s)");
      if (cal.nm && cal.nm.year === y && cal.nm.money) out.push("PGA Tour as a non-member " + fmt$(cal.nm.money));
      if (cal.champions && cal.champions.year === y && cal.champions.money) out.push("Champions " + fmt$(cal.champions.money) + " (" + fmtWins(cal.champions.wins) + ", " + (cal.champions.top10 || 0) + " top-10s)");
      if (cal.lpga && cal.lpga.year === y && cal.lpga.money) out.push("LPGA " + fmt$(cal.lpga.money) + " in " + (cal.lpga.events || 0) + " events");
      return out.length ? "Calendar year " + y + " (Jan–Dec, not counted here): " + out.join(" · ") : null;
    };
    const lines = [];
    if (g.cal) lines.push(parts(g.cal));
    if (g.calPrev) lines.push(parts(g.calPrev));
    return lines.filter(Boolean);
  }

  function golferCard(id, C, opts) {
    const g = golferInfo(id);
    const m = C.money[id] || 0;
    const wk = C.last ? C.last.gains[id] || 0 : 0;
    const owners = (C.owners[id] || []).filter((p) => !opts.hideOwner || p.id !== opts.hideOwner);
    const dregs = (C.dregOwners[id] || []).filter((p) => !opts.hideOwner || p.id !== opts.hideOwner);
    const banned = S.league.banned.includes(id);
    return h("li", { class: "card" + ((banned && !opts.inTeam) || opts.notCounted ? " dim" : "") },
      h("div", { class: "line1" },
        h("span", { class: "gname" }, g.name, g.country ? h("span", { class: "muted small" }, " · " + g.country) : null),
        h("span", { class: "gmoney num" }, fmt$(m))),
      h("div", { class: "line2" }, h("strong", null, "Won " + seasonRange()),
        " · paid in " + (C.paid[id] || 0) + (C.paid[id] === 1 ? " tournament" : " tournaments"),
        opts.inTeam && C.last ? " · " + "latest week (" + shortDate(C.last.date) + ")" + ": " + fmt$(wk) : ""),
      calLines(g).map((t) => h("div", { class: "line2 muted" }, t)),
      h("div", { class: "tags" },
        opts.notCounted ? h("span", { class: "tag banned" }, "Not counted right now — lowest on the team") : null,
        h("span", { class: "tag tour-" + (g.tour || "pga") }, TOUR_NAME[g.tour || "pga"]),
        banned ? h("span", { class: "tag banned" }, "⛔ Banned this season") : null,
        owners.length ? h("span", { class: "tag taken" }, (opts.inTeam ? "Also on: " : "On team: ") + owners.map((p) => p.name).join(", ")) : null,
        dregs.length ? h("span", { class: "tag dreg" }, "🎲 Dregs pick: " + dregs.map((p) => p.name).join(", ")) : null,
        wk && !opts.inTeam ? h("span", { class: "tag week" }, shortDate(C.last.date) + " week: " + plus$(wk)) : null,
        g.custom ? h("span", { class: "tag" }, "Added by organizer") : null),
      opts.actions ? h("div", { class: "acts no-print" }, opts.actions) : null);
  }

  function startPicker(p, kind) {
    S.picker = { id: p.id, kind };
    S.golferFilter = "available"; S.golferSearch = "";
    go("#golfers");
  }

  function pageTeam(app, C, id) {
    const r = C.rows.find((x) => x.p.id === id);
    app.append(h("div", { class: "back no-print" }, h("button", { class: "light", onclick: () => go("#standings") }, "‹ Back to Standings")));
    if (!r) { app.append(h("div", { class: "notice warn" }, "That person was not found."), h("button", { onclick: () => go("#standings") }, "Go to Standings")); return; }
    const p = r.p, org = isOrg();
    app.append(h("div", { class: "team-head" },
      h("p", { class: "name" }, p.name),
      h("p", { class: "big num" }, fmt$(r.total)),
      h("p", { class: "lead" }, "Team total, " + seasonRange() + (p.golfers.length > C.N ? " — the best " + C.N + " golfers count" : "")),
      p.golfers.length > C.N ? h("p", { class: "muted" }, "All " + p.golfers.length + " golfers together: " + fmt$(r.all) + ". The lowest earner is left out of the total until he or she moves up.") : null,
      h("p", { class: "lead" }, ordinal(r.rank) + " place" + (r.tie ? " (tie)" : "") + " out of " + C.rows.length + (C.last ? " · " + "latest week (" + shortDate(C.last.date) + ")" + ": " + plus$(r.week) : ""))));

    const list = p.golfers.slice().sort((a, b) => (C.money[b] || 0) - (C.money[a] || 0));
    app.append(h("h3", null, p.name + "'s golfers (" + p.golfers.length + " of " + S.league.teamSize + ")"));
    if (!list.length) app.append(h("div", { class: "notice" }, "No golfers on this team yet."));
    app.append(h("ul", { class: "cards" }, list.map((gid) => golferCard(gid, C, {
      inTeam: true, hideOwner: p.id, notCounted: (C.dropped[p.id] || []).includes(gid),
      actions: org ? h("button", { class: "danger small-btn", onclick: async () => {
        if (await ask("Take " + golferInfo(gid).name + " off " + p.name + "'s team?", "Yes, take off", "No, keep", true))
          change("removed " + golferInfo(gid).name + " from " + p.name, (L) => { const q = L.people.find((x) => x.id === p.id); q.golfers = q.golfers.filter((x) => x !== gid); });
      } }, "Take off team") : null,
    }))));
    if (org) app.append(h("div", { class: "btn-row no-print" }, h("button", { class: "gold", onclick: () => startPicker(p, "team") }, "＋ Add a golfer to " + p.name + "'s team")));

    // The Dregs: a separate bonus game, not added to the team total
    const dr = C.dregRows.find((x) => x.p.id === p.id);
    app.append(h("h3", null, "🎲 " + p.name + "'s Dregs pick"), h("p", { class: "muted" }, "The Dregs is a separate bonus game. This money is not added to the team total."));
    if (p.dreg) {
      app.append(h("ul", { class: "cards" }, golferCard(p.dreg, C, { inTeam: true, hideOwner: p.id,
        actions: org ? [
          h("button", { class: "light small-btn", onclick: () => startPicker(p, "dreg") }, "Change Dregs pick"),
          h("button", { class: "danger small-btn", onclick: async () => {
            if (await ask("Remove " + p.name + "'s Dregs pick?", "Yes, remove it", "No", true)) change("removed Dregs pick of " + p.name, (L) => { L.people.find((x) => x.id === p.id).dreg = null; });
          } }, "Remove Dregs pick")] : null })));
      if (dr) app.append(h("p", { class: "lead" }, ordinal(dr.rank) + " place in The Dregs" + (dr.tie ? " (tie)" : "")));
    } else {
      app.append(h("div", { class: "notice" }, "No Dregs pick yet."));
      if (org) app.append(h("div", { class: "btn-row no-print" }, h("button", { class: "gold", onclick: () => startPicker(p, "dreg") }, "🎲 Choose " + p.name + "'s Dregs pick")));
    }

    if (org) {
      app.append(h("fieldset", { class: "no-print" }, h("legend", null, "Organizer: this person"),
        h("div", { class: "btn-row" },
          addPersonButton("＋ Add the next person"),
          h("button", { class: "light", onclick: async () => {
            const name = await askText("Type the new name:", p.name, "Save name");
            if (name && name !== p.name) change("renamed " + p.name + " to " + name, (L) => { L.people.find((x) => x.id === p.id).name = name; });
          } }, "✎ Change name"),
          h("button", { class: "danger", onclick: async () => {
            if (await ask("Remove " + p.name + ", their whole team and their Dregs pick from the pool?", "Yes, remove " + p.name, "No, keep", true)) {
              change("removed person " + p.name, (L) => { L.people = L.people.filter((x) => x.id !== p.id); });
              go("#standings");
            }
          } }, "Remove this person"))));
    }

    if (C.weeks.length) {
      app.append(h("h3", null, "Week by week (team)"));
      const ch = C.weekly.get(p.id) || [];
      const rowsW = C.weeks.map((w, k) => ({ w, k })).reverse().map(({ w, k }) => {
        const amt = ch[k] || 0;
        return h("tr", null, h("td", null, "Week of " + niceDate(w.date), h("br"), h("span", { class: "muted small" }, w.label)), h("td", { class: "r num" }, fmt$(amt)));
      });
      app.append(h("table", { class: "simple" }, h("tbody", null, rowsW)));
    }
  }

  // ------------------------------------------------------------------ page: golfers
  function pageGolfers(app, C) {
    const org = isOrg();
    const pickFor = org && S.picker ? S.league.people.find((p) => p.id === S.picker.id) : null;
    if (!pickFor) S.picker = null;
    const kind = S.picker ? S.picker.kind : null;
    app.append(h("h2", null, "⛳ Golfers"));
    if (pickFor) {
      app.append(h("div", { class: "picker-banner no-print" },
        h("span", null, kind === "dreg"
          ? ["🎲 Choosing the Dregs pick for ", h("u", null, pickFor.name)]
          : pickFor.golfers.length >= S.league.teamSize
            ? ["✔ ", h("u", null, pickFor.name), "'s team is full (" + pickFor.golfers.length + " of " + S.league.teamSize + ")"]
            : ["Choosing golfers for ", h("u", null, pickFor.name), " — " + pickFor.golfers.length + " of " + S.league.teamSize + " picked. Tap a golfer's name to add him or her."]),
        h("span", { class: "btn-row", style: "margin:0" },
          kind !== "dreg" && pickFor.golfers.length >= S.league.teamSize ? addPersonButton("＋ Add the next person") : null,
          h("button", { class: "light small-btn", onclick: () => { const id = S.picker.id; S.picker = null; go("#team/" + encodeURIComponent(id)); } }, "✔ Done"))));
    } else {
      app.append(h("p", { class: "lead" }, "Golfers from the PGA Tour, PGA Tour Champions, LPGA Tour and PGA Tour non-members. The big number is what each has won " + seasonRange() + "."));
    }

    const ids = new Set([...Object.keys(S.golf.golfers), ...S.league.customGolfers.map((c) => c.id), ...Object.keys(C.money)]);
    const all = [...ids].map((id) => ({ id, g: golferInfo(id), m: C.money[id] || 0 }));

    const search = h("input", { type: "search", id: "gsearch", placeholder: "Type part of a name…", value: S.golferSearch, autocomplete: "off" });
    const resultsBox = h("div");
    const seg = (key, opts, label, onPick) => {
      const box = h("div", { class: "seg", role: "group", "aria-label": label });
      const draw1 = () => {
        box.textContent = "";
        for (const [val, text] of opts) box.appendChild(h("button", { "aria-pressed": S[key] === val ? "true" : "false",
          onclick: () => { S[key] = val; if (onPick) onPick(val); draw1(); draw(); } }, text));
      };
      draw1();
      return box;
    };
    const filterOpts = [["available", "Not picked yet"], ["all", "All golfers"], ["taken", "Already picked"]];
    if (S.league.banned.length) filterOpts.push(["banned", "Banned"]);
    const sortOpts = [["money", "Most money " + seasonRange()], ["season", "Most money this calendar year"], ["name", "A to Z"]];

    function filtered() {
      const q = norm(S.golferSearch);
      let list = all.filter((x) => !q || norm(x.g.name).includes(q));
      if (S.golferFilter === "available") list = list.filter((x) => isFree(x.id, C));
      else if (S.golferFilter === "taken") list = list.filter((x) => (C.owners[x.id] || []).length || (C.dregOwners[x.id] || []).length);
      else if (S.golferFilter === "banned") list = list.filter((x) => S.league.banned.includes(x.id));
      if (S.golferSort === "name") list.sort((a, b) => a.g.name.localeCompare(b.g.name));
      else if (S.golferSort === "season") list.sort((a, b) => calMoney(b.g) - calMoney(a.g) || b.m - a.m);
      else list.sort((a, b) => b.m - a.m || calMoney(b.g) - calMoney(a.g) || a.g.name.localeCompare(b.g.name));
      return list;
    }
    const cards = (list, max) => h("ul", { class: "cards" }, list.slice(0, max).map((x) => golferCard(x.id, C, { actions: org ? golferActions(x.id, C, pickFor, kind) : null })));

    function draw() {
      const list = filtered();
      resultsBox.textContent = "";
      const q = norm(S.golferSearch);
      if (S.golferView === "four") {
        const groups = TOURS.map(([t, name]) => ({ t, name, list: list.filter((x) => (x.g.tour || "pga") === t) }));
        resultsBox.append(h("p", { class: "muted", role: "status" }, "Showing " + list.length + (list.length === 1 ? " golfer" : " golfers") + " in four lists, side by side. Tap a golfer's name to see more about him or her."));
        const cols = h("div", { class: "tour-cols" });
        for (const gr of groups) {
          const shown = q ? 100 : (S.colShow[gr.t] || 15);
          const col = h("section", { class: "tour-col tour-" + gr.t, "aria-label": gr.name },
            h("h3", { class: "col-head" }, gr.name, h("span", { class: "small muted" }, " (" + gr.list.length + ")")));
          if (!gr.list.length) col.append(h("p", { class: "muted small" }, "None to show."));
          col.append(h("ol", { class: "mini-list" }, gr.list.slice(0, shown).map((x, k) => miniRow(x, k + 1, C, pickFor, kind))));
          if (gr.list.length > shown) col.append(h("button", { class: "light small-btn wide", onclick: () => { S.colShow[gr.t] = shown + 15; draw(); } }, "Show 15 more"));
          cols.append(col);
        }
        resultsBox.append(cols);
      } else {
        resultsBox.append(h("p", { class: "muted", role: "status" }, "Showing " + list.length + (list.length === 1 ? " golfer" : " golfers") + " from all tours in one list."));
        resultsBox.append(cards(list, 300));
        if (list.length > 300) resultsBox.append(h("p", { class: "muted" }, "Type a name above to find more golfers."));
      }
      if (q && S.golferFilter !== "all") {
        const hidden = all.filter((x) => norm(x.g.name).includes(q)).length - list.length;
        if (hidden > 0) resultsBox.prepend(h("div", { class: "notice warn" },
          h("p", null, hidden + (hidden === 1 ? " other golfer matches" : " other golfers match") + " “" + S.golferSearch + "” but " + (hidden === 1 ? "is" : "are") + " not shown here."),
          h("button", { onclick: () => { S.golferFilter = "all"; render(); } }, "Show all golfers")));
      }
    }
    search.addEventListener("input", () => { S.golferSearch = search.value; draw(); });

    app.append(
      h("p", { class: "small muted", style: "margin-top:.6rem" }, "How to show the golfers:"),
      seg("golferView", [["one", "📋 One long list — all tours mixed"], ["four", "🗂 Four lists — one for each tour"]], "How to show the golfers",
        (v) => ls.set("golfpool.view", v)),
      h("label", { class: "big", for: "gsearch" }, "🔎 Find a golfer"), search,
      h("p", { class: "small muted", style: "margin-top:1rem" }, "Show:"), seg("golferFilter", filterOpts, "Which golfers to show"),
      h("p", { class: "small muted" }, "Order:"), seg("golferSort", sortOpts, "Order"));
    if (org && !pickFor) app.append(h("div", { class: "btn-row no-print" }, h("button", { class: "light", onclick: addCustomGolfer }, "＋ Add a golfer who is not on these lists")));
    app.append(resultsBox);
    draw();
  }

  function miniRow(x, place, C, pickFor, kind) {
    const who = [...(C.owners[x.id] || []).map((p) => p.name), ...(C.dregOwners[x.id] || []).map((p) => p.name + " (Dregs)")];
    const banned = S.league.banned.includes(x.id);
    const mine = pickFor && (kind === "dreg" ? pickFor.dreg === x.id : pickFor.golfers.includes(x.id));
    return h("li", null, h("button", { class: "mini-row" + (mine ? " mine" : "") + (banned ? " dim" : ""), onclick: () => openGolfer(x.id, C, pickFor, kind) },
      h("span", { class: "mr-name" }, h("span", { class: "muted" }, place + ". "), x.g.name),
      h("span", { class: "mr-money num" }, fmt$(x.m)),
      mine ? h("span", { class: "mr-who mine" }, "✔ " + (kind === "dreg" ? "Dregs pick" : "On this team")) : null,
      who.length ? h("span", { class: "mr-who" }, "Picked by " + who.join(", ")) : null,
      banned ? h("span", { class: "mr-who banned" }, "Banned") : null));
  }

  function openGolfer(id, C, pickFor, kind) {
    const close = () => back.remove();
    const acts = isOrg() ? golferActions(id, C, pickFor, kind) : null;
    const big = pickFor && acts && acts.length ? acts[0] : null;     // the add / Dregs button
    if (big) big.className = big.className.replace("small-btn", "big-action").replace("danger", "danger big-action");
    const card = golferCard(id, C, { actions: big ? null : acts });
    const box = h("div", { class: "modal wide-modal", role: "dialog", "aria-modal": "true" },
      big ? h("div", { class: "acts" }, big) : null,
      h("ul", { class: "cards" }, card),
      h("div", { class: "btn-row" }, h("button", { class: "light wide", onclick: close }, "Close")));
    // any organizer button inside closes this box first (its own question box, if any, still appears)
    box.addEventListener("click", (e) => { if (e.target.closest(".acts button")) close(); }, true);
    const back = h("div", { class: "modal-back", onclick: (e) => { if (e.target === back) close(); } }, box);
    document.body.appendChild(back);
    box.querySelector("button.light.wide").focus();
  }

  function golferActions(id, C, pickFor, kind) {
    const name = golferInfo(id).name;
    const banned = S.league.banned.includes(id);
    const owners = C.owners[id] || [], dregs = C.dregOwners[id] || [];
    const acts = [];
    if (pickFor && kind === "dreg") {
      if (pickFor.dreg === id) {
        acts.push(h("button", { class: "danger small-btn", onclick: () => change("removed Dregs pick of " + pickFor.name, (L) => { L.people.find((x) => x.id === pickFor.id).dreg = null; }) },
          "✔ " + pickFor.name + "'s Dregs pick — remove"));
      } else {
        acts.push(h("button", { class: "small-btn", onclick: async () => {
          if (owners.length && !(await ask(name + " is on " + owners.map((p) => p.name).join(", ") + "'s team. The Dregs are meant to be golfers nobody picked. Use him anyway?", "Yes, use him", "No"))) return;
          if (dregs.length && !(await ask(name + " is already " + dregs.map((p) => p.name).join(", ") + "'s Dregs pick. Give him to " + pickFor.name + " too?", "Yes", "No"))) return;
          if (banned && !(await ask(name + " is banned this season. Use him anyway?", "Yes, use him", "No"))) return;
          if (pickFor.dreg && !(await ask(pickFor.name + "'s Dregs pick is " + golferInfo(pickFor.dreg).name + ". Change it to " + name + "?", "Yes, change it", "No"))) return;
          change(pickFor.name + " Dregs pick " + name, (L) => { L.people.find((x) => x.id === pickFor.id).dreg = id; });
          toast(name + " is " + pickFor.name + "'s Dregs pick.");
          S.picker = null; go("#dregs");
        } }, "🎲 Make " + name + " " + pickFor.name + "'s Dregs pick"));
      }
    } else if (pickFor) {
      if (pickFor.golfers.includes(id)) {
        acts.push(h("button", { class: "danger small-btn", onclick: () => change("removed " + name + " from " + pickFor.name, (L) => {
          const q = L.people.find((x) => x.id === pickFor.id); q.golfers = q.golfers.filter((x) => x !== id);
        }) }, "✔ Already on " + pickFor.name + "'s team — tap to take off"));
      } else {
        acts.push(h("button", { class: "small-btn", onclick: async () => {
          if (banned && !(await ask(name + " is banned this season. Add him anyway?", "Yes, add him", "No"))) return;
          if (owners.length && !(await ask(name + " is already on " + owners.map((p) => p.name).join(", ") + "'s team. Add him to " + pickFor.name + "'s team too?", "Yes, add him", "No"))) return;
          if (dregs.length && !(await ask(name + " is " + dregs.map((p) => p.name).join(", ") + "'s Dregs pick. Add him to " + pickFor.name + "'s team anyway?", "Yes, add him", "No"))) return;
          if (pickFor.golfers.length >= S.league.teamSize && !(await ask(pickFor.name + " already has " + pickFor.golfers.length + " golfers. Add another one anyway?", "Yes, add him", "No"))) return;
          change("added " + name + " to " + pickFor.name, (L) => L.people.find((x) => x.id === pickFor.id).golfers.push(id));
          toast(name + " added to " + pickFor.name + "'s team.");
        } }, "＋ Add " + name + " to " + pickFor.name + "'s team"));
      }
    } else {
      acts.push(h("button", { class: "light small-btn", onclick: () => change((banned ? "unbanned " : "banned ") + name, (L) => {
        L.banned = banned ? L.banned.filter((x) => x !== id) : L.banned.concat(id);
      }) }, banned ? "Un-ban" : "⛔ Ban this golfer"));
      acts.push(h("button", { class: "light small-btn", onclick: () => fixMoney(id) }, "✎ Fix money"));
    }
    return acts;
  }

  async function fixMoney(id) {
    const name = golferInfo(id).name;
    const v = await askText("Add or subtract money for " + name + ". Type an amount like 25000, or -25000 to take money away:", "", "Save");
    if (v == null || v === "") return;
    const amt = Math.round(Number(v.replace(/[$,\s]/g, "").replace("−", "-")));
    if (!amt) { toast("That did not look like an amount."); return; }
    const note = (await askText("Optional: a short note about why (or leave blank):", "", "Save")) || "";
    change("money fix " + name + " " + amt, (L) => L.adjustments.push({ id: uid("a"), golferId: id, amount: amt, note, date: new Date().toISOString().slice(0, 10) }));
    toast("Saved: " + plus$(amt) + " for " + name);
  }

  async function addCustomGolfer() {
    const name = await askText("Type the golfer's name:", "", "Add golfer");
    if (!name) return;
    change("added custom golfer " + name, (L) => L.customGolfers.push({ id: uid("c"), name }));
    S.golferFilter = "all"; S.golferSearch = name;
    render();
  }

  // ------------------------------------------------------------------ page: week by week
  function pageWeeks(app, C) {
    app.append(h("h2", null, "📅 Week by Week"), h("p", { class: "lead" }, "Money each team made each week, from every tour. Newest first."));
    if (isOrg() && S.golf.problems && S.golf.problems.length) app.append(h("div", { class: "notice warn" }, "Organizer note — the last money update had a problem: " + S.golf.problems.join("; ")));
    if (!C.weeks.length) { app.append(h("div", { class: "notice" }, "No tournaments have been counted yet this season.")); return; }
    C.weeks.map((w, k) => ({ w, k })).reverse().forEach(({ w, k }, i) => {
      const sumFor = (p) => (C.weekly.get(p.id) || [])[k] || 0;
      const people = C.rows.map((r) => ({ p: r.p, amt: sumFor(r.p) })).sort((a, b) => b.amt - a.amt || a.p.name.localeCompare(b.p.name));
      const dregs = C.dregRows.map((r) => ({ p: r.p, amt: w.gains[r.p.dreg] || 0 })).filter((x) => x.amt).sort((a, b) => b.amt - a.amt);
      const golfers = Object.keys(w.gains).filter((id) => (C.owners[id] || []).length || (C.dregOwners[id] || []).length)
        .sort((a, b) => w.gains[b] - w.gains[a]);
      const body = h("div", { class: "body" });
      body.append(h("ul", { class: "small", style: "margin-top:0" }, w.parts.map((t) => h("li", null, t))));
      if (people.length) {
        body.append(h("h3", null, "Teams"), h("table", { class: "simple" }, h("tbody", null, people.map((x) =>
          h("tr", null, h("td", null, x.p.name), h("td", { class: "r num" }, fmt$(x.amt)))))));
      }
      if (dregs.length) {
        body.append(h("h3", null, "🎲 The Dregs"), h("table", { class: "simple" }, h("tbody", null, dregs.map((x) =>
          h("tr", null, h("td", null, x.p.name, h("br"), h("span", { class: "muted small" }, golferInfo(x.p.dreg).name)), h("td", { class: "r num" }, fmt$(x.amt)))))));
      }
      if (golfers.length) {
        body.append(h("h3", null, "Picked golfers who made money"), h("table", { class: "simple" }, h("tbody", null, golfers.map((id) =>
          h("tr", null, h("td", null, golferInfo(id).name, h("br"), h("span", { class: "muted small" },
            [...(C.owners[id] || []).map((p) => p.name), ...(C.dregOwners[id] || []).map((p) => p.name + " (Dregs)")].join(", "))),
            h("td", { class: "r num" }, fmt$(w.gains[id])))))));
      } else body.append(h("p", { class: "muted" }, "None of the picked golfers made money this week."));
      if (isOrg() && w.check.length) body.append(h("div", { class: "notice warn" }, "Organizer note: these golfers were new to a money list this week, so their amount might include earlier money. Please check: " + w.check.join(", ")));
      app.append(h("details", { class: "week", open: i === 0 ? true : null },
        h("summary", null, h("span", null, "Week of " + niceDate(w.date), h("br"), h("span", { class: "small muted" }, w.parts.length + (w.parts.length === 1 ? " tournament" : " tournaments")))), body));
    });
  }

  // ------------------------------------------------------------------ page: rules
  function pageRules(app) {
    app.append(h("h2", null, "📖 Rules"));
    const text = S.league.rulesText || "";
    const box = h("div", { class: "card" });
    text.split(/\n\s*\n/).forEach((para) => box.append(h("p", { style: "font-size:1.1rem" }, para.trim())));
    app.append(box);
    app.append(h("h3", null, "How the money is counted"),
      h("p", null, "Each golfer earns the official prize money he or she wins at tournaments between " + niceDate(S.league.season.start, true) + " and " + niceDate(S.league.season.end, true) + "."),
      h("ul", null,
        h("li", null, "PGA Tour: official PGA Tour events (the ones that give FedExCup points), for members and non-members."),
        h("li", null, "PGA Tour Champions: official Champions tour events."),
        h("li", null, "LPGA Tour: official LPGA events."),
        h("li", null, "A golfer who plays on more than one tour earns money from each of them.")),
      h("p", null, "A team's total is the money of its best " + S.league.countBest + " golfers added together. The golfer with the least money is left out, so one injured golfer can't ruin a team. He or she stays on the team and counts again if they move up. The Dregs is a separate bonus game and is not added to the team total."),
      h("p", null, "The website checks the money lists every day and adds new money by itself after each tournament."),
      h("p", null, "Results from earlier years are on the ", h("a", { href: "#past" }, "Past Years"), " page."));
  }

  // ------------------------------------------------------------------ page: the dregs
  function pageDregs(app, C) {
    app.append(h("h2", null, "🎲 The Dregs"),
      h("p", { class: "lead" }, "The bonus game! After the teams are picked, everyone chooses one more golfer from the ones nobody picked. Best of the worst wins. Money counts " + seasonRange() + "."));
    if (!S.league.people.length) { app.append(h("div", { class: "notice" }, "No one has been entered yet.")); return; }
    if (!C.dregRows.length) app.append(h("div", { class: "notice" }, "No Dregs picks yet."));
    else {
      app.append(h("ol", { class: "board", "aria-label": "The Dregs standings" }, C.dregRows.map((r) => {
        const g = golferInfo(r.p.dreg);
        const medal = r.rank === 1 ? "🥇" : r.rank === 2 ? "🥈" : r.rank === 3 ? "🥉" : "";
        return h("li", { class: r.rank === 1 && r.total > 0 ? "first" : null },
          h("button", { class: "row-btn", onclick: () => go("#team/" + encodeURIComponent(r.p.id)) },
            h("span", { class: "place num" }, medal ? h("span", { "aria-hidden": "true" }, medal) : null, h("span", null, ordinal(r.rank)), r.tie ? h("small", null, "tie") : null),
            h("span", { class: "who" }, r.p.name, h("span", { class: "sub" }, "🎲 " + g.name + " · " + TOUR_NAME[g.tour || "pga"])),
            h("span", { class: "total num" }, fmt$(r.total), C.last ? h("span", { class: "sub" }, latest(C) + ": " + (r.week ? plus$(r.week) : "$0")) : null)));
      })));
    }
    const missing = S.league.people.filter((p) => !p.dreg).sort((a, b) => a.name.localeCompare(b.name));
    if (missing.length) {
      app.append(h("h3", null, "Still to pick (" + missing.length + ")"));
      if (isOrg()) app.append(h("div", { class: "btn-row no-print" }, missing.map((p) => h("button", { class: "gold", onclick: () => startPicker(p, "dreg") }, "🎲 Choose for " + p.name))));
      else app.append(h("p", null, missing.map((p) => p.name).join(", ")));
    }
    if (C.dregRows.length) app.append(h("div", { class: "btn-row" }, h("button", { class: "light", onclick: () => window.print() }, "🖨 Print The Dregs")));
  }

  // ------------------------------------------------------------------ page: past years
  function pagePast(app, C) {
    app.append(h("h2", null, "📚 Past Years"));
    const past = S.league.pastSeasons;
    if (isOrg()) app.append(h("div", { class: "btn-row no-print" }, h("button", { class: "danger", onclick: () => archiveGame(C) }, "📦 Archive this year's game…")));
    if (!past.length) {
      app.append(h("div", { class: "notice" }, "Nothing has been archived yet. At the end of each season the organizer taps “Archive this year's game”, and the final results are kept here for everyone to see."));
      return;
    }
    app.append(h("p", { class: "lead" }, "Final results of earlier seasons. Tap a year to open it."));
    past.slice().reverse().forEach((s, i) => {
      const st = s.standings || [], dr = s.dregs || [];
      const body = h("div", { class: "body" });
      body.append(h("p", { class: "muted" }, "Money counted " + niceDate(s.start, true) + " to " + niceDate(s.end, true) + (s.archivedOn ? " · archived " + niceDate(s.archivedOn, true) : "")));
      if (st.length) body.append(h("h3", null, "🏆 Final standings"), h("table", { class: "simple" }, h("tbody", null, st.map((r, k) =>
        h("tr", null, h("td", null, (k + 1) + ". " + r.name), h("td", { class: "r num" }, fmt$(r.total)))))));
      if (dr.length) body.append(h("h3", null, "🎲 The Dregs"), h("table", { class: "simple" }, h("tbody", null, dr.map((r, k) =>
        h("tr", null, h("td", null, (k + 1) + ". " + r.name, h("br"), h("span", { class: "muted small" }, r.golfer || "")), h("td", { class: "r num" }, fmt$(r.total)))))));
      if (st.some((r) => (r.golfers || []).length)) {
        body.append(h("h3", null, "Teams"));
        for (const r of st) body.append(h("p", null, h("strong", null, r.name + ": "),
          (r.golfers || []).map((x) => typeof x === "string" ? x : x.name + " (" + fmt$(x.money) + ")").join(", ")));
      }
      if (isOrg()) body.append(h("div", { class: "btn-row no-print" }, h("button", { class: "danger small-btn", onclick: async () => {
        if (await ask("Delete the archived " + (s.name || "season") + " for good?", "Yes, delete it", "No, keep it", true))
          change("deleted archive " + s.name, (L) => { const k = L.pastSeasons.length - 1 - i; L.pastSeasons = L.pastSeasons.filter((x, j) => j !== k); });
      } }, "Delete this archived year")));
      const winner = st[0];
      app.append(h("details", { class: "week", open: i === 0 ? true : null },
        h("summary", null, h("span", null, s.name || "Season", h("br"), h("span", { class: "small muted" }, winner ? "Winner: " + winner.name + " · " + fmt$(winner.total) : ""))), body));
    });
  }

  // ------------------------------------------------------------------ page: organizer
  function pageOrganizer(app, C) {
    app.append(h("h2", null, "⚙️ Organizer"));
    if (!token()) return organizerSignIn(app);
    if (ls.get(KEY_EDIT) === "off") {
      app.append(h("div", { class: "notice" }, "Editing is turned off on this device."),
        h("button", { class: "gold wide", onclick: () => { ls.set(KEY_EDIT, "on"); load(); } }, "Turn editing on"));
      return;
    }
    if (S.saveError === "key") app.append(h("div", { class: "notice err" }, "The organizer key is not working (it may have expired). Changes cannot be saved until Harling sets a new key."));
    app.append(h("p", { class: "lead" }, "Changes save by themselves. Everyone else sees them within a few minutes."));

    app.append(h("fieldset", null, h("legend", null, "People and teams"),
      h("p", null, "To change a team: go to ", h("a", { href: "#standings" }, "Standings"), ", tap the person's name, then use the yellow buttons."),
      h("div", { class: "btn-row" }, addPersonButton())));

    // pool settings
    const title = h("input", { type: "text", id: "o-title", value: S.league.title });
    const sname = h("input", { type: "text", id: "o-sname", value: S.league.season.name });
    const start = h("input", { type: "date", id: "o-start", value: S.league.season.start });
    const end = h("input", { type: "date", id: "o-end", value: S.league.season.end });
    const size = h("input", { type: "number", id: "o-size", min: "1", max: "40", value: String(S.league.teamSize) });
    const bestN = h("input", { type: "number", id: "o-best", min: "1", max: "40", value: String(S.league.countBest) });
    const rules = h("textarea", { id: "o-rules" }, S.league.rulesText || "");
    app.append(h("fieldset", null, h("legend", null, "Pool settings"),
      h("label", { class: "big", for: "o-title" }, "Name of the pool"), title,
      h("label", { class: "big", for: "o-sname" }, "Season name"), sname,
      h("label", { class: "big", for: "o-start" }, "Money counts from (first day)"), start,
      h("label", { class: "big", for: "o-end" }, "Money counts until (last day)"), end,
      h("label", { class: "big", for: "o-size" }, "Golfers per team"), size,
      h("label", { class: "big", for: "o-best" }, "How many of them count toward the team total (the best ones)"), bestN,
      h("label", { class: "big", for: "o-rules" }, "Rules (shown on the Rules page)"), rules,
      h("div", { class: "btn-row" }, h("button", { onclick: () => {
        if (!start.value || !end.value || start.value > end.value) { toast("Please check the two dates."); return; }
        change("settings", (L) => {
          L.title = title.value.trim() || "Golf Pool"; L.season.name = sname.value.trim();
          L.season.start = start.value; L.season.end = end.value;
          L.teamSize = Math.max(1, Number(size.value) || 10); L.rulesText = rules.value;
          L.countBest = Math.max(1, Number(bestN.value) || 9);
        });
        toast("Settings saved.");
      } }, "Save settings"))));

    // money fixes
    const adj = S.league.adjustments;
    app.append(h("fieldset", null, h("legend", null, "Money fixes"),
      h("p", null, "To fix a golfer's money, find him on the ", h("a", { href: "#golfers" }, "Golfers"), " page and tap “Fix his money”."),
      adj.length ? h("table", { class: "simple" }, h("tbody", null, adj.map((a) => h("tr", null,
        h("td", null, golferInfo(a.golferId).name, h("br"), h("span", { class: "muted small" }, [a.date, a.note].filter(Boolean).join(" · "))),
        h("td", { class: "r num" }, plus$(a.amount)),
        h("td", { class: "r" }, h("button", { class: "danger small-btn", onclick: async () => {
          if (await ask("Delete this money fix?", "Yes, delete it", "No", true)) change("deleted money fix", (L) => { L.adjustments = L.adjustments.filter((x) => x.id !== a.id); });
        } }, "Delete")))))) : h("p", { class: "muted" }, "No money fixes.")));

    // archive
    app.append(h("fieldset", null, h("legend", null, "📦 Archive this year's game"),
      h("p", null, "When the season is over (after the last tournament in August): this saves the final standings, every team and The Dregs to the “Past Years” page. Then it keeps everyone's names, empties every team and Dregs pick, and moves the dates ahead one year so you can play again in September."),
      h("button", { class: "danger", onclick: () => archiveGame(C) }, "📦 Archive this year's game…")));
    if (S.golf.problems && S.golf.problems.length) app.append(h("div", { class: "notice warn" }, "Note: the last money update had a problem: " + S.golf.problems.join("; ") + ". If it keeps happening, ask Harling."));

    // device
    app.append(h("fieldset", null, h("legend", null, "This device"),
      h("div", { class: "btn-row" },
        h("button", { class: "light", onclick: downloadBackup }, "⬇ Download a backup copy"),
        h("button", { class: "light", onclick: () => { ls.set(KEY_EDIT, "off"); render(); toast("Editing turned off on this device."); } }, "Turn editing off"),
        h("button", { class: "danger", onclick: async () => {
          if (await ask("Remove the organizer key from this device? You will need Harling to set it up again.", "Yes, remove it", "No", true)) {
            ls.del(KEY_TOKEN); ls.del(KEY_REPO); ls.del(KEY_EDIT); location.hash = "#standings"; load();
          }
        } }, "Remove organizer key")),
      h("p", { class: "small muted" }, "Saving to: github.com/" + repoName())));
  }

  async function archiveGame(C) {
    const s = S.league.season;
    if (!(await ask("Archive the " + (s.name || "season") + "? The final standings, every team and The Dregs are saved on the Past Years page. Then every team and Dregs pick is emptied (names stay) and the dates move ahead one year, ready for September.", "Yes, archive it", "No, go back", true))) return;
    const bump = (iso) => { const [y, m, d] = iso.split("-"); return (Number(y) + 1) + "-" + m + "-" + d; };
    const ny = Number(s.start.slice(0, 4)) + 1;
    change("archived " + s.name, (L) => {
      L.pastSeasons.push({ name: s.name, start: s.start, end: s.end, archivedOn: isoOf(new Date()),
        standings: C.rows.map((r) => ({ name: r.p.name, total: r.total, allTotal: r.all,
          golfers: r.p.golfers.map((id) => ({ name: golferInfo(id).name, tour: tourOf(id), money: C.money[id] || 0 })).sort((a, b) => b.money - a.money) })),
        dregs: C.dregRows.map((r) => ({ name: r.p.name, golfer: golferInfo(r.p.dreg).name, total: r.total })) });
      L.people.forEach((p) => { p.golfers = []; p.dreg = null; });
      L.banned = []; L.adjustments = []; L.customGolfers = [];
      L.season = { name: ny + "–" + (ny + 1) + " Season", start: bump(s.start), end: bump(s.end) };
    });
    toast("Archived. Ready for a new season.");
    go("#past");
  }

  function downloadBackup() {
    const blob = new Blob([JSON.stringify(S.league, null, 2)], { type: "application/json" });
    const a = h("a", { href: URL.createObjectURL(blob), download: "golf-pool-backup-" + new Date().toISOString().slice(0, 10) + ".json" });
    document.body.appendChild(a); a.click(); a.remove();
  }

  function organizerSignIn(app) {
    const keyIn = h("input", { type: "password", id: "o-key", autocomplete: "off" });
    const repoIn = h("input", { type: "text", id: "o-repo", value: repoName(), placeholder: "owner/repository" });
    const msg = h("div", { role: "status" });
    const go2 = async () => {
      const k = keyIn.value.trim(), rp = repoIn.value.trim().replace(/^https?:\/\/github\.com\//, "").replace(/\/$/, "");
      if (!k || !/^[^/\s]+\/[^/\s]+$/.test(rp)) { msg.replaceChildren(h("div", { class: "notice err" }, "Please fill in both boxes.")); return; }
      ls.set(KEY_TOKEN, k); ls.set(KEY_REPO, rp); ls.set(KEY_EDIT, "on");
      msg.replaceChildren(h("p", null, "Checking…"));
      try {
        const g = await ghGetLeague();
        S.league = cleanLeague(g.league); S.sha = g.sha; S.saveError = null;
        toast("Organizer mode is on for this device.");
        go("#standings");
      } catch (e) {
        ls.del(KEY_TOKEN); ls.del(KEY_EDIT);
        msg.replaceChildren(h("div", { class: "notice err" }, e.code === "repo" ? "That repository name was not found, or the key cannot see it." : "That key did not work. Please check it and try again."));
      }
    };
    app.append(
      h("div", { class: "notice" }, h("p", null, "This page is only for the person who runs the pool. Everyone else can just look at the Standings."),
        h("p", null, "It needs a one-time setup on this device (Harling has the instructions in the README file).")),
      h("label", { class: "big", for: "o-key" }, "Organizer key"), keyIn,
      h("label", { class: "big", for: "o-repo" }, "GitHub repository"), repoIn,
      h("div", { class: "btn-row" }, h("button", { class: "gold", onclick: go2 }, "Turn on organizer mode")), msg);
  }

  // ------------------------------------------------------------------ start
  load();
  // refresh the numbers every 15 minutes if the page is left open (viewers only)
  setInterval(() => { if (!isOrg() && document.visibilityState === "visible") load(); }, 15 * 60 * 1000);
})();
