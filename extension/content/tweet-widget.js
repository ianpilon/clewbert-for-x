/* global chrome */

/**
 * FeedCheck per-tweet widget — pure DOM/CSS, no WebGL.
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

    // ── Compact row (always visible) ──
    const compact = document.createElement('div');
    compact.className = 'fc-compact';
    compact.addEventListener('click', () => this.toggle());

    // Dot: green with real substance, amber with some, grey with little or when not judged
    const dot = document.createElement('span');
    dot.className = 'fc-stress-dot';
    if (d.insufficient || substance < 0.2) dot.classList.add('fc-stress-unknown');
    else if (substance >= 0.5) dot.classList.add('fc-stress-low');
    else dot.classList.add('fc-stress-med');
    compact.appendChild(dot);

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

      // Canvas actions: Check it (when there is a claim) and Save
      if (this.send) {
        const actions = document.createElement('div');
        actions.className = 'fc-actions';
        if (d.claim) {
          const check = document.createElement('button');
          check.className = 'fc-btn';
          check.textContent = 'Check it';
          check.addEventListener('click', (e) => { e.stopPropagation(); this._openPicker(true); });
          actions.appendChild(check);
          this._checkBtn = check;
        }
        const save = document.createElement('button');
        save.className = 'fc-btn fc-btn-quiet';
        save.textContent = 'Save to a board';
        save.addEventListener('click', (e) => { e.stopPropagation(); this._openPicker(false); });
        actions.appendChild(save);
        this._status = document.createElement('span');
        this._status.className = 'fc-action-status';
        actions.appendChild(this._status);
        detail.appendChild(actions);
        this._pickerSlot = document.createElement('div');
        detail.appendChild(this._pickerSlot);
        this._resultSlot = document.createElement('div');
        detail.appendChild(this._resultSlot);
      }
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
  _openPicker(check, opts) {
    this._pickOpts = opts || null;   // {extra, what} when saving a post idea, lead or signal
    const slot = this._pickerSlot;
    if (slot.firstChild) { slot.innerHTML = ''; return; }   // a second click closes it
    const box = document.createElement('div');
    box.className = 'fc-picker';
    const title = document.createElement('div');
    title.className = 'fc-picker-title';
    title.textContent = check ? 'Check this claim on which board?' : 'Save this post to which board?';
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
      const draw = () => {
        const q = input.value.trim().toLowerCase();
        const shown = q
          ? boards.filter(b => b.name.toLowerCase().includes(q)).slice(0, 8)
          : boards.filter(b => b.yours).slice(0, 5);
        list.innerHTML = '';
        const head = document.createElement('div');
        head.className = 'fc-picker-head';
        head.textContent = q ? (shown.length ? 'Matching boards' : 'No board has that name') : 'Your recent boards';
        list.appendChild(head);
        for (const b of shown) {
          const row = document.createElement('button');
          row.className = 'fc-picker-row';
          row.textContent = b.name;
          row.addEventListener('click', () => this._sendToBoard(b, check));
          list.appendChild(row);
        }
      };
      input.addEventListener('input', draw);
      input.addEventListener('keydown', (e) => {   // Enter picks the first board shown, Escape closes
        if (e.key === 'Escape') slot.innerHTML = '';
        if (e.key === 'Enter') { const first = list.querySelector('.fc-picker-row'); if (first) first.click(); }
      });
      draw();
    });
  }

  _sendToBoard(board, check) {
    this._pickerSlot.innerHTML = '';
    this._status.textContent = check ? `Starting a check on ${board.name}…` : `Saving to ${board.name}…`;
    const o = this._pickOpts || {};
    const post = { ...this.post, claim: this.data.claim || '', proof: this.data.proof || '', extra: o.extra || '', what: o.what || 'post' };
    this.send({ type: 'FEEDCHECK_CANVAS_SAVE', boardId: board.id, post, check }, (response, err) => {
      if (err || !response || response.error) {
        this._status.textContent = (response && response.error) || (err && err.message) || 'Not saved: the canvas could not be reached.';
        this._status.classList.add('fc-action-error');
        return;
      }
      this._status.classList.remove('fc-action-error');
      if (check) {
        this._status.textContent = '';
        this.setCheck({ kind: 'running', boardName: response.data.boardName, open: response.data.link });
      } else {
        this._setStatusLink('Saved to ', response.data.boardName, response.data.link);
      }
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
      if (!board) { this._openPicker(false, { extra, what }); return; }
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
    if (!m) return;
    if (m.pending) {
      const el = this._line('fc-match-quiet', 'Matching against the boards you watch…');
      el.insertBefore(Object.assign(document.createElement('span'), { className: 'fc-spinner' }), el.firstChild);
      return;
    }
    if (m.noBoards) { this._line('fc-match-quiet', 'Choose boards to watch in the FeedCheck menu to see which of your projects a post fits.'); return; }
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
    if (this._checkBtn && this._checkBtn.parentNode) this._checkBtn.parentNode.removeChild(this._checkBtn);
    this._status.classList.remove('fc-action-error');
    if (c.kind === 'running') {
      this._setStatusLink('Checking on ', c.boardName, c.open);
      this._status.insertBefore(Object.assign(document.createElement('span'), { className: 'fc-spinner' }), this._status.firstChild);
    } else if (c.kind === 'waiting') {
      this._setStatusLink('The check is waiting on your answer: ', `open ${c.boardName}`, c.open);
    } else {
      this._status.textContent = '';
      const view = document.createElement('button');
      view.className = 'fc-btn';
      view.textContent = `${c.verdict || c.word || 'Checked'} · View result`;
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
    head.textContent = `${c.word || 'Check done'}${c.verdict ? `: ${c.verdict}` : ''}`;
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
