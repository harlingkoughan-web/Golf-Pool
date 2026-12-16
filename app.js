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
    golferFilter: "available", golferSort: "money", golferSearch: "",
  };
  const ls = {
    get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch (e) { /* ignore */ } },
    del(k) { try { localStorage.removeItem(k); } catch (e) { /* ignore */ } },
  };
  const token = () => ls.get(KEY_TOKEN);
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
    for (const k of ["people", "banned", "adjustments", "customGolfers", "pastSeasons"]) if (!Array.isArray(L[k])) L[k] = [];
    L.people.forEach((p) => { if (!Array.isArray(p.golfers)) p.golfers = []; p.golfers = p.golfers.map(String); });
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
  function seasonWeeks() {
    const { start, end } = S.league.season;
    return S.golf.weeks.filter((w) => w.date >= start && w.date <= end).sort((a, b) => (a.date < b.date ? -1 : 1));
  }
  function golferInfo(id) {
    const g = S.golf.golfers[id];
    if (g) return g;
    const c = S.league.customGolfers.find((x) => x.id === id);
    if (c) return { name: c.name, country: "", custom: true };
    return { name: "Unknown golfer (" + id + ")", country: "" };
  }
  function computeAll() {
    const weeks = seasonWeeks();
    const money = {};                         // golfer id -> pool-season money
    const paid = {};                          // golfer id -> tournaments with prize money this season
    for (const w of weeks) for (const id in w.gains) {
      money[id] = (money[id] || 0) + w.gains[id];
      if (w.gains[id] > 0) paid[id] = (paid[id] || 0) + 1;
    }
    for (const a of S.league.adjustments) money[a.golferId] = (money[a.golferId] || 0) + (Number(a.amount) || 0);
    const last = weeks[weeks.length - 1] || null;
    const owners = {};                        // golfer id -> [person]
    for (const p of S.league.people) for (const id of p.golfers) (owners[id] = owners[id] || []).push(p);
    const teamOf = (p, src) => p.golfers.reduce((s, id) => s + (src[id] || 0), 0);
    const rows = S.league.people.map((p) => ({
      p, total: teamOf(p, money), week: last ? teamOf(p, last.gains) : 0,
    }));
    const rank = (list, key) => {
      const sorted = list.slice().sort((a, b) => b[key] - a[key]);
      const out = new Map();
      sorted.forEach((r, i) => out.set(r.p.id, i > 0 && sorted[i - 1][key] === r[key] ? out.get(sorted[i - 1].p.id) : i + 1));
      return out;
    };
    rows.forEach((r) => { r.before = r.total - r.week; });
    const now = rank(rows, "total"), before = rank(rows, "before");
    rows.forEach((r) => {
      r.rank = now.get(r.p.id);
      r.tie = rows.filter((x) => x.total === r.total).length > 1;
      r.move = last && weeks.length > 1 ? before.get(r.p.id) - r.rank : 0;
    });
    rows.sort((a, b) => a.rank - b.rank || a.p.name.localeCompare(b.p.name));
    return { weeks, money, paid, last, owners, rows };
  }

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
    ["golfers", "⛳", "Golfers"],
    ["weeks", "📅", "Week by Week"],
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
      const last = seasonWeeks().slice(-1)[0];
      th.textContent = last
        ? "Money counted through: " + last.label + " (" + niceDate(last.date) + ")"
        : "No tournaments counted yet this season";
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
      h("p", null, "Prize money is the official PGA Tour money list (pgatour.com). It updates by itself each week."),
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
    const pages = { standings: pageStandings, teams: pageTeams, team: pageTeam, golfers: pageGolfers, weeks: pageWeeks, rules: pageRules, organizer: pageOrganizer };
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
          h("span", { class: "sub" }, r.p.golfers.length + " golfers", move ? " · " : "", move, " · See team ›")),
        h("span", { class: "total num" }, fmt$(r.total),
          showWeek && C.last ? h("span", { class: "sub" }, (r.week ? plus$(r.week) : "$0") + " last week") : null)));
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
        h("p", null, h("strong", null, "Last tournament: "), C.last.label + " (" + niceDate(C.last.date) + ")"),
        best && best.week > 0 ? h("p", null, h("strong", null, "Best week: "), best.p.name + " earned " + fmt$(best.week)) : null));
    }
    app.append(h("p", { class: "lead no-print" }, "Tap a name to see that person's golfers."));
    app.append(h("ol", { class: "board", "aria-label": "Standings" }, C.rows.map((r) => personRow(r, C, true))));
    app.append(h("div", { class: "btn-row" },
      h("button", { class: "light", onclick: () => window.print() }, "🖨 Print the standings"),
      isOrg() ? addPersonButton() : null));
  }

  function addPersonButton() {
    return h("button", { class: "gold", onclick: async () => {
      const name = await askText("Type the new person's name:", "", "Add person");
      if (!name) return;
      const id = uid("p");
      change("added " + name, (L) => L.people.push({ id, name, golfers: [] }));
      go("#team/" + id);
    } }, "＋ Add a person");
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
  function golferCard(id, C, opts) {
    const g = golferInfo(id);
    const m = C.money[id] || 0;
    const wk = C.last ? C.last.gains[id] || 0 : 0;
    const owners = (C.owners[id] || []).filter((p) => !opts.hideOwner || p.id !== opts.hideOwner);
    const banned = S.league.banned.includes(id);
    const stats = [];
    if (g.seasonYear) stats.push("PGA Tour calendar year " + g.seasonYear + " (Jan–Dec, not counted here): " + fmt$(g.seasonMoney) + ", " + (g.wins || 0) + (g.wins === 1 ? " win" : " wins") + ", " + (g.top10 || 0) + " top-10s");
    if (g.lastSeason && g.lastSeason.year !== g.seasonYear) stats.push("Calendar year " + g.lastSeason.year + ": " + fmt$(g.lastSeason.money) + ", " + g.lastSeason.wins + " wins");
    return h("li", { class: "card" + (banned && !opts.inTeam ? " dim" : "") },
      h("div", { class: "line1" },
        h("span", { class: "gname" }, g.name, g.country ? h("span", { class: "muted small" }, " · " + g.country) : null),
        h("span", { class: "gmoney num" }, fmt$(m))),
      h("div", { class: "line2" }, h("strong", null, "Won " + seasonRange()),
        " · paid in " + (C.paid[id] || 0) + (C.paid[id] === 1 ? " tournament" : " tournaments"),
        opts.inTeam && C.last ? " · last week: " + fmt$(wk) : ""),
      stats.length ? h("div", { class: "line2 muted" }, stats.join(" · ")) : null,
      (owners.length || banned || (wk && !opts.inTeam) || g.custom) ? h("div", { class: "tags" },
        banned ? h("span", { class: "tag banned" }, "⛔ Banned this season") : null,
        owners.length ? h("span", { class: "tag taken" }, (opts.inTeam ? "Also on: " : "On team: ") + owners.map((p) => p.name).join(", ")) : null,
        wk && !opts.inTeam ? h("span", { class: "tag week" }, "+" + fmt$(wk) + " last week") : null,
        g.custom ? h("span", { class: "tag" }, "Added by organizer") : null) : null,
      opts.actions ? h("div", { class: "acts no-print" }, opts.actions) : null);
  }

  function pageTeam(app, C, id) {
    const r = C.rows.find((x) => x.p.id === id);
    app.append(h("div", { class: "back no-print" }, h("button", { class: "light", onclick: () => go("#standings") }, "‹ Back to Standings")));
    if (!r) { app.append(h("div", { class: "notice warn" }, "That person was not found."), h("button", { onclick: () => go("#standings") }, "Go to Standings")); return; }
    const p = r.p, org = isOrg();
    app.append(h("div", { class: "team-head" },
      h("p", { class: "name" }, p.name),
      h("p", { class: "big num" }, fmt$(r.total)),
      h("p", { class: "lead" }, "Team total, " + seasonRange()),
      h("p", { class: "lead" }, ordinal(r.rank) + " place" + (r.tie ? " (tie)" : "") + " out of " + C.rows.length + (C.last ? " · " + plus$(r.week) + " last week" : ""))));

    const list = p.golfers.slice().sort((a, b) => (C.money[b] || 0) - (C.money[a] || 0));
    app.append(h("h3", null, p.name + "'s golfers (" + p.golfers.length + " of " + S.league.teamSize + ")"));
    if (!list.length) app.append(h("div", { class: "notice" }, "No golfers on this team yet."));
    app.append(h("ul", { class: "cards" }, list.map((gid) => golferCard(gid, C, {
      inTeam: true, hideOwner: p.id,
      actions: org ? h("button", { class: "danger small-btn", onclick: async () => {
        if (await ask("Take " + golferInfo(gid).name + " off " + p.name + "'s team?", "Yes, take him off", "No, keep him", true))
          change("removed " + golferInfo(gid).name + " from " + p.name, (L) => { const q = L.people.find((x) => x.id === p.id); q.golfers = q.golfers.filter((x) => x !== gid); });
      } }, "Take off team") : null,
    }))));

    if (org) {
      app.append(h("fieldset", { class: "no-print" }, h("legend", null, "Organizer: change this team"),
        h("div", { class: "btn-row" },
          h("button", { class: "gold", onclick: () => { S.picker = p.id; S.golferFilter = "available"; S.golferSearch = ""; go("#golfers"); } }, "＋ Add a golfer to " + p.name),
          h("button", { class: "light", onclick: async () => {
            const name = await askText("Type the new name:", p.name, "Save name");
            if (name && name !== p.name) change("renamed " + p.name + " to " + name, (L) => { L.people.find((x) => x.id === p.id).name = name; });
          } }, "✎ Change name"),
          h("button", { class: "danger", onclick: async () => {
            if (await ask("Remove " + p.name + " and their whole team from the pool?", "Yes, remove " + p.name, "No, keep", true)) {
              change("removed person " + p.name, (L) => { L.people = L.people.filter((x) => x.id !== p.id); });
              go("#standings");
            }
          } }, "Remove this person"))));
    }

    if (C.weeks.length) {
      app.append(h("h3", null, "Week by week"));
      const rowsW = C.weeks.slice().reverse().map((w) => {
        const amt = p.golfers.reduce((s, gid) => s + (w.gains[gid] || 0), 0);
        return h("tr", null, h("td", null, niceDate(w.date), h("br"), h("span", { class: "muted small" }, w.label)), h("td", { class: "r num" }, fmt$(amt)));
      });
      app.append(h("table", { class: "simple" }, h("tbody", null, rowsW)));
    }
  }

  // ------------------------------------------------------------------ page: golfers
  function pageGolfers(app, C) {
    const org = isOrg();
    const pickFor = org && S.picker ? S.league.people.find((p) => p.id === S.picker) : null;
    if (!pickFor) S.picker = null;
    app.append(h("h2", null, "⛳ Golfers"));
    if (pickFor) {
      app.append(h("div", { class: "picker-banner no-print" },
        h("span", null, "Choosing a golfer for ", h("u", null, pickFor.name), " (" + pickFor.golfers.length + " of " + S.league.teamSize + ")"),
        h("button", { class: "light small-btn", onclick: () => { const id = S.picker; S.picker = null; go("#team/" + encodeURIComponent(id)); } }, "✔ Done")));
    } else {
      app.append(h("p", { class: "lead" }, "Every PGA Tour golfer. The big number is what he has won " + seasonRange() + "."));
    }

    const ids = new Set([...Object.keys(S.golf.golfers), ...S.league.customGolfers.map((c) => c.id), ...Object.keys(C.money)]);
    const all = [...ids].map((id) => ({ id, g: golferInfo(id), m: C.money[id] || 0 }));
    const isAvail = (x) => !(C.owners[x.id] || []).length && !S.league.banned.includes(x.id);

    const search = h("input", { type: "search", id: "gsearch", placeholder: "Type part of a name…", value: S.golferSearch, autocomplete: "off" });
    const resultsBox = h("div");
    const filterBtns = h("div", { class: "seg", role: "group", "aria-label": "Which golfers to show" });
    const sortBtns = h("div", { class: "seg", role: "group", "aria-label": "Order" });
    const mk = (box, key, opts) => {
      box.textContent = "";
      for (const [val, label] of opts) box.appendChild(h("button", { "aria-pressed": S[key] === val ? "true" : "false", onclick: () => { S[key] = val; draw(); mk(box, key, opts); } }, label));
    };
    const filterOpts = [["available", "Not picked yet"], ["all", "All golfers"], ["taken", "Already picked"]];
    if (S.league.banned.length) filterOpts.push(["banned", "Banned"]);
    mk(filterBtns, "golferFilter", filterOpts);
    mk(sortBtns, "golferSort", [["money", "Most money " + seasonRange()], ["season", "Most money calendar year " + (Object.values(S.golf.golfers)[0] || {}).seasonYear], ["name", "A to Z"]]);

    function draw() {
      const q = norm(S.golferSearch);
      let list = all.filter((x) => !q || norm(x.g.name).includes(q));
      if (S.golferFilter === "available") list = list.filter(isAvail);
      else if (S.golferFilter === "taken") list = list.filter((x) => (C.owners[x.id] || []).length);
      else if (S.golferFilter === "banned") list = list.filter((x) => S.league.banned.includes(x.id));
      if (S.golferSort === "name") list.sort((a, b) => a.g.name.localeCompare(b.g.name));
      else if (S.golferSort === "season") list.sort((a, b) => (b.g.seasonMoney || 0) - (a.g.seasonMoney || 0) || b.m - a.m);
      else list.sort((a, b) => b.m - a.m || (b.g.seasonMoney || 0) - (a.g.seasonMoney || 0) || a.g.name.localeCompare(b.g.name));
      resultsBox.textContent = "";
      resultsBox.append(h("p", { class: "muted", role: "status" }, "Showing " + list.length + " golfer" + (list.length === 1 ? "" : "s") + "."));
      if (q && S.golferFilter !== "all") {
        const hidden = all.filter((x) => norm(x.g.name).includes(q)).length - list.length;
        if (hidden > 0) resultsBox.append(h("div", { class: "notice warn" },
          h("p", null, hidden + (hidden === 1 ? " other golfer matches" : " other golfers match") + " “" + S.golferSearch + "” but " + (hidden === 1 ? "is" : "are") + " not shown here."),
          h("button", { onclick: () => { S.golferFilter = "all"; render(); } }, "Show all golfers")));
      }
      const shown = list.slice(0, 300);
      resultsBox.append(h("ul", { class: "cards" }, shown.map((x) => golferCard(x.id, C, { actions: org ? golferActions(x.id, C, pickFor) : null }))));
      if (list.length > shown.length) resultsBox.append(h("p", { class: "muted" }, "Type a name above to find more golfers."));
    }
    search.addEventListener("input", () => { S.golferSearch = search.value; draw(); });

    app.append(
      h("label", { class: "big", for: "gsearch" }, "🔎 Find a golfer"), search,
      h("p", { class: "small muted", style: "margin-top:1rem" }, "Show:"), filterBtns,
      h("p", { class: "small muted" }, "Order:"), sortBtns);
    if (org && !pickFor) app.append(h("div", { class: "btn-row no-print" }, h("button", { class: "light", onclick: addCustomGolfer }, "＋ Add a golfer who is not on this list")));
    app.append(resultsBox);
    draw();
  }

  function golferActions(id, C, pickFor) {
    const name = golferInfo(id).name;
    const banned = S.league.banned.includes(id);
    const acts = [];
    if (pickFor) {
      if (pickFor.golfers.includes(id)) {
        acts.push(h("button", { class: "danger small-btn", onclick: () => change("removed " + name + " from " + pickFor.name, (L) => {
          const q = L.people.find((x) => x.id === pickFor.id); q.golfers = q.golfers.filter((x) => x !== id);
        }) }, "✔ On " + pickFor.name + "'s team — take off"));
      } else {
        acts.push(h("button", { class: "small-btn", onclick: async () => {
          const owners = C.owners[id] || [];
          if (banned && !(await ask(name + " is banned this season. Add him anyway?", "Yes, add him", "No"))) return;
          if (owners.length && !(await ask(name + " is already on " + owners.map((p) => p.name).join(", ") + "'s team. Add him to " + pickFor.name + "'s team too?", "Yes, add him", "No"))) return;
          if (pickFor.golfers.length >= S.league.teamSize && !(await ask(pickFor.name + " already has " + pickFor.golfers.length + " golfers. Add another one anyway?", "Yes, add him", "No"))) return;
          change("added " + name + " to " + pickFor.name, (L) => L.people.find((x) => x.id === pickFor.id).golfers.push(id));
          toast(name + " added to " + pickFor.name + "'s team.");
        } }, "＋ Add to " + pickFor.name + "'s team"));
      }
    } else {
      acts.push(h("button", { class: "light small-btn", onclick: () => change((banned ? "unbanned " : "banned ") + name, (L) => {
        L.banned = banned ? L.banned.filter((x) => x !== id) : L.banned.concat(id);
      }) }, banned ? "Un-ban" : "⛔ Ban this golfer"));
      acts.push(h("button", { class: "light small-btn", onclick: () => fixMoney(id) }, "✎ Fix his money"));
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
    app.append(h("h2", null, "📅 Week by Week"), h("p", { class: "lead" }, "Money each team made at each tournament. Newest first."));
    if (!C.weeks.length) { app.append(h("div", { class: "notice" }, "No tournaments have been counted yet this season.")); return; }
    C.weeks.slice().reverse().forEach((w, i) => {
      const people = C.rows.map((r) => ({ p: r.p, amt: r.p.golfers.reduce((s, id) => s + (w.gains[id] || 0), 0) }))
        .sort((a, b) => b.amt - a.amt || a.p.name.localeCompare(b.p.name));
      const golfers = Object.keys(w.gains).filter((id) => (C.owners[id] || []).length)
        .sort((a, b) => w.gains[b] - w.gains[a]);
      const body = h("div", { class: "body" });
      if (people.length) {
        body.append(h("h3", null, "Teams"), h("table", { class: "simple" }, h("tbody", null, people.map((x) =>
          h("tr", null, h("td", null, x.p.name), h("td", { class: "r num" }, fmt$(x.amt)))))));
      }
      if (golfers.length) {
        body.append(h("h3", null, "Picked golfers who made money"), h("table", { class: "simple" }, h("tbody", null, golfers.map((id) =>
          h("tr", null, h("td", null, golferInfo(id).name, h("br"), h("span", { class: "muted small" }, (C.owners[id] || []).map((p) => p.name).join(", "))),
            h("td", { class: "r num" }, fmt$(w.gains[id])))))));
      } else body.append(h("p", { class: "muted" }, "None of the picked golfers made money this week."));
      if (isOrg() && w.check && w.check.length) body.append(h("div", { class: "notice warn" }, "Organizer note: these golfers were new to the money list this week, so their amount might include earlier money. Please check: " + w.check.join(", ")));
      app.append(h("details", { class: "week", open: i === 0 ? true : null },
        h("summary", null, h("span", null, niceDate(w.date), h("br"), h("span", { class: "small muted" }, w.label))), body));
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
      h("p", null, "Each golfer earns the official PGA Tour prize money he wins at tournaments between " + niceDate(S.league.season.start, true) + " and " + niceDate(S.league.season.end, true) + ". A team's total is all of its golfers' money added together."),
      h("p", null, "The website checks the PGA Tour money list every day and adds new money by itself after each tournament."));
    if (S.league.pastSeasons.length) {
      app.append(h("h3", null, "Past winners"));
      app.append(h("table", { class: "simple" }, h("tbody", null, S.league.pastSeasons.slice().reverse().map((s) => {
        const w = (s.standings || [])[0];
        return h("tr", null, h("td", null, s.name || ""), h("td", null, w ? w.name : ""), h("td", { class: "r num" }, w ? fmt$(w.total) : ""));
      }))));
    }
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
    const rules = h("textarea", { id: "o-rules" }, S.league.rulesText || "");
    app.append(h("fieldset", null, h("legend", null, "Pool settings"),
      h("label", { class: "big", for: "o-title" }, "Name of the pool"), title,
      h("label", { class: "big", for: "o-sname" }, "Season name"), sname,
      h("label", { class: "big", for: "o-start" }, "Money counts from (first day)"), start,
      h("label", { class: "big", for: "o-end" }, "Money counts until (last day)"), end,
      h("label", { class: "big", for: "o-size" }, "Golfers per team"), size,
      h("label", { class: "big", for: "o-rules" }, "Rules (shown on the Rules page)"), rules,
      h("div", { class: "btn-row" }, h("button", { onclick: () => {
        if (!start.value || !end.value || start.value > end.value) { toast("Please check the two dates."); return; }
        change("settings", (L) => {
          L.title = title.value.trim() || "Golf Pool"; L.season.name = sname.value.trim();
          L.season.start = start.value; L.season.end = end.value;
          L.teamSize = Math.max(1, Number(size.value) || 10); L.rulesText = rules.value;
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

    // new season
    app.append(h("fieldset", null, h("legend", null, "Start a new season"),
      h("p", null, "When this season is over: this saves the final standings to “Past winners”, keeps everyone's names, empties every team, and moves the dates ahead one year."),
      h("button", { class: "danger", onclick: () => startNewSeason(C) }, "Start a new season…")));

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

  async function startNewSeason(C) {
    if (!(await ask("Start a new season? Every team will be emptied (names stay). The final standings are saved under Past winners.", "Yes, start a new season", "No, go back", true))) return;
    const s = S.league.season;
    const bump = (iso) => { const [y, m, d] = iso.split("-"); return (Number(y) + 1) + "-" + m + "-" + d; };
    const ny = Number(s.start.slice(0, 4)) + 1;
    change("new season", (L) => {
      L.pastSeasons.push({ name: s.name, start: s.start, end: s.end,
        standings: C.rows.map((r) => ({ name: r.p.name, total: r.total, golfers: r.p.golfers.map((id) => golferInfo(id).name) })) });
      L.people.forEach((p) => { p.golfers = []; });
      L.banned = []; L.adjustments = []; L.customGolfers = [];
      L.season = { name: ny + "–" + (ny + 1) + " Season", start: bump(s.start), end: bump(s.end) };
    });
    toast("New season started.");
    go("#standings");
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
