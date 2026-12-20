# Clewbert for X

**The X companion to [Clewbert](https://github.com/ianpilon/clewbert)**, the canvas where you talk to your boards and a team of AI agents works on them. Clewbert for X brings that canvas into your X feed: it finds the posts that matter to the boards you are working on, and sends any post to Clewbert with your instructions, for an agent to research or use.

A Chrome extension that sits under the posts in your X feed and helps you decide, in under a second, whether a post is worth your time and what to do with it. It shows three small bars you can read at a glance (real information, self-promotion, fit with your projects), matches each post you stop on against the boards you are working on in your Clewbert, and sends any post to Clewbert in one click, with your own instructions for an agent to work on it.

It was built for one habit: reading X for your projects, then pasting posts into a canvas to research them or use them. Clewbert for X does that step for you while you keep scrolling.

![Three posts with Clewbert for X panels: a useful build that fits a board, a paid pitch, and a passing hello](docs/screenshots/feed.png)

*All screenshots use synthetic posts, accounts and boards (see [docs/demo](docs/demo)).*

---

## Read it at a glance: three bars

The first line of every panel starts with three small bars, before any words:

| Bar | Colour | What it shows |
|---|---|---|
| **Signal** | teal | How much specific, checkable information the post has: facts, numbers, names, links to code, papers or data. |
| **Promo** | red | How much the post is the author selling their own product, service, course or account, or fishing for replies and follows ("reply YES and I'll DM you"). When X marks a post **Paid partnership**, Promo is full. |
| **Fit** | green | How well the post fits the best-matching board you watch. It fills in a second or two later. |

Long teal and short red: real content. Long red: self-promotion, skip it. Long green: useful for one of your projects.

A bar is drawn **faint** when there is a reason to doubt its score: the post was cut off at "Show more", it is very short, it has a video that was not watched, or it was judged in keyword mode. Hover over a bar for its percentage and the reason.

After it has judged 5 posts from an account, the line also shows that account's record, for example **86% promo over 14 posts** (red when half or more).

## Under the bars

Open a panel for the rest, read only when a post earns it:

- **A verdict**: one plain sentence on whether the post is worth your attention.
- **Which of your boards it fits** (up to two), each with how well and why, and **Add to *board***.
- **Remix**: one concrete way to use the post in that board's work.
- **Post idea**, **Lead** and **Market signal**, when the post is one: an angle for a post of your own, a person with the problem you solve, or news about competitors, customers, prices or rules in your market. Each has **Add to *board***.
- **Claim** and **What would prove it**: the one claim in the post someone could check, and what evidence would settle it.
- **Interact with this content**: see below.

## Interact with this content

![The Interact with this content panel: a prompt box, quick buttons, and a board list with a new temporary board picked](docs/screenshots/work-with-this.png)

One button on every post opens a small panel:

1. **What should the canvas do with this post?** Type it in your own words, or leave it empty to just save the post. Cmd+Enter sends.
2. **Quick buttons**: **Fact-check** fills in a request for the evidence and a verdict (Holds up, Overstated or No evidence). **+ Save this prompt as a button** turns anything you type often into its own button.
3. **Board**: a **new temporary board** is picked unless you choose one of your boards. Temporary boards live in a "Temporary (deleted after 7 days)" space on the canvas and go to its trash 7 days after they are made; drag one out of that space to keep it.
4. **Send to the canvas** starts an agent on your request. **Just save it** puts the post and your note on the board and starts nothing.

The canvas gets your request word for word, with the post, its author, its link and its claim. The post lands on the board as a link card with its picture and a note, in the part of the board you last looked at.

## Following the work while you scroll

![A finished job's result under the post it came from](docs/screenshots/result.png)

- The post shows **Working on *board*** with a spinner, then **Done · View result**. **View result** opens the agent's summary under the post it came from, with a link to the full work on the board.
- When a job ends, a note appears in the X tab you are looking at, with **View result**.
- The corner meter shows how many jobs are running, and lists them:

![The corner meter: session numbers and the jobs on your canvas](docs/screenshots/corner-meter.png)

## The menu

<p>
<img src="docs/screenshots/menu-boards.png" alt="The Clewbert for X menu: boards to watch and also look for" width="330">
<img src="docs/screenshots/menu-this-week.png" alt="The Clewbert for X menu: what you do and this week" width="330">
</p>

- **Boards to watch**: the boards your posts are matched against. You choose them; nothing is watched until you do.
- **What you do**: a few lines in your own words, used to spot post ideas, leads and market signals.
- **Also look for**: switch post ideas, leads and market signals on or off, and pick the board each one goes to with one click (or have it ask each time).
- **This week**: posts matched in the last 7 days, which boards got fed and by which accounts, what was found and added, the accounts that fed your boards most, and the accounts you saw 5 or more times that never fit a board. That tells you who to read closely and who to mute, judged by your projects, not by engagement.
- **Use your own model**: your Claude key. **Your Clewbert**: its address, **Allow access**, and a Cloudflare access token if it sits behind Cloudflare Access.

## How the judging works

| Part | Where it runs | What leaves your computer |
|---|---|---|
| Signal, Promo, the verdict and the claim | **Claude Haiku 5.5**, with your own Claude key (Claude mode); or fixed word lists on your computer (keyword mode, free and offline) | In Claude mode: the post text, the author's name and handle, and up to two of its pictures, sent to Anthropic. In keyword mode: nothing. |
| Fit, remix, post ideas, leads, signals | **Your Clewbert**, on the model on your own machine when it has one there, else the model you picked for its voice in Settings | Only the post, sent to your own Clewbert. With a local model, your boards never leave your machine. |
| Interact with this content | **Your Clewbert**, as an agent task | The post and your request, sent to your own Clewbert. |

Only posts you stop on for a moment are matched against your boards; posts you scroll straight past are not sent. Single posts are short and noisy, so every score is a quick read, not a verdict on the person: that is why doubtful bars are faint, and why the account record needs 5 posts before it shows.

What it leaves alone:

- **Ads** get one red **advertisement** pill. They are not scored, sent anywhere, or counted.
- **Replies** on a post's own page are skipped: only the main post is judged.
- **Your own posts and replies** are skipped.

## What it needs

- **Chrome**, and an X account.
- **[Clewbert](https://github.com/ianpilon/clewbert)**, running on your machine or a server, for board matching, Interact with this content and temporary boards. Clewbert has what the extension needs built in: board matching (`api/feed/match`) and the Temporary space (`api/feed/temp`). For board matching to stay on your machine, give Clewbert a local model (Settings, or `CANVAS_MODEL_URL`).
- **A Claude key** for the bars and verdicts in Claude mode (optional: without one, the extension uses keyword mode). It costs a small amount per post, billed to your key.
- **A Cloudflare service token**, only if your Clewbert sits behind Cloudflare Access: create one in Zero Trust > Access > Service auth, add a policy with the action **Service Auth** that includes it on that Access application, and paste its Client ID and Client Secret into **Your Clewbert**. Anyone with that token can read and change every board, so treat it like a password.

## Install

No build step: plain JavaScript.

```bash
git clone https://github.com/ianpilon/clewbert-for-x.git
```

1. Open `chrome://extensions` and turn on **Developer mode**.
2. Click **Load unpacked** and pick the `extension` folder.
3. Click the Clewbert for X icon. Under **Your Clewbert**, enter its address (for example `http://localhost:8135`) and press **Allow access**. Add your Claude key under **Use your own model**, and pick your **Boards to watch**.
4. Open [x.com](https://x.com).

After changing the code, click the reload arrow on Clewbert for X in `chrome://extensions`, then reload X.

## Where your data is kept

- **The Claude key** is in Chrome's synced storage, so it follows your Chrome profile to your other computers.
- **Your Clewbert's address and token, watched boards, saved prompts and the weekly history** stay on this computer (14 days of history).

## Files

```
extension/
  manifest.json                 Chrome extension manifest (Manifest V3)
  background/service-worker.js  Judging (Claude or keywords), canvas calls, job tracking, the weekly history
  content/content.js            Finds posts on X, skips ads, replies and your own posts, shows finished jobs
  content/tweet-widget.js       The panel under each post: bars, fits, Interact with this content, results
  content/session-widget.js     The corner meter and its list of jobs
  content/content.css           Styles
  popup/                        The Clewbert for X menu
docs/demo/                      The panel and menu on synthetic data, used for the screenshots
docs/screenshots/               The screenshots in this README
backend/                        An older optional server (see below)
```

To redo the screenshots, serve the repository folder (`python3 -m http.server`) and open `docs/demo/feed.html?view=feed` (or `work`, `result`, `meter`) and `docs/demo/menu.html` (or `?open=week`).

The `backend` folder is an optional FastAPI server from an earlier version. It still returns the old wellness scores, so the extension does not use it unless you set a Backend URL.

## License

MIT

---

<sub>Clewbert for X began as FeedCheck, a remix of [Mindmap](https://github.com/michaelmazilu/mindmap) by Michael Mazilu, a Chrome extension that predicted brain region activations from tweets. The injection approach (MutationObserver, service worker routing, fallbacks) was kept; the analysis, UI and data were replaced.</sub>
