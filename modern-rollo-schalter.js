/**
 * Modern Rollo-Schalter for Home Assistant (v1.1)
 * Design-System passend zur modern-temp-card, modern-mehrfach-dimm-schalter & modern-mehrfach-schalter:
 * - Steuert genau ein Rollo (cover.*) mit "Rauf", "Runter" und optional "Stopp" (reine SVG-Icons)
 * - Sendet ausschließlich cover.open_cover, cover.close_cover, cover.stop_cover (keine Auto-Abschaltung)
 * - Zeitgenaue Rollo-Animation anhand travel_time_down / travel_time_up (Sekunden, auch Dezimal)
 * - Reload-sicher nach F5 über gespeicherten Startzeitpunkt (localStorage) + last_changed-Fallback
 * - Stopp hält den Behang ohne Springen exakt an der aktuellen Position an
 * - Animierte SVG-Wetter-Aussicht im Fenster (weather.* + optional sun.sun Nacht-Erkennung)
 * - Dark- & Light-Mode, Ambient-Glow, Zahnrad-Schnellmenü, YAML-Export & visueller UI-Editor
 */

const MRS_ACCENT_SWATCHES = [
  '#f97316', // Orange (Standard)
  '#10b981', // Smaragd
  '#3b82f6', // Blau
  '#f59e0b', // Bernstein
  '#8b5cf6', // Violett
  '#06b6d4'  // Cyan
];

const MRS_WEATHER_LABELS = {
  'sunny': 'Sonnig',
  'clear-night': 'Klare Nacht',
  'partlycloudy': 'Leicht bewölkt',
  'cloudy': 'Bewölkt',
  'rainy': 'Regen',
  'pouring': 'Starkregen',
  'lightning': 'Gewitter',
  'lightning-rainy': 'Gewitter & Regen',
  'snowy': 'Schnee',
  'snowy-rainy': 'Schneeregen',
  'hail': 'Hagel',
  'fog': 'Nebel',
  'windy': 'Windig',
  'windy-variant': 'Windig & bewölkt',
  'exceptional': 'Unwetter'
};

class ModernRolloSchalter extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: 'open' });
    this._config = {};
    this._hass = null;
    this._settingsOpen = false;
    this._structKey = '';
    this._uid = 'mrs-' + Math.random().toString(36).slice(2, 9);

    // Animations- & Positionsstatus (0 = oben/offen, 100 = unten/geschlossen)
    this._position = 0;
    this._direction = 'idle'; // 'idle' | 'opening' | 'closing'
    this._animFrame = null;
    this._lastStateSig = '';
    this._lastWeatherKey = '';
  }

  static getStubConfig(hass) {
    let defaultCover = '';
    let defaultWeather = '';
    if (hass && hass.states) {
      defaultCover = Object.keys(hass.states).find((eid) => eid.startsWith('cover.')) || '';
      defaultWeather = Object.keys(hass.states).find((eid) => eid.startsWith('weather.')) || '';
    }
    return {
      entity: defaultCover || 'cover.rollo_kuche',
      title: 'Küche',
      subtitle: 'Rollo Ostseite',
      accent_color: '#f97316',
      travel_time_down: 30,
      travel_time_up: 30,
      show_stop: true,
      weather_entity: defaultWeather || '',
      use_sun: true
    };
  }

  static getConfigElement() {
    return document.createElement('modern-rollo-schalter-editor');
  }

  setConfig(config) {
    if (!config || !config.entity) {
      throw new Error('Bitte eine Rollo-Entität (entity: cover.*) angeben.');
    }

    const downRaw = Number(config.travel_time_down);
    const upRaw = Number(config.travel_time_up);

    this._config = {
      entity: String(config.entity).trim(),
      name: config.name ? String(config.name).trim() : '',
      title: config.title ? String(config.title).trim() : '',
      subtitle: config.subtitle !== undefined ? String(config.subtitle).trim() : '',
      icon: config.icon ? String(config.icon).trim() : '',
      accent_color: config.accent_color || '#f97316',
      travel_time_down: Number.isFinite(downRaw) && downRaw > 0 ? downRaw : 30,
      travel_time_up: Number.isFinite(upRaw) && upRaw > 0 ? upRaw : 30,
      show_stop: config.show_stop !== false,
      weather_entity: config.weather_entity ? String(config.weather_entity).trim() : '',
      use_sun: config.use_sun !== false
    };

    const nextStructKey = JSON.stringify({
      entity: this._config.entity,
      show_stop: this._config.show_stop,
      weather_entity: this._config.weather_entity
    });

    if (nextStructKey !== this._structKey) {
      this._structKey = nextStructKey;
      this._lastWeatherKey = '';
      this._renderSkeleton();
      this._restorePersistedState();
    }

    this._applyThemeColors();
    if (this._hass) {
      this._syncFromHass();
      this._updateWeatherScene();
    } else {
      this._updateWeatherScene();
    }
    this._renderPosition();
  }

  set hass(hass) {
    this._hass = hass;
    if (!this._config.entity || !this._structKey) return;
    this._syncFromHass();
    this._updateWeatherScene();
  }

  connectedCallback() {
    if (this._direction !== 'idle' && !this._animFrame) {
      this._startAnimationLoop();
    }
  }

  disconnectedCallback() {
    this._stopAnimationLoop();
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

  _storageKey() {
    return `mrs_state_v1_${this._config.entity}`;
  }

  _saveState(data) {
    try {
      localStorage.setItem(this._storageKey(), JSON.stringify(data));
    } catch (_) {}
  }

  _loadSavedState() {
    try {
      const raw = localStorage.getItem(this._storageKey());
      return raw ? JSON.parse(raw) : null;
    } catch (_) {
      return null;
    }
  }

  _restorePersistedState() {
    const saved = this._loadSavedState();
    if (!saved) {
      this._position = 0;
      this._direction = 'idle';
      return;
    }

    const pos = Number(saved.position);
    if (Number.isFinite(pos)) {
      this._position = Math.max(0, Math.min(100, pos));
    }

    if (saved.direction === 'opening' || saved.direction === 'closing') {
      const startTs = Number(saved.startTs) || Date.now();
      const startPos = Number.isFinite(Number(saved.startPos)) ? Number(saved.startPos) : this._position;
      const durationMs = Math.max(100, Number(saved.durationMs) || 30000);
      const elapsed = Math.max(0, Date.now() - startTs);
      const progress = Math.min(1, elapsed / durationMs);

      if (saved.direction === 'closing') {
        this._position = startPos + (100 - startPos) * progress;
      } else {
        this._position = startPos * (1 - progress);
      }

      if (progress < 1) {
        this._direction = saved.direction;
        this._startAnimationLoop();
      } else {
        this._direction = 'idle';
        this._position = saved.direction === 'closing' ? 100 : 0;
        this._saveState({ direction: 'idle', position: this._position, startPos: this._position, startTs: Date.now(), durationMs: 0 });
      }
    } else {
      this._direction = 'idle';
    }
  }

  _esc(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  _hexToRgb(hex) {
    const clean = String(hex || '#f97316').replace('#', '');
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

  _applyThemeColors() {
    const rgb = this._hexToRgb(this._config.accent_color);
    this.style.setProperty('--mrs-accent', this._rgbCss(rgb));
    this.style.setProperty('--mrs-accent-soft', this._rgbCss(rgb, 0.14));
    this.style.setProperty('--mrs-accent-border', this._rgbCss(rgb, 0.45));
  }

  _getCurrentPositionFromSaved() {
    const saved = this._loadSavedState();
    if (!saved || (saved.direction !== 'opening' && saved.direction !== 'closing')) {
      return this._position;
    }
    const startTs = Number(saved.startTs) || Date.now();
    const startPos = Number.isFinite(Number(saved.startPos)) ? Number(saved.startPos) : this._position;
    const durationMs = Math.max(100, Number(saved.durationMs) || 30000);
    const elapsed = Math.max(0, Date.now() - startTs);
    const progress = Math.min(1, elapsed / durationMs);

    return saved.direction === 'closing'
      ? startPos + (100 - startPos) * progress
      : startPos * (1 - progress);
  }

  _startMove(direction) {
    const currentPos = this._getCurrentPositionFromSaved();
    this._position = Math.max(0, Math.min(100, currentPos));
    this._direction = direction;

    const totalSec = direction === 'closing' ? this._config.travel_time_down : this._config.travel_time_up;
    const remainingFraction = direction === 'closing'
      ? Math.max(0, (100 - this._position) / 100)
      : Math.max(0, this._position / 100);

    // Dauer nur beim Start berechnen – bei 0% Restweg kurze Sicherheitsdauer vermeiden
    const durationMs = Math.max(50, totalSec * 1000 * (remainingFraction > 0.005 ? remainingFraction : 1));
    const effectiveStartPos = remainingFraction > 0.005
      ? this._position
      : (direction === 'closing' ? 0 : 100);

    this._position = effectiveStartPos;
    this._saveState({
      direction,
      startPos: effectiveStartPos,
      position: effectiveStartPos,
      startTs: Date.now(),
      durationMs
    });

    this._startAnimationLoop();
    this._renderPosition();
  }

  _stopMove(save = true) {
    const frozenPos = Math.max(0, Math.min(100, this._getCurrentPositionFromSaved()));
    this._stopAnimationLoop();
    this._position = frozenPos;
    this._direction = 'idle';
    if (save) {
      this._saveState({
        direction: 'idle',
        startPos: frozenPos,
        position: frozenPos,
        startTs: Date.now(),
        durationMs: 0
      });
    }
    this._renderPosition();
  }

  _startAnimationLoop() {
    this._stopAnimationLoop();
    const tick = () => {
      const saved = this._loadSavedState();
      if (!saved || (saved.direction !== 'opening' && saved.direction !== 'closing')) {
        this._direction = 'idle';
        this._animFrame = null;
        this._renderPosition();
        return;
      }

      const startTs = Number(saved.startTs) || Date.now();
      const startPos = Number.isFinite(Number(saved.startPos)) ? Number(saved.startPos) : this._position;
      const durationMs = Math.max(50, Number(saved.durationMs) || 30000);
      const elapsed = Math.max(0, Date.now() - startTs);
      const progress = Math.min(1, elapsed / durationMs);

      this._position = saved.direction === 'closing'
        ? startPos + (100 - startPos) * progress
        : startPos * (1 - progress);

      this._renderPosition();

      if (progress < 1) {
        this._animFrame = requestAnimationFrame(tick);
      } else {
        this._direction = 'idle';
        this._position = saved.direction === 'closing' ? 100 : 0;
        this._saveState({
          direction: 'idle',
          startPos: this._position,
          position: this._position,
          startTs: Date.now(),
          durationMs: 0
        });
        this._animFrame = null;
        this._renderPosition();
      }
    };
    this._animFrame = requestAnimationFrame(tick);
  }

  _stopAnimationLoop() {
    if (this._animFrame) {
      cancelAnimationFrame(this._animFrame);
      this._animFrame = null;
    }
  }

  _syncFromHass() {
    if (!this._hass) return;
    const stateObj = this._hass.states?.[this._config.entity];
    if (!stateObj) return;

    const titleEl = this.shadowRoot.getElementById(`${this._uid}-title`);
    const subEl = this.shadowRoot.getElementById(`${this._uid}-subtitle`);
    const displayTitle = this._config.title || this._config.name || stateObj.attributes?.friendly_name || this._config.entity;
    if (titleEl) titleEl.textContent = displayTitle;
    if (subEl && this._config.subtitle) subEl.textContent = this._config.subtitle;

    const state = stateObj.state;
    const lastChanged = stateObj.last_changed || '';
    const sig = `${state}|${lastChanged}`;

    // Nur bei echter Zustandsänderung reagieren (Dauer nicht bei jedem Update neu setzen)
    if (sig !== this._lastStateSig) {
      const isInitial = this._lastStateSig === '';
      this._lastStateSig = sig;
      const saved = this._loadSavedState();

      if (state === 'opening' || state === 'closing') {
        if (!isInitial || !saved || saved.direction !== state) {
          const lcTs = lastChanged ? new Date(lastChanged).getTime() : Date.now();
          const totalSec = state === 'closing' ? this._config.travel_time_down : this._config.travel_time_up;
          const durationMs = Math.max(100, totalSec * 1000);
          const startPos = state === 'closing' ? 0 : 100;
          const elapsed = Math.max(0, Date.now() - lcTs);
          if (elapsed < durationMs) {
            this._direction = state;
            this._saveState({
              direction: state,
              startPos,
              position: startPos,
              startTs: lcTs,
              durationMs
            });
            this._startAnimationLoop();
          } else {
            this._direction = 'idle';
            this._position = state === 'closing' ? 100 : 0;
          }
        }
      } else if (state === 'open') {
        if (!isInitial && this._direction !== 'idle') {
          this._position = 0;
          this._direction = 'idle';
          this._stopAnimationLoop();
        } else if (isInitial && this._direction === 'idle') {
          this._position = saved?.position !== undefined ? Number(saved.position) : 0;
        }
      } else if (state === 'closed') {
        if (!isInitial && this._direction !== 'idle') {
          this._position = 100;
          this._direction = 'idle';
          this._stopAnimationLoop();
        } else if (isInitial && this._direction === 'idle') {
          this._position = 100;
        }
      }

      if (typeof stateObj.attributes?.current_position === 'number' && this._direction === 'idle') {
        // Home Assistant: 100 = offen, 0 = geschlossen -> intern invertiert (0 = oben, 100 = unten)
        this._position = Math.max(0, Math.min(100, 100 - stateObj.attributes.current_position));
      }
    }

    this._renderPosition();
  }

  _sendCommand(cmd) {
    if (!this._hass || !this._config.entity) return;
    if (cmd === 'open') {
      this._startMove('opening');
      this._hass.callService('cover', 'open_cover', { entity_id: this._config.entity });
    } else if (cmd === 'close') {
      this._startMove('closing');
      this._hass.callService('cover', 'close_cover', { entity_id: this._config.entity });
    } else if (cmd === 'stop') {
      this._stopMove(true);
      this._hass.callService('cover', 'stop_cover', { entity_id: this._config.entity });
    }
  }

  _getWeatherContext() {
    const weatherEntity = this._config.weather_entity;
    const weatherObj = weatherEntity && this._hass?.states?.[weatherEntity];
    const sunObj = this._config.use_sun && this._hass?.states?.['sun.sun'];
    const isNight = Boolean(sunObj && sunObj.state === 'below_horizon');

    if (!weatherObj) {
      return {
        condition: isNight ? 'clear-night' : 'sunny',
        isNight,
        temp: null,
        label: ''
      };
    }

    let condition = String(weatherObj.state || 'sunny').toLowerCase();
    if (condition === 'unavailable' || condition === 'unknown') {
      condition = isNight ? 'clear-night' : 'sunny';
    }
    if (condition === 'clear-night') {
      return {
        condition: 'clear-night',
        isNight: true,
        temp: typeof weatherObj.attributes?.temperature === 'number' ? weatherObj.attributes.temperature : null,
        label: MRS_WEATHER_LABELS[condition] || 'Klare Nacht'
      };
    }
    if (isNight && condition === 'sunny') {
      condition = 'clear-night';
    }

    return {
      condition,
      isNight: isNight || condition === 'clear-night',
      temp: typeof weatherObj.attributes?.temperature === 'number' ? weatherObj.attributes.temperature : null,
      label: MRS_WEATHER_LABELS[condition] || condition
    };
  }

  _buildWeatherSvg(condition, isNight) {
    const u = this._uid;
    const isCloudy = ['partlycloudy', 'cloudy', 'rainy', 'pouring', 'lightning', 'lightning-rainy', 'snowy', 'snowy-rainy', 'hail', 'windy-variant', 'exceptional'].includes(condition);
    const isHeavyCloud = ['cloudy', 'rainy', 'pouring', 'lightning', 'lightning-rainy', 'snowy-rainy', 'hail', 'exceptional'].includes(condition);
    const hasSun = ['sunny', 'partlycloudy', 'windy'].includes(condition) && !isNight;
    const hasMoon = isNight && !['pouring', 'lightning', 'lightning-rainy'].includes(condition);
    const hasStars = isNight && ['clear-night', 'partlycloudy', 'windy', 'fog'].includes(condition);
    const hasRain = ['rainy', 'pouring', 'lightning-rainy', 'snowy-rainy', 'exceptional'].includes(condition);
    const isPouring = ['pouring', 'lightning-rainy', 'exceptional'].includes(condition);
    const hasLightning = ['lightning', 'lightning-rainy', 'exceptional'].includes(condition);
    const hasSnow = ['snowy', 'snowy-rainy', 'hail'].includes(condition);
    const hasFog = condition === 'fog';
    const hasWind = ['windy', 'windy-variant'].includes(condition);

    let skyTop = '#38bdf8';
    let skyMid = '#7dd3fc';
    let skyBot = '#e0f2fe';

    if (isNight) {
      skyTop = '#090d1a';
      skyMid = '#131d38';
      skyBot = '#223154';
    } else if (hasLightning || isPouring) {
      skyTop = '#1f2937';
      skyMid = '#374151';
      skyBot = '#4b5563';
    } else if (condition === 'rainy' || condition === 'snowy-rainy' || condition === 'hail') {
      skyTop = '#334155';
      skyMid = '#475569';
      skyBot = '#94a3b8';
    } else if (condition === 'cloudy' || condition === 'windy-variant') {
      skyTop = '#64748b';
      skyMid = '#94a3b8';
      skyBot = '#cbd5e1';
    } else if (hasFog) {
      skyTop = '#94a3b8';
      skyMid = '#cbd5e1';
      skyBot = '#e2e8f0';
    } else if (condition === 'snowy') {
      skyTop = '#60a5fa';
      skyMid = '#bfdbfe';
      skyBot = '#f1f5f9';
    } else if (condition === 'partlycloudy' || condition === 'windy') {
      skyTop = '#0ea5e9';
      skyMid = '#7dd3fc';
      skyBot = '#dbeafe';
    }

    const starsSvg = hasStars
      ? `
        <g class="wx-stars">
          <circle cx="38" cy="24" r="1.1" fill="#ffffff" class="wx-twinkle t1" />
          <circle cx="72" cy="18" r="1.3" fill="#fef08a" class="wx-twinkle t2" />
          <circle cx="118" cy="30" r="1.0" fill="#ffffff" class="wx-twinkle t3" />
          <circle cx="152" cy="20" r="1.2" fill="#e0f2fe" class="wx-twinkle t1" />
          <circle cx="94" cy="48" r="0.9" fill="#ffffff" class="wx-twinkle t2" />
          <circle cx="48" cy="64" r="0.9" fill="#e0f2fe" class="wx-twinkle t3" />
          <circle cx="212" cy="26" r="1.1" fill="#ffffff" class="wx-twinkle t2" />
        </g>
      `
      : '';

    const sunSvg = hasSun
      ? `
        <g class="wx-sun" transform="translate(${condition === 'partlycloudy' ? 192 : 198}, 42)">
          <circle r="30" fill="#fde047" opacity="0.22" class="wx-sun-pulse" />
          <circle r="21" fill="#facc15" opacity="0.34" />
          <circle r="14" fill="url(#${u}-sun-grad)" />
        </g>
      `
      : '';

    const moonSvg = hasMoon
      ? `
        <g transform="translate(196, 40)">
          <circle r="22" fill="#fef08a" opacity="0.14" />
          <path d="M 3 -14 A 14 14 0 1 0 14 6 A 11 11 0 1 1 3 -14 Z" fill="#fef9c3" />
        </g>
      `
      : '';

    const cloudColorA = isNight
      ? (isHeavyCloud ? '#334155' : '#475569')
      : (isHeavyCloud ? '#cbd5e1' : '#f8fafc');
    const cloudColorB = isNight
      ? '#1e293b'
      : (hasLightning || isPouring ? '#64748b' : '#e2e8f0');

    const cloudsSvg = isCloudy
      ? `
        <g class="wx-cloud wx-cloud-1" opacity="${isHeavyCloud ? '0.96' : '0.88'}">
          <path d="M 28 60 H 126 A 14 14 0 0 0 124 32 A 22 22 0 0 0 82 26 A 17 17 0 0 0 50 34 A 13 13 0 0 0 28 60 Z" fill="${cloudColorA}" />
        </g>
        <g class="wx-cloud wx-cloud-2" opacity="${isHeavyCloud ? '0.92' : '0.72'}">
          <path d="M 118 74 H 236 A 16 16 0 0 0 232 42 A 25 25 0 0 0 184 36 A 18 18 0 0 0 146 44 A 15 15 0 0 0 118 74 Z" fill="${cloudColorB}" />
        </g>
      `
      : '';

    const rainDrops = [];
    if (hasRain) {
      const count = isPouring ? 20 : 12;
      for (let i = 0; i < count; i++) {
        const x = 18 + ((i * 29) % 225);
        const y = 30 + ((i * 19) % 90);
        const delay = ((i * 0.13) % 1.1).toFixed(2);
        const dur = isPouring ? '0.52s' : '0.82s';
        rainDrops.push(
          `<line x1="${x}" y1="${y}" x2="${x - 5}" y2="${y + (isPouring ? 15 : 10)}" stroke="#bae6fd" stroke-width="${isPouring ? '1.8' : '1.4'}" stroke-linecap="round" opacity="0.82" class="wx-rain" style="animation-duration:${dur}; animation-delay:-${delay}s;" />`
        );
      }
    }

    const snowFlakes = [];
    if (hasSnow) {
      for (let i = 0; i < 16; i++) {
        const x = 16 + ((i * 31) % 228);
        const y = 20 + ((i * 23) % 110);
        const r = i % 3 === 0 ? 2.8 : 1.9;
        const delay = ((i * 0.27) % 3.2).toFixed(2);
        const dur = (2.8 + (i % 4) * 0.5).toFixed(2);
        snowFlakes.push(
          `<circle cx="${x}" cy="${y}" r="${r}" fill="#ffffff" opacity="0.92" class="wx-snow" style="animation-duration:${dur}s; animation-delay:-${delay}s;" />`
        );
      }
    }

    const lightningSvg = hasLightning
      ? `
        <rect x="0" y="0" width="260" height="170" fill="#fef9c3" class="wx-flash" opacity="0" />
        <polygon points="146,66 132,102 146,102 136,136 168,94 152,94 164,66" fill="#fde047" class="wx-bolt" opacity="0" />
      `
      : '';

    const fogSvg = hasFog
      ? `
        <g opacity="0.72">
          <rect x="-30" y="56" width="260" height="18" rx="9" fill="#f8fafc" class="wx-fog wx-fog-1" />
          <rect x="10" y="88" width="260" height="20" rx="10" fill="#f1f5f9" class="wx-fog wx-fog-2" />
          <rect x="-20" y="122" width="270" height="22" rx="11" fill="#e2e8f0" class="wx-fog wx-fog-1" />
        </g>
      `
      : '';

    const windSvg = hasWind
      ? `
        <g fill="none" stroke="${isNight ? 'rgba(226,232,240,0.45)' : 'rgba(255,255,255,0.68)'}" stroke-width="2" stroke-linecap="round">
          <path d="M 10 64 Q 70 54, 130 64 T 240 60" class="wx-wind" />
          <path d="M -10 100 Q 55 90, 118 100 T 230 96" class="wx-wind wx-wind-2" />
        </g>
      `
      : '';

    const hillFillA = isNight ? '#111827' : (hasLightning || isPouring ? '#1f2937' : '#334155');
    const hillFillB = isNight ? '#0b1220' : (condition === 'snowy' ? '#e2e8f0' : '#475569');

    return `
      <defs>
        <linearGradient id="${u}-sky" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="${skyTop}" />
          <stop offset="58%" stop-color="${skyMid}" />
          <stop offset="100%" stop-color="${skyBot}" />
        </linearGradient>
        <radialGradient id="${u}-sun-grad" cx="50%" cy="50%" r="50%">
          <stop offset="0%" stop-color="#fef9c3" />
          <stop offset="100%" stop-color="#facc15" />
        </radialGradient>
      </defs>
      <rect x="0" y="0" width="260" height="170" fill="url(#${u}-sky)" />
      ${starsSvg}
      ${sunSvg}
      ${moonSvg}
      ${cloudsSvg}
      ${lightningSvg}
      ${rainDrops.join('')}
      ${snowFlakes.join('')}
      ${windSvg}
      <path d="M 0 142 Q 68 124, 140 138 T 260 132 L 260 170 L 0 170 Z" fill="${hillFillA}" opacity="0.52" />
      <path d="M 0 154 Q 90 138, 175 150 T 260 146 L 260 170 L 0 170 Z" fill="${hillFillB}" opacity="0.7" />
      ${fogSvg}
    `;
  }

  _updateWeatherScene() {
    const group = this.shadowRoot.getElementById(`${this._uid}-weather-layer`);
    const badge = this.shadowRoot.getElementById(`${this._uid}-wx-badge`);
    if (!group) return;

    const ctx = this._getWeatherContext();
    const key = `${ctx.condition}|${ctx.isNight}|${ctx.temp ?? ''}`;
    if (key !== this._lastWeatherKey) {
      this._lastWeatherKey = key;
      group.innerHTML = this._buildWeatherSvg(ctx.condition, ctx.isNight);
    }

    if (badge) {
      if (ctx.label) {
        const tempTxt = ctx.temp !== null ? ` · ${ctx.temp.toFixed(1).replace('.', ',')} °C` : '';
        badge.textContent = `${ctx.label}${tempTxt}`;
        badge.style.display = 'inline-flex';
      } else {
        badge.style.display = 'none';
      }
    }
  }

  _renderSkeleton() {
    const u = this._uid;
    const stopBtnHtml = this._config.show_stop
      ? `
        <button class="ctrl-btn stop-btn" id="${u}-btn-stop" title="Stopp">
          <svg width="19" height="19" viewBox="0 0 24 24" fill="currentColor">
            <rect x="6" y="6" width="12" height="12" rx="2.5"></rect>
          </svg>
          <span>Stopp</span>
        </button>
      `
      : '';

    this.shadowRoot.innerHTML = `
      <style>
        :host {
          display: block;
          --mrs-bg: var(--ha-card-background, var(--card-background-color, #18191c));
          --mrs-surface: var(--secondary-background-color, rgba(255, 255, 255, 0.04));
          --mrs-surface-hover: rgba(127, 127, 127, 0.16);
          --mrs-border: var(--divider-color, rgba(255, 255, 255, 0.09));
          --mrs-text: var(--primary-text-color, #f3f4f6);
          --mrs-muted: var(--secondary-text-color, #9ca3af);
          --mrs-radius: var(--ha-card-border-radius, 18px);
          --mrs-accent: #f97316;
          --mrs-accent-soft: rgba(249, 115, 22, 0.14);
          --mrs-accent-border: rgba(249, 115, 22, 0.45);
        }

        ha-card {
          background: var(--mrs-bg);
          color: var(--mrs-text);
          border-radius: var(--mrs-radius);
          border: 1px solid var(--mrs-border);
          padding: 20px 22px 18px 22px;
          box-sizing: border-box;
          font-family: var(--paper-font-body1_-_font-family, system-ui, -apple-system, sans-serif);
          position: relative;
          overflow: hidden;
        }

        .ambient-glow {
          position: absolute;
          top: -70px;
          left: -50px;
          width: 260px;
          height: 200px;
          border-radius: 50%;
          background: var(--mrs-accent);
          opacity: 0.10;
          filter: blur(58px);
          pointer-events: none;
          transition: background 0.35s ease, opacity 0.35s ease;
        }

        .top-row {
          position: relative;
          display: flex;
          justify-content: space-between;
          align-items: center;
          gap: 12px;
        }

        .identity {
          display: flex;
          align-items: center;
          gap: 13px;
          min-width: 0;
        }

        .icon-badge {
          width: 42px;
          height: 42px;
          border-radius: 12px;
          display: flex;
          align-items: center;
          justify-content: center;
          background: var(--mrs-accent-soft);
          border: 1px solid var(--mrs-accent-border);
          color: var(--mrs-accent);
          flex-shrink: 0;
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
          color: var(--mrs-text);
          white-space: nowrap;
          overflow: hidden;
          text-overflow: ellipsis;
        }

        .card-subtitle {
          font-size: 0.77rem;
          color: var(--mrs-muted);
          white-space: nowrap;
          overflow: hidden;
          text-overflow: ellipsis;
        }

        .gear-btn {
          appearance: none;
          border: 1px solid var(--mrs-border);
          background: var(--mrs-surface);
          color: var(--mrs-muted);
          width: 32px;
          height: 32px;
          border-radius: 10px;
          display: inline-flex;
          align-items: center;
          justify-content: center;
          cursor: pointer;
          flex-shrink: 0;
          transition: all 0.2s ease;
        }

        .gear-btn:hover,
        .gear-btn.active {
          color: var(--mrs-text);
          border-color: var(--mrs-accent);
        }

        .status-row {
          position: relative;
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 12px;
          margin-top: 14px;
          flex-wrap: wrap;
        }

        .status-pill {
          display: inline-flex;
          align-items: center;
          gap: 7px;
          padding: 5px 12px;
          border-radius: 999px;
          background: var(--mrs-surface);
          border: 1px solid var(--mrs-border);
          font-size: 0.77rem;
          font-weight: 600;
          color: var(--mrs-text);
        }

        .status-dot {
          width: 7px;
          height: 7px;
          border-radius: 50%;
          background: var(--mrs-accent);
        }

        .wx-badge {
          display: none;
          align-items: center;
          padding: 4px 10px;
          border-radius: 999px;
          background: var(--mrs-surface);
          border: 1px solid var(--mrs-border);
          font-size: 0.73rem;
          color: var(--mrs-muted);
          font-variant-numeric: tabular-nums;
        }

        .stage-grid {
          position: relative;
          display: grid;
          grid-template-columns: minmax(175px, 1.15fr) minmax(130px, 0.85fr);
          gap: 16px;
          margin-top: 16px;
          align-items: stretch;
        }

        @media (max-width: 460px) {
          .stage-grid {
            grid-template-columns: 1fr;
          }
        }

        .window-frame {
          background: var(--mrs-surface);
          border: 1px solid var(--mrs-border);
          border-radius: 16px;
          padding: 12px;
          display: flex;
          flex-direction: column;
          justify-content: center;
          align-items: center;
          gap: 8px;
        }

        .window-svg {
          width: 100%;
          max-width: 280px;
          height: auto;
          display: block;
          border-radius: 10px;
          overflow: hidden;
        }

        .time-meta {
          display: flex;
          justify-content: space-between;
          width: 100%;
          font-size: 0.72rem;
          color: var(--mrs-muted);
          font-variant-numeric: tabular-nums;
        }

        .btn-col {
          display: flex;
          flex-direction: column;
          gap: 10px;
          justify-content: center;
        }

        .ctrl-btn {
          appearance: none;
          border: 1px solid var(--mrs-border);
          background: var(--mrs-surface);
          color: var(--mrs-text);
          border-radius: 14px;
          padding: 15px 14px;
          display: flex;
          align-items: center;
          justify-content: center;
          gap: 9px;
          font-size: 0.96rem;
          font-weight: 600;
          cursor: pointer;
          flex: 1;
          transition: all 0.18s ease;
        }

        .ctrl-btn:hover {
          background: var(--mrs-surface-hover);
          border-color: var(--mrs-accent-border);
        }

        .ctrl-btn:active {
          transform: scale(0.98);
        }

        .ctrl-btn.active {
          background: var(--mrs-accent-soft);
          border-color: var(--mrs-accent);
          color: var(--mrs-accent);
          box-shadow: 0 0 18px var(--mrs-accent-soft);
        }

        .ctrl-btn.stop-btn {
          flex: 0.78;
          font-size: 0.88rem;
          color: var(--mrs-muted);
        }

        .ctrl-btn.stop-btn:hover {
          color: var(--mrs-text);
        }

        .settings-panel {
          display: none;
          position: relative;
          margin-top: 14px;
          padding: 12px;
          border-radius: 12px;
          background: var(--mrs-surface);
          border: 1px solid var(--mrs-border);
        }

        .settings-panel.open {
          display: block;
        }

        .settings-title {
          font-size: 0.8rem;
          font-weight: 600;
          margin-bottom: 10px;
        }

        .settings-grid {
          display: flex;
          flex-wrap: wrap;
          gap: 10px 14px;
          align-items: center;
          font-size: 0.78rem;
          color: var(--mrs-muted);
        }

        .swatches {
          display: inline-flex;
          gap: 6px;
        }

        .swatch-btn {
          width: 19px;
          height: 19px;
          border-radius: 50%;
          border: 2px solid rgba(127, 127, 127, 0.35);
          cursor: pointer;
          padding: 0;
        }

        .mini-btn {
          margin-top: 10px;
          background: var(--mrs-accent);
          border: none;
          color: #ffffff;
          border-radius: 8px;
          padding: 6px 12px;
          font-size: 0.76rem;
          font-weight: 600;
          cursor: pointer;
        }

        /* Wetter-Animationen im SVG */
        @keyframes wxTwinkle {
          0%, 100% { opacity: 0.25; }
          50% { opacity: 1; }
        }
        .wx-twinkle { animation: wxTwinkle 2.8s ease-in-out infinite; }
        .wx-twinkle.t2 { animation-delay: -1.1s; animation-duration: 3.4s; }
        .wx-twinkle.t3 { animation-delay: -2.0s; animation-duration: 2.3s; }

        @keyframes wxSunPulse {
          0%, 100% { transform: scale(1); opacity: 0.20; }
          50% { transform: scale(1.16); opacity: 0.34; }
        }
        .wx-sun-pulse { animation: wxSunPulse 4.2s ease-in-out infinite; transform-origin: center; }

        @keyframes wxCloudDrift {
          0%, 100% { transform: translateX(-6px); }
          50% { transform: translateX(8px); }
        }
        .wx-cloud-1 { animation: wxCloudDrift 11s ease-in-out infinite; }
        .wx-cloud-2 { animation: wxCloudDrift 15s ease-in-out infinite reverse; }

        @keyframes wxRainFall {
          0% { transform: translate(0, -18px); opacity: 0; }
          15% { opacity: 0.85; }
          100% { transform: translate(-18px, 68px); opacity: 0; }
        }
        .wx-rain { animation: wxRainFall 0.75s linear infinite; }

        @keyframes wxSnowFall {
          0% { transform: translate(0, -16px); opacity: 0; }
          15% { opacity: 0.95; }
          50% { transform: translate(7px, 34px); }
          100% { transform: translate(-5px, 78px); opacity: 0; }
        }
        .wx-snow { animation: wxSnowFall 3.2s ease-in-out infinite; }

        @keyframes wxLightning {
          0%, 84%, 88%, 100% { opacity: 0; }
          85%, 87% { opacity: 0.85; }
          86% { opacity: 0.1; }
        }
        .wx-flash { animation: wxLightning 5.2s infinite; }
        .wx-bolt { animation: wxLightning 5.2s infinite; }

        @keyframes wxFogDrift {
          0%, 100% { transform: translateX(-14px); }
          50% { transform: translateX(18px); }
        }
        .wx-fog-1 { animation: wxFogDrift 14s ease-in-out infinite; }
        .wx-fog-2 { animation: wxFogDrift 18s ease-in-out infinite reverse; }

        @keyframes wxWindStreak {
          0% { transform: translateX(-28px); opacity: 0; }
          25% { opacity: 0.7; }
          80% { opacity: 0.5; }
          100% { transform: translateX(34px); opacity: 0; }
        }
        .wx-wind { animation: wxWindStreak 2.9s linear infinite; }
        .wx-wind-2 { animation-delay: -1.4s; animation-duration: 3.3s; }
      </style>

      <ha-card>
        <div class="ambient-glow"></div>

        <div class="top-row">
          <div class="identity">
            <div class="icon-badge">
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <rect x="3" y="3" width="18" height="18" rx="2"></rect>
                <line x1="3" y1="9" x2="21" y2="9"></line>
                <line x1="3" y1="13" x2="21" y2="13"></line>
                <line x1="12" y1="13" x2="12" y2="21"></line>
              </svg>
            </div>
            <div class="title-stack">
              <span class="card-title" id="${u}-title">${this._esc(this._config.title || this._config.name || this._config.entity)}</span>
              <span class="card-subtitle" id="${u}-subtitle">${this._esc(this._config.subtitle || 'Rollo-Steuerung')}</span>
            </div>
          </div>

          <button class="gear-btn" id="${u}-gear" title="Farbe & YAML anpassen">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <circle cx="12" cy="12" r="3"></circle>
              <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"></path>
            </svg>
          </button>
        </div>

        <div class="status-row">
          <div class="status-pill">
            <span class="status-dot" id="${u}-status-dot"></span>
            <span id="${u}-status-text">Offen · 0 %</span>
          </div>
          <div class="wx-badge" id="${u}-wx-badge"></div>
        </div>

        <div class="stage-grid">
          <div class="window-frame">
            <svg class="window-svg" viewBox="0 0 260 170" xmlns="http://www.w3.org/2000/svg">
              <defs>
                <clipPath id="${u}-glass-clip">
                  <rect x="10" y="10" width="240" height="150" rx="6" />
                </clipPath>
                <pattern id="${u}-slats" width="240" height="9" patternUnits="userSpaceOnUse">
                  <rect width="240" height="8" fill="#374151" />
                  <rect y="0" width="240" height="1.5" fill="rgba(255,255,255,0.16)" />
                  <rect y="8" width="240" height="1" fill="rgba(0,0,0,0.45)" />
                </pattern>
              </defs>

              <!-- Außenrahmen -->
              <rect x="0" y="0" width="260" height="170" rx="10" fill="#1f2937" stroke="rgba(255,255,255,0.14)" stroke-width="2" />

              <!-- Glasscheibe mit dynamischem Wetter -->
              <g clip-path="url(#${u}-glass-clip)">
                <g id="${u}-weather-layer"></g>

                <!-- Sprossenkreuz -->
                <rect x="128" y="10" width="4" height="150" fill="rgba(255,255,255,0.22)" />
                <rect x="10" y="83" width="240" height="4" fill="rgba(255,255,255,0.22)" />

                <!-- Rollo-Behang -->
                <g id="${u}-shutter">
                  <rect x="10" y="10" width="240" height="0" id="${u}-shutter-rect" fill="url(#${u}-slats)" />
                  <rect x="10" y="10" width="240" height="5" rx="1.5" id="${u}-shutter-bar" fill="#6b7280" />
                </g>
              </g>

              <!-- Rollladenkasten oben -->
              <rect x="6" y="4" width="248" height="10" rx="4" fill="#111827" stroke="rgba(255,255,255,0.12)" stroke-width="1" />
            </svg>

            <div class="time-meta">
              <span id="${u}-time-up">▲ ${this._config.travel_time_up} s</span>
              <span id="${u}-pct-label">0 % geschlossen</span>
              <span id="${u}-time-down">▼ ${this._config.travel_time_down} s</span>
            </div>
          </div>

          <div class="btn-col">
            <button class="ctrl-btn" id="${u}-btn-up" title="Rauf">
              <svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">
                <polyline points="18 15 12 9 6 15"></polyline>
              </svg>
              <span>Rauf</span>
            </button>

            ${stopBtnHtml}

            <button class="ctrl-btn" id="${u}-btn-down" title="Runter">
              <svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">
                <polyline points="6 9 12 15 18 9"></polyline>
              </svg>
              <span>Runter</span>
            </button>
          </div>
        </div>

        <div class="settings-panel" id="${u}-settings"></div>
      </ha-card>
    `;

    this._bindEvents();
  }

  _bindEvents() {
    const u = this._uid;
    this.shadowRoot.getElementById(`${u}-btn-up`)?.addEventListener('click', () => this._sendCommand('open'));
    this.shadowRoot.getElementById(`${u}-btn-down`)?.addEventListener('click', () => this._sendCommand('close'));
    this.shadowRoot.getElementById(`${u}-btn-stop`)?.addEventListener('click', () => this._sendCommand('stop'));

    this.shadowRoot.getElementById(`${u}-gear`)?.addEventListener('click', () => {
      this._settingsOpen = !this._settingsOpen;
      this.shadowRoot.getElementById(`${u}-gear`).classList.toggle('active', this._settingsOpen);
      this.shadowRoot.getElementById(`${u}-settings`).classList.toggle('open', this._settingsOpen);
      if (this._settingsOpen) this._renderSettingsPanel();
    });
  }

  _renderPosition() {
    const u = this._uid;
    const rect = this.shadowRoot.getElementById(`${u}-shutter-rect`);
    const bar = this.shadowRoot.getElementById(`${u}-shutter-bar`);
    const pctLabel = this.shadowRoot.getElementById(`${u}-pct-label`);
    const statusText = this.shadowRoot.getElementById(`${u}-status-text`);
    const btnUp = this.shadowRoot.getElementById(`${u}-btn-up`);
    const btnDown = this.shadowRoot.getElementById(`${u}-btn-down`);
    const tUp = this.shadowRoot.getElementById(`${u}-time-up`);
    const tDown = this.shadowRoot.getElementById(`${u}-time-down`);

    const clamped = Math.max(0, Math.min(100, this._position));
    const rounded = Math.round(clamped);
    const shutterHeight = (clamped / 100) * 146;

    if (rect) rect.setAttribute('height', shutterHeight.toFixed(1));
    if (bar) bar.setAttribute('y', (10 + shutterHeight).toFixed(1));
    if (pctLabel) pctLabel.textContent = `${rounded} % geschlossen`;
    if (tUp) tUp.textContent = `▲ ${this._config.travel_time_up} s`;
    if (tDown) tDown.textContent = `▼ ${this._config.travel_time_down} s`;

    if (statusText) {
      if (this._direction === 'opening') {
        statusText.textContent = `Fährt hoch · ${rounded} %`;
      } else if (this._direction === 'closing') {
        statusText.textContent = `Fährt runter · ${rounded} %`;
      } else if (rounded <= 2) {
        statusText.textContent = 'Offen';
      } else if (rounded >= 98) {
        statusText.textContent = 'Geschlossen';
      } else {
        statusText.textContent = `Gestoppt · ${rounded} %`;
      }
    }

    if (btnUp) btnUp.classList.toggle('active', this._direction === 'opening');
    if (btnDown) btnDown.classList.toggle('active', this._direction === 'closing');
  }

  _renderSettingsPanel() {
    const panel = this.shadowRoot.getElementById(`${this._uid}-settings`);
    if (!panel) return;

    panel.innerHTML = `
      <div class="settings-title">Design & Fahrzeiten (Live-Vorschau)</div>
      <div class="settings-grid">
        <label style="display:flex; align-items:center; gap:6px;">
          Akzentfarbe:
          <input type="color" id="${this._uid}-s-color" value="${this._esc(this._config.accent_color)}" />
        </label>
        <div class="swatches">
          ${MRS_ACCENT_SWATCHES.map((c) => `<button class="swatch-btn" data-swatch="${c}" style="background:${c};"></button>`).join('')}
        </div>
        <label><input type="checkbox" id="${this._uid}-s-sun" ${this._config.use_sun ? 'checked' : ''} /> Nacht-Erkennung (sun.sun)</label>
      </div>
      <button class="mini-btn" id="${this._uid}-s-copy">YAML für Dashboard kopieren</button>
    `;

    panel.querySelector(`#${this._uid}-s-color`).addEventListener('input', (e) => {
      this._config.accent_color = e.target.value;
      this._applyThemeColors();
    });

    panel.querySelectorAll('[data-swatch]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const c = btn.getAttribute('data-swatch');
        this._config.accent_color = c;
        panel.querySelector(`#${this._uid}-s-color`).value = c;
        this._applyThemeColors();
      });
    });

    panel.querySelector(`#${this._uid}-s-sun`).addEventListener('change', (e) => {
      this._config.use_sun = e.target.checked;
      this._lastWeatherKey = '';
      this._updateWeatherScene();
    });

    panel.querySelector(`#${this._uid}-s-copy`).addEventListener('click', async (e) => {
      const yaml = `type: custom:modern-rollo-schalter
entity: ${this._config.entity}
title: "${this._config.title}"
subtitle: "${this._config.subtitle}"
accent_color: "${this._config.accent_color}"
travel_time_down: ${this._config.travel_time_down}
travel_time_up: ${this._config.travel_time_up}
show_stop: ${this._config.show_stop}
weather_entity: "${this._config.weather_entity}"
use_sun: ${this._config.use_sun}`;

      try {
        await navigator.clipboard.writeText(yaml);
        e.target.textContent = 'Kopiert!';
        setTimeout(() => { e.target.textContent = 'YAML für Dashboard kopieren'; }, 2000);
      } catch {
        prompt('YAML kopieren:', yaml);
      }
    });
  }
}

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
      subtitle: '',
      accent_color: '#f97316',
      travel_time_down: 30,
      travel_time_up: 30,
      show_stop: true,
      weather_entity: '',
      use_sun: true,
      ...config
    };
    this._render();
  }

  set hass(hass) {
    this._hass = hass;
    this._populateDatalists();
  }

  _populateDatalists() {
    if (!this._hass?.states) return;
    const coverDl = this.shadowRoot?.getElementById('mrs-cover-list');
    const wxDl = this.shadowRoot?.getElementById('mrs-weather-list');

    if (coverDl && coverDl.children.length === 0) {
      const covers = Object.keys(this._hass.states).filter((eid) => eid.startsWith('cover.'));
      coverDl.innerHTML = covers
        .map((eid) => `<option value="${eid}">${this._hass.states[eid].attributes?.friendly_name || eid}</option>`)
        .join('');
    }
    if (wxDl && wxDl.children.length === 0) {
      const weathers = Object.keys(this._hass.states).filter((eid) => eid.startsWith('weather.'));
      wxDl.innerHTML = weathers
        .map((eid) => `<option value="${eid}">${this._hass.states[eid].attributes?.friendly_name || eid}</option>`)
        .join('');
    }
  }

  _emitChange() {
    this.dispatchEvent(
      new CustomEvent('config-changed', {
        detail: { config: this._config },
        bubbles: true,
        composed: true
      })
    );
  }

  _esc(s) {
    return String(s ?? '').replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }

  _render() {
    this.shadowRoot.innerHTML = `
      <style>
        .editor { display: flex; flex-direction: column; gap: 12px; padding: 8px 0; font-family: inherit; }
        .row { display: flex; flex-direction: column; gap: 4px; }
        .row-2 { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
        .row-inline { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
        label { font-size: 0.84rem; font-weight: 600; color: var(--primary-text-color); }
        input[type="text"], input[type="number"] {
          padding: 8px 10px; border-radius: 8px; border: 1px solid var(--divider-color, #444);
          background: var(--card-background-color, #1c1c1e); color: var(--primary-text-color, #fff);
          font-size: 0.88rem; width: 100%; box-sizing: border-box;
        }
      </style>

      <datalist id="mrs-cover-list"></datalist>
      <datalist id="mrs-weather-list"></datalist>

      <div class="editor">
        <div class="row">
          <label>Rollo-Entität (Pflicht)</label>
          <input type="text" id="ed-entity" list="mrs-cover-list" value="${this._esc(this._config.entity)}" placeholder="cover.rollo_kuche" />
        </div>

        <div class="row-2">
          <div class="row">
            <label>Kartentitel</label>
            <input type="text" id="ed-title" value="${this._esc(this._config.title)}" placeholder="Küche" />
          </div>
          <div class="row">
            <label>Untertitel</label>
            <input type="text" id="ed-subtitle" value="${this._esc(this._config.subtitle)}" placeholder="Rollo Ostseite" />
          </div>
        </div>

        <div class="row-2">
          <div class="row">
            <label>Fahrzeit Runter (Sek.)</label>
            <input type="number" step="0.1" min="0.5" id="ed-down" value="${this._config.travel_time_down}" />
          </div>
          <div class="row">
            <label>Fahrzeit Rauf (Sek.)</label>
            <input type="number" step="0.1" min="0.5" id="ed-up" value="${this._config.travel_time_up}" />
          </div>
        </div>

        <div class="row">
          <label>Wetter-Entität für Fenster-Animation (optional)</label>
          <input type="text" id="ed-weather" list="mrs-weather-list" value="${this._esc(this._config.weather_entity)}" placeholder="weather.forecast_home" />
        </div>

        <div class="row-inline">
          <label>Automatische Nacht-Erkennung (sun.sun)</label>
          <input type="checkbox" id="ed-sun" ${this._config.use_sun !== false ? 'checked' : ''} />
        </div>

        <div class="row-inline">
          <label>Stopp-Taste anzeigen</label>
          <input type="checkbox" id="ed-stop" ${this._config.show_stop !== false ? 'checked' : ''} />
        </div>

        <div class="row-inline">
          <label>Akzentfarbe</label>
          <input type="color" id="ed-accent" value="${this._esc(this._config.accent_color)}" />
        </div>
      </div>
    `;

    this._populateDatalists();

    this.shadowRoot.getElementById('ed-entity').addEventListener('change', (e) => {
      this._config = { ...this._config, entity: e.target.value.trim() };
      this._emitChange();
    });
    this.shadowRoot.getElementById('ed-title').addEventListener('input', (e) => {
      this._config = { ...this._config, title: e.target.value };
      this._emitChange();
    });
    this.shadowRoot.getElementById('ed-subtitle').addEventListener('input', (e) => {
      this._config = { ...this._config, subtitle: e.target.value };
      this._emitChange();
    });
    this.shadowRoot.getElementById('ed-down').addEventListener('change', (e) => {
      const val = Number(e.target.value);
      this._config = { ...this._config, travel_time_down: Number.isFinite(val) && val > 0 ? val : 30 };
      this._emitChange();
    });
    this.shadowRoot.getElementById('ed-up').addEventListener('change', (e) => {
      const val = Number(e.target.value);
      this._config = { ...this._config, travel_time_up: Number.isFinite(val) && val > 0 ? val : 30 };
      this._emitChange();
    });
    this.shadowRoot.getElementById('ed-weather').addEventListener('change', (e) => {
      this._config = { ...this._config, weather_entity: e.target.value.trim() };
      this._emitChange();
    });
    this.shadowRoot.getElementById('ed-sun').addEventListener('change', (e) => {
      this._config = { ...this._config, use_sun: e.target.checked };
      this._emitChange();
    });
    this.shadowRoot.getElementById('ed-stop').addEventListener('change', (e) => {
      this._config = { ...this._config, show_stop: e.target.checked };
      this._emitChange();
    });
    this.shadowRoot.getElementById('ed-accent').addEventListener('input', (e) => {
      this._config = { ...this._config, accent_color: e.target.value };
      this._emitChange();
    });
  }
}

if (!customElements.get('modern-rollo-schalter')) {
  customElements.define('modern-rollo-schalter', ModernRolloSchalter);
}
if (!customElements.get('modern-rollo-schalter-editor')) {
  customElements.define('modern-rollo-schalter-editor', ModernRolloSchalterEditor);
}

window.customCards = window.customCards || [];
if (!window.customCards.some((c) => c.type === 'modern-rollo-schalter')) {
  window.customCards.push({
    type: 'modern-rollo-schalter',
    name: 'Modern Rollo-Schalter',
    description: 'Rollo-Steuerung mit animiertem Fenster, einstellbaren Fahrzeiten und Live-Wetter-Animationen.'
  });
}