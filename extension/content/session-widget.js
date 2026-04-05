/* global chrome */

/**
 * FeedCheck session widget — floating bottom-right dashboard.
 * Shows 3 arc gauges: doom-scroll score, time-value ratio, echo chamber diversity.
 * Expandable to show detailed stats. Fires alert banners at thresholds.
 */

// eslint-disable-next-line no-unused-vars
class FeedCheckSessionWidget {
  constructor() {
    this._expanded = false;
    this._alerts = { stress: false, echo: false, time: false };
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

    // Root container
    this._root = document.createElement('div');
    this._root.className = 'fc-session';

    this._root.appendChild(this._dashboard);

    // Pill (always visible)
    this._pill = document.createElement('div');
    this._pill.className = 'fc-session-pill';
    this._pill.addEventListener('click', () => this._toggleDashboard());

    // Doom gauge
    this._doomGauge = this._createGauge('Doom', '#ff1744', '0');
    this._pill.appendChild(this._doomGauge.wrap);

    // Value gauge
    this._valueGauge = this._createGauge('Value', '#00bfa5', '100');
    this._pill.appendChild(this._valueGauge.wrap);

    // Echo gauge
    this._echoGauge = this._createGauge('Echo', '#ffab00', '0');
    this._pill.appendChild(this._echoGauge.wrap);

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
    this._alerts = { stress: false, echo: false, time: false };
  }

  update(data) {
    this._lastData = data;

    // Update gauges
    const doom = data.doomScrollScore || 0;
    const valueRatio = Math.round((data.timeValueRatio || 0) * 100);
    const echo = Math.round((data.echoChamberScore || 0) * 100);

    this._setGauge(this._doomGauge, doom);
    this._setGauge(this._valueGauge, valueRatio);
    this._setGauge(this._echoGauge, echo);

    // Update dashboard stats
    this._statsEl.innerHTML = '';
    const stats = [
      { label: 'Tweets analyzed', value: data.tweetCount || 0 },
      { label: 'Doom-scroll score', value: `${doom}/100` },
      { label: 'Time well spent', value: `${valueRatio}%` },
      { label: 'Viewpoint diversity', value: `${echo}% (${(data.viewpointsSeen || []).length}/12)` },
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
    const doom = data.doomScrollScore || 0;
    const echo = data.echoChamberScore || 0;
    const tweetCount = data.tweetCount || 0;

    // Stress alert at doom score > 60 after 5+ tweets
    if (doom > 60 && tweetCount >= 5 && !this._alerts.stress) {
      this._alerts.stress = true;
      this._showAlert('fc-alert-stress', 'Your stress exposure is high — consider taking a break');
    }

    // Echo chamber alert: very low diversity after 15+ tweets
    if (echo < 20 && tweetCount >= 15 && !this._alerts.echo) {
      this._alerts.echo = true;
      this._showAlert('fc-alert-echo', 'Echo chamber detected — your feed lacks viewpoint diversity');
    }

    // Time waste alert: value ratio under 30% after 10+ tweets
    const valueRatio = (data.timeValueRatio || 0) * 100;
    if (valueRatio < 30 && tweetCount >= 10 && !this._alerts.time) {
      this._alerts.time = true;
      this._showAlert('fc-alert-time', 'Low value session — most of your time is going to waste content');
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
