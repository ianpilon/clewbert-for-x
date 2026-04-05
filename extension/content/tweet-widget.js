/* global chrome */

/**
 * FeedCheck per-tweet widget — pure DOM/CSS, no WebGL.
 * Shows a compact verdict + stress dot below each tweet,
 * expandable to value bars + viewpoint pills.
 */

// eslint-disable-next-line no-unused-vars
class FeedCheckTweetWidget {
  constructor(container, data) {
    this.container = container;
    this.data = data;
    this._expanded = true;
    this._build();
  }

  _build() {
    const d = this.data;
    const stress = d.stress || 0;

    // Root
    this.el = document.createElement('div');
    this.el.className = 'fc-tweet-widget';

    // ── Compact row (always visible) ──
    const compact = document.createElement('div');
    compact.className = 'fc-compact';
    compact.addEventListener('click', () => this.toggle());

    // Stress dot
    const dot = document.createElement('span');
    dot.className = 'fc-stress-dot';
    if (stress > 0.6) dot.classList.add('fc-stress-high');
    else if (stress > 0.3) dot.classList.add('fc-stress-med');
    else dot.classList.add('fc-stress-low');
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

    // Value bars
    const barsWrap = document.createElement('div');
    barsWrap.className = 'fc-bars';

    const value = d.value || {};
    const categories = [
      { key: 'learning', label: 'Learning', color: '#00bfa5' },
      { key: 'entertainment', label: 'Entertainment', color: '#7c4dff' },
      { key: 'connection', label: 'Connection', color: '#448aff' },
      { key: 'waste', label: 'Waste', color: '#ff1744' },
    ];

    for (const cat of categories) {
      const val = value[cat.key] || 0;
      const row = document.createElement('div');
      row.className = 'fc-bar-row';

      const label = document.createElement('span');
      label.className = 'fc-bar-label';
      label.textContent = cat.label;

      const track = document.createElement('div');
      track.className = 'fc-bar-track';

      const fill = document.createElement('div');
      fill.className = 'fc-bar-fill';
      fill.style.width = `${Math.round(val * 100)}%`;
      fill.style.background = cat.color;
      track.appendChild(fill);

      const pct = document.createElement('span');
      pct.className = 'fc-bar-pct';
      pct.textContent = `${Math.round(val * 100)}%`;

      row.appendChild(label);
      row.appendChild(track);
      row.appendChild(pct);
      barsWrap.appendChild(row);
    }
    detail.appendChild(barsWrap);

    // Stress meter
    const stressRow = document.createElement('div');
    stressRow.className = 'fc-stress-row';
    const stressLabel = document.createElement('span');
    stressLabel.className = 'fc-stress-label';
    stressLabel.textContent = 'Stress Impact';
    const stressMeter = document.createElement('div');
    stressMeter.className = 'fc-stress-meter';
    const stressFill = document.createElement('div');
    stressFill.className = 'fc-stress-fill';
    stressFill.style.width = `${Math.round(stress * 100)}%`;
    if (stress > 0.6) stressFill.style.background = '#ff1744';
    else if (stress > 0.3) stressFill.style.background = '#ffab00';
    else stressFill.style.background = '#00bfa5';
    stressMeter.appendChild(stressFill);
    const stressPct = document.createElement('span');
    stressPct.className = 'fc-bar-pct';
    stressPct.textContent = `${Math.round(stress * 100)}%`;
    stressRow.appendChild(stressLabel);
    stressRow.appendChild(stressMeter);
    stressRow.appendChild(stressPct);
    detail.appendChild(stressRow);

    // Viewpoint pills
    const vps = d.viewpoints || [];
    if (vps.length > 0) {
      const vpWrap = document.createElement('div');
      vpWrap.className = 'fc-viewpoints';
      const vpLabel = document.createElement('span');
      vpLabel.className = 'fc-vp-label';
      vpLabel.textContent = 'Viewpoints';
      vpWrap.appendChild(vpLabel);
      const pillRow = document.createElement('div');
      pillRow.className = 'fc-pill-row';
      for (const vp of vps) {
        const pill = document.createElement('span');
        pill.className = 'fc-vp-pill';
        pill.textContent = vp;
        pillRow.appendChild(pill);
      }
      vpWrap.appendChild(pillRow);
      detail.appendChild(vpWrap);
    }

    // Time cost + source
    const timeCost = document.createElement('div');
    timeCost.className = 'fc-time-cost';
    const source = d._source || 'unknown';
    timeCost.textContent = `~${d.time_cost_seconds || '?'}s reading time · ${source}`;
    detail.appendChild(timeCost);

    this.el.appendChild(detail);
    this.container.appendChild(this.el);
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
