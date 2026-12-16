#!/usr/bin/env python3
"""Weekly golf money updater for the Golf Pool site.

Reads the public PGA Tour "Official Money" and "Top 10 Finishes" stat pages,
compares them with the last saved snapshot in data/golf.json, and records the
difference as a new week of winnings.

Uses only the Python standard library. Run from the repository root:
    python3 scripts/update_golf.py
Exit code 0 = fine (changed or not), 1 = could not read the PGA Tour pages.
"""
import datetime
import json
import os
import re
import sys
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
GOLF_FILE = os.path.join(ROOT, "data", "golf.json")
MONEY_URL = "https://www.pgatour.com/stats/detail/109"
TOP10_URL = "https://www.pgatour.com/stats/detail/138"
UA = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
      "(KHTML, like Gecko) Chrome/131.0 Safari/537.36")
MONTHS = {m: i for i, m in enumerate(
    ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"], 1)}


def fetch_stat(url):
    """Return (year, through_text, rows) from a pgatour.com stat page."""
    req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": "text/html"})
    with urllib.request.urlopen(req, timeout=60) as r:
        html = r.read().decode("utf-8", "replace")
    m = re.search(r'<script id="__NEXT_DATA__"[^>]*>(.*?)</script>', html, re.S)
    if not m:
        raise RuntimeError("page layout changed: no __NEXT_DATA__ in " + url)
    data = json.loads(m.group(1))
    for q in data["props"]["pageProps"]["dehydratedState"]["queries"]:
        key = q.get("queryKey") or []
        if key and key[0] == "statDetails" and isinstance(key[1], dict) and not key[1].get("eventQuery"):
            d = q["state"]["data"]
            rows = [r for r in d.get("rows", []) if r.get("playerId")]
            return d["year"], d.get("lastProcessed", ""), rows
    raise RuntimeError("page layout changed: no stat table in " + url)


def money(v):
    v = (v or "").replace("$", "").replace(",", "").strip()
    return int(float(v)) if re.match(r"^-?\d+(\.\d+)?$", v) else 0


def count(v):
    v = (v or "").strip()
    return int(v) if v.isdigit() else 0


def parse_through(text, year):
    """'Through the The RSM Classic, Nov 22' -> ('The RSM Classic', '2026-11-22')."""
    label, date = text, datetime.date.today().isoformat()
    m = re.match(r"^\s*Through the (.+?),\s*([A-Z][a-z]{2})\w*\s+(\d{1,2})\s*$", text or "")
    if m:
        label = m.group(1)
        if label.lower().startswith("the the "):
            label = label[4:]
        try:
            date = datetime.date(int(year), MONTHS[m.group(2)], int(m.group(3))).isoformat()
        except (KeyError, ValueError):
            pass
    return label, date


def main():
    with open(GOLF_FILE, encoding="utf-8") as f:
        golf = json.load(f)

    try:
        year, through, rows = fetch_stat(MONEY_URL)
    except Exception as e:  # noqa: BLE001
        print("ERROR reading money list:", e)
        return 1
    if len(rows) < 1 and year == golf.get("snapshot", {}).get("year"):
        print("ERROR: money list came back empty; leaving data alone")
        return 1
    try:
        _, _, top_rows = fetch_stat(TOP10_URL)
    except Exception as e:  # noqa: BLE001
        print("warning: could not read top-10 list:", e)
        top_rows = None

    snap = golf.get("snapshot") or {"year": year, "text": "", "money": {}}
    golfers = golf.setdefault("golfers", {})
    weeks = golf.setdefault("weeks", [])

    new_year = year != snap.get("year")
    if new_year:
        # A new PGA Tour season started (January): last season's totals become "last season".
        for g in golfers.values():
            if g.get("seasonYear") == snap.get("year"):
                g["lastSeason"] = {"year": g["seasonYear"], "money": g.get("seasonMoney", 0),
                                   "wins": g.get("wins", 0), "top10": g.get("top10", 0)}
            g.update({"seasonYear": year, "seasonMoney": 0, "wins": 0, "top10": 0})
        prev_money = {}
    else:
        prev_money = snap.get("money", {})

    cur_money = {}
    for r in rows:
        pid = str(r["playerId"])
        stats = r.get("stats") or []
        amt = money(stats[0]["statValue"]) if stats else 0
        wins = count(stats[1]["statValue"]) if len(stats) > 1 else 0
        cur_money[pid] = amt
        g = golfers.setdefault(pid, {"name": r.get("playerName", pid)})
        g.update({"name": r.get("playerName") or g.get("name"), "country": r.get("country", ""),
                  "seasonYear": year, "seasonMoney": amt, "wins": wins})
        g.setdefault("top10", 0)
    if top_rows is not None:
        for r in top_rows:
            pid = str(r["playerId"])
            if pid in golfers:
                stats = r.get("stats") or []
                golfers[pid]["top10"] = count(stats[0]["statValue"]) if stats else 0

    gains = {}
    for pid in set(cur_money) | set(prev_money):
        d = cur_money.get(pid, 0) - prev_money.get(pid, 0)
        if d:
            gains[pid] = d
    newcomers = [golfers[p]["name"] for p in gains if p not in prev_money and not new_year]

    label, date = parse_through(through, year)
    changed = False
    if gains:
        if weeks and through == snap.get("text") and not new_year:
            # Same tournament as last time: a late correction. Add it to that week.
            last = weeks[-1]
            for pid, d in gains.items():
                v = last["gains"].get(pid, 0) + d
                if v:
                    last["gains"][pid] = v
                else:
                    last["gains"].pop(pid, None)
            print("Correction added to week:", last["label"])
        else:
            weeks.append({"date": date, "label": label, "gains": gains})
            print("New week:", label, date, "- golfers with money:", len(gains),
                  "- total $", sum(gains.values()))
        if newcomers:
            print("CHECK: new to the money list this week (their total may include earlier money):",
                  ", ".join(newcomers))
            weeks[-1]["check"] = sorted(set(weeks[-1].get("check", []) + newcomers))
        changed = True
    else:
        print("No money changes since", snap.get("text"))

    if through != snap.get("text") or new_year:
        changed = True
    golf["snapshot"] = {"year": year, "text": through, "money": cur_money}
    golf["throughText"] = through
    now = datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    golf["checked"] = now
    if changed:
        golf["updated"] = now
    with open(GOLF_FILE, "w", encoding="utf-8") as f:
        json.dump(golf, f, ensure_ascii=False, separators=(",", ":"))
    print("Saved. Through:", through)
    return 0


if __name__ == "__main__":
    sys.exit(main())
