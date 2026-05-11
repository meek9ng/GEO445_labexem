'use strict';

// ══════════════════════════════════════════════════════
//  CONSTANTS
// ══════════════════════════════════════════════════════

const BTS_LINE_STYLE = {
  1: { name: 'Silom',     color: '#006400', text: '#fff' },
  2: { name: 'Sukhumvit', color: '#3CB371', text: '#fff' },
  3: { name: 'Gold',      color: '#B8860B', text: '#fff' },
};

const MRT_LINE_STYLE = {
  1: { name: 'Blue Line',   color: '#003DA5', text: '#fff' },
  2: { name: 'Purple Line', color: '#7B2D8B', text: '#fff' },
  3: { name: 'Yellow Line', color: '#B8860B', text: '#000' },
};

// Bangkok LULC colour palette — keyed by LUL1_CODE (A/F/M/U/W)
const LULC_L1_COLOR = {
  'A': '#A8D08D',  // Agriculture — soft green
  'F': '#1A6B2E',  // Forest / Mangrove — dark green
  'M': '#D4E8A0',  // Grass / Mixed — light yellow-green
  'U': '#E8736A',  // Urban / Commercial — warm red
  'W': '#5B9BD5',  // Water — blue
};
const LULC_L1_LABEL = {
  'A': 'Agriculture',
  'F': 'Forest / Mangrove',
  'M': 'Grass / Miscellaneous',
  'U': 'Urban / Commercial',
  'W': 'Water / Canal',
};

function lulcColor(props) {
  const l1 = String(props.LUL1_CODE || '').trim().toUpperCase();
  return LULC_L1_COLOR[l1] || '#CCCCCC';
}

// ══════════════════════════════════════════════════════
//  APP STATE
// ══════════════════════════════════════════════════════

const App = {
  map: null,
  basemaps: {},
  currentBM: 'cartoLight',

  layers: {
    bts:       { on: true,  layer: null, data: null, activeLines: new Set([1, 2, 3]) },
    mrt:       { on: true,  layer: null, data: null, activeLines: new Set([1, 2, 3]) },
    mrtLines:  { on: true,  layer: null },
    lulc:      { on: false, layer: null, loaded: false },
    districts: { on: true,  layer: null },
    roads:     { on: false, layer: null, loaded: false },
  },
};

// ══════════════════════════════════════════════════════
//  MAP INIT
// ══════════════════════════════════════════════════════

function initMap() {
  App.map = L.map('map', {
    center: [13.75, 100.52],
    zoom: 11,
    zoomControl: true,
  });

  const TILES = {
    cartoLight: 'https://{s}.basemaps.cartocdn.com/light_all/{z}/{x}/{y}{r}.png',
    cartoDark:  'https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png',
    osm:        'https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png',
    satellite:  'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
  };

  const ATTR = {
    carto: '&copy; <a href="https://carto.com/">CartoDB</a> &copy; <a href="https://www.openstreetmap.org/copyright">OSM</a>',
    osm:   '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
    esri:  '&copy; Esri &mdash; Source: Esri, i-cubed, USDA, USGS, AEX, GeoEye, Getmapping, Aerogrid, IGN, IGP, UPR-EGP',
  };

  App.basemaps = {
    cartoLight: L.tileLayer(TILES.cartoLight, { attribution: ATTR.carto, subdomains: 'abcd', maxZoom: 20 }),
    cartoDark:  L.tileLayer(TILES.cartoDark,  { attribution: ATTR.carto, subdomains: 'abcd', maxZoom: 20 }),
    osm:        L.tileLayer(TILES.osm,        { attribution: ATTR.osm,   maxZoom: 19 }),
    satellite:  L.tileLayer(TILES.satellite,  { attribution: ATTR.esri,  maxZoom: 19 }),
  };

  App.basemaps.cartoLight.addTo(App.map);
  App.currentBM = 'cartoLight';

  L.control.scale({ imperial: false, position: 'bottomright' }).addTo(App.map);
}

// ══════════════════════════════════════════════════════
//  DATA LOADING
// ══════════════════════════════════════════════════════

async function loadAllData() {
  showLoading('Loading transit data…');
  try {
    const [btsData, mrtData, mrtLinesGeo, statsData] = await Promise.all([
      fetchJSON('/api/bts'),
      fetchJSON('/api/mrt'),
      fetchJSON('/api/mrt-lines'),
      fetchJSON('/api/stats'),
    ]);

    App.layers.bts.data = btsData;
    App.layers.mrt.data = mrtData;

    renderBTS();
    renderMRT();
    renderMRTLines(mrtLinesGeo);

    showLoading('Loading district boundaries…');
    const districtsGeo = await fetchJSON('/api/districts');
    renderDistricts(districtsGeo);

    renderStats(statsData);
    buildLegend();
  } catch (err) {
    console.error('Data load error:', err);
    showToast('Error loading data — is the server running?');
  } finally {
    hideLoading();
  }
}

async function loadLULC() {
  if (App.layers.lulc.loaded) return;
  showLoading('Loading land use data (large dataset)…');
  try {
    const geo = await fetchJSON('/api/lulc');
    App.layers.lulc.loaded = true;
    renderLULC(geo);
  } catch (err) {
    console.error('LULC load error:', err);
    showToast('Error loading land use layer.');
  } finally {
    hideLoading();
  }
}

async function loadRoads() {
  if (App.layers.roads.loaded) return;
  showLoading('Loading road network…');
  try {
    const geo = await fetchJSON('/api/roads');
    App.layers.roads.loaded = true;
    renderRoads(geo);
  } catch (err) {
    console.error('Roads load error:', err);
    showToast('Error loading road network.');
  } finally {
    hideLoading();
  }
}

function fetchJSON(url) {
  return fetch(url).then(r => {
    if (!r.ok) throw new Error(`HTTP ${r.status} for ${url}`);
    return r.json();
  });
}

// ══════════════════════════════════════════════════════
//  RENDER FUNCTIONS
// ══════════════════════════════════════════════════════

function renderBTS() {
  const L_bts = App.layers.bts;
  if (L_bts.layer) { L_bts.layer.clearLayers(); }
  else {
    L_bts.layer = L.markerClusterGroup({ maxClusterRadius: 40, showCoverageOnHover: false });
    if (L_bts.on) L_bts.layer.addTo(App.map);
  }

  (L_bts.data || []).forEach(s => {
    const lineId = s.id_btsline;
    if (!L_bts.activeLines.has(lineId)) return;

    const style = BTS_LINE_STYLE[lineId] || { color: '#3CB371', text: '#fff', name: '' };
    const lat = parseFloat(s.lat), lng = parseFloat(s.lng);
    if (isNaN(lat) || isNaN(lng)) return;

    const icon = L.divIcon({
      className: '',
      html: `<div style="
        width:10px;height:10px;border-radius:50%;
        background:${style.color};border:2px solid #fff;
        box-shadow:0 1px 4px rgba(0,0,0,.4)"></div>`,
      iconSize: [10, 10],
      iconAnchor: [5, 5],
    });

    const marker = L.marker([lat, lng], { icon });
    marker.on('click', () => showStationInfo(s, 'BTS', style));
    marker.bindTooltip(`<b>${s.name}</b><br><small>${style.name} Line</small>`, { direction: 'top', offset: [0, -8] });
    L_bts.layer.addLayer(marker);
  });
}

function renderMRT() {
  const L_mrt = App.layers.mrt;
  if (L_mrt.layer) { L_mrt.layer.clearLayers(); }
  else {
    L_mrt.layer = L.markerClusterGroup({ maxClusterRadius: 40, showCoverageOnHover: false });
    if (L_mrt.on) L_mrt.layer.addTo(App.map);
  }

  (L_mrt.data || []).forEach(s => {
    const lineId = s.id_mrtline;
    if (!L_mrt.activeLines.has(lineId)) return;

    const style = MRT_LINE_STYLE[lineId] || { color: '#003DA5', text: '#fff', name: '' };
    const lat = parseFloat(s.lat), lng = parseFloat(s.lng);
    if (isNaN(lat) || isNaN(lng)) return;

    const icon = L.divIcon({
      className: '',
      html: `<div style="
        width:10px;height:10px;border-radius:2px;
        background:${style.color};border:2px solid #fff;
        box-shadow:0 1px 4px rgba(0,0,0,.4)"></div>`,
      iconSize: [10, 10],
      iconAnchor: [5, 5],
    });

    const marker = L.marker([lat, lng], { icon });
    marker.on('click', () => showStationInfo(s, 'MRT', style));
    marker.bindTooltip(`<b>${s.name}</b><br><small>${style.name}</small>`, { direction: 'top', offset: [0, -8] });
    L_mrt.layer.addLayer(marker);
  });
}

function renderMRTLines(geo) {
  if (App.layers.mrtLines.layer) App.map.removeLayer(App.layers.mrtLines.layer);

  App.layers.mrtLines.layer = L.geoJSON(geo, {
    style: feature => {
      const props = feature.properties || {};
      // Try to match line name → color
      const name = String(props.LINE_NAME || props.NAME || props.name || '').toLowerCase();
      let color = '#555';
      if (name.includes('blue')  || name.includes('น้ำเงิน')) color = '#003DA5';
      if (name.includes('purple')|| name.includes('ม่วง'))    color = '#7B2D8B';
      if (name.includes('yellow')|| name.includes('เหลือง'))  color = '#F8C300';
      return { color, weight: 3, opacity: 0.85 };
    },
    onEachFeature: (feat, layer) => {
      const p = feat.properties || {};
      layer.bindTooltip(p.LINE_NAME || p.NAME || p.name || 'MRT Line');
    },
  });

  if (App.layers.mrtLines.on) App.layers.mrtLines.layer.addTo(App.map);
}

function renderDistricts(geo) {
  if (App.layers.districts.layer) App.map.removeLayer(App.layers.districts.layer);

  App.layers.districts.layer = L.geoJSON(geo, {
    style: {
      color: '#555',
      weight: 1.2,
      fillColor: 'transparent',
      fillOpacity: 0,
      dashArray: '4 3',
    },
    onEachFeature: (feat, layer) => {
      const p = feat.properties || {};
      const name = p.AMP_NAM_T || p.AMP_NAM_E || p.NAME_T || p.NAME || p.DNAME || '';
      if (name) layer.bindTooltip(name, { sticky: true, className: 'district-tip' });
    },
  });

  if (App.layers.districts.on) App.layers.districts.layer.addTo(App.map);
}

function renderLULC(geo) {
  const opacity = parseInt(document.getElementById('lulcOpacity').value) / 100;

  if (App.layers.lulc.layer) App.map.removeLayer(App.layers.lulc.layer);

  App.layers.lulc.layer = L.geoJSON(geo, {
    style: feature => ({
      color: '#fff',
      weight: 0.3,
      fillColor: lulcColor(feature.properties || {}),
      fillOpacity: opacity,
    }),
    onEachFeature: (feat, layer) => {
      const p = feat.properties || {};
      layer.on('click', () => showLULCInfo(p));
      const label = LULC_L1_LABEL[String(p.LUL1_CODE || '').trim().toUpperCase()] || p.LU_DES_EN || 'Land Use';
      layer.bindTooltip(`<b>${label}</b>`, { sticky: true });
    },
  });

  if (App.layers.lulc.on) App.layers.lulc.layer.addTo(App.map);
  buildLegend();
}

function renderRoads(geo) {
  if (App.layers.roads.layer) App.map.removeLayer(App.layers.roads.layer);

  App.layers.roads.layer = L.geoJSON(geo, {
    style: feature => {
      const desc = String(feature.properties?.RTT_DESCRI || '').toLowerCase();
      let weight = 1, color = '#999';
      if (desc.includes('primary') || desc.includes('motorway')) { weight = 2.5; color = '#e8742c'; }
      else if (desc.includes('secondary') || desc.includes('highway'))  { weight = 1.8; color = '#f5a623'; }
      else if (desc.includes('tertiary'))  { weight = 1.2; color = '#888'; }
      return { color, weight, opacity: 0.7 };
    },
  });

  if (App.layers.roads.on) App.layers.roads.layer.addTo(App.map);
}

// ══════════════════════════════════════════════════════
//  INFO PANEL
// ══════════════════════════════════════════════════════

function showStationInfo(s, type, style) {
  const panel  = document.getElementById('infoPanel');
  const content = document.getElementById('infoPanelContent');
  panel.classList.add('open');

  const name     = s.name || '–';
  const location = s.location || '–';
  const lineName = style.name;
  const district = s.dname || s.DNAME || '–';
  const connection = s.station_co || '';

  content.innerHTML = `
    <div class="info-section">
      <div class="info-section-title">
        <i class="bi bi-train-${type === 'BTS' ? 'lightrail-' : ''}front-fill"></i>
        ${type} Station
      </div>
      <div style="display:flex;align-items:center;gap:10px;margin-bottom:12px">
        <div style="width:12px;height:12px;border-radius:${type === 'BTS' ? '50%' : '2px'};
          background:${style.color};flex-shrink:0;border:2px solid rgba(0,0,0,.1)"></div>
        <div>
          <div style="font-size:18px;font-weight:600;color:var(--ink)">${name}</div>
          <div style="font-size:11px;color:var(--ink-muted);letter-spacing:.08em">${lineName}</div>
        </div>
      </div>
      <table style="width:100%;font-size:12px;border-collapse:collapse">
        <tr><td style="color:var(--ink-muted);padding:4px 0;width:90px">Location</td>
            <td style="color:var(--ink)">${location}</td></tr>
        <tr><td style="color:var(--ink-muted);padding:4px 0">District</td>
            <td style="color:var(--ink)">${district}</td></tr>
        ${connection ? `<tr><td style="color:var(--ink-muted);padding:4px 0;vertical-align:top">Transfer</td>
            <td style="color:var(--ink)">${connection}</td></tr>` : ''}
      </table>
    </div>
  `;
}

function showLULCInfo(p) {
  const panel  = document.getElementById('infoPanel');
  const content = document.getElementById('infoPanelContent');
  panel.classList.add('open');

  const l1    = String(p.LUL1_CODE || '').trim().toUpperCase();
  const code  = p.LU_CODE  || '–';
  const name  = p.LU_DES_EN || LULC_L1_LABEL[l1] || '–';
  const area  = p.Area_Rai ? `${Number(p.Area_Rai).toLocaleString()} rai` : '–';
  const color = LULC_L1_COLOR[l1] || '#ccc';
  const cat   = LULC_L1_LABEL[l1] || '–';

  content.innerHTML = `
    <div class="info-section">
      <div class="info-section-title">
        <i class="bi bi-palette-fill"></i> Land Use / Land Cover
      </div>
      <div style="display:flex;align-items:center;gap:10px;margin-bottom:12px">
        <div style="width:20px;height:20px;background:${color};border:1px solid rgba(0,0,0,.1);flex-shrink:0;border-radius:2px"></div>
        <div>
          <div style="font-size:15px;font-weight:600;color:var(--ink)">${name}</div>
          <div style="font-size:11px;color:var(--ink-muted)">${cat} · Code: ${code}</div>
        </div>
      </div>
      <table style="width:100%;font-size:12px;border-collapse:collapse">
        <tr><td style="color:var(--ink-muted);padding:4px 0;width:80px">Area</td>
            <td style="color:var(--ink)">${area}</td></tr>
      </table>
    </div>
  `;
}

// ══════════════════════════════════════════════════════
//  STATS PANEL
// ══════════════════════════════════════════════════════

function renderStats(data) {
  const btsEl = document.getElementById('statsBTS');
  const mrtEl = document.getElementById('statsMRT');
  if (!btsEl || !mrtEl || !data) return;

  function statCard(label, value, color) {
    return `<div class="stat-card">
      <div class="stat-val" style="color:${color}">${value}</div>
      <div class="stat-lbl">${label}</div>
    </div>`;
  }

  // BTS
  const btsLines = data.bts_by_line || {};
  let btsHTML = `<div class="stat-grid">
    ${statCard('Total stations', data.bts_total || 0, 'var(--ink)')}`;
  for (const [line, count] of Object.entries(btsLines)) {
    const short = line.toLowerCase();
    const color = short.includes('สุขุมวิท') || short.includes('sukhumvit') ? '#3CB371'
                : short.includes('สีลม')     || short.includes('silom')     ? '#006400'
                : '#B8860B';
    btsHTML += statCard(line, count, color);
  }
  btsHTML += '</div>';
  btsEl.innerHTML = btsHTML;

  // MRT
  const mrtLines = data.mrt_by_line || {};
  let mrtHTML = `<div class="stat-grid">
    ${statCard('Total stations', data.mrt_total || 0, 'var(--ink)')}`;
  for (const [line, count] of Object.entries(mrtLines)) {
    const short = line.toLowerCase();
    const color = short.includes('น้ำเงิน') || short.includes('blue')   ? '#003DA5'
                : short.includes('ม่วง')    || short.includes('purple') ? '#7B2D8B'
                : '#B8860B';
    mrtHTML += statCard(line, count, color);
  }
  mrtHTML += '</div>';
  mrtEl.innerHTML = mrtHTML;
}

// ══════════════════════════════════════════════════════
//  LEGEND
// ══════════════════════════════════════════════════════

function buildLegend() {
  const el = document.getElementById('legend');
  if (!el) return;

  let html = '';

  if (App.layers.bts.on && App.layers.bts.data) {
    html += '<div class="legend-group-title">BTS Skytrain</div>';
    for (const [id, s] of Object.entries(BTS_LINE_STYLE)) {
      if (!App.layers.bts.activeLines.has(Number(id))) continue;
      html += `<div class="legend-item">
        <div class="leg-dot" style="background:${s.color}"></div>${s.name} Line
      </div>`;
    }
  }

  if (App.layers.mrt.on && App.layers.mrt.data) {
    html += '<div class="legend-group-title">MRT Metro</div>';
    for (const [id, s] of Object.entries(MRT_LINE_STYLE)) {
      if (!App.layers.mrt.activeLines.has(Number(id))) continue;
      html += `<div class="legend-item">
        <div style="width:10px;height:10px;border-radius:2px;background:${s.color};flex-shrink:0"></div>${s.name}
      </div>`;
    }
  }

  if (App.layers.districts.on) {
    html += '<div class="legend-group-title">Districts</div>';
    html += `<div class="legend-item">
      <div class="leg-line" style="background:#555;border-top:1.5px dashed #555"></div>District boundary
    </div>`;
  }

  if (App.layers.lulc.on && App.layers.lulc.loaded) {
    html += '<div class="legend-group-title">Land Use (LULC 2566)</div>';
    for (const [l1, color] of Object.entries(LULC_L1_COLOR)) {
      html += `<div class="legend-item">
        <div class="leg-swatch" style="background:${color}"></div>${LULC_L1_LABEL[l1]}
      </div>`;
    }
  }

  if (App.layers.roads.on) {
    html += '<div class="legend-group-title">Roads</div>';
    html += `<div class="legend-item"><div class="leg-line" style="background:#e8742c;height:3px"></div>Primary</div>`;
    html += `<div class="legend-item"><div class="leg-line" style="background:#f5a623;height:2px"></div>Secondary</div>`;
    html += `<div class="legend-item"><div class="leg-line" style="background:#888;height:1.5px"></div>Other</div>`;
  }

  el.innerHTML = html || '<span class="legend-empty">Enable layers to see legend.</span>';
}

// ══════════════════════════════════════════════════════
//  UI BINDING
// ══════════════════════════════════════════════════════

function bindUI() {
  // ── Tab switching ─────────────────────────────────
  document.querySelectorAll('.tab-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.tab-btn').forEach(b => b.classList.remove('active'));
      document.querySelectorAll('.tab-pane').forEach(p => p.classList.remove('active'));
      btn.classList.add('active');
      document.getElementById(`tab-${btn.dataset.tab}`).classList.add('active');
    });
  });

  // ── Panel collapse ────────────────────────────────
  const panel = document.getElementById('panel');
  document.getElementById('togglePanel').addEventListener('click', () => {
    panel.classList.toggle('collapsed');
  });

  // ── Close info panel ──────────────────────────────
  document.getElementById('infoPanelClose').addEventListener('click', () => {
    document.getElementById('infoPanel').classList.remove('open');
  });

  // ── Basemap buttons ───────────────────────────────
  document.querySelectorAll('.bm-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const name = btn.dataset.bm;
      if (!App.basemaps[name] || App.currentBM === name) return;
      App.map.removeLayer(App.basemaps[App.currentBM]);
      App.basemaps[name].addTo(App.map);
      App.currentBM = name;
      document.querySelectorAll('.bm-btn').forEach(b =>
        b.classList.toggle('active', b.dataset.bm === name));
    });
  });

  // ── BTS toggle ────────────────────────────────────
  document.getElementById('layerBTS').addEventListener('change', function () {
    App.layers.bts.on = this.checked;
    const opts = document.getElementById('btsOpts');
    opts.style.display = this.checked ? '' : 'none';
    if (App.layers.bts.layer) {
      this.checked ? App.layers.bts.layer.addTo(App.map)
                   : App.map.removeLayer(App.layers.bts.layer);
    }
    buildLegend();
  });

  // ── BTS line chips ────────────────────────────────
  document.querySelectorAll('[data-bts-line]').forEach(chip => {
    chip.addEventListener('click', () => {
      const id = Number(chip.dataset.btsLine);
      const active = App.layers.bts.activeLines;
      if (active.has(id)) { active.delete(id); chip.classList.remove('active'); }
      else                { active.add(id);    chip.classList.add('active'); }
      renderBTS();
      buildLegend();
    });
  });

  // ── MRT toggle ────────────────────────────────────
  document.getElementById('layerMRT').addEventListener('change', function () {
    App.layers.mrt.on = this.checked;
    const opts = document.getElementById('mrtOpts');
    opts.style.display = this.checked ? '' : 'none';
    if (App.layers.mrt.layer) {
      this.checked ? App.layers.mrt.layer.addTo(App.map)
                   : App.map.removeLayer(App.layers.mrt.layer);
    }
    buildLegend();
  });

  // ── MRT line chips ────────────────────────────────
  document.querySelectorAll('[data-mrt-line]').forEach(chip => {
    chip.addEventListener('click', () => {
      const id = Number(chip.dataset.mrtLine);
      const active = App.layers.mrt.activeLines;
      if (active.has(id)) { active.delete(id); chip.classList.remove('active'); }
      else                { active.add(id);    chip.classList.add('active'); }
      renderMRT();
      buildLegend();
    });
  });

  // ── MRT lines toggle ──────────────────────────────
  document.getElementById('layerMRTLines').addEventListener('change', function () {
    App.layers.mrtLines.on = this.checked;
    if (App.layers.mrtLines.layer) {
      this.checked ? App.layers.mrtLines.layer.addTo(App.map)
                   : App.map.removeLayer(App.layers.mrtLines.layer);
    }
  });

  // ── LULC toggle ───────────────────────────────────
  document.getElementById('layerLULC').addEventListener('change', async function () {
    App.layers.lulc.on = this.checked;
    document.getElementById('lulcOpts').style.display = this.checked ? '' : 'none';
    if (this.checked) {
      await loadLULC();
      if (App.layers.lulc.layer) App.layers.lulc.layer.addTo(App.map);
    } else if (App.layers.lulc.layer) {
      App.map.removeLayer(App.layers.lulc.layer);
    }
    buildLegend();
  });

  // ── LULC opacity ─────────────────────────────────
  document.getElementById('lulcOpacity').addEventListener('input', function () {
    document.getElementById('lulcOpacityVal').textContent = `${this.value}%`;
    const opacity = this.value / 100;
    if (App.layers.lulc.layer) {
      App.layers.lulc.layer.setStyle({ fillOpacity: opacity });
    }
  });

  // ── Districts toggle ──────────────────────────────
  document.getElementById('layerDistricts').addEventListener('change', function () {
    App.layers.districts.on = this.checked;
    if (App.layers.districts.layer) {
      this.checked ? App.layers.districts.layer.addTo(App.map)
                   : App.map.removeLayer(App.layers.districts.layer);
    }
    buildLegend();
  });

  // ── Roads toggle ──────────────────────────────────
  document.getElementById('layerRoads').addEventListener('change', async function () {
    App.layers.roads.on = this.checked;
    if (this.checked) {
      await loadRoads();
      if (App.layers.roads.layer) App.layers.roads.layer.addTo(App.map);
    } else if (App.layers.roads.layer) {
      App.map.removeLayer(App.layers.roads.layer);
    }
    buildLegend();
  });
}

// ══════════════════════════════════════════════════════
//  UI HELPERS
// ══════════════════════════════════════════════════════

function showLoading(text) {
  const el = document.getElementById('loading');
  document.getElementById('loadingText').textContent = text || 'Loading…';
  el.style.display = 'flex';
}

function hideLoading() {
  document.getElementById('loading').style.display = 'none';
}

let _toastTimer;
function showToast(msg) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(_toastTimer);
  _toastTimer = setTimeout(() => el.classList.remove('show'), 3500);
}
