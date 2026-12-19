/* global chrome */

/**
 * FeedCheck session widget — floating bottom-right dashboard.
 * Shows 2 arc gauges: share of posts that read as hype, share with substance.
 * Expandable to show detailed stats. Fires alert banners at thresholds.
 */

// eslint-disable-next-line no-unused-vars
class FeedCheckSessionWidget {
  constructor() {
    this._expanded = false;
    this._alerts = { hype: false };
    this._lastData = null;
    this._build();
  }

  _build() {
    // Dashboard (expandable, above pill)
    this._dashboard = document.createElement('div');
    this._dashboard.className = 'fc-session-dashboard';

    // Dashboard header
    const header = document.createElement('div');
    header.className = 'fc-dash-header';
    const title = document.createElement('span');
    title.className = 'fc-dash-title';
    title.textContent = 'FeedCheck Session';
    const reset = document.createElement('button');
    reset.className = 'fc-dash-reset';
    reset.textContent = 'Reset';
    reset.addEventListener('click', (e) => {
      e.stopPropagation();
      this._resetSession();
    });
    header.appendChild(title);
    header.appendChild(reset);
    this._dashboard.appendChild(header);

    // Stats
    this._statsEl = document.createElement('div');
    this._statsEl.className = 'fc-dash-stats';
    this._dashboard.appendChild(this._statsEl);

    // Canvas checks: running and finished
    this._checksEl = document.createElement('div');
    this._checksEl.className = 'fc-dash-checks';
    this._dashboard.appendChild(this._checksEl);

    // Root container
    this._root = document.createElement('div');
    this._root.className = 'fc-session';

    this._root.appendChild(this._dashboard);

    // Pill (always visible)
    this._pill = document.createElement('div');
    this._pill.className = 'fc-session-pill';
    this._pill.addEventListener('click', () => this._toggleDashboard());

    // Hype gauge
    this._hypeGauge = this._createGauge('Hype', '#ff1744', '0');
    this._pill.appendChild(this._hypeGauge.wrap);

    // Substance gauge
    this._substanceGauge = this._createGauge('Substance', '#00bfa5', '0');
    this._pill.appendChild(this._substanceGauge.wrap);

    // Checks chip: a spinner while checks run, a green count when one is done and not yet looked at
    this._checksChip = document.createElement('div');
    this._checksChip.className = 'fc-checks-chip';
    this._checksChip.hidden = true;
    this._pill.appendChild(this._checksChip);

    this._root.appendChild(this._pill);
    document.body.appendChild(this._root);
  }

  _createGauge(label, color, initialValue) {
    const wrap = document.createElement('div');
    wrap.className = 'fc-session-gauge';

    const arc = document.createElement('div');
    arc.className = 'fc-gauge-arc';
    // Use conic-gradient for the arc
    arc.style.background = `conic-gradient(${color} 0%, rgba(255,255,255,0.06) 0%)`;

    const valueEl = document.createElement('span');
    valueEl.className = 'fc-gauge-value';
    valueEl.textContent = initialValue;
    arc.appendChild(valueEl);

    const labelEl = document.createElement('span');
    labelEl.className = 'fc-gauge-label';
    labelEl.textContent = label;

    wrap.appendChild(arc);
    wrap.appendChild(labelEl);

    return { wrap, arc, valueEl, color };
  }

  _setGauge(gauge, pct) {
    const clamped = Math.max(0, Math.min(100, Math.round(pct)));
    gauge.valueEl.textContent = clamped;
    gauge.arc.style.background =
      `conic-gradient(${gauge.color} ${clamped * 3.6}deg, rgba(255,255,255,0.06) ${clamped * 3.6}deg)`;
  }

  _toggleDashboard() {
    this._expanded = !this._expanded;
    this._dashboard.classList.toggle('fc-dash-open', this._expanded);
  }

  _resetSession() {
    try {
      chrome.runtime.sendMessage({ type: 'FEEDCHECK_RESET_SESSION' }, (response) => {
        if (response && response.data) {
          this.update(response.data);
        }
      });
    } catch (e) { /* ignore */ }
    this._alerts = { hype: false };
  }

  update(data) {
    this._lastData = data;

    // Update gauges
    const hype = data.hypeShare || 0;
    const substance = data.substanceShare || 0;

    this._setGauge(this._hypeGauge, hype);
    this._setGauge(this._substanceGauge, substance);

    // Update dashboard stats
    this._statsEl.innerHTML = '';
    const stats = [
      { label: 'Posts judged', value: data.tweetCount || 0 },
      { label: 'Read as hype', value: `${hype}%` },
      { label: 'Had substance', value: `${substance}%` },
      { label: 'Total time consumed', value: this._formatTime(data.timeSpent || 0) },
      { label: 'Session start', value: this._formatSessionAge(data.startTime) },
    ];

    for (const s of stats) {
      const row = document.createElement('div');
      row.className = 'fc-dash-stat';
      const lbl = document.createElement('span');
      lbl.className = 'fc-dash-stat-label';
      lbl.textContent = s.label;
      const val = document.createElement('span');
      val.className = 'fc-dash-stat-value';
      val.textContent = s.value;
      row.appendChild(lbl);
      row.appendChild(val);
      this._statsEl.appendChild(row);
    }

    // Check alert thresholds
    this._checkAlerts(data);
  }

  setChecks(state, words, viewResult) {
    const running = state.running || [];
    const done = (state.done || []).slice(-5).reverse();
    const fresh = (state.done || []).filter(d => Date.now() - (d.ended || 0) < 6 * 3600 * 1000).length;   // finished in the last 6 hours

    this._checksChip.hidden = !running.length && !done.length;
    this._checksChip.innerHTML = '';
    if (running.length) {
      this._checksChip.appendChild(Object.assign(document.createElement('span'), { className: 'fc-spinner' }));
    }
    const label = document.createElement('span');
    label.textContent = running.length ? `${running.length} checking` : fresh ? `${fresh} done` : 'Checks';
    this._checksChip.appendChild(label);
    this._checksChip.classList.toggle('fc-checks-done', !running.length && fresh > 0);

    this._checksEl.innerHTML = '';
    if (!running.length && !done.length) return;
    const title = document.createElement('div');
    title.className = 'fc-dash-checks-title';
    title.textContent = 'Checks on your canvas';
    this._checksEl.appendChild(title);
    const row = (claim, line, button) => {
      const r = document.createElement('div');
      r.className = 'fc-dash-check';
      const c = document.createElement('div');
      c.className = 'fc-dash-check-claim';
      c.textContent = claim;
      const l = document.createElement('div');
      l.className = 'fc-dash-check-line';
      l.textContent = line;
      r.appendChild(c);
      r.appendChild(l);
      if (button) r.appendChild(button);
      this._checksEl.appendChild(r);
    };
    for (const c of running) {
      row(c.claim, c.question ? `Waiting on your answer, on ${c.boardName}` : `Checking on ${c.boardName}…`, null);
    }
    for (const d of done) {
      const b = document.createElement('button');
      b.className = 'fc-btn';
      b.textContent = 'View result';
      b.addEventListener('click', (e) => { e.stopPropagation(); viewResult(d.postUrl); });
      row(d.claim, `${words[d.status] || 'Check ended'}${d.verdict ? `: ${d.verdict}` : ''} · ${d.boardName}`, b);
    }
  }

  _formatTime(seconds) {
    if (seconds < 60) return `${seconds}s`;
    const m = Math.floor(seconds / 60);
    const s = seconds % 60;
    return `${m}m ${s}s`;
  }

  _formatSessionAge(startTime) {
    if (!startTime) return '—';
    const mins = Math.round((Date.now() - startTime) / 60000);
    if (mins < 1) return 'just now';
    if (mins < 60) return `${mins}m ago`;
    return `${Math.round(mins / 60)}h ago`;
  }

  _checkAlerts(data) {
    const hype = data.hypeShare || 0;
    const tweetCount = data.tweetCount || 0;

    // Hype alert: half or more of 10+ judged posts read as hype
    if (hype >= 50 && tweetCount >= 10 && !this._alerts.hype) {
      this._alerts.hype = true;
      this._showAlert('fc-alert-stress', `${hype}% of the posts in your feed so far read as hype`);
    }
  }

  _showAlert(className, message) {
    const alert = document.createElement('div');
    alert.className = `fc-alert ${className}`;
    alert.textContent = message;
    alert.addEventListener('click', () => {
      if (alert.parentNode) alert.parentNode.removeChild(alert);
    });
    document.body.appendChild(alert);

    // Auto-dismiss after 8 seconds
    setTimeout(() => {
      if (alert.parentNode) alert.parentNode.removeChild(alert);
    }, 8000);
  }

  dispose() {
    if (this._root && this._root.parentNode) {
      this._root.parentNode.removeChild(this._root);
    }
  }
}
