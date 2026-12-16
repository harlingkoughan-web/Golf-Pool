#!/usr/bin/env python3
"""Daily golf money updater for the Golf Pool site.

Four lists of golfers are tracked:
  * PGA Tour members       - pgatour.com "Official Money" (stat 109)
  * PGA Tour non-members   - pgatour.com "Non-member Earnings" (stat 139)
  * PGA Tour Champions     - pgatour.com Champions "Charles Schwab Cup Money List" (official money)
  * LPGA Tour              - lpga.com "Official Money", one tournament at a time

Only official money counts: official PGA Tour events (the ones that award FedExCup
points), official PGA Tour Champions events and official LPGA events.

PGA Tour and Champions: each run compares the season-to-date money lists with the
last saved snapshot and records the difference as a new week of winnings.
LPGA: each finished tournament's official money is read directly.

The pool's own season (Sept-Aug) is applied by the website, using each week's date.
Uses only the Python standard library. Run from the repository root:
    python3 scripts/update_golf.py
"""
import datetime
import json
import os
import re
import sys
import unicodedata
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
GOLF_FILE = os.path.join(ROOT, "data", "golf.json")
PGA = "https://www.pgatour.com"
LPGA = "https://www.lpga.com"
LPGA_MONEY_TABLE = "3845f2eb-feef-4933-83a1-bb218f7ed114"
UA = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
      "(KHTML, like Gecko) Chrome/131.0 Safari/537.36")
MONTHS = {m: i for i, m in enumerate(
    ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"], 1)}
WARNINGS = []


# ----------------------------------------------------------------------------- fetching
def get(url, accept="text/html"):
    req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": accept})
    with urllib.request.urlopen(req, timeout=60) as r:
        return r.read().decode("utf-8", "replace")


def next_data(url):
    html = get(url)
    m = re.search(r'<script id="__NEXT_DATA__"[^>]*>(.*?)</script>', html, re.S)
    if not m:
        raise RuntimeError("page layout changed (no __NEXT_DATA__): " + url)
    return json.loads(m.group(1))["props"]["pageProps"].get("dehydratedState", {}).get("queries", [])


def stat_table(path):
    """(year, through_text, rows) from a pgatour.com stat page."""
    for q in next_data(PGA + path):
        key = q.get("queryKey") or []
        if key and key[0] == "statDetails" and isinstance(key[1], dict) and not key[1].get("eventQuery"):
            d = q["state"]["data"]
            return d["year"], d.get("lastProcessed", ""), [r for r in d.get("rows", []) if r.get("playerId")]
    raise RuntimeError("page layout changed (no stat table): " + path)


def schedule(path):
    """Completed tournaments [(end_date_iso, name)] from a pgatour.com schedule page."""
    out = []
    for q in next_data(PGA + path):
        if (q.get("queryKey") or [None])[0] != "schedule":
            continue

        def walk(o):
            if isinstance(o, dict):
                if o.get("tournamentId") and o.get("name") and o.get("displayDate") and o.get("year"):
                    if str(o.get("status", "")).upper() == "COMPLETED":
                        end = end_date(o["displayDate"], int(o["year"]))
                        if end:
                            out.append((end, o["name"]))
                for v in o.values():
                    walk(v)
            elif isinstance(o, list):
                for v in o:
                    walk(v)
        walk(q.get("state", {}).get("data"))
    return sorted(set(out))


def end_date(display, year):
    """'Oct 30 - Nov 1' / 'Sep 17 - 20' / 'Jan 29 - Feb  1' -> ISO end date."""
    parts = [p.strip() for p in re.split(r"\s*-\s*", display.strip()) if p.strip()]
    if not parts:
        return None
    first = re.match(r"([A-Za-z]{3})\w*\s+(\d{1,2})", parts[0])
    last = parts[-1]
    m2 = re.match(r"([A-Za-z]{3})\w*\s+(\d{1,2})", last)
    try:
        if m2:
            mon, day = MONTHS[m2.group(1).lower()], int(m2.group(2))
        elif first and last.isdigit():
            mon, day = MONTHS[first.group(1).lower()], int(last)
        elif first:
            mon, day = MONTHS[first.group(1).lower()], int(first.group(2))
        else:
            return None
        y = year
        if first and MONTHS[first.group(1).lower()] == 12 and mon == 1:
            y += 1
        return datetime.date(y, mon, day).isoformat()
    except (KeyError, ValueError):
        return None


def money(v):
    v = str(v or "").replace("$", "").replace(",", "").strip()
    return int(float(v)) if re.match(r"^-?\d+(\.\d+)?$", v) else 0


def count(v):
    v = str(v or "").strip()
    return int(v) if v.isdigit() else 0


def norm(s):
    s = unicodedata.normalize("NFKD", s or "").encode("ascii", "ignore").decode().lower()
    return re.sub(r"[^a-z0-9]+", " ", s).strip()


# ----------------------------------------------------------------------------- helpers
def sane(golf, key, year, rows):
    """False if the list for a new year is still empty; error if a list suddenly shrinks."""
    snap = golf["snapshots"].get(key) or {}
    if year != snap.get("year"):
        if not rows:
            print("  new", year, "list has no money yet; waiting")
            return False
        return True
    if len(rows) < len(snap.get("money", {})) // 2:
        raise RuntimeError("%s money list looks much shorter than before (%d vs %d)" % (key, len(rows), len(snap.get("money", {}))))
    return True


def golfer(golf, gid, name, country):
    g = golf["golfers"].setdefault(gid, {"name": name})
    if name:
        g["name"] = name
    if country:
        g["country"] = country
    g.setdefault("cal", {})
    return g


def set_cal(g, src, year, **vals):
    cal = g.setdefault("cal", {})
    old = cal.get(src)
    if old and old.get("year") != year and old.get("money"):
        g.setdefault("calPrev", {})[src] = old
    cal[src] = dict(year=year, **vals)


def pick_tour(g):
    """Which list a golfer belongs on: the tour where he earned the most this calendar year."""
    if g.get("tour") == "lpga":
        return
    best, amt = None, 0
    for src in ("pga", "nm", "champions"):
        c = g.get("cal", {}).get(src) or {}
        if c.get("money", 0) > amt:
            best, amt = src, c["money"]
    if best:
        g["tour"] = {"pga": "pga", "nm": "nonmember", "champions": "champions"}[best]
    g.setdefault("tour", "pga")


def labels_between(sched, after, upto):
    names = [n for d, n in sched if (after is None or d > after) and d <= upto]
    return " + ".join(names)


def record(golf, tour, date, label, gains, same_as_last):
    weeks = golf["weeks"]
    if same_as_last:
        for w in reversed(weeks):
            if w.get("tour") == tour:
                for pid, d in gains.items():
                    v = w["gains"].get(pid, 0) + d
                    if v:
                        w["gains"][pid] = v
                    else:
                        w["gains"].pop(pid, None)
                print("  correction added to", tour, w["label"])
                return
    weeks.append({"date": date, "tour": tour, "label": label, "gains": gains})
    print("  new week:", tour, date, label, "- golfers paid:", len(gains), "- total $", sum(gains.values()))


def snapshot_update(golf, key, tour, year, text, cur, date, label):
    """Compare season-to-date money with the saved snapshot; record the change as a week."""
    snap = golf["snapshots"].get(key) or {"year": year, "text": "", "money": {}}
    new_year = year != snap.get("year")
    prev = {} if new_year else snap.get("money", {})
    gains = {}
    for pid in set(cur) | set(prev):
        d = cur.get(pid, 0) - prev.get(pid, 0)
        if d:
            gains[pid] = d
    if gains:
        newcomers = [golf["golfers"][p]["name"] for p in gains if p not in prev and not new_year and p in golf["golfers"]]
        record(golf, tour, date, label, gains, text == snap.get("text") and not new_year)
        if newcomers:
            w = golf["weeks"][-1]
            w["check"] = sorted(set(w.get("check", []) + newcomers))
            print("  CHECK (new to the list, total may include earlier money):", ", ".join(newcomers))
    else:
        print("  no money changes for", key, "since", snap.get("text"))
    golf["snapshots"][key] = {"year": year, "text": text, "money": cur}


# ----------------------------------------------------------------------------- sources
def update_pga(golf):
    year, text, rows = stat_table("/stats/detail/109")
    nm_year, _, nm_rows = stat_table("/stats/detail/139")
    _, _, top_rows = stat_table("/stats/detail/138")
    if not sane(golf, "pga", year, rows):
        return
    official = {}
    for r in rows:
        pid, st = str(r["playerId"]), r.get("stats") or []
        g = golfer(golf, pid, r.get("playerName"), r.get("country"))
        amt = money(st[0]["statValue"]) if st else 0
        official[pid] = amt
        set_cal(g, "pga", year, money=amt, wins=count(st[1]["statValue"]) if len(st) > 1 else 0, top10=0)
    for r in top_rows:
        pid = str(r["playerId"])
        if pid in official:
            st = r.get("stats") or []
            golf["golfers"][pid]["cal"]["pga"]["top10"] = count(st[0]["statValue"]) if st else 0
    nonmember = {}
    for r in nm_rows:
        pid, st = str(r["playerId"]), r.get("stats") or []
        g = golfer(golf, pid, r.get("playerName"), r.get("country"))
        amt = money(st[0]["statValue"]) if st else 0
        nonmember[pid] = amt
        set_cal(g, "nm", nm_year, money=amt)
    # a golfer's PGA Tour money = official money if he is a member, otherwise non-member earnings
    combined = dict(nonmember)
    combined.update(official)
    m = re.match(r"^\s*Through the (.+?),\s*([A-Za-z]{3})\w*\s+(\d{1,2})\s*$", text or "")
    date, label = datetime.date.today().isoformat(), text
    if m:
        label = m.group(1)[4:] if m.group(1).lower().startswith("the the ") else m.group(1)
        try:
            date = datetime.date(int(year), MONTHS[m.group(2).lower()], int(m.group(3))).isoformat()
        except (KeyError, ValueError):
            pass
    try:   # name every tournament that finished since the last update (e.g. two events in one week)
        prev_date = (golf["snapshots"].get("pga") or {}).get("date")
        names = labels_between(schedule("/schedule"), prev_date, date)
        if names:
            label = names
    except Exception as e:  # noqa: BLE001
        print("  (schedule not read:", e, ")")
    snapshot_update(golf, "pga", "pga", year, text, combined, date, label)
    golf["snapshots"]["pga"]["date"] = date


def update_champions(golf):
    year, text, rows = stat_table("/pgatour-champions/stats/detail/109")
    _, _, top_rows = stat_table("/pgatour-champions/stats/detail/138")
    if not sane(golf, "champions", year, rows):
        return
    cur = {}
    for r in rows:
        pid, st = str(r["playerId"]), r.get("stats") or []
        g = golfer(golf, pid, r.get("playerName"), r.get("country"))
        amt = money(st[0]["statValue"]) if st else 0
        cur[pid] = amt
        set_cal(g, "champions", year, money=amt, wins=count(st[1]["statValue"]) if len(st) > 1 else 0, top10=0)
    for r in top_rows:
        pid = str(r["playerId"])
        if pid in cur:
            st = r.get("stats") or []
            golf["golfers"][pid]["cal"]["champions"]["top10"] = count(st[0]["statValue"]) if st else 0
    m = re.search(r"(\d{1,2})-(\d{1,2})-(\d{4})", text or "")
    date = datetime.date(int(m.group(3)), int(m.group(1)), int(m.group(2))).isoformat() if m else datetime.date.today().isoformat()
    label = "PGA Tour Champions"
    try:
        sched = schedule("/pgatour-champions/schedule")
        prev_date = (golf["snapshots"].get("champions") or {}).get("date")
        names = labels_between(sched, prev_date, date)
        done = [d for d, _ in sched if d <= date]
        if names:
            label = names
        if done:
            date = max(done)   # date of the last finished tournament, not the stats week
    except Exception as e:  # noqa: BLE001
        print("  (Champions schedule not read:", e, ")")
    snapshot_update(golf, "champions", "champions", year, text, cur, date, label)
    golf["snapshots"]["champions"]["date"] = date


def lpga_json(path):
    return json.loads(get(LPGA + path, accept="application/json"))["result"]


def lpga_rows(result):
    out = []
    for r in result.get("rows", []):
        f = {x.get("fieldName"): x for x in r.get("fields", [])}
        p = (f.get("PlayerId") or {}).get("player") or {}
        if not p.get("playerId"):
            continue
        ev = f.get("official_money_events_played") or {}
        out.append(("L" + str(p["playerId"]), (p.get("firstName", "") + " " + p.get("lastName", "")).strip(),
                    p.get("countryAbbr", ""), money((f.get("official_money") or {}).get("value")),
                    count(ev.get("value"))))
    return out


def update_lpga(golf):
    today = datetime.date.today()
    track_from = golf.get("trackFrom", "2026-09-01")
    state = golf.setdefault("lpga", {"done": []})
    years = [today.year] + ([today.year - 1] if today.month <= 2 else [])
    for year in years:
        tournaments = lpga_json("/-/statistics/tournamentSelect?year=%d" % year)
        sched = {}
        for mo in lpga_json("/-/tournaments/list?state=all&year=%d" % year).get("months", []):
            for t in mo.get("list", []):
                sched[norm(t.get("name"))] = (end_date(t.get("dateRange", ""), year), bool(t.get("isComplete")))
        for t in tournaments:
            tid, name = str(t.get("value")), t.get("text", "")
            if not tid or tid in state["done"]:
                continue
            key = norm(name)
            when = sched.get(key) or next((v for k, v in sched.items() if k.startswith(key) or key.startswith(k)), (None, False))
            end, complete = when
            if not end:
                WARNINGS.append("LPGA: no date found for " + name + " (not counted yet)")
                continue
            if end < track_from:
                state["done"].append(tid)          # before the pool started tracking
                continue
            if end > today.isoformat() or not complete:
                continue                           # not finished yet
            rows = lpga_rows(lpga_json("/-/statistics/statstable?year=%d&tableId=%s&tournamentId=%s" % (year, LPGA_MONEY_TABLE, tid)))
            gains = {gid: amt for gid, nm, c, amt, _ in rows if amt}
            if not gains:
                continue                           # money not posted yet
            for gid, nm, c, _, _ in rows:
                golfer(golf, gid, nm, c)["tour"] = "lpga"
            record(golf, "lpga", end, name, gains, False)
            state["done"].append(tid)
    # season-to-date stats for the golfer cards
    ytd = lpga_rows(lpga_json("/-/statistics/statstable?year=%d&tableId=%s&tournamentId=" % (today.year, LPGA_MONEY_TABLE)))
    for gid, nm, c, amt, events in ytd:
        g = golfer(golf, gid, nm, c)
        g["tour"] = "lpga"
        set_cal(g, "lpga", today.year, money=amt, events=events)
    print("  LPGA golfers on the money list:", len(ytd))


# ----------------------------------------------------------------------------- main
def main():
    with open(GOLF_FILE, encoding="utf-8") as f:
        golf = json.load(f)
    golf.setdefault("golfers", {})
    golf.setdefault("weeks", [])
    golf.setdefault("snapshots", {})
    before = json.dumps(golf, sort_keys=True)
    problems = []
    for name, fn in (("PGA Tour", update_pga), ("PGA Tour Champions", update_champions), ("LPGA", update_lpga)):
        print(name + ":")
        try:
            fn(golf)
        except Exception as e:  # noqa: BLE001
            print("  ERROR:", e)
            problems.append(name + ": " + str(e)[:200])
    for g in golf["golfers"].values():
        pick_tour(g)
    now = datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    golf["problems"] = problems + WARNINGS
    if json.dumps(golf, sort_keys=True) != before:
        golf["updated"] = now
    golf["checked"] = now
    pga = golf["snapshots"].get("pga") or {}
    golf["throughText"] = pga.get("text", "")
    with open(GOLF_FILE, "w", encoding="utf-8") as f:
        json.dump(golf, f, ensure_ascii=False, separators=(",", ":"))
    print("Saved.", "Problems: " + "; ".join(problems) if problems else "No problems.")
    # fail (so GitHub sends an email) only if nothing at all could be read
    return 1 if len(problems) == 3 else 0


if __name__ == "__main__":
    sys.exit(main())
