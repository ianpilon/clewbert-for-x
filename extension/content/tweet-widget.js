/* global chrome */

/**
 * Clewbert for X per-post panel — pure DOM/CSS.
 * Shows a compact verdict + substance dot below each tweet, then which of your
 * watched boards the post fits, the claim worth checking, and canvas actions.
 */

// eslint-disable-next-line no-unused-vars
class FeedCheckTweetWidget {
  constructor(container, data, post, send) {
    this.container = container;
    this.data = data;
    this.post = post || {};   // { url, author, text } of the post, for the canvas
    this.send = send;         // the page's message sender to the service worker
    this._expanded = true;
    this._build();
  }

  _build() {
    const d = this.data;
    const substance = d.substance || 0;

    // Root
    this.el = document.createElement('div');
    this.el.className = 'fc-tweet-widget';
    // the scores, kept on the panel for the Signal / Promo test (2026-12-18): not shown yet
    this.el.dataset.signal = d.substance != null ? d.substance : '';
    this.el.dataset.promo = d.promo != null ? d.promo : '';
    this.el.dataset.promoWhy = d.promo_why || '';

    // ── Compact row (always visible) ──
    const compact = document.createElement('div');
    compact.className = 'fc-compact';
    compact.addEventListener('click', () => this.toggle());

    // Three bars, read in a glance before any words: Signal, Promo, Fit (filled when the canvas answers).
    // Faint when there is a reason to doubt the score, with the reason on hover.
    const doubt = d.doubt || {};
    const why = [
      d.cut && 'judged on the part shown before Show more',
      doubt.short && 'a very short post',
      doubt.video && 'the video itself was not watched',
      /heuristic/.test(d._source || '') && 'keyword mode',
    ].filter(Boolean);
    const bars = document.createElement('div');
    bars.className = 'fc-minibars';
    const keyword = /heuristic/.test(d._source || '');
    this._signalBar = this._miniBar(bars, 'Signal', '#00bfa5', d.insufficient ? null : substance, why);
    if (d.paid) {   // X marked it "Paid partnership": promo for certain, whatever the model thought
      this._promoBar = this._miniBar(bars, 'Promo', '#ff1744', 1, []);
      this._promoBar.box.title = 'Promo 100%: Paid partnership (marked by X)';
    } else {
      this._promoBar = this._miniBar(bars, 'Promo', '#ff1744', typeof d.promo === 'number' ? d.promo : null, keyword ? ['not judged in keyword mode'] : why);
    }
    this._fitBar = this._miniBar(bars, 'Fit', '#69db7c', null, []);
    compact.appendChild(bars);

    // Verdict
    const verdict = document.createElement('span');
    verdict.className = 'fc-verdict';
    verdict.textContent = d.verdict || 'Analyzing...';
    compact.appendChild(verdict);

    // Collapse arrow (starts expanded)
    const arrow = document.createElement('span');
    arrow.className = 'fc-expand-arrow';
    arrow.textContent = '\u25B2';
    compact.appendChild(arrow);
    this._arrow = arrow;

    this._account = document.createElement('span');   // "62% promo over 14 posts", once there are 5 or more
    this._account.className = 'fc-account';
    compact.insertBefore(this._account, arrow);

    this.el.appendChild(compact);

    // ── Detail panel (open by default) ──
    const detail = document.createElement('div');
    detail.className = 'fc-detail fc-detail-open';
    this._detail = detail;

    // Which of your watched boards this post fits: filled in by setMatch once you have looked at the post
    this._matchSlot = document.createElement('div');
    this._matchSlot.className = 'fc-match';
    detail.appendChild(this._matchSlot);

    if (!d.insufficient) {
      // The claim someone could check, and what would prove it
      if (d.claim) {
        const claim = document.createElement('div');
        claim.className = 'fc-claim';
        claim.textContent = `Claim: ${d.claim}`;
        detail.appendChild(claim);
        if (d.proof) {
          const proof = document.createElement('div');
          proof.className = 'fc-claim fc-claim-proof';
          proof.textContent = `What would prove it: ${d.proof}`;
          detail.appendChild(proof);
        }
      }

    }

    // Canvas actions: Interact with this content (your prompt, Fact-check, saved prompts, a board, send or just save)
    if (this.send) {
      const actions = document.createElement('div');
      actions.className = 'fc-actions';
      const work = document.createElement('button');
      work.className = 'fc-btn';
      work.textContent = 'Interact with this content';
      work.addEventListener('click', (e) => { e.stopPropagation(); this._openComposer(); });
      actions.appendChild(work);
      this._status = document.createElement('span');
      this._status.className = 'fc-action-status';
      actions.appendChild(this._status);
      detail.appendChild(actions);
      this._pickerSlot = document.createElement('div');
      detail.appendChild(this._pickerSlot);
      this._resultSlot = document.createElement('div');
      detail.appendChild(this._resultSlot);
    }

    // Time cost + source
    const timeCost = document.createElement('div');
    timeCost.className = 'fc-time-cost';
    const source = d._source || 'unknown';
    const note = (d.insufficient ? ' · too few clear words' : '') + (d.cut ? ' · judged on the part shown: open Show more to judge all of it' : '');
    timeCost.textContent = `~${d.time_cost_seconds || '?'}s reading time · ${source}${note}`;
    detail.appendChild(timeCost);

    this.el.appendChild(detail);
    this.container.appendChild(this.el);
  }

  // A board picker inside the panel: the 5 boards you changed last, or every board matching what you type.
  _openPicker(opts) {
    this._pickOpts = opts || null;   // {extra, what} when saving a post idea, lead or signal
    const slot = this._pickerSlot;
    if (slot.firstChild) { slot.innerHTML = ''; return; }   // a second click closes it
    const box = document.createElement('div');
    box.className = 'fc-picker';
    const title = document.createElement('div');
    title.className = 'fc-picker-title';
    title.textContent = 'Save this post to which board?';
    const input = document.createElement('input');
    input.className = 'fc-picker-search';
    input.placeholder = 'Search all boards';
    // X reacts to single keys (j, k, l, n…): keep the typing to this box
    for (const ev of ['keydown', 'keyup', 'keypress']) input.addEventListener(ev, (e) => e.stopPropagation());
    const list = document.createElement('div');
    list.className = 'fc-picker-list';
    list.textContent = 'Loading your boards…';
    box.appendChild(title);
    box.appendChild(input);
    box.appendChild(list);
    box.addEventListener('click', (e) => e.stopPropagation());
    slot.appendChild(box);
    input.focus();

    this.send({ type: 'FEEDCHECK_CANVAS_BOARDS' }, (response, err) => {
      const boards = response && response.data;
      if (err || !boards) {
        list.textContent = (response && response.error) || (err && err.message) || 'Your boards could not be loaded.';
        return;
      }
      const section = (title, rows, note) => {
        const head = document.createElement('div');
        head.className = 'fc-picker-head';
        head.textContent = title;
        list.appendChild(head);
        if (note) list.appendChild(Object.assign(document.createElement('div'), { className: 'fc-picker-note', textContent: note }));
        for (const r of rows) list.appendChild(r);
      };
      const row = (b) => {
        const r = document.createElement('button');
        r.className = 'fc-picker-row';
        r.textContent = b.name;
        if (b.temp) {
          const left = Math.max(0, Math.ceil((b.expires - Date.now()) / 864e5));
          r.appendChild(Object.assign(document.createElement('span'), { className: 'fc-picker-days', textContent: left ? `${left} days left` : 'goes today' }));
        }
        r.addEventListener('click', () => this._sendToBoard(b));
        return r;
      };
      const draw = () => {
        const q = input.value.trim().toLowerCase();
        list.innerHTML = '';
        if (q) {
          const shown = boards.filter(b => b.name.toLowerCase().includes(q)).slice(0, 8);
          section(shown.length ? 'Matching boards' : 'No board has that name', shown.map(row));
          return;
        }
        section('Your recent boards', boards.filter(b => b.yours && !b.temp).slice(0, 5).map(row));
      };
      input.addEventListener('input', draw);
      input.addEventListener('keydown', (e) => {   // Enter picks the first board shown, Escape closes
        if (e.key === 'Escape') slot.innerHTML = '';
        if (e.key === 'Enter') { const first = list.querySelector('.fc-picker-row'); if (first) first.click(); }
      });
      draw();
    });
  }

  // ── Interact with this content: tell the canvas what to do with the post ──

  _openComposer() {
    const slot = this._pickerSlot;
    if (slot.firstChild) { slot.innerHTML = ''; return; }   // a second click closes it
    const box = document.createElement('div');
    box.className = 'fc-picker fc-composer';
    box.addEventListener('click', (e) => e.stopPropagation());
    const keep = (el) => { for (const ev of ['keydown', 'keyup', 'keypress']) el.addEventListener(ev, (e) => e.stopPropagation()); };   // X reacts to single keys

    const title = document.createElement('div');
    title.className = 'fc-picker-title';
    title.textContent = 'What should the canvas do with this post?';
    const prompt = document.createElement('textarea');
    prompt.className = 'fc-picker-search fc-prompt';
    prompt.rows = 3;
    prompt.placeholder = 'Optional. For example: turn this into a LinkedIn post for SMB owners. Leave empty to just save it.';
    keep(prompt);

    // Quick buttons: Fact-check, then your saved prompts
    const quick = document.createElement('div');
    quick.className = 'fc-quick';
    const fill = (text) => { prompt.value = text; prompt.focus(); };
    const factText = 'Fact-check the claim in this post' + (this.data.claim ? `: "${this.data.claim}"` : '') + '.';
    const quickBtn = (label, text, onRemove) => {
      const b = document.createElement('button');
      b.className = 'fc-btn fc-btn-quiet fc-btn-small';
      b.textContent = label;
      b.title = text;
      b.addEventListener('click', () => { fill(text); this._factCheck = label === 'Fact-check'; });
      if (onRemove) {
        const x = document.createElement('span');
        x.className = 'fc-quick-x';
        x.textContent = '×';
        x.title = 'Remove this button';
        x.addEventListener('click', (e) => { e.stopPropagation(); onRemove(); });
        b.appendChild(x);
      }
      return b;
    };
    const drawQuick = (saved) => {
      quick.innerHTML = '';
      quick.appendChild(Object.assign(document.createElement('span'), { className: 'fc-quick-label', textContent: 'Quick:' }));
      quick.appendChild(quickBtn('Fact-check', factText));
      saved.forEach((p, i) => quick.appendChild(quickBtn(p.label, p.text, () => {
        saved.splice(i, 1);
        chrome.storage.local.set({ feedcheck_prompts: saved });
        drawQuick(saved);
      })));
      const add = document.createElement('button');
      add.className = 'fc-btn fc-btn-quiet fc-btn-small';
      add.textContent = '+ Save this prompt as a button';
      add.addEventListener('click', () => {
        const text = prompt.value.trim();
        if (!text) { prompt.placeholder = 'Write the prompt first, then save it as a button.'; prompt.focus(); return; }
        saved.push({ label: text.split(/\s+/).slice(0, 4).join(' '), text });
        chrome.storage.local.set({ feedcheck_prompts: saved });
        drawQuick(saved);
      });
      quick.appendChild(add);
    };
    chrome.storage.local.get('feedcheck_prompts', ({ feedcheck_prompts: saved = [] }) => drawQuick(saved));
    prompt.addEventListener('input', () => { if (prompt.value !== factText) this._factCheck = false; });

    // Board: a new temporary board unless you pick another
    const boardHead = document.createElement('div');
    boardHead.className = 'fc-picker-head';
    boardHead.textContent = 'Board';
    const search = document.createElement('input');
    search.className = 'fc-picker-search';
    search.placeholder = 'Search all boards';
    keep(search);
    const list = document.createElement('div');
    list.className = 'fc-picker-list';
    list.textContent = 'Loading your boards…';
    let chosen = { newTemp: true };

    // Send or just save
    const row = document.createElement('div');
    row.className = 'fc-composer-actions';
    const justSave = document.createElement('button');
    justSave.className = 'fc-btn fc-btn-quiet';
    justSave.textContent = 'Just save it';
    const sendBtn = document.createElement('button');
    sendBtn.className = 'fc-btn';
    sendBtn.textContent = 'Send to the canvas';
    row.appendChild(justSave);
    row.appendChild(sendBtn);

    box.appendChild(title);
    box.appendChild(prompt);
    box.appendChild(quick);
    box.appendChild(boardHead);
    box.appendChild(search);
    box.appendChild(list);
    box.appendChild(row);
    slot.appendChild(box);
    prompt.focus();

    const go = (run) => {
      const text = prompt.value.trim();
      if (run && !text) { prompt.placeholder = 'Write what you want done, or press Just save it.'; prompt.focus(); return; }
      this._work(chosen, run ? text : '', run, text);
    };
    sendBtn.addEventListener('click', () => go(true));
    justSave.addEventListener('click', () => go(false));
    prompt.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); go(true); }
      if (e.key === 'Escape') slot.innerHTML = '';
    });

    this.send({ type: 'FEEDCHECK_CANVAS_BOARDS' }, (response, err) => {
      const boards = response && response.data;
      if (err || !boards) {
        list.textContent = (response && response.error) || (err && err.message) || 'Your boards could not be loaded.';
        return;
      }
      const option = (label, sel, onPick, note) => {
        const r = document.createElement('button');
        r.className = 'fc-picker-row' + (sel ? ' fc-picker-chosen' : '');
        r.textContent = label;
        if (note) r.appendChild(Object.assign(document.createElement('span'), { className: 'fc-picker-days', textContent: note }));
        r.addEventListener('click', () => { onPick(); draw(); });
        return r;
      };
      const daysLeft = (b) => { const n = Math.max(0, Math.ceil((b.expires - Date.now()) / 864e5)); return n ? `${n} days left` : 'goes today'; };
      const draw = () => {
        const q = search.value.trim().toLowerCase();
        list.innerHTML = '';
        const add = (el) => list.appendChild(el);
        const isChosen = (b) => chosen.id === b.id;
        if (q) {
          const shown = boards.filter(b => b.name.toLowerCase().includes(q)).slice(0, 8);
          if (!shown.length) add(Object.assign(document.createElement('div'), { className: 'fc-picker-note', textContent: 'No board has that name.' }));
          for (const b of shown) add(option(b.name, isChosen(b), () => { chosen = b; }, b.temp ? daysLeft(b) : ''));
          return;
        }
        add(Object.assign(document.createElement('div'), { className: 'fc-picker-note', textContent: 'Temporary boards are deleted 7 days after they are made. Drag one out of the Temporary space on your canvas to keep it.' }));
        add(option('+ New temporary board', !!chosen.newTemp, () => { chosen = { newTemp: true }; }));
        for (const b of boards.filter(x => x.temp).slice(0, 3)) add(option(b.name, isChosen(b), () => { chosen = b; }, daysLeft(b)));
        for (const b of boards.filter(x => x.yours && !x.temp).slice(0, 5)) add(option(b.name, isChosen(b), () => { chosen = b; }));
      };
      search.addEventListener('input', draw);
      draw();
    });
  }

  // Puts the post on the chosen board (making a temporary one first if asked), and with run, starts the job there
  _work(chosen, task, run, typed) {
    this._pickerSlot.innerHTML = '';
    const fact = run && this._factCheck;
    const post = {
      ...this.post, claim: this.data.claim || '', proof: this.data.proof || '',
      task: run ? task : '', factcheck: fact,
      extra: typed ? `Your note: ${typed}` : '', what: run ? (fact ? 'check' : 'job') : 'post',
    };
    const withBoard = (board) => {
      this._status.classList.remove('fc-action-error');
      this._status.textContent = run ? `Starting on ${board.name}…` : `Saving to ${board.name}…`;
      this.send({ type: 'FEEDCHECK_CANVAS_SAVE', boardId: board.id, post, check: run }, (response, err) => {
        if (err || !response || response.error) {
          this._status.textContent = (response && response.error) || (err && err.message) || 'Not sent: the canvas could not be reached.';
          this._status.classList.add('fc-action-error');
          return;
        }
        if (run) this.setCheck({ kind: 'running', boardName: response.data.boardName, open: response.data.link });
        else this._setStatusLink('Saved to ', response.data.boardName, response.data.link);
      });
    };
    if (!chosen.newTemp) { withBoard(chosen); return; }
    const words = (typed || this.data.claim || this.post.text || '').split(/\s+/).slice(0, 8).join(' ');
    this._status.textContent = 'Making a temporary board…';
    this.send({ type: 'FEEDCHECK_CANVAS_NEW_TEMP', name: `${fact ? 'Check' : 'X'}: ${words}` }, (r, err) => {
      if (err || !r || r.error) {
        this._status.textContent = `Not made: ${(r && r.error) || (err && err.message) || 'the canvas could not be reached'}`;
        this._status.classList.add('fc-action-error');
        return;
      }
      withBoard(r.data);
    });
  }

  _sendToBoard(board) {   // the save-only picker (Add to a board): no job is started
    this._pickerSlot.innerHTML = '';
    this._status.textContent = `Saving to ${board.name}…`;
    const o = this._pickOpts || {};
    const post = { ...this.post, claim: this.data.claim || '', proof: this.data.proof || '', extra: o.extra || '', what: o.what || 'post' };
    this.send({ type: 'FEEDCHECK_CANVAS_SAVE', boardId: board.id, post, check: false }, (response, err) => {
      if (err || !response || response.error) {
        this._status.textContent = (response && response.error) || (err && err.message) || 'Not saved: the canvas could not be reached.';
        this._status.classList.add('fc-action-error');
        return;
      }
      this._status.classList.remove('fc-action-error');
      this._setStatusLink('Saved to ', response.data.boardName, response.data.link);
    });
  }

  // "Saved to <board>", the board's name a link that opens it
  _setStatusLink(before, name, href) {
    this._status.textContent = before;
    const a = document.createElement('a');
    a.className = 'fc-link';
    a.href = href;
    a.target = '_blank';
    a.rel = 'noopener';
    a.textContent = name;
    this._status.appendChild(a);
  }

  // One small bar: label under it, empty track when there is no score, faint when doubtful
  _miniBar(parent, label, color, value, doubts) {
    const box = document.createElement('div');
    box.className = 'fc-mini';
    const track = document.createElement('div');
    track.className = 'fc-mini-track';
    const fill = document.createElement('div');
    fill.className = 'fc-mini-fill';
    fill.style.background = color;
    track.appendChild(fill);
    const name = document.createElement('span');
    name.className = 'fc-mini-label';
    name.textContent = label;
    box.appendChild(track);
    box.appendChild(name);
    parent.appendChild(box);
    const bar = { box, fill, label };
    this._setMini(bar, value, doubts);
    return bar;
  }

  _setMini(bar, value, doubts, note) {
    const has = typeof value === 'number';
    bar.fill.style.width = has ? `${Math.max(4, Math.round(value * 100))}%` : '0%';
    bar.box.classList.toggle('fc-faint', !has || (doubts && doubts.length > 0));
    bar.box.title = has
      ? `${bar.label} ${Math.round(value * 100)}%${note ? `: ${note}` : ''}${doubts && doubts.length ? ` (faint: ${doubts.join(', ')})` : ''}`
      : `${bar.label}: ${(doubts && doubts[0]) || 'no score yet'}`;
  }

  setAccount(handle, a) {
    if (!a || a.posts < 5) return;
    this._account.textContent = `${a.promoShare}% promo over ${a.posts} posts`;
    this._account.title = `Of the ${a.posts} posts by @${handle} Clewbert for X has judged, ${a.promoShare}% were mostly promotion`;
    this._account.classList.toggle('fc-account-promo', a.promoShare >= 50);
  }

  // ── Board fits, remix, post idea, lead, signal ──

  _line(cls, text) {
    const el = document.createElement('div');
    el.className = cls;
    el.textContent = text;
    this._matchSlot.appendChild(el);
    return el;
  }

  // One click: the post goes to this board with the line saying why; the button becomes "Added to <board>"
  _addButton(holder, board, extra, what) {
    const b = document.createElement('button');
    b.className = 'fc-btn fc-btn-quiet fc-btn-small';
    b.textContent = board ? `Add to ${board.name}` : 'Add to a board';
    b.addEventListener('click', (e) => {
      e.stopPropagation();
      if (!board) { this._openPicker({ extra, what }); return; }
      b.disabled = true;
      b.textContent = `Adding to ${board.name}…`;
      const post = { ...this.post, claim: this.data.claim || '', proof: this.data.proof || '', extra, what };
      this.send({ type: 'FEEDCHECK_CANVAS_SAVE', boardId: board.id, post, check: false }, (response, err) => {
        if (err || !response || response.error) {
          b.disabled = false;
          b.textContent = `Not added: ${(response && response.error) || (err && err.message) || 'the canvas could not be reached'}`;
          return;
        }
        const done = document.createElement('span');
        done.className = 'fc-action-status';
        done.textContent = 'Added to ';
        const a = document.createElement('a');
        a.className = 'fc-link';
        a.href = response.data.link;
        a.target = '_blank';
        a.rel = 'noopener';
        a.textContent = response.data.boardName;
        done.appendChild(a);
        b.replaceWith(done);
      });
    });
    holder.appendChild(b);
  }

  setMatch(m) {
    const slot = this._matchSlot;
    if (!slot) return;
    slot.innerHTML = '';
    if (this._fitBar) {   // the Fit bar: best-fitting watched board
      const top = m && m.fits && m.fits[0];
      if (top) this._setMini(this._fitBar, top.fit, [], top.name);
      else if (m && !m.pending && !m.noBoards && !m.error && !m.busy) this._setMini(this._fitBar, 0, [], 'fits none of your boards');
      else this._setMini(this._fitBar, null, [m && m.pending ? 'matching…' : m && m.noBoards ? 'choose boards to watch' : 'not matched']);
      this._fitBar.box.classList.toggle('fc-mini-pending', !!(m && m.pending));
    }
    if (!m) return;
    if (m.pending) {
      const el = this._line('fc-match-quiet', 'Matching against the boards you watch…');
      el.insertBefore(Object.assign(document.createElement('span'), { className: 'fc-spinner' }), el.firstChild);
      return;
    }
    if (m.noBoards) { this._line('fc-match-quiet', 'Choose boards to watch in the Clewbert for X menu to see which of your projects a post fits.'); return; }
    if (m.error) { this._line('fc-match-quiet', `Board matching: ${m.error}`); return; }
    if (m.busy) { this._line('fc-match-quiet', 'Your canvas was busy, so this post was not matched.'); return; }

    const fits = m.fits || [];
    if (!fits.length && !m.post_idea && !m.lead && !m.signal) {
      this._line('fc-match-quiet', 'Not related to the boards you watch');
      return;
    }
    fits.forEach((f, i) => {
      const row = document.createElement('div');
      row.className = 'fc-bar-row';
      const label = document.createElement('span');
      label.className = 'fc-bar-label fc-board-label';
      label.textContent = f.name;
      label.title = f.name;
      const track = document.createElement('div');
      track.className = 'fc-bar-track';
      const fill = document.createElement('div');
      fill.className = 'fc-bar-fill';
      fill.style.width = `${Math.round(f.fit * 100)}%`;
      fill.style.background = '#00bfa5';
      track.appendChild(fill);
      const pct = document.createElement('span');
      pct.className = 'fc-bar-pct';
      pct.textContent = `${Math.round(f.fit * 100)}%`;
      row.appendChild(label);
      row.appendChild(track);
      row.appendChild(pct);
      slot.appendChild(row);
      const why = this._line('fc-match-why', f.why);
      const extra = [`Fits ${f.name}: ${f.why}`, i === 0 && m.remix ? `Remix: ${m.remix}` : ''].filter(Boolean).join('\n');
      this._addButton(why, { id: f.board, name: f.name }, extra, 'post');
    });
    if (m.remix) this._line('fc-match-remix', `Remix: ${m.remix}`);
    const kinds = [
      ['post_idea', 'Post idea', 'ideas', 'idea'],
      ['lead', 'Lead', 'leads', 'lead'],
      ['signal', 'Market signal', 'signals', 'signal'],
    ];
    for (const [key, word, dest, what] of kinds) {
      if (!m[key]) continue;
      const el = this._line(`fc-match-kind fc-kind-${what}`, `${word}: ${m[key]}`);
      this._addButton(el, (m.dest || {})[dest], `${word}: ${m[key]}`, what);
    }
  }

  // A check on this post: running, waiting on you, or done. Replaces the "Check it" button.
  setCheck(c) {
    this._check = c;
    if (!this._status) return;
    this._status.classList.remove('fc-action-error');
    if (c.kind === 'running') {
      this._setStatusLink('Working on ', c.boardName, c.open);
      this._status.insertBefore(Object.assign(document.createElement('span'), { className: 'fc-spinner' }), this._status.firstChild);
    } else if (c.kind === 'waiting') {
      this._setStatusLink('The check is waiting on your answer: ', `open ${c.boardName}`, c.open);
    } else {
      this._status.textContent = '';
      const view = document.createElement('button');
      view.className = 'fc-btn';
      view.textContent = `${c.verdict || c.word || 'Done'} · View result`;
      view.addEventListener('click', () => this.showResult());
      this._status.appendChild(view);
    }
    if (this._resultSlot && this._resultSlot.firstChild) this.showResult(true);
  }

  // The check's result under the post: verdict, the agent's summary, and the board with the full work
  showResult(refresh) {
    const c = this._check;
    if (!c || c.kind !== 'done' || !this._resultSlot) return;
    if (!this._expanded) this.toggle();
    if (this._resultSlot.firstChild && !refresh) { this._resultSlot.innerHTML = ''; return; }
    this._resultSlot.innerHTML = '';
    const box = document.createElement('div');
    box.className = 'fc-result';
    const head = document.createElement('div');
    head.className = 'fc-result-head';
    head.textContent = `${c.word || 'Done'}${c.verdict ? `: ${c.verdict}` : ''}`;
    const body = document.createElement('div');
    body.className = 'fc-result-body';
    body.textContent = c.summary || 'The agent left no summary. The full work is on the board.';
    const more = document.createElement('a');
    more.className = 'fc-link';
    more.href = c.open;
    more.target = '_blank';
    more.rel = 'noopener';
    more.textContent = `See the full work on ${c.boardName}`;
    box.appendChild(head);
    box.appendChild(body);
    box.appendChild(more);
    this._resultSlot.appendChild(box);
  }

  toggle() {
    this._expanded = !this._expanded;
    this._detail.classList.toggle('fc-detail-open', this._expanded);
    this._arrow.textContent = this._expanded ? '\u25B2' : '\u25BC';
  }

  dispose() {
    if (this.el && this.el.parentNode) {
      this.el.parentNode.removeChild(this.el);
    }
  }
}
