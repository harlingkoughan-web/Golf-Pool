# Golf Pool website

A big-print, easy website for the family golf pool. Each person has a team of golfers from the PGA Tour, PGA Tour Champions, LPGA Tour or PGA Tour non-members. The team with the most official prize money from September to August wins. There's also a bonus game, **The Dregs**: everyone picks one golfer nobody else chose.

* **Everyone else** only opens the link. There's no sign-in, and nothing they tap can break anything.
* **The organizer (Grandma)** gets edit buttons on her own device. She can add people, enter teams, ban golfers, fix money, change the rules text and start a new season. Changes save by themselves, and there's an Undo button.
* **The prize money updates by itself.** Every day, GitHub checks four official money lists: PGA Tour, PGA Tour non-members and PGA Tour Champions (pgatour.com), and LPGA (lpga.com). When tournaments finish, it adds that week's money and republishes the site.
* **Archive.** At the end of the season the organizer taps **Archive this year's game**. The results go to the **Past Years** page, the teams are emptied and the dates move ahead a year.

---

## One-time setup (about 15 minutes)

### 1. Put the files on GitHub
1. Create a **new public repository** on GitHub, for example `golf-pool`. (Free GitHub Pages sites need a public repository. The site is only found by people who have the link.)
2. Upload **everything in this folder** to it, including the hidden `.github` folder. Either:
   * `git init`, `git add .`, `git commit -m "Golf pool"`, then push to `main`; or
   * on the repository page click **Add file → Upload files** and drag the whole folder in.
   * Make sure `.github/workflows/site.yml` shows up in the repository.

### 2. Turn on the website
1. In the repository: **Settings → Pages → Build and deployment → Source: “GitHub Actions”**.
2. Go to the **Actions** tab. Click **“Update golf money and publish site”**, then **Run workflow**.
3. When it turns green (about a minute), the site is live at
   `https://YOUR-USERNAME.github.io/golf-pool/`

If the run fails at the "Save the new money" step, go to **Settings → Actions → General → Workflow permissions**, choose **Read and write permissions**, then run it again.

### 3. Make Grandma the organizer (on her tablet or computer)
The organizer page saves changes straight into the repository, so it needs a key that can only edit this one repository.

1. On GitHub: **profile picture → Settings → Developer settings → Personal access tokens → Fine-grained tokens → Generate new token**.
   * **Name:** `Golf pool organizer`
   * **Expiration:** the longest choice offered. Write the date down, because the key stops working after that day.
   * **Repository access:** *Only select repositories* → `golf-pool`
   * **Permissions → Repository permissions → Contents:** *Read and write* (leave everything else as is)
   * Click **Generate token** and copy it.
2. On **Grandma's device**, open the site, scroll to the very bottom and tap **Organizer sign-in**.
3. Paste the key into **Organizer key**. Check that **GitHub repository** says `YOUR-USERNAME/golf-pool`, then tap **Turn on organizer mode**.
4. Bookmark the site (or "Add to Home Screen" on an iPad). From now on she'll see a yellow **Organizer mode** bar and the edit buttons. Nobody else will.

Keep the key private: anyone who has it can change the pool's teams. If it leaks or expires, delete it on GitHub, make a new one and repeat step 3.

---

## How Grandma uses it

* **Add a person:** Standings → **＋ Add a person** → type the name.
* **Enter a team:** tap the person's name → **＋ Add a golfer to …** → type part of the golfer's name → **＋ Add to …'s team**. Tap **✔ Done** when finished. Golfers already on someone's team are hidden at first; the page offers a **Show all golfers** button when that happens.
* **Take a golfer off / rename / remove a person:** on that person's page.
* **Ban a golfer, or fix his money:** Golfers page → find him → **⛔ Ban** or **✎ Fix his money**.
* **Undo:** the **↶ Undo last change** button in the yellow bar.
* **Change the pool name, season dates, rules text or team size:** ⚙️ Organizer → Pool settings.
* **The Dregs:** The Dregs page → **🎲 Choose for …** → find a golfer nobody picked → **Make him …'s Dregs pick**.
* **Golfers page:** a switch at the top shows either **one long list** (all tours mixed, highest money first) or **four lists** (PGA Tour, Champions, LPGA, non-members).
* **End of season:** Past Years (or ⚙️ Organizer) → **📦 Archive this year's game…**. This saves the standings, teams and Dregs to Past Years, empties the teams and Dregs picks (names stay) and moves the dates ahead a year.

Everyone else sees changes within a few minutes.

---

## How the money is counted

* `data/golf.json` stores one entry per finished tournament, with each golfer's official money there. Tracking starts September 1, 2026 (`trackFrom`).
* **PGA Tour:** official money (stat 109) for members plus non-member earnings (stat 139). Only official events count, which are the ones that award FedExCup points. Each run, the difference from the last check is saved as that week's money.
* **PGA Tour Champions:** the official Charles Schwab Cup money list, the same way.
* **LPGA:** lpga.com's official money, read tournament by tournament once each event is finished. Unofficial events (Solheim Cup, Grant Thornton, etc.) aren't on the money list, so they don't count.
* **A team's total = its best 9 golfers.** The golfer with the least money is left out of the published total, so one injured golfer can't ruin a team. That golfer stays on the team, and his or her money is still kept; if they move up, they count again and the new lowest golfer is left out. The organizer can change the number (Organizer → Pool settings → "How many of them count").
* A golfer who plays on two tours (e.g. PGA Tour and Champions) earns money from both. He is listed under the tour where he has earned the most this calendar year.
* A team's total is its golfers' money from weeks between the season's start and end dates, plus any of the organizer's money fixes.
* FedExCup bonus money isn't official money, so it doesn't count.
* **Something to check now and then:** if a golfer becomes a Tour member partway through a season, the PGA Tour adds his earlier money all at once. When that happens, the updater flags him on the Week by Week page (only the organizer sees the note) so Grandma can fix his money if needed.

### If the updates stop
* The **Actions** tab shows a red ✖, and GitHub emails the repository owner.
* The usual cause is that pgatour.com changed its page layout. The script refuses to save bad numbers, so the site keeps showing the last good totals.
* Meanwhile, Grandma can enter any missing money with **Fix his money**.
* The daily check also commits a small timestamp. This keeps GitHub from switching off the schedule (GitHub pauses schedules in repositories with no activity for 60 days).

## Files
| File | What it is |
|---|---|
| `index.html`, `style.css`, `app.js` | The website |
| `data/league.json` | People, teams, banned golfers, money fixes, settings (edited by the organizer page) |
| `data/golf.json` | PGA Tour money by week (written by the daily updater) |
| `scripts/update_golf.py` | The daily updater (standard Python only) |
| `.github/workflows/site.yml` | Runs the updater and publishes the site |
