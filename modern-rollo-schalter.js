/**
 * Modern Rollo-Schalter for Home Assistant (v1.0)
 * - Identisches Design-System wie modern-temp-card, modern-mehrfach-dimm-schalter & modern-mehrfach-schalter
 * - Animierte SVG-Fensterbühne mit Lamellen-Behang, Himmel, Sonne, Sprossen & Richtungspfeil
 * - Vollständiger Dark- & Light-Mode-Support (theme: auto | dark | light)
 * - Sendet ausschließlich cover.open_cover, cover.close_cover & cover.stop_cover (keine Auto-Abschaltung)
 * - Einstellbare Fahrzeiten (travel_time_up / travel_time_down, auch Dezimalwerte) mit Echtzeit-Restzeit
 * - Integriertes Zahnrad-Schnellmenü mit Live-YAML-Export + HA UI Card Editor
 */

const ACCENT_SWATCHES = ['#f97316', '#f59e0b', '#10b981', '#3b82f6', '#8b5cf6', '#ef4444'];
const GLASS_HEIGHT = 142;

class ModernRolloSchalter extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: 'open' });
    this._config = {};
    this._hass = null;
    this._structKey = '';
    this._settingsOpen = false;
    this._uid = 'mrs-' + Math.random().toString(36).slice(2, 9);

    // Animations- & Positionszustand
    // closedFrac: 0 = komplett offen (100 % offen), 1 = komplett geschlossen (0 % offen)
    this._closedFrac = 0;
    this._direction = 'idle'; // 'idle' | 'up' | 'down'
    this._animStartTs = 0;
    this._animStartClosed = 0;
    this._animDurationMs = 0;
    this._rafId = null;
    this._lastHaState = null;
    this._lastHaPos = null;
    this._manualOverrideUntil = 0;
  }

  static getStubConfig(hass) {
    let entity = 'cover.rollo_kuche';
    let title = 'Rollo Küche';
    if (hass && hass.states) {
      const firstCover = Object.keys(hass.states).find((eid) => eid.startsWith('cover.'));
      if (firstCover) {
        entity = firstCover;
        title = hass.states[firstCover]?.attributes?.friendly_name || title;
      }
    }
    return {
      entity,
      title,
      accent_color: '#f97316',
      travel_time_up: 30,
      travel_time_down: 30,
      show_stop: true,
      theme: 'auto' // 'auto' | 'dark' | 'light'
    };
  }

  static getConfigElement() {
    return document.createElement('modern-rollo-schalter-editor');
  }

  setConfig(config) {
    if (!config || !config.entity) {
      throw new Error('Bitte eine cover.* Entität unter "entity" angeben.');
    }

    this._config = {
      entity: String(config.entity).trim(),
      title: config.title ? String(config.title) : '',
      accent_color: config.accent_color ? String(config.accent_color) : '#f97316',
      travel_time_up: Math.max(0.5, Number(config.travel_time_up) || 30),
      travel_time_down: Math.max(0.5, Number(config.travel_time_down) || 30),
      show_stop: config.show_stop !== false,
      theme: ['dark', 'light', 'auto'].includes(config.theme) ? config.theme : 'auto'
    };

    this._syncStructureIfNeeded();
    if (this._hass) {
      this._syncWithHassState();
      this._renderUi(this._getRemainingSec());
    }
  }

  set hass(hass) {
    this._hass = hass;
    if (!this._config.entity) return;

    this._syncStructureIfNeeded();
    this._syncWithHassState();
    this._renderUi(this._getRemainingSec());
  }

  disconnectedCallback() {
    this._stopRaf();
  }

  getCardSize() {
    return 5;
  }

  getGridOptions() {
    return {
      columns: 'full',
      min_columns: 6
    };
  }

  /* --------------------------------------------------------------------------
     Theme- & Farb-Hilfsfunktionen
     -------------------------------------------------------------------------- */
  _isLightMode() {
    if (this._config.theme === 'light') return true;
    if (this._config.theme === 'dark') return false;
    if (this._hass?.themes && typeof this._hass.themes.darkMode === 'boolean') {
      return !this._hass.themes.darkMode;
    }
    return window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches;
  }

  _hexToRgb(hex) {
    const clean = String(hex || '#f97316').trim().replace('#', '');
    const full = clean.length === 3 ? clean.split('').map((c) => c + c).join('') : clean;
    const num = parseInt(full, 16);
    if (!Number.isFinite(num)) return { r: 249, g: 115, b: 22 };
    return { r: (num >> 16) & 255, g: (num >> 8) & 255, b: num & 255 };
  }

  _rgbCss(rgb, alpha = 1) {
    return alpha >= 1
      ? `rgb(${rgb.r}, ${rgb.g}, ${rgb.b})`
      : `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, ${alpha})`;
  }

  _esc(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  _getDisplayTitle() {
    if (this._config.title) return this._config.title;
    return this._hass?.states?.[this._config.entity]?.attributes?.friendly_name || this._config.entity;
  }

  /* --------------------------------------------------------------------------
     Synchronisation mit Home Assistant cover.* Status
     -------------------------------------------------------------------------- */
  _syncWithHassState() {
    const stateObj = this._hass?.states?.[this._config.entity];
    if (!stateObj) return;

    const haState = stateObj.state; // 'open' | 'closed' | 'opening' | 'closing' | 'unavailable'
    const haPos = typeof stateObj.attributes?.current_position === 'number'
      ? Math.max(0, Math.min(100, stateObj.attributes.current_position))
      : null;

    const stateChanged = haState !== this._lastHaState;
    const posChanged = haPos !== null && haPos !== this._lastHaPos;
    this._lastHaState = haState;
    this._lastHaPos = haPos;

    // Direkt nach Benutzer-Klick kurze Schutzzeit, damit die Animation flüssig startet
    if (Date.now() < this._manualOverrideUntil) return;

    if (posChanged && this._direction === 'idle') {
      this._closedFrac = (100 - haPos) / 100;
    }

    if (stateChanged) {
      if (haState === 'opening') {
        this._startAnimation('up');
      } else if (haState === 'closing') {
        this._startAnimation('down');
      } else if (haState === 'open') {
        this._stopRaf();
        this._direction = 'idle';
        this._closedFrac = haPos !== null ? (100 - haPos) / 100 : 0;
      } else if (haState === 'closed') {
        this._stopRaf();
        this._direction = 'idle';
        this._closedFrac = haPos !== null ? (100 - haPos) / 100 : 1;
      }
    }
  }

  /* --------------------------------------------------------------------------
     Aktionen: Sendet ausschließlich open_cover, close_cover & stop_cover
     -------------------------------------------------------------------------- */
  _sendAction(dir) {
    if (!this._hass || !this._config.entity) return;
    this._manualOverrideUntil = Date.now() + 900;

    if (dir === 'up') {
      this._hass.callService('cover', 'open_cover', { entity_id: this._config.entity });
      this._startAnimation('up');
    } else if (dir === 'down') {
      this._hass.callService('cover', 'close_cover', { entity_id: this._config.entity });
      this._startAnimation('down');
    } else if (dir === 'stop') {
      this._hass.callService('cover', 'stop_cover', { entity_id: this._config.entity });
      this._stopRaf();
      this._direction = 'idle';
      this._renderUi(0);
    }
  }

  _startAnimation(dir) {
    this._stopRaf();
    this._direction = dir;
    this._animStartClosed = this._closedFrac;
    this._animStartTs = performance.now();

    if (dir === 'down') {
      const remainingFrac = Math.max(0, 1 - this._closedFrac);
      this._animDurationMs = remainingFrac * this._config.travel_time_down * 1000;
    } else if (dir === 'up') {
      const remainingFrac = Math.max(0, this._closedFrac);
      this._animDurationMs = remainingFrac * this._config.travel_time_up * 1000;
    }

    if (this._animDurationMs <= 30) {
      this._closedFrac = dir === 'down' ? 1 : 0;
      this._direction = 'idle';
      this._renderUi(0);
      return;
    }

    const tick = (now) => {
      const elapsed = now - this._animStartTs;
      const t = Math.min(1, elapsed / this._animDurationMs);

      if (this._direction === 'down') {
        this._closedFrac = this._animStartClosed + (1 - this._animStartClosed) * t;
      } else if (this._direction === 'up') {
        this._closedFrac = this._animStartClosed * (1 - t);
      }

      if (t >= 1) {
        this._closedFrac = this._direction === 'down' ? 1 : 0;
        this._direction = 'idle';
        this._rafId = null;
        this._renderUi(0);
        return;
      }

      this._renderUi(Math.max(0, (this._animDurationMs - elapsed) / 1000));
      this._rafId = requestAnimationFrame(tick);
    };

    this._rafId = requestAnimationFrame(tick);
    this._renderUi(this._animDurationMs / 1000);
  }

  _getRemainingSec() {
    if (this._direction === 'idle' || this._animDurationMs <= 0) return 0;
    const elapsed = performance.now() - this._animStartTs;
    return Math.max(0, (this._animDurationMs - elapsed) / 1000);
  }

  _stopRaf() {
    if (this._rafId !== null) {
      cancelAnimationFrame(this._rafId);
      this._rafId = null;
    }
  }

  /* --------------------------------------------------------------------------
     Shadow-DOM Skeleton & Styling (1:1 wie Canvas-Vorschau)
     -------------------------------------------------------------------------- */
  _syncStructureIfNeeded() {
    const nextKey = JSON.stringify({
      isLight: this._isLightMode(),
      showStop: this._config.show_stop,
      entity: this._config.entity
    });
    if (nextKey !== this._structKey) {
      this._structKey = nextKey;
      this._renderSkeleton();
    }
  }

  _renderSkeleton() {
    const isLight = this._isLightMode();
    const showStop = this._config.show_stop;

    this.shadowRoot.innerHTML = `
      <style>
        :host {
          display: block;
          --mrs-bg: var(--ha-card-background, var(--card-background-color, ${isLight ? '#ffffff' : '#18191c'}));
          --mrs-elevated: ${isLight ? '#f8fafc' : '#202126'};
          --mrs-surface: ${isLight ? 'rgba(15, 23, 42, 0.03)' : 'rgba(255, 255, 255, 0.035)'};
          --mrs-surface-hover: ${isLight ? 'rgba(15, 23, 42, 0.065)' : 'rgba(255, 255, 255, 0.075)'};
          --mrs-text: var(--primary-text-color, ${isLight ? '#111827' : '#f3f4f6'});
          --mrs-muted: var(--secondary-text-color, ${isLight ? '#6b7280' : '#9ca3af'});
          --mrs-divider: var(--divider-color, ${isLight ? 'rgba(15, 23, 42, 0.08)' : 'rgba(255, 255, 255, 0.08)'});
          --mrs-radius: var(--ha-card-border-radius, 18px);
          --mrs-seg-bg: ${isLight ? 'rgba(15, 23, 42, 0.06)' : 'rgba(0, 0, 0, 0.28)'};
          --mrs-stage-bg: ${isLight ? 'linear-gradient(180deg, #f8fafc 0%, #edf1f6 100%)' : 'linear-gradient(180deg, rgba(0, 0, 0, 0.28) 0%, rgba(255, 255, 255, 0.02) 100%)'};
          --mrs-stage-border: ${isLight ? 'rgba(15, 23, 42, 0.09)' : 'rgba(255, 255, 255, 0.08)'};
          --win-frame-outer: ${isLight ? '#e2e8f0' : '#272a32'};
          --win-frame-inner: ${isLight ? '#cbd5e1' : '#343842'};
          --win-frame-stroke: ${isLight ? 'rgba(15, 23, 42, 0.18)' : 'rgba(255, 255, 255, 0.14)'};
          --win-sky-top: ${isLight ? '#7dd3fc' : '#1e3a5f'};
          --win-sky-bot: ${isLight ? '#e0f2fe' : '#3b6998'};
          --win-sun: ${isLight ? 'rgba(250, 204, 21, 0.9)' : 'rgba(253, 224, 71, 0.72)'};
          --win-mullion: ${isLight ? 'rgba(255, 255, 255, 0.9)' : 'rgba(255, 255, 255, 0.22)'};
          --win-sill: ${isLight ? '#cbd5e1' : '#323640'};
          --slat-fill-1: ${isLight ? '#94a3b8' : '#3b404c'};
          --slat-fill-2: ${isLight ? '#64748b' : '#2d313a'};
          --slat-stroke: ${isLight ? 'rgba(15, 23, 42, 0.14)' : 'rgba(255, 255, 255, 0.10)'};
          --slat-bottom: ${isLight ? '#475569' : '#4b5262'};
        }

        ha-card {
          position: relative;
          background: var(--mrs-bg);
          color: var(--mrs-text);
          border-radius: var(--mrs-radius);
          border: 1px solid var(--mrs-divider);
          box-shadow: ${isLight ? '0 10px 28px rgba(15, 23, 42, 0.08)' : '0 14px 36px rgba(0, 0, 0, 0.45)'};
          overflow: hidden;
          font-family: var(--paper-font-body1_-_font-family, "Inter", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif);
          box-sizing: border-box;
        }

        .ambient-glow {
          position: absolute;
          top: -78px;
          left: -58px;
          width: 310px;
          height: 230px;
          border-radius: 9999px;
          filter: blur(58px);
          pointer-events: none;
          transition: background-color 0.35s ease, opacity 0.35s ease;
        }

        .inner {
          position: relative;
          z-index: 1;
          padding: 20px 22px 18px;
        }

        @media (max-width: 520px) {
          .inner { padding: 16px; }
        }

        .top-row {
          display: flex;
          flex-wrap: wrap;
          align-items: center;
          justify-content: space-between;
          gap: 12px;
        }

        .identity {
          display: flex;
          align-items: center;
          gap: 14px;
          min-width: 0;
        }

        .header-badge {
          width: 42px;
          height: 42px;
          border-radius: 12px;
          border: 1px solid var(--mrs-divider);
          background: var(--mrs-surface);
          color: var(--mrs-muted);
          display: flex;
          align-items: center;
          justify-content: center;
          flex-shrink: 0;
          transition: all 0.25s ease;
        }

        .title-stack {
          display: flex;
          flex-direction: column;
          gap: 2px;
          min-width: 0;
        }

        .card-title {
          font-size: 1.06rem;
          font-weight: 700;
          letter-spacing: -0.01em;
          white-space: nowrap;
          overflow: hidden;
          text-overflow: ellipsis;
        }

        .card-subtitle {
          font-size: 0.75rem;
          color: var(--mrs-muted);
          white-space: nowrap;
          overflow: hidden;
          text-overflow: ellipsis;
        }

        .gear-btn {
          width: 34px;
          height: 34px;
          border-radius: 10px;
          border: 1px solid var(--mrs-divider);
          background: var(--mrs-seg-bg);
          color: var(--mrs-muted);
          display: inline-flex;
          align-items: center;
          justify-content: center;
          cursor: pointer;
          transition: all 0.2s ease;
        }

        .gear-btn:hover {
          color: var(--mrs-text);
          background: var(--mrs-surface-hover);
        }

        .hero-row {
          display: flex;
          flex-wrap: wrap;
          align-items: center;
          justify-content: space-between;
          gap: 16px;
          margin-top: 16px;
        }

        .hero-left {
          display: flex;
          align-items: center;
          gap: 14px;
          flex-wrap: wrap;
        }

        .hero-pos {
          font-size: 2.6rem;
          font-weight: 700;
          line-height: 1;
          letter-spacing: -0.03em;
          font-variant-numeric: tabular-nums;
          transition: color 0.25s ease;
        }

        .hero-unit {
          font-size: 1.25rem;
          font-weight: 500;
          color: var(--mrs-muted);
          margin-left: 4px;
        }

        .status-pill {
          display: inline-flex;
          align-items: center;
          gap: 8px;
          padding: 6px 12px;
          border-radius: 9999px;
          border: 1px solid var(--mrs-divider);
          background: var(--mrs-surface);
          font-size: 0.76rem;
          font-weight: 600;
        }

        .status-dot {
          width: 8px;
          height: 8px;
          border-radius: 9999px;
          transition: all 0.25s ease;
        }

        .kpi-grid {
          display: grid;
          grid-template-columns: repeat(3, minmax(98px, 1fr));
          gap: 10px;
        }

        @media (max-width: 600px) {
          .kpi-grid { width: 100%; }
        }

        .kpi-card {
          border-radius: 12px;
          border: 1px solid var(--mrs-divider);
          background: var(--mrs-surface);
          padding: 10px 12px;
          display: flex;
          flex-direction: column;
          gap: 3px;
          min-width: 0;
        }

        .kpi-head {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 6px;
          font-size: 0.72rem;
          color: var(--mrs-muted);
        }

        .kpi-dot {
          width: 8px;
          height: 8px;
          border-radius: 9999px;
          flex-shrink: 0;
        }

        .kpi-val {
          font-size: 1.04rem;
          font-weight: 700;
          line-height: 1.2;
          font-variant-numeric: tabular-nums;
        }

        .kpi-sub {
          font-size: 0.69rem;
          color: var(--mrs-muted);
          white-space: nowrap;
          overflow: hidden;
          text-overflow: ellipsis;
        }

        .stage {
          margin-top: 18px;
          border-radius: 16px;
          border: 1px solid var(--mrs-stage-border);
          background: var(--mrs-stage-bg);
          padding: 18px 20px;
          display: flex;
          align-items: center;
          justify-content: center;
          overflow: hidden;
        }

        .stage svg {
          width: 100%;
          max-width: 440px;
          height: auto;
          display: block;
          user-select: none;
        }

        .controls-grid {
          margin-top: 16px;
          display: grid;
          grid-template-columns: repeat(${showStop ? 3 : 2}, minmax(0, 1fr));
          gap: 10px;
        }

        .ctrl-btn {
          border-radius: 16px;
          border: 1px solid var(--mrs-divider);
          background: var(--mrs-surface);
          color: var(--mrs-text);
          padding: 16px 12px;
          display: flex;
          align-items: center;
          justify-content: center;
          gap: 10px;
          cursor: pointer;
          font-family: inherit;
          font-size: 0.94rem;
          font-weight: 600;
          transition: background-color 0.2s ease, border-color 0.2s ease, transform 0.14s ease, box-shadow 0.2s ease;
        }

        @media (max-width: 520px) {
          .ctrl-btn {
            flex-direction: column;
            gap: 6px;
            font-size: 0.85rem;
          }
        }

        .ctrl-btn:hover {
          background: var(--mrs-surface-hover);
        }

        .ctrl-btn:active {
          transform: scale(0.975);
        }

        .footer {
          margin-top: 14px;
          padding-top: 12px;
          border-top: 1px solid var(--mrs-divider);
          display: flex;
          flex-wrap: wrap;
          align-items: center;
          justify-content: space-between;
          gap: 8px;
          font-size: 0.74rem;
          color: var(--mrs-muted);
        }

        .footer code {
          font-family: "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace;
          font-size: 0.7rem;
        }

        .footer-badge {
          padding: 2px 10px;
          border-radius: 9999px;
          border: 1px solid var(--mrs-divider);
          background: var(--mrs-surface);
          font-size: 0.69rem;
          font-weight: 500;
        }

        .drawer {
          display: none;
          border-top: 1px solid var(--mrs-divider);
          background: var(--mrs-elevated);
          padding: 18px 22px;
        }

        .drawer.open {
          display: block;
        }

        .drawer-grid {
          display: grid;
          grid-template-columns: 1.15fr 0.85fr;
          gap: 18px;
        }

        @media (max-width: 720px) {
          .drawer-grid { grid-template-columns: 1fr; }
        }

        .field-row {
          display: grid;
          grid-template-columns: 1fr 1fr;
          gap: 10px;
          margin-bottom: 10px;
        }

        .field-label {
          display: flex;
          flex-direction: column;
          gap: 4px;
          font-size: 0.74rem;
          font-weight: 500;
          color: var(--mrs-muted);
        }

        .field-input {
          padding: 8px 10px;
          border-radius: 10px;
          border: 1px solid var(--mrs-divider);
          background: var(--mrs-bg);
          color: var(--mrs-text);
          font-family: inherit;
          font-size: 0.8rem;
          outline: none;
        }

        .swatch-row {
          display: flex;
          flex-wrap: wrap;
          align-items: center;
          gap: 10px;
          padding: 10px 12px;
          border-radius: 10px;
          border: 1px solid var(--mrs-divider);
          background: var(--mrs-bg);
          font-size: 0.75rem;
          color: var(--mrs-muted);
        }

        .swatch-btn {
          width: 22px;
          height: 22px;
          border-radius: 9999px;
          border: 2px solid rgba(255, 255, 255, 0.25);
          cursor: pointer;
          padding: 0;
        }

        .yaml-box {
          border-radius: 10px;
          border: 1px solid rgba(255, 255, 255, 0.12);
          background: #0d1117;
          color: #e6edf3;
          padding: 12px;
          overflow: auto;
          max-height: 220px;
          font-family: "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace;
          font-size: 0.72rem;
          line-height: 1.5;
          white-space: pre;
        }

        .copy-btn {
          padding: 4px 10px;
          border-radius: 8px;
          border: none;
          background: #f97316;
          color: #09090b;
          font-size: 0.74rem;
          font-weight: 600;
          cursor: pointer;
        }

        .drawer-head {
          display: flex;
          align-items: center;
          justify-content: space-between;
          margin-bottom: 8px;
          font-size: 0.84rem;
          font-weight: 600;
        }
      </style>

      <ha-card>
        <div class="ambient-glow" id="${this._uid}-glow"></div>

        <div class="inner">
          <!-- Kopfzeile -->
          <div class="top-row">
            <div class="identity">
              <div class="header-badge" id="${this._uid}-badge">
                <svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">
                  <rect x="3" y="3" width="18" height="18" rx="2"></rect>
                  <line x1="3" y1="8" x2="21" y2="8"></line>
                  <line x1="3" y1="12" x2="21" y2="12"></line>
                  <line x1="12" y1="12" x2="12" y2="17"></line>
                  <polyline points="9 15 12 18 15 15"></polyline>
                </svg>
              </div>

              <div class="title-stack">
                <div class="card-title" id="${this._uid}-title">${this._esc(this._getDisplayTitle())}</div>
                <div class="card-subtitle" id="${this._uid}-subtitle">${this._esc(this._config.entity)} · Manuelle Fahrzeit</div>
              </div>
            </div>

            <button class="gear-btn" id="${this._uid}-gear" type="button" title="Fahrzeiten, Farbe & YAML anpassen">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <circle cx="12" cy="12" r="3"></circle>
                <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"></path>
              </svg>
            </button>
          </div>

          <!-- Hero-Zeile -->
          <div class="hero-row">
            <div class="hero-left">
              <div class="hero-pos" id="${this._uid}-hero-pos">100<span class="hero-unit">%</span></div>
              <div class="status-pill">
                <span class="status-dot" id="${this._uid}-status-dot"></span>
                <span id="${this._uid}-status-text">Offen</span>
              </div>
            </div>

            <div class="kpi-grid">
              <div class="kpi-card">
                <div class="kpi-head">
                  <span>Behang</span>
                  <span class="kpi-dot" id="${this._uid}-kpi-dot-pos"></span>
                </div>
                <div class="kpi-val" id="${this._uid}-kpi-pos">0 %</div>
                <div class="kpi-sub">geschlossen</div>
              </div>

              <div class="kpi-card">
                <div class="kpi-head">
                  <span>Rauf / Runter</span>
                </div>
                <div class="kpi-val" id="${this._uid}-kpi-times">${this._config.travel_time_up} / ${this._config.travel_time_down} s</div>
                <div class="kpi-sub">Fahrzeit</div>
              </div>

              <div class="kpi-card">
                <div class="kpi-head">
                  <span>Restzeit</span>
                  <span class="kpi-dot" id="${this._uid}-kpi-dot-rem"></span>
                </div>
                <div class="kpi-val" id="${this._uid}-kpi-rem">–</div>
                <div class="kpi-sub" id="${this._uid}-kpi-rem-sub">Bereit</div>
              </div>
            </div>
          </div>

          <!-- Animierte SVG-Fensterbühne -->
          <div class="stage">
            <svg viewBox="0 0 360 190" aria-label="Animiertes Rollo-Fenster">
              <defs>
                <linearGradient id="${this._uid}-sky" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" style="stop-color: var(--win-sky-top);" />
                  <stop offset="100%" style="stop-color: var(--win-sky-bot);" />
                </linearGradient>

                <pattern id="${this._uid}-slats" width="220" height="12" patternUnits="userSpaceOnUse">
                  <rect width="220" height="6" style="fill: var(--slat-fill-1);" />
                  <rect y="6" width="220" height="6" style="fill: var(--slat-fill-2);" />
                  <line x1="0" y1="11.5" x2="220" y2="11.5" style="stroke: var(--slat-stroke);" stroke-width="1" />
                </pattern>

                <clipPath id="${this._uid}-clip">
                  <rect x="62" y="24" width="236" height="142" rx="4" />
                </clipPath>
              </defs>

              <!-- Äußerer & innerer Rahmen -->
              <rect x="52" y="14" width="256" height="162" rx="10"
                    style="fill: var(--win-frame-outer); stroke: var(--win-frame-stroke);" stroke-width="1.5" />
              <rect x="60" y="22" width="240" height="146" rx="5"
                    style="fill: var(--win-frame-inner);" />

              <!-- Glasscheibe & Behang -->
              <g clip-path="url(#${this._uid}-clip)">
                <rect x="62" y="24" width="236" height="142" fill="url(#${this._uid}-sky)" />
                <circle cx="248" cy="58" r="18" style="fill: var(--win-sun);" />
                <ellipse cx="132" cy="64" rx="28" ry="10" fill="rgba(255,255,255,0.16)" />
                <ellipse cx="152" cy="58" rx="18" ry="8" fill="rgba(255,255,255,0.14)" />

                <rect x="177" y="24" width="6" height="142" style="fill: var(--win-mullion);" />
                <rect x="62" y="92" width="236" height="5" style="fill: var(--win-mullion);" />

                <rect id="${this._uid}-blind-rect" x="62" y="24" width="236" height="0" fill="url(#${this._uid}-slats)" />
                <rect id="${this._uid}-blind-bar" x="62" y="20" width="236" height="6" rx="2"
                      style="fill: var(--slat-bottom); stroke: rgba(0,0,0,0.22);" stroke-width="0.6" />
              </g>

              <!-- Rollladenkasten & Fensterbank -->
              <rect x="46" y="8" width="268" height="20" rx="5"
                    style="fill: var(--win-sill); stroke: var(--win-frame-stroke);" stroke-width="1.2" />
              <line x1="60" y1="22" x2="300" y2="22" stroke="rgba(0,0,0,0.28)" stroke-width="2" />

              <rect x="40" y="168" width="280" height="12" rx="4"
                    style="fill: var(--win-sill); stroke: var(--win-frame-stroke);" stroke-width="1.2" />

              <!-- Richtungspfeil-Badge rechts neben dem Fenster -->
              <g id="${this._uid}-motion" opacity="0" style="transition: opacity 0.2s ease;">
                <rect x="318" y="70" width="32" height="50" rx="10"
                      style="fill: var(--mrs-surface); stroke: var(--win-frame-stroke);" stroke-width="1.2" />
                <g id="${this._uid}-arrow" transform="translate(334, 95)">
                  <path d="M0 -10 L0 10 M-6 -4 L0 -10 L6 -4" fill="none" stroke="#f97316" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" />
                </g>
              </g>
            </svg>
          </div>

          <!-- Steuertasten -->
          <div class="controls-grid">
            <button class="ctrl-btn" id="${this._uid}-btn-up" type="button">
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round">
                <polyline points="18 15 12 9 6 15"></polyline>
              </svg>
              <span>Rauf</span>
            </button>

            ${showStop ? `
              <button class="ctrl-btn" id="${this._uid}-btn-stop" type="button">
                <svg width="17" height="17" viewBox="0 0 24 24" fill="currentColor">
                  <rect x="5" y="5" width="14" height="14" rx="2.5"></rect>
                </svg>
                <span>Stopp</span>
              </button>
            ` : ''}

            <button class="ctrl-btn" id="${this._uid}-btn-down" type="button">
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round">
                <polyline points="6 9 12 15 18 9"></polyline>
              </svg>
              <span>Runter</span>
            </button>
          </div>

          <!-- Fußzeile -->
          <div class="footer">
            <span>Sendet nur <code>open_cover</code>, <code>close_cover</code> &amp; <code>stop_cover</code></span>
            <span class="footer-badge">Keine Auto-Abschaltung</span>
          </div>
        </div>

        <!-- Aufklappbares Schnellmenü & YAML-Export -->
        <div class="drawer ${this._settingsOpen ? 'open' : ''}" id="${this._uid}-drawer">
          <div class="drawer-grid">
            <div>
              <div class="drawer-head"><span>Fahrzeiten &amp; Design</span></div>
              <div class="field-row">
                <label class="field-label">
                  Titel / Name
                  <input class="field-input" id="${this._uid}-cfg-title" type="text" value="${this._esc(this._getDisplayTitle())}" />
                </label>
                <label class="field-label">
                  Theme
                  <select class="field-input" id="${this._uid}-cfg-theme">
                    <option value="auto" ${this._config.theme === 'auto' ? 'selected' : ''}>Auto (HA-Theme)</option>
                    <option value="dark" ${this._config.theme === 'dark' ? 'selected' : ''}>Dark Mode</option>
                    <option value="light" ${this._config.theme === 'light' ? 'selected' : ''}>Light Mode</option>
                  </select>
                </label>
              </div>
              <div class="field-row">
                <label class="field-label">
                  Fahrzeit Rauf (s)
                  <input class="field-input" id="${this._uid}-cfg-up" type="number" step="0.5" min="0.5" max="300" value="${this._config.travel_time_up}" />
                </label>
                <label class="field-label">
                  Fahrzeit Runter (s)
                  <input class="field-input" id="${this._uid}-cfg-down" type="number" step="0.5" min="0.5" max="300" value="${this._config.travel_time_down}" />
                </label>
              </div>
              <div class="swatch-row">
                <span>Akzentfarbe:</span>
                <input id="${this._uid}-cfg-accent" type="color" value="${this._esc(this._config.accent_color)}" />
                ${ACCENT_SWATCHES.map((c) => `<button type="button" class="swatch-btn" data-swatch="${c}" style="background:${c};" title="${c}"></button>`).join('')}
              </div>
            </div>

            <div>
              <div class="drawer-head">
                <span>Dashboard-YAML</span>
                <button type="button" class="copy-btn" id="${this._uid}-copy-yaml">YAML kopieren</button>
              </div>
              <pre class="yaml-box" id="${this._uid}-yaml"></pre>
            </div>
          </div>
        </div>
      </ha-card>
    `;

    this._bindEvents();
    this._renderYaml();
    this._renderUi(this._getRemainingSec());
  }

  _bindEvents() {
    const $ = (id) => this.shadowRoot.getElementById(`${this._uid}-${id}`);

    $('btn-up')?.addEventListener('click', () => this._sendAction('up'));
    $('btn-down')?.addEventListener('click', () => this._sendAction('down'));
    $('btn-stop')?.addEventListener('click', () => this._sendAction('stop'));

    $('gear')?.addEventListener('click', () => {
      this._settingsOpen = !this._settingsOpen;
      $('drawer')?.classList.toggle('open', this._settingsOpen);
      this._renderYaml();
    });

    $('cfg-title')?.addEventListener('input', (e) => {
      this._config.title = e.target.value;
      this._renderUi(this._getRemainingSec());
      this._renderYaml();
    });

    $('cfg-theme')?.addEventListener('change', (e) => {
      this._config.theme = e.target.value;
      this._structKey = '';
      this._syncStructureIfNeeded();
    });

    $('cfg-up')?.addEventListener('input', (e) => {
      this._config.travel_time_up = Math.max(0.5, parseFloat(e.target.value) || 30);
      this._renderUi(this._getRemainingSec());
      this._renderYaml();
    });

    $('cfg-down')?.addEventListener('input', (e) => {
      this._config.travel_time_down = Math.max(0.5, parseFloat(e.target.value) || 30);
      this._renderUi(this._getRemainingSec());
      this._renderYaml();
    });

    $('cfg-accent')?.addEventListener('input', (e) => {
      this._config.accent_color = e.target.value;
      this._renderUi(this._getRemainingSec());
      this._renderYaml();
    });

    this.shadowRoot.querySelectorAll('[data-swatch]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const c = btn.dataset.swatch;
        this._config.accent_color = c;
        const input = $('cfg-accent');
        if (input) input.value = c;
        this._renderUi(this._getRemainingSec());
        this._renderYaml();
      });
    });

    $('copy-yaml')?.addEventListener('click', (e) => {
      const btn = e.currentTarget;
      const yamlText = $('yaml')?.textContent || '';
      try {
        const ta = document.createElement('textarea');
        ta.value = yamlText;
        ta.setAttribute('readonly', '');
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
        btn.textContent = 'Kopiert!';
        setTimeout(() => { btn.textContent = 'YAML kopieren'; }, 1800);
      } catch (_) {
        btn.textContent = 'Fehler';
        setTimeout(() => { btn.textContent = 'YAML kopieren'; }, 1800);
      }
    });
  }

  /* --------------------------------------------------------------------------
     UI Live-Update (Animation, KPIs & Buttons)
     -------------------------------------------------------------------------- */
  _renderUi(remainingSec = 0) {
    const $ = (id) => this.shadowRoot.getElementById(`${this._uid}-${id}`);
    if (!$('blind-rect')) return;

    const rgb = this._hexToRgb(this._config.accent_color);
    const accent = this._rgbCss(rgb);
    const openPct = Math.round((1 - this._closedFrac) * 100);
    const closedPct = Math.round(this._closedFrac * 100);
    const isMoving = this._direction !== 'idle';

    // SVG-Behang
    const h = this._closedFrac * GLASS_HEIGHT;
    $('blind-rect').setAttribute('height', h.toFixed(2));
    $('blind-bar').setAttribute('y', (24 + h - 4).toFixed(2));

    // Richtungspfeil
    $('motion').setAttribute('opacity', isMoving ? '1' : '0');
    const arrow = $('arrow');
    arrow.querySelector('path').setAttribute('stroke', accent);
    arrow.setAttribute('transform', this._direction === 'down'
      ? 'translate(334, 95) rotate(180)'
      : 'translate(334, 95)');

    // Titel, Ambient Glow & Header Badge
    $('title').textContent = this._getDisplayTitle();
    $('glow').style.backgroundColor = accent;
    $('glow').style.opacity = isMoving ? '0.15' : closedPct > 0 ? '0.09' : '0.04';

    const badge = $('badge');
    badge.style.color = isMoving || closedPct > 0 ? accent : 'var(--mrs-muted)';
    badge.style.borderColor = isMoving || closedPct > 0 ? this._rgbCss(rgb, 0.5) : 'var(--mrs-divider)';
    badge.style.background = isMoving || closedPct > 0 ? this._rgbCss(rgb, 0.14) : 'var(--mrs-surface)';

    // Hero-Anzeige & Status-Pill
    const heroPos = $('hero-pos');
    heroPos.innerHTML = `${openPct}<span class="hero-unit">%</span>`;
    heroPos.style.color = isMoving ? accent : 'var(--mrs-text)';

    const statusDot = $('status-dot');
    const statusText = $('status-text');
    const stateObj = this._hass?.states?.[this._config.entity];

    if (stateObj && stateObj.state === 'unavailable') {
      statusText.textContent = 'Nicht verfügbar';
      statusDot.style.background = '#ef4444';
      statusDot.style.boxShadow = 'none';
    } else if (this._direction === 'up') {
      statusText.textContent = 'Fährt hoch';
      statusDot.style.background = accent;
      statusDot.style.boxShadow = `0 0 8px ${this._rgbCss(rgb, 0.8)}`;
    } else if (this._direction === 'down') {
      statusText.textContent = 'Fährt runter';
      statusDot.style.background = accent;
      statusDot.style.boxShadow = `0 0 8px ${this._rgbCss(rgb, 0.8)}`;
    } else if (closedPct >= 100) {
      statusText.textContent = 'Geschlossen';
      statusDot.style.background = '#6b7280';
      statusDot.style.boxShadow = 'none';
    } else if (closedPct <= 0) {
      statusText.textContent = 'Offen';
      statusDot.style.background = '#10b981';
      statusDot.style.boxShadow = '0 0 8px rgba(16, 185, 129, 0.6)';
    } else {
      statusText.textContent = `Gestoppt · ${openPct} % offen`;
      statusDot.style.background = accent;
      statusDot.style.boxShadow = 'none';
    }

    // KPI-Kacheln
    $('kpi-pos').textContent = `${closedPct} %`;
    $('kpi-dot-pos').style.background = closedPct > 0 ? accent : '#6b7280';
    $('kpi-times').textContent = `${this._config.travel_time_up} / ${this._config.travel_time_down} s`;
    $('kpi-rem').textContent = isMoving ? `${remainingSec.toFixed(1)} s` : '–';
    $('kpi-rem-sub').textContent = isMoving ? 'verbleibend' : 'Bereit';
    $('kpi-dot-rem').style.background = isMoving ? accent : '#6b7280';

    // Button-Highlight
    const styleBtn = (el, active) => {
      if (!el) return;
      el.style.borderColor = active ? this._rgbCss(rgb, 0.6) : 'var(--mrs-divider)';
      el.style.background = active ? this._rgbCss(rgb, 0.14) : 'var(--mrs-surface)';
      el.style.color = active ? accent : 'var(--mrs-text)';
      el.style.boxShadow = active ? `0 0 18px -6px ${this._rgbCss(rgb, 0.55)}` : 'none';
    };
    styleBtn($('btn-up'), this._direction === 'up');
    styleBtn($('btn-down'), this._direction === 'down');
    styleBtn($('btn-stop'), false);
  }

  _renderYaml() {
    const el = this.shadowRoot.getElementById(`${this._uid}-yaml`);
    if (!el) return;
    el.textContent = `type: custom:modern-rollo-schalter
entity: ${this._config.entity}
title: "${this._getDisplayTitle()}"
accent_color: "${this._config.accent_color}"
travel_time_up: ${this._config.travel_time_up}
travel_time_down: ${this._config.travel_time_down}
show_stop: ${this._config.show_stop}
theme: ${this._config.theme}`;
  }
}

/* ============================================================================
   HOME ASSISTANT UI CARD EDITOR
   ============================================================================ */
class ModernRolloSchalterEditor extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: 'open' });
    this._config = {};
    this._hass = null;
  }

  setConfig(config) {
    this._config = {
      entity: '',
      title: '',
      accent_color: '#f97316',
      travel_time_up: 30,
      travel_time_down: 30,
      show_stop: true,
      theme: 'auto',
      ...config
    };
    this._render();
  }

  set hass(hass) {
    this._hass = hass;
    const dl = this.shadowRoot?.getElementById('cover-entities');
    if (dl && dl.children.length === 0) this._populateCovers(dl);
  }

  _populateCovers(dl) {
    if (!this._hass?.states) return;
    const covers = Object.keys(this._hass.states).filter((eid) => eid.startsWith('cover.'));
    dl.innerHTML = covers
      .map((eid) => `<option value="${eid}">${this._hass.states[eid].attributes?.friendly_name || eid}</option>`)
      .join('');
  }

  _emit() {
    this.dispatchEvent(new CustomEvent('config-changed', {
      detail: { config: { ...this._config } },
      bubbles: true,
      composed: true
    }));
  }

  _esc(s) {
    return String(s ?? '').replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }

  _render() {
    this.shadowRoot.innerHTML = `
      <style>
        .ed { display: flex; flex-direction: column; gap: 12px; padding: 6px 0; font-family: inherit; }
        .row { display: flex; flex-direction: column; gap: 4px; }
        .grid-2 { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
        .inline { display: flex; align-items: center; justify-content: space-between; }
        label { font-size: 0.82rem; font-weight: 600; color: var(--primary-text-color); }
        input[type="text"], input[type="number"], select {
          padding: 8px 10px; border-radius: 8px; border: 1px solid var(--divider-color, #444);
          background: var(--card-background-color, #1c1c1e); color: var(--primary-text-color, #fff);
          font-size: 0.88rem; width: 100%; box-sizing: border-box;
        }
      </style>
      <datalist id="cover-entities"></datalist>
      <div class="ed">
        <div class="row">
          <label>Rollo-Entität (cover.*)</label>
          <input type="text" id="ed-entity" list="cover-entities" value="${this._esc(this._config.entity)}" placeholder="cover.rollo_kuche" />
        </div>
        <div class="grid-2">
          <div class="row">
            <label>Titel (optional)</label>
            <input type="text" id="ed-title" value="${this._esc(this._config.title)}" placeholder="Rollo Küche" />
          </div>
          <div class="row">
            <label>Theme</label>
            <select id="ed-theme">
              <option value="auto" ${this._config.theme === 'auto' ? 'selected' : ''}>Auto (HA-Theme)</option>
              <option value="dark" ${this._config.theme === 'dark' ? 'selected' : ''}>Dark Mode</option>
              <option value="light" ${this._config.theme === 'light' ? 'selected' : ''}>Light Mode</option>
            </select>
          </div>
        </div>
        <div class="grid-2">
          <div class="row">
            <label>Fahrzeit Rauf (Sekunden)</label>
            <input type="number" step="0.5" min="0.5" max="300" id="ed-up" value="${this._config.travel_time_up}" />
          </div>
          <div class="row">
            <label>Fahrzeit Runter (Sekunden)</label>
            <input type="number" step="0.5" min="0.5" max="300" id="ed-down" value="${this._config.travel_time_down}" />
          </div>
        </div>
        <div class="inline">
          <label>Akzentfarbe</label>
          <input type="color" id="ed-accent" value="${this._esc(this._config.accent_color)}" />
        </div>
        <div class="inline">
          <label>Stopp-Taste anzeigen</label>
          <input type="checkbox" id="ed-stop" ${this._config.show_stop !== false ? 'checked' : ''} />
        </div>
      </div>
    `;

    this._populateCovers(this.shadowRoot.getElementById('cover-entities'));

    const bind = (id, key, transform = (v) => v, ev = 'input') => {
      this.shadowRoot.getElementById(id).addEventListener(ev, (e) => {
        this._config = { ...this._config, [key]: transform(e.target) };
        this._emit();
      });
    };

    bind('ed-entity', 'entity', (t) => t.value.trim(), 'change');
    bind('ed-title', 'title', (t) => t.value);
    bind('ed-theme', 'theme', (t) => t.value, 'change');
    bind('ed-up', 'travel_time_up', (t) => Math.max(0.5, parseFloat(t.value) || 30));
    bind('ed-down', 'travel_time_down', (t) => Math.max(0.5, parseFloat(t.value) || 30));
    bind('ed-accent', 'accent_color', (t) => t.value);
    bind('ed-stop', 'show_stop', (t) => t.checked, 'change');
  }
}

if (!customElements.get('modern-rollo-schalter')) {
  customElements.define('modern-rollo-schalter', ModernRolloSchalter);
}
if (!customElements.get('modern-rollo-schalter-editor')) {
  customElements.define('modern-rollo-schalter-editor', ModernRolloSchalterEditor);
}

window.customCards = window.customCards || [];
window.customCards.push({
  type: 'modern-rollo-schalter',
  name: 'Modern Rollo-Schalter',
  description: 'Animierte Rollo-Karte im einheitlichen Modern-Design mit manueller Fahrzeit, Restzeit-Anzeige und Dark/Light-Support.'
});