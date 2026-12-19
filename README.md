# FeedCheck: check the claims you read on X

A Chrome extension that reads each post in your X feed, tells you how much real, checkable information it has, and pulls out the one claim worth checking. One click sends that claim to your own canvas, where an agent researches whether it holds up, and you get a note on X when the answer is in.

It was built for one habit: you see a bold claim, you go research it, and you paste the post into a canvas to work on it. FeedCheck does that step for you while you keep scrolling.

---

## What you see under each post

- **A verdict**: one plain sentence on whether the post is worth your attention.
- **Substance**: how much specific, checkable information the post gives (facts, numbers, names, links to code, papers or data). Concrete facts count even when the tone is promotional.
- **Claim** and **What would prove it**: the one claim in the post someone could check, in plain words, and what evidence would settle it.
- **Check it** and **Save to a board**: see [Your canvas](#your-canvas-check-it-and-save-to-a-board).

FeedCheck sees only the post, and does not look anything up until you click **Check it**.

What FeedCheck leaves alone, or treats differently:

- **Ads** get one red **advertisement** pill. They are not scored, not sent to a model, and not counted.
- **Replies** on a post's own page are skipped: only the main post is judged.
- **Your own posts and replies** are skipped.
- **Posts cut off at "Show more"** are judged on the part shown, and the panel says so. Open **Show more** and FeedCheck judges the whole post again.
- **Pictures**: in Claude mode, up to two of the post's pictures go along, so claims made in screenshots and charts are read too.

## The corner meter

A small meter at the bottom right of X adds up your session:

- **Substance**: the share of judged posts with real substance (50% or more).
- **Checks**: a spinner while checks run on your canvas, and a count when one is done. Click the meter for the list of checks, each with **View result**.

## Two ways to judge posts

| Mode | How it judges | Cost |
|---|---|---|
| **Claude mode** | Sends the post text (and up to two pictures) to Claude Haiku 5.5 with your own Claude key, which reads the whole meaning of the post. | A small amount per post, billed to your Claude key. |
| **Keyword mode (free)** | Matches words from a fixed list (for example "benchmark", "github", "data", "study") for substance. It does not pull out claims, so **Check it** needs Claude mode. Works offline. | Free |

Keyword mode is rough. With fewer than three matching words it shows **Not enough to judge** rather than guessing, and those posts are left out of the meter.

## Your canvas: Check it and Save to a board

FeedCheck works with Context Canvas (also called Clewbert), a canvas for boards where agent teams do research jobs. It is not public yet.

- **Check it** opens a board picker (your 5 most recently changed boards, and a search over all of them). FeedCheck puts the post on the board you pick, as a link card with the post's picture and a note with its text and claim, in the part of the board you last looked at. Then it starts an agent task on those two cards: find the real evidence and answer **Holds up**, **Overstated** or **No evidence**, with sources.
- While you keep scrolling, the panel and the corner meter show the check running. When it ends, a note appears in the X tab you are looking at, with **View result**. That opens the result (verdict, the agent's summary, a link to the full work) under the post the check came from, and the panel shows the verdict in place of **Check it**.
- **Save to a board** does the same without starting a check, and links to the board it saved to.

The canvas sits behind Cloudflare Access, so FeedCheck signs in with a **Cloudflare service token**: create one in Zero Trust > Access > Service auth, add a policy with the action **Service Auth** that includes it on your canvas's Access application, and paste its Client ID and Client Secret into FeedCheck. Anyone with that token can read and change every board, so treat it like a password.

## Install

No build step: plain JavaScript.

```bash
git clone https://github.com/ianpilon/inline-x-post-analysis-chrome-extention.git
```

1. Open `chrome://extensions` and turn on **Developer mode**.
2. Click **Load unpacked** and pick the `extension` folder.
3. Open [x.com](https://x.com).

## Settings (the FeedCheck menu)

- **On** and **Auto-expand**.
- **Session**: posts judged, the substance share, and **Reset Session**.
- **Use your own model**: your **Claude key** (Claude mode), or a **Backend URL** for your own server. The line at the bottom of the menu says which mode is running: **Claude mode**, **Your own server** or **Keyword mode (free)**.
- **Your canvas**: the canvas address and the Cloudflare service token's Client ID and Client Secret.

## Where your data goes

- **Post text and pictures** go to Anthropic only in Claude mode, with your key. In keyword mode nothing leaves your computer.
- **Posts you check or save** go to your own canvas.
- **The Claude key** is kept in Chrome's synced storage, so it follows your Chrome profile to your other computers. **The canvas token** stays on this computer only.

## Files

```
extension/
  manifest.json                 Chrome extension manifest (Manifest V3)
  background/service-worker.js  Judging (Claude or keywords), session totals, canvas calls, check tracking
  content/content.js            Finds posts on X, skips ads/replies/your own posts, notes when a check ends
  content/tweet-widget.js       The panel under each post, the board picker, the result view
  content/session-widget.js     The corner meter and the list of checks
  content/content.css           Styles
  popup/                        The FeedCheck menu
backend/                        An older optional server (see below)
```

The `backend` folder is an optional FastAPI server from the earlier version. It still returns the old wellness scores, not Substance and the claim, so FeedCheck does not use it unless you set a Backend URL.

## License

MIT

---

<sub>FeedCheck began as a remix of [Mindmap](https://github.com/michaelmazilu/mindmap) by Michael Mazilu, a Chrome extension that predicted brain region activations from tweets. The injection approach (MutationObserver, service worker routing, fallbacks) was kept; the analysis, UI and data were replaced.</sub>
