(() => {
  'use strict';

  const SVG_NS = 'http://www.w3.org/2000/svg';
  const MAX_NEIGHBORS = 10;
  const state = {
    view: 'universe',
    symbolId: 36,
    universeFocusId: 36,
    period: 'all',
    province: null,
    sort: 'count',
    query: '',
    playing: false,
  };

  let site = null;
  let mapData = null;
  let universeData = null;
  let symbolById = new Map();
  let artifactsByPeriod = new Map();
  let periodByKey = new Map();
  let playTimer = null;
  let networkResizeFrame = 0;
  let universeResizeFrame = 0;

  const dom = {};
  const cache = {
    current: null,
  };

  const text = (value) => String(value ?? '')
    .replace(/\n/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  const pct = (part, total) => {
    if (!total) return '0%';
    return `${(part / total * 100).toFixed(part === total ? 0 : 1)}%`;
  };

  const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

  function svgEl(tag, attrs = {}, value) {
    const element = document.createElementNS(SVG_NS, tag);
    for (const [key, val] of Object.entries(attrs)) {
      if (val !== undefined && val !== null) {
        element.setAttribute(key, val);
      }
    }
    if (value !== undefined) element.textContent = value;
    return element;
  }

  function byId(id) {
    return document.getElementById(id);
  }

  function getSymbol(id) {
    return symbolById.get(Number(id));
  }

  function filteredArtifacts(period = state.period) {
    if (period === 'all') return site.artifacts;
    return artifactsByPeriod.get(period) || [];
  }

  function artifactsWithSymbol(period = state.period, symbolId = state.symbolId) {
    const id = Number(symbolId);
    return filteredArtifacts(period).filter((artifact) => artifact.syms.includes(id));
  }

  function getNeighbors(artifacts, symbolId = state.symbolId) {
    const id = Number(symbolId);
    const counts = new Map();
    for (const artifact of artifacts) {
      if (!artifact.syms.includes(id)) continue;
      for (const other of artifact.syms) {
        if (other === id) continue;
        counts.set(other, (counts.get(other) || 0) + 1);
      }
    }
    return [...counts.entries()]
      .map(([symbol, count]) => ({ symbol: getSymbol(symbol), count }))
      .filter((item) => item.symbol)
      .sort((a, b) => b.count - a.count || a.symbol.id - b.symbol.id);
  }

  function provinceCounts(artifacts) {
    const counts = new Map();
    for (const artifact of artifacts) {
      if (!artifact.prov || artifact.prov === '未知') continue;
      counts.set(artifact.prov, (counts.get(artifact.prov) || 0) + 1);
    }
    return counts;
  }

  function classCounts(artifacts) {
    const counts = new Map();
    for (const artifact of artifacts) {
      const cls = artifact.cls || '未分类';
      counts.set(cls, (counts.get(cls) || 0) + 1);
    }
    return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'zh-CN'));
  }

  function getProvinceShort(name) {
    return site.provinceShort?.[name] || name;
  }

  function getMapFeature(name) {
    return mapData.features.find((feature) => feature.name === name);
  }

  // ------------------------------------------------------------------ state
  function readLocationState() {
    let params;
    try {
      params = new URLSearchParams(window.location.search);
    } catch {
      return;
    }
    const requestedSymbol = Number(params.get('s'));
    if (getSymbol(requestedSymbol)) state.symbolId = requestedSymbol;

    const requestedPeriod = params.get('t');
    if (requestedPeriod === 'all' || periodByKey.has(requestedPeriod)) {
      state.period = requestedPeriod;
    }

    const requestedProvince = params.get('p');
    if (requestedProvince && site.provinceShort?.[requestedProvince]) {
      state.province = requestedProvince;
    }

    const requestedView = params.get('view');
    const hasAtlasParam = params.has('s') || params.has('t') || params.has('p');
    if (requestedView === 'universe') {
      state.view = 'universe';
    } else if (requestedView === 'explore' || hasAtlasParam) {
      state.view = 'explore';
    }
    state.universeFocusId = state.symbolId;
  }

  function syncLocation() {
    try {
      const url = new URL(window.location.href);
      url.searchParams.set('view', state.view);
      if (state.view === 'explore' || state.symbolId !== site.defaultSymbol) {
        url.searchParams.set('s', String(state.symbolId));
      } else {
        url.searchParams.delete('s');
      }
      if (state.view === 'explore' && state.period !== 'all') url.searchParams.set('t', state.period);
      else url.searchParams.delete('t');
      if (state.view === 'explore' && state.province) url.searchParams.set('p', state.province);
      else url.searchParams.delete('p');
      window.history.replaceState(null, '', url);
    } catch {
      // no-op; the visualization does not depend on URL state.
    }
  }

  // ------------------------------------------------------------------ setup
  async function boot() {
    try {
      const [siteResponse, mapResponse, universeResponse] = await Promise.all([
        fetch('data/site-data.json'),
        fetch('data/china-map.json'),
        fetch('data/universe.json'),
      ]);
      if (!siteResponse.ok || !mapResponse.ok || !universeResponse.ok) throw new Error('数据文件无法读取');
      site = await siteResponse.json();
      mapData = await mapResponse.json();
      universeData = await universeResponse.json();
    } catch (error) {
      showLoadError();
      console.error(error);
      return;
    }

    symbolById = new Map(site.symbols.map((symbol) => [symbol.id, symbol]));
    periodByKey = new Map(site.periods.map((period) => [period.key, period]));
    artifactsByPeriod = new Map(site.periods.map((period) => [period.key, []]));
    for (const artifact of site.artifacts) {
      if (artifactsByPeriod.has(artifact.period)) {
        artifactsByPeriod.get(artifact.period).push(artifact);
      }
    }

    cacheDom();
    readLocationState();
    if (!getSymbol(state.symbolId)) state.symbolId = site.defaultSymbol;
    if (!periodByKey.has(state.period) && state.period !== 'all') state.period = 'all';
    if (state.province && !site.provinceShort?.[state.province]) state.province = null;

    buildPeriodButtons();
    buildQuickSymbols();
    bindEvents();
    updateStaticCopy();
    renderAll();
    applyView({ initial: true });
    syncLocation();

    window.addEventListener('resize', () => {
      if (networkResizeFrame) cancelAnimationFrame(networkResizeFrame);
      if (universeResizeFrame) cancelAnimationFrame(universeResizeFrame);
      networkResizeFrame = requestAnimationFrame(() => {
        renderNetwork();
      });
      universeResizeFrame = requestAnimationFrame(() => {
        if (state.view === 'universe') renderUniverse();
      });
    });

    if ('ResizeObserver' in window) {
      const observer = new ResizeObserver(() => {
        if (networkResizeFrame) cancelAnimationFrame(networkResizeFrame);
        networkResizeFrame = requestAnimationFrame(() => renderNetwork());
      });
      observer.observe(dom.networkStage);
    }
  }

  function showLoadError() {
    const main = document.querySelector('.workspace');
    if (!main) return;
    document.body.classList.remove('is-universe');
    document.querySelector('.app')?.removeAttribute('inert');
    document.querySelector('.app')?.removeAttribute('aria-hidden');
    main.innerHTML = `
      <div class="panel" style="grid-column:1/-1;grid-row:1/3;display:grid;place-items:center;min-height:320px;padding:32px;text-align:center">
        <div>
          <p style="margin:0 0 8px;font-weight:700">数据未能载入</p>
          <p style="margin:0;color:#7d9298;font-size:12px;line-height:1.8">请通过本地服务器或 GitHub Pages 打开本页，<br>而不是直接双击 HTML 文件。</p>
        </div>
      </div>`;
  }

  function cacheDom() {
    const ids = [
      'periodList', 'playButton', 'aboutButton', 'aboutDialog', 'closeAboutDialog',
      'heroImage', 'heroImageButton', 'heroNumber', 'heroSentence', 'statArtifacts',
      'statNeighbors', 'statProvinces', 'topPair', 'symbolRankNote', 'quickGrid',
      'allSymbolsButton', 'networkStage', 'networkSvg', 'networkNote', 'networkEmpty',
      'artifactNote', 'artifactBars', 'artifactFoot', 'mapSvg', 'mapStage', 'mapNote',
      'mapMaxLabel', 'mapTooltip', 'provinceGrid', 'clearProvince', 'unknownProvince',
      'symbolDialog', 'closeSymbolDialog', 'symbolSearch', 'symbolGrid', 'dialogCount',
      'universeView', 'universeStage', 'universeSvg', 'universeFocus', 'universeFocusImage',
      'universeFocusNumber', 'universeFocusCount', 'universeNeighbors', 'universeEnterButton',
      'universeEnterNumber', 'universeExploreButton', 'universeAboutButton', 'universeEdgeCount',
      'backToUniverse', 'atlasBrand', 'universeBrand', 'atlasView',
    ];
    for (const id of ids) dom[id] = byId(id);
  }

  function updateStaticCopy() {
    updateDocumentTitle();
    const symbolTotal = site.symbols.length;
    const artifactTotal = site.meta.artifactCount;
    const meta = document.querySelector('.dataset-meta');
    if (meta) {
      meta.innerHTML = `<span><b>${artifactTotal}</b> 件器物</span><i aria-hidden="true"></i><span><b>${symbolTotal}</b> 种符号</span>`;
    }
    const aboutFacts = document.querySelectorAll('.about-facts dt');
    if (aboutFacts[0]) aboutFacts[0].textContent = artifactTotal;
    if (aboutFacts[1]) aboutFacts[1].textContent = symbolTotal;
    if (aboutFacts[2]) aboutFacts[2].textContent = site.meta.locatedCount;
    if (dom.allSymbolsButton) {
      dom.allSymbolsButton.innerHTML = `全部 ${symbolTotal} 种
        <svg viewBox="0 0 18 18" aria-hidden="true"><path d="M4 9h10M10 5l4 4-4 4"></path></svg>`;
    }
    if (dom.dialogCount) dom.dialogCount.textContent = `${symbolTotal} 种`;
    if (dom.mapMaxLabel) dom.mapMaxLabel.textContent = '—';
  }

  function buildPeriodButtons() {
    if (!dom.periodList) return;
    const unphased = dom.periodList.querySelector('[data-period="unphased"]');
    const fragment = document.createDocumentFragment();
    for (const period of site.periods) {
      if (period.key === 'unphased') continue;
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'period-button';
      button.dataset.period = period.key;
      button.setAttribute('aria-pressed', 'false');
      button.innerHTML = `<span class="period-name">${period.label}</span><span class="period-count" data-count="${period.key}">${period.count}</span>`;
      fragment.appendChild(button);
    }
    dom.periodList.insertBefore(fragment, unphased);
  }

  function buildQuickSymbols() {
    if (!dom.quickGrid) return;
    const popular = [...site.symbols]
      .sort((a, b) => b.count - a.count || a.id - b.id)
      .slice(0, 16);
    const fragment = document.createDocumentFragment();
    for (const symbol of popular) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'quick-tile';
      button.dataset.symbol = symbol.id;
      button.setAttribute('aria-label', `选择 ${symbol.id} 号符号，共 ${symbol.count} 件器物`);
      button.innerHTML = `<img src="${symbol.thumb}" alt="" loading="lazy"><span>${symbol.id}</span>`;
      fragment.appendChild(button);
    }
    dom.quickGrid.replaceChildren(fragment);
  }

  // ------------------------------------------------------------------ render
  function renderAll() {
    renderSelection();
    renderPeriodState();
    renderTimelineCounts();
    renderNetwork();
    renderArtifacts();
    renderMap();
    renderProvinceSummary();
    syncLocation();
  }

  // ------------------------------------------------------------------ views
  function updateDocumentTitle() {
    document.title = state.view === 'universe'
      ? '巴蜀符号 · 符号宇宙'
      : `${state.symbolId} 号符号 · 巴蜀符号共现图谱`;
  }

  function applyView({ initial = false } = {}) {
    const universe = state.view === 'universe';
    document.body.classList.toggle('is-universe', universe);

    if (universe) {
      dom.atlasView?.setAttribute('inert', '');
      dom.atlasView?.setAttribute('aria-hidden', 'true');
      dom.universeView?.removeAttribute('aria-hidden');
      renderUniverse();
    } else {
      dom.atlasView?.removeAttribute('inert');
      dom.atlasView?.removeAttribute('aria-hidden');
      dom.universeView?.setAttribute('aria-hidden', 'true');
      if (!initial) {
        requestAnimationFrame(() => {
          renderNetwork();
          dom.heroImageButton?.focus({ preventScroll: true });
        });
      }
    }

    updateDocumentTitle();
  }

  function enterAtlas(symbolId) {
    const next = Number(symbolId);
    if (!getSymbol(next)) return;
    if (state.playing) stopPlayback();
    state.view = 'explore';
    state.symbolId = next;
    state.universeFocusId = next;
    state.period = 'all';
    state.province = null;
    window.scrollTo(0, 0);
    applyView({ initial: true });
    renderAll();
    syncLocation();
    requestAnimationFrame(() => {
      renderNetwork();
      dom.heroImageButton?.focus({ preventScroll: true });
    });
  }

  function enterUniverse() {
    if (state.playing) stopPlayback();
    state.view = 'universe';
    state.universeFocusId = state.symbolId;
    closeDialog(dom.aboutDialog);
    closeDialog(dom.symbolDialog);
    applyView();
    syncLocation();
    requestAnimationFrame(() => {
      const node = dom.universeSvg?.querySelector(`.universe-node[data-symbol="${state.universeFocusId}"]`);
      (node || dom.universeEnterButton)?.focus({ preventScroll: true });
    });
  }

  function renderUniverse() {
    if (!universeData || !dom.universeSvg) return;
    const graph = window.innerWidth <= 900 ? universeData.mobile : universeData.desktop;
    if (!graph) return;

    const svg = dom.universeSvg;
    svg.replaceChildren();
    svg.setAttribute('viewBox', `0 0 ${graph.width} ${graph.height}`);
    svg.setAttribute('preserveAspectRatio', 'xMidYMid meet');
    svg.classList.remove('has-focus');

    if (dom.universeEdgeCount) dom.universeEdgeCount.textContent = graph.edgeCount;

    const nodeById = new Map(graph.nodes.map((node) => [node.id, node]));
    const maxEdge = Math.max(...graph.edges.map((edge) => edge.v), 1);
    const defs = svgEl('defs');
    svg.appendChild(defs);

    const edgeLayer = svgEl('g', { 'aria-hidden': 'true' });
    for (const edge of graph.edges) {
      const a = nodeById.get(edge.s);
      const b = nodeById.get(edge.t);
      if (!a || !b) continue;
      const width = 0.45 + Math.sqrt(edge.v / maxEdge) * 2.3;
      edgeLayer.appendChild(svgEl('line', {
        class: 'universe-edge',
        x1: a.x,
        y1: a.y,
        x2: b.x,
        y2: b.y,
        'stroke-width': width.toFixed(2),
        'data-source': edge.s,
        'data-target': edge.t,
      }));
    }
    svg.appendChild(edgeLayer);

    const nodeLayer = svgEl('g');
    for (const node of graph.nodes) {
      const symbol = getSymbol(node.id);
      if (!symbol) continue;
      const clipId = `universe-clip-${node.id}`;
      const clip = svgEl('clipPath', { id: clipId });
      clip.appendChild(svgEl('circle', { cx: 0, cy: 0, r: Math.max(5, node.r - 2) }));
      defs.appendChild(clip);

      const group = svgEl('g', {
        class: 'universe-node',
        transform: `translate(${node.x} ${node.y})`,
        'data-symbol': node.id,
        tabindex: '0',
        role: 'button',
        'aria-label': `进入 ${node.id} 号符号图谱，共 ${symbol.count} 件器物`,
      });
      group.appendChild(svgEl('circle', {
        class: 'universe-node-halo',
        cx: 0,
        cy: 0,
        r: Math.max(22, node.r + 9),
      }));
      group.appendChild(svgEl('circle', {
        class: 'universe-node-disc',
        cx: 0,
        cy: 0,
        r: node.r,
      }));
      const image = svgEl('image', {
        x: -node.r * 0.7,
        y: -node.r * 0.7,
        width: node.r * 1.4,
        height: node.r * 1.4,
        preserveAspectRatio: 'xMidYMid meet',
        'clip-path': `url(#${clipId})`,
      });
      image.setAttribute('href', symbol.light);
      group.appendChild(image);
      group.appendChild(svgEl('text', {
        x: 0,
        y: node.r + (window.innerWidth <= 900 ? 11 : 15),
      }, String(node.id)));
      nodeLayer.appendChild(group);
    }
    svg.appendChild(nodeLayer);

    const nodeElements = [...nodeLayer.querySelectorAll('.universe-node')];
    const edgeElements = [...edgeLayer.querySelectorAll('.universe-edge')];

    for (const node of nodeElements) {
      const focus = () => setUniverseFocus(Number(node.dataset.symbol), { dim: true });
      node.addEventListener('pointerenter', focus);
      node.addEventListener('focus', focus);
      node.addEventListener('blur', () => setUniverseFocus(state.universeFocusId, { dim: false }));
      node.addEventListener('click', () => enterAtlas(Number(node.dataset.symbol)));
      node.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          enterAtlas(Number(node.dataset.symbol));
        }
      });
    }

    // Keep a reference so focus changes can update the star field.
    cache.universe = { nodeElements, edgeElements, svg };
    setUniverseFocus(state.universeFocusId || state.symbolId, { dim: false });
  }

  function setUniverseFocus(symbolId, { dim = false } = {}) {
    const symbol = getSymbol(symbolId);
    if (!symbol) return;
    state.universeFocusId = symbol.id;
    const artifacts = artifactsWithSymbol('all', symbol.id);
    const neighbors = getNeighbors(artifacts, symbol.id);

    if (dom.universeFocusImage) {
      dom.universeFocusImage.src = symbol.light;
      dom.universeFocusImage.alt = `${symbol.id} 号符号`;
    }
    if (dom.universeFocusNumber) dom.universeFocusNumber.textContent = symbol.id;
    if (dom.universeFocusCount) {
      dom.universeFocusCount.textContent = `${symbol.count} 件器物 · ${neighbors.length} 种共现`;
    }
    if (dom.universeEnterNumber) dom.universeEnterNumber.textContent = symbol.id;

    if (dom.universeNeighbors) {
      dom.universeNeighbors.replaceChildren();
      const top = neighbors.slice(0, 4);
      if (!top.length) {
        const empty = document.createElement('p');
        empty.className = 'universe-focus-hint';
        empty.textContent = '暂无共现符号';
        dom.universeNeighbors.appendChild(empty);
      } else {
        const max = top[0].count || 1;
        for (const item of top) {
          const row = document.createElement('div');
          row.className = 'universe-neighbor';
          row.innerHTML = `
            <span class="universe-mini-disc"><img src="${item.symbol.light}" alt=""></span>
            <span class="universe-neighbor-name"><b>${item.symbol.id}</b> 号</span>
            <span class="universe-neighbor-count">${item.count} 件</span>`;
          row.style.setProperty('--neighbor-ratio', String(item.count / max));
          dom.universeNeighbors.appendChild(row);
        }
      }
    }

    if (cache.universe) {
      const { nodeElements, edgeElements, svg } = cache.universe;
      svg.classList.toggle('has-focus', dim);
      for (const node of nodeElements) {
        node.classList.toggle('is-focus', Number(node.dataset.symbol) === symbol.id);
      }
      for (const edge of edgeElements) {
        const active = Number(edge.dataset.source) === symbol.id || Number(edge.dataset.target) === symbol.id;
        edge.classList.toggle('is-active', active);
      }
    }
  }

  function renderSelection() {
    const symbol = getSymbol(state.symbolId);
    if (!symbol) return;
    const allSymbolsSorted = [...site.symbols].sort((a, b) => b.count - a.count || a.id - b.id);
    const rank = allSymbolsSorted.findIndex((item) => item.id === symbol.id) + 1;

    if (dom.heroImage) {
      dom.heroImage.src = symbol.img;
      dom.heroImage.alt = `${symbol.id} 号符号`;
    }
    if (dom.heroNumber) dom.heroNumber.textContent = symbol.id;
    if (dom.symbolRankNote) {
      dom.symbolRankNote.textContent = `出现频次 第 ${rank}`;
    }

    for (const tile of document.querySelectorAll('.quick-tile')) {
      const active = Number(tile.dataset.symbol) === symbol.id;
      tile.classList.toggle('is-active', active);
      tile.setAttribute('aria-pressed', String(active));
    }

    // A single universe count for labels that describe the symbol itself.
    const symbolCount = allSymbolsSorted.find((item) => item.id === symbol.id)?.count || 0;
    cache.current = { symbol, rank, symbolCount };
    updateDocumentTitle();
  }

  function renderPeriodState() {
    for (const button of document.querySelectorAll('.period-button')) {
      const active = button.dataset.period === state.period;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-pressed', String(active));
    }
    if (dom.playButton) {
      dom.playButton.setAttribute('aria-pressed', String(state.playing));
      dom.playButton.setAttribute('aria-label', state.playing ? '暂停时间播放' : '播放时间演变');
      const label = dom.playButton.querySelector('.play-label');
      if (label) label.textContent = state.playing ? '暂停' : '时间播放';
    }
  }

  function renderTimelineCounts() {
    const id = state.symbolId;
    const counts = new Map();
    for (const period of site.periods) {
      const artifacts = filteredArtifacts(period.key);
      counts.set(period.key, artifacts.reduce((total, artifact) => (
        total + (artifact.syms.includes(id) ? 1 : 0)
      ), 0));
    }
    const total = site.artifacts.reduce((sum, artifact) => (
      sum + (artifact.syms.includes(id) ? 1 : 0)
    ), 0);

    const allCount = dom.periodList?.querySelector('[data-count="all"]');
    if (allCount) allCount.textContent = total;
    for (const period of site.periods) {
      const el = dom.periodList?.querySelector(`[data-count="${period.key}"]`);
      if (el) el.textContent = counts.get(period.key) || 0;
    }
    cache.current.periodCounts = counts;
    cache.current.totalWithSymbol = total;
  }

  function renderNetwork() {
    const stage = dom.networkStage;
    const svg = dom.networkSvg;
    if (!stage || !svg) return;

    const artifacts = artifactsWithSymbol();
    const allNeighbors = getNeighbors(artifacts);
    const neighbors = allNeighbors.slice(0, MAX_NEIGHBORS);

    if (dom.networkEmpty) {
      dom.networkEmpty.hidden = artifacts.length > 0 && neighbors.length > 0;
      const message = dom.networkEmpty.querySelector('p');
      if (message) {
        message.textContent = artifacts.length === 0
          ? '此年代暂无记录'
          : '该符号目前没有共现记录';
      }
      const reset = dom.networkEmpty.querySelector('[data-reset-period]');
      if (reset) reset.hidden = artifacts.length !== 0;
    }

    if (dom.networkNote) {
      dom.networkNote.textContent = `${state.symbolId} 号 · ${allNeighbors.length} 种共现`;
    }

    svg.replaceChildren();
    const width = Math.max(320, stage.clientWidth || 520);
    const height = Math.max(250, stage.clientHeight || 360);
    svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
    svg.setAttribute('preserveAspectRatio', 'xMidYMid meet');
    svg.classList.remove('dim-edges');
    const compact = height < 390;
    svg.classList.toggle('is-compact', compact);
    if (!artifacts.length || !neighbors.length) return;

    const centerX = width / 2;
    const centerY = height / 2 - (compact ? 2 : 4);
    const radiusX = Math.min(width * (compact ? 0.38 : 0.365), compact ? 178 : 196);
    const radiusY = Math.min(height * (compact ? 0.315 : 0.355), compact ? 102 : 142);
    const centerRadius = compact ? 38 : 44;
    const centerImageSize = compact ? 52 : 62;

    const defs = svgEl('defs');
    svg.appendChild(defs);

    const guides = svgEl('g', { 'aria-hidden': 'true' });
    guides.appendChild(svgEl('ellipse', {
      class: 'guide',
      cx: centerX,
      cy: centerY,
      rx: radiusX,
      ry: radiusY,
    }));
    guides.appendChild(svgEl('ellipse', {
      class: 'guide',
      cx: centerX,
      cy: centerY,
      rx: radiusX * 0.62,
      ry: radiusY * 0.62,
    }));
    svg.appendChild(guides);

    const edgeGroup = svgEl('g', { 'aria-hidden': 'true' });
    const nodeGroup = svgEl('g');
    svg.appendChild(edgeGroup);
    svg.appendChild(nodeGroup);

    const maxNeighbor = Math.max(...neighbors.map((item) => item.count), 1);
    const positions = [];

    neighbors.forEach((item, index) => {
      const angle = -Math.PI / 2 + (index * Math.PI * 2) / neighbors.length;
      const x = centerX + Math.cos(angle) * radiusX;
      const y = centerY + Math.sin(angle) * radiusY;
      const nodeRatio = Math.sqrt(item.count / maxNeighbor);
      const nodeRadius = compact ? 21 + nodeRatio * 5 : 25 + nodeRatio * 6;
      const edgeWidth = 0.8 + Math.min(4.2, Math.sqrt(item.count) * 0.45);
      positions.push({ item, x, y, nodeRadius, angle });

      const edge = svgEl('line', {
        class: 'edge',
        x1: centerX,
        y1: centerY,
        x2: x,
        y2: y,
        'stroke-width': edgeWidth.toFixed(2),
        'data-edge-symbol': item.symbol.id,
      });
      edgeGroup.appendChild(edge);
    });

    // Center mark.
    const centerClipId = `clip-center-${state.symbolId}`;
    defs.appendChild(makeClip(centerClipId, centerX, centerY, centerRadius - 5));
    const centerGroup = svgEl('g', {
      class: 'node is-center',
      'aria-label': `当前符号 ${state.symbolId} 号`,
    });
    centerGroup.appendChild(svgEl('circle', {
      class: 'node-halo', cx: centerX, cy: centerY, r: centerRadius + 10,
    }));
    centerGroup.appendChild(svgEl('circle', {
      class: 'node-disc', cx: centerX, cy: centerY, r: centerRadius,
    }));
    centerGroup.appendChild(svgEl('circle', {
      cx: centerX, cy: centerY, r: centerRadius - 5,
      fill: '#f8fbfb',
    }));
    const centerImage = svgEl('image', {
      x: centerX - centerImageSize / 2,
      y: centerY - centerImageSize / 2,
      width: centerImageSize,
      height: centerImageSize,
      preserveAspectRatio: 'xMidYMid meet',
      'clip-path': `url(#${centerClipId})`,
    });
    centerImage.setAttribute('href', getSymbol(state.symbolId).img);
    centerGroup.appendChild(centerImage);
    centerGroup.appendChild(svgEl('text', {
      class: 'node-id', x: centerX, y: centerY + centerRadius + (compact ? 14 : 16),
    }, String(state.symbolId)));
    centerGroup.appendChild(svgEl('text', {
      class: 'node-count', x: centerX, y: centerY + centerRadius + (compact ? 24 : 28),
    }, `${artifacts.length} 件`));
    nodeGroup.appendChild(centerGroup);

    positions.forEach(({ item, x, y, nodeRadius }) => {
      const clipId = `clip-node-${item.symbol.id}`;
      defs.appendChild(makeClip(clipId, 0, 0, nodeRadius - 3));
      const group = svgEl('g', {
        class: 'node',
        transform: `translate(${x.toFixed(2)} ${y.toFixed(2)})`,
        tabindex: '0',
        role: 'button',
        'aria-label': `选择 ${item.symbol.id} 号符号，与 ${state.symbolId} 号共现 ${item.count} 件`,
      });
      group.dataset.symbol = item.symbol.id;
      group.appendChild(svgEl('circle', {
        class: 'node-halo', cx: 0, cy: 0, r: nodeRadius + 9,
      }));
      group.appendChild(svgEl('circle', {
        class: 'node-disc', cx: 0, cy: 0, r: nodeRadius,
      }));
      const image = svgEl('image', {
        x: -nodeRadius + 3,
        y: -nodeRadius + 3,
        width: (nodeRadius - 3) * 2,
        height: (nodeRadius - 3) * 2,
        preserveAspectRatio: 'xMidYMid meet',
        'clip-path': `url(#${clipId})`,
      });
      image.setAttribute('href', item.symbol.thumb);
      group.appendChild(image);
      group.appendChild(svgEl('text', {
        class: 'node-id', x: 0, y: nodeRadius + (compact ? 12 : 14),
      }, String(item.symbol.id)));
      group.appendChild(svgEl('text', {
        class: 'node-count', x: 0, y: nodeRadius + (compact ? 22 : 26),
      }, `${item.count} 件`));
      nodeGroup.appendChild(group);
    });

    function makeClip(id, cx, cy, radius) {
      const clip = svgEl('clipPath', { id });
      clip.appendChild(svgEl('circle', { cx, cy, r: radius }));
      return clip;
    }

    const nodeElements = [...nodeGroup.querySelectorAll('.node[data-symbol]')];
    const edgeElements = [...edgeGroup.querySelectorAll('.edge')];

    function focusNode(symbolId) {
      svg.classList.add('dim-edges');
      for (const edge of edgeElements) {
        edge.classList.toggle('is-focus', Number(edge.dataset.edgeSymbol) === Number(symbolId));
      }
    }

    function blurNode() {
      svg.classList.remove('dim-edges');
      for (const edge of edgeElements) edge.classList.remove('is-focus');
    }

    for (const node of nodeElements) {
      const select = () => selectSymbol(Number(node.dataset.symbol), 'network');
      node.addEventListener('click', select);
      node.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          select();
        }
      });
      node.addEventListener('pointerenter', () => focusNode(node.dataset.symbol));
      node.addEventListener('pointerleave', blurNode);
      node.addEventListener('focus', () => focusNode(node.dataset.symbol));
      node.addEventListener('blur', blurNode);
    }
  }

  function renderArtifacts() {
    const baseArtifacts = artifactsWithSymbol();
    const artifacts = state.province
      ? baseArtifacts.filter((artifact) => artifact.prov === state.province)
      : baseArtifacts;
    const classes = classCounts(artifacts);
    const top = classes.slice(0, 6);
    const max = top[0]?.[1] || 0;
    const total = artifacts.length;

    if (dom.artifactNote) {
      dom.artifactNote.textContent = state.province
        ? `${getProvinceShort(state.province)} · 含 ${state.symbolId} 号`
        : `含 ${state.symbolId} 号符号的器物`;
    }

    if (!dom.artifactBars) return;
    dom.artifactBars.replaceChildren();
    if (!top.length) {
      const empty = document.createElement('p');
      empty.className = 'province-empty';
      empty.textContent = '暂无器物记录';
      dom.artifactBars.appendChild(empty);
    } else {
      for (const [index, [cls, count]] of top.entries()) {
        const row = document.createElement('div');
        row.className = 'artifact-row';
        row.title = `${cls}：${count} 件，占 ${pct(count, total)}`;
        const label = document.createElement('span');
        label.className = 'artifact-label';
        label.textContent = cls;
        const track = document.createElement('span');
        track.className = 'artifact-track';
        const fill = document.createElement('span');
        fill.className = 'artifact-fill';
        fill.style.width = '0%';
        track.appendChild(fill);
        const value = document.createElement('span');
        value.className = 'artifact-value';
        value.innerHTML = `<b>${count}</b> · ${pct(count, total)}`;
        row.append(label, track, value);
        dom.artifactBars.appendChild(row);
        requestAnimationFrame(() => {
          fill.style.width = `${max ? (count / max) * 100 : 0}%`;
        });
      }
    }

    if (dom.artifactFoot) {
      if (!total) {
        dom.artifactFoot.textContent = '选择其他年代或省份查看';
      } else if (classes.length > 6) {
        const restCount = classes.slice(6).reduce((sum, item) => sum + item[1], 0);
        dom.artifactFoot.textContent = `共 ${total} 件 · 其余 ${classes.length - 6} 类 ${restCount} 件`;
      } else {
        dom.artifactFoot.textContent = `共 ${total} 件器物`;
      }
    }

    // Left-hand summary also respects province focus.
    if (dom.heroSentence) {
      const periodLabel = state.period === 'all' ? '全部' : periodByKey.get(state.period)?.label;
      const base = state.period === 'all'
        ? site.artifacts.length
        : filteredArtifacts().length;
      const suffix = state.province ? `，${getProvinceShort(state.province)} ${total} 件` : '';
      dom.heroSentence.innerHTML = `${periodLabel} ${base} 件器物中的 <b>${baseArtifacts.length}</b> 件${suffix}`;
    }
    if (dom.statArtifacts) dom.statArtifacts.textContent = baseArtifacts.length;
    if (dom.statNeighbors) {
      dom.statNeighbors.textContent = getNeighbors(baseArtifacts).length;
    }
    if (dom.statProvinces) {
      dom.statProvinces.textContent = provinceCounts(baseArtifacts).size;
    }

    const neighbors = getNeighbors(baseArtifacts);
    if (dom.topPair) {
      if (neighbors.length) {
        const first = neighbors[0];
        dom.topPair.innerHTML = `常与 <button type="button" data-select-symbol="${first.symbol.id}">${first.symbol.id} 号</button> 同出，共 ${first.count} 件`;
      } else {
        dom.topPair.textContent = '暂未发现共现符号';
      }
    }
  }

  // ------------------------------------------------------------------ map
  function mix(a, b, t) {
    return a.map((channel, index) => Math.round(channel + (b[index] - channel) * t));
  }

  function mapColor(count, max) {
    if (!count || !max) return 'rgb(238, 243, 242)';
    const t = Math.pow(clamp(count / max, 0, 1), 0.56);
    const stops = [
      [0, [210, 230, 235]],
      [0.34, [164, 204, 214]],
      [0.68, [112, 164, 184]],
      [1, [64, 107, 129]],
    ];
    for (let index = 1; index < stops.length; index += 1) {
      if (t <= stops[index][0]) {
        const [t0, c0] = stops[index - 1];
        const [t1, c1] = stops[index];
        const local = (t - t0) / (t1 - t0 || 1);
        return `rgb(${mix(c0, c1, local).join(', ')})`;
      }
    }
    return 'rgb(64, 107, 129)';
  }

  function renderMap() {
    const svg = dom.mapSvg;
    if (!svg) return;
    const artifacts = artifactsWithSymbol();
    const counts = provinceCounts(artifacts);
    const max = Math.max(0, ...counts.values());
    const located = [...counts.values()].reduce((sum, count) => sum + count, 0);
    const unknown = artifacts.length - located;

    if (dom.mapMaxLabel) dom.mapMaxLabel.textContent = max || '—';
    if (dom.mapNote) {
      dom.mapNote.textContent = state.province
        ? `${getProvinceShort(state.province)} · ${counts.get(state.province) || 0} 件`
        : `含 ${state.symbolId} 号 · ${located} 件可定位`;
    }

    svg.replaceChildren();
    const background = svgEl('g');
    const labelLayer = svgEl('g', { 'aria-hidden': 'true' });
    svg.append(background, labelLayer);

    for (const feature of mapData.features) {
      const count = counts.get(feature.name) || 0;
      const path = svgEl('path', {
        class: `province${count ? ' is-data' : ''}${state.province === feature.name ? ' has-focus' : ''}`,
        d: feature.path,
        'data-province': feature.name,
        'data-count': count,
        'aria-hidden': count ? undefined : 'true',
      });
      if (count) {
        path.setAttribute('tabindex', '0');
        path.setAttribute('role', 'button');
        path.setAttribute('aria-label', `${feature.short}，${count} 件器物${state.province === feature.name ? '，已定位' : '，点击定位'}`);
        path.style.fill = mapColor(count, max);
      }
      background.appendChild(path);
    }

    for (const feature of mapData.features) {
      const count = counts.get(feature.name) || 0;
      if (!count) continue;
      addMapLabel(labelLayer, feature, count, max, located);
    }

    if (mapData.inset) {
      const inset = mapData.inset;
      const group = svgEl('g', {
        class: 'map-inset',
        transform: `translate(${inset.x} ${inset.y})`,
        'aria-hidden': 'true',
      });
      const title = svgEl('title', {}, '南海诸岛');
      group.appendChild(title);
      group.appendChild(svgEl('rect', {
        class: 'map-inset-border',
        x: 0,
        y: 0,
        width: inset.w,
        height: inset.h,
        rx: 2,
      }));
      group.appendChild(svgEl('path', {
        class: 'map-inset-shape',
        d: inset.path,
      }));
      svg.appendChild(group);
    }

    const provincePaths = background.querySelectorAll('.province.is-data');
    for (const path of provincePaths) {
      const name = path.dataset.province;
      const count = Number(path.dataset.count);
      path.addEventListener('pointerenter', (event) => {
        showMapTooltip(event, name, count, located);
        path.style.fill = mapColor(count, max);
      });
      path.addEventListener('pointermove', (event) => {
        positionMapTooltip(event);
      });
      path.addEventListener('pointerleave', hideMapTooltip);
      path.addEventListener('focus', () => showMapTooltipAtCenter(path, name, count, located));
      path.addEventListener('blur', hideMapTooltip);
      path.addEventListener('click', () => selectProvince(name));
      path.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          selectProvince(name);
        }
      });
    }

    cache.current.mapCounts = counts;
    cache.current.mapTotal = located;
    cache.current.mapUnknown = unknown;
  }

  function addMapLabel(layer, feature, count, max, total) {
    const ratio = max ? count / max : 0;
    const heavy = Math.pow(ratio, 0.56) > 0.52;
    const group = svgEl('g', {
      class: `map-label${heavy ? ' is-heavy' : ''}`,
      transform: `translate(${feature.cx} ${feature.cy})`,
    });
    const offset = {
      '四川省': [0, 1],
      '重庆市': [28, -11],
      '湖北省': [12, -5],
      '云南省': [-3, 8],
      '贵州省': [0, 8],
      '湖南省': [11, -10],
      '陕西省': [-5, -2],
    }[feature.name] || [0, 0];
    const nameY = offset[1] - 4;
    const valueY = offset[1] + 8;
    if (feature.name === '重庆市') {
      group.appendChild(svgEl('line', {
        class: 'label-leader',
        x1: 2, y1: 0, x2: 19, y2: -7,
      }));
    }
    group.appendChild(svgEl('text', {
      class: 'map-label-name',
      x: offset[0],
      y: nameY,
    }, feature.short));
    group.appendChild(svgEl('text', {
      class: 'map-label-value',
      x: offset[0],
      y: valueY,
    }, String(count)));
    layer.appendChild(group);
  }

  function showMapTooltip(event, provinceName, count, total) {
    if (!dom.mapTooltip) return;
    const short = getProvinceShort(provinceName);
    dom.mapTooltip.innerHTML = `<b>${count}</b> 件 · ${short}<em>占可定位器物的 ${pct(count, total)}</em>`;
    dom.mapTooltip.hidden = false;
    positionMapTooltip(event);
  }

  function positionMapTooltip(event) {
    if (!dom.mapTooltip || dom.mapTooltip.hidden) return;
    const rect = dom.mapStage.getBoundingClientRect();
    const x = clamp(event.clientX - rect.left, 60, rect.width - 60);
    const y = clamp(event.clientY - rect.top - 10, 34, rect.height - 10);
    dom.mapTooltip.style.left = `${x}px`;
    dom.mapTooltip.style.top = `${y}px`;
  }

  function showMapTooltipAtCenter(path, provinceName, count, total) {
    if (!dom.mapTooltip) return;
    const stageRect = dom.mapStage.getBoundingClientRect();
    const pathRect = path.getBoundingClientRect();
    const short = getProvinceShort(provinceName);
    dom.mapTooltip.innerHTML = `<b>${count}</b> 件 · ${short}<em>占可定位器物的 ${pct(count, total)}</em>`;
    dom.mapTooltip.hidden = false;
    dom.mapTooltip.style.left = `${clamp(pathRect.left - stageRect.left + pathRect.width / 2, 60, stageRect.width - 60)}px`;
    dom.mapTooltip.style.top = `${clamp(pathRect.top - stageRect.top + 24, 34, stageRect.height - 10)}px`;
  }

  function hideMapTooltip() {
    if (dom.mapTooltip) dom.mapTooltip.hidden = true;
  }

  function renderProvinceSummary() {
    if (!dom.provinceGrid) return;
    const artifacts = artifactsWithSymbol();
    const counts = provinceCounts(artifacts);
    const total = [...counts.values()].reduce((sum, count) => sum + count, 0);
    const unknown = artifacts.length - total;
    const entries = [...counts.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'zh-CN'));

    dom.provinceGrid.replaceChildren();
    if (!entries.length) {
      const empty = document.createElement('p');
      empty.className = 'province-empty';
      empty.textContent = '该时段暂无省级记录';
      dom.provinceGrid.appendChild(empty);
    } else {
      for (const [province, count] of entries) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = `province-item${state.province === province ? ' is-selected' : ''}`;
        button.dataset.province = province;
        button.setAttribute('aria-pressed', String(state.province === province));
        button.setAttribute('aria-label', `${province}，${count} 件，占 ${pct(count, total)}，点击定位`);
        button.innerHTML = `
          <span class="province-dot" style="background:${mapColor(count, Math.max(1, ...counts.values()))}"></span>
          <span class="province-name">${getProvinceShort(province)}</span>
          <span class="province-count">${count}</span>
          <span class="province-percent">${pct(count, total)}</span>`;
        dom.provinceGrid.appendChild(button);
      }
    }

    if (dom.clearProvince) dom.clearProvince.hidden = !state.province;
    if (dom.unknownProvince) {
      if (!artifacts.length) {
        dom.unknownProvince.textContent = '此年代暂无器物记录。';
      } else if (unknown) {
        dom.unknownProvince.textContent = `另有 ${unknown} 件出土地未知，未绘入地图。`;
      } else {
        dom.unknownProvince.textContent = '全部器物均已定位到省级行政区。';
      }
    }
  }

  // ------------------------------------------------------------------ selection
  function selectSymbol(id, source = '') {
    const next = Number(id);
    if (!getSymbol(next)) return;
    if (state.playing) stopPlayback();
    state.symbolId = next;
    state.province = null;
    hideMapTooltip();
    if (source === 'dialog') closeDialog(dom.symbolDialog);
    renderAll();
    if (source === 'quick' || source === 'network' || source === 'dialog') {
      dom.heroImageButton?.focus({ preventScroll: true });
    }
  }

  function setPeriod(period, options = {}) {
    if (period !== 'all' && !periodByKey.has(period)) return;
    if (!options.keepPlayback && state.playing) stopPlayback();
    state.period = period;
    hideMapTooltip();
    renderPeriodState();
    renderNetwork();
    renderArtifacts();
    renderMap();
    renderProvinceSummary();
    syncLocation();
  }

  function selectProvince(province) {
    if (!province) return;
    state.province = state.province === province ? null : province;
    hideMapTooltip();
    renderArtifacts();
    renderMap();
    renderProvinceSummary();
    syncLocation();
  }

  function clearProvince() {
    state.province = null;
    hideMapTooltip();
    renderArtifacts();
    renderMap();
    renderProvinceSummary();
    syncLocation();
  }

  // ------------------------------------------------------------------ playback
  function getPlaySequence() {
    if (!cache.current?.periodCounts) return [];
    return site.periods
      .filter((period) => period.key !== 'unphased' && (cache.current.periodCounts.get(period.key) || 0) > 0)
      .map((period) => period.key);
  }

  function togglePlayback() {
    if (state.playing) {
      stopPlayback();
      return;
    }
    const sequence = getPlaySequence();
    if (!sequence.length) return;
    state.playing = true;
    renderPeriodState();
    let index = sequence.indexOf(state.period);
    if (index < 0) index = 0;
    setPeriod(sequence[index], { keepPlayback: true });
    index += 1;

    const advance = () => {
      if (!state.playing) return;
      if (index >= sequence.length) {
        stopPlayback();
        setPeriod('all');
        return;
      }
      setPeriod(sequence[index], { keepPlayback: true });
      index += 1;
      playTimer = window.setTimeout(advance, 1200);
    };
    playTimer = window.setTimeout(advance, 1200);
  }

  function stopPlayback() {
    state.playing = false;
    if (playTimer) {
      window.clearTimeout(playTimer);
      playTimer = null;
    }
    renderPeriodState();
  }

  // ------------------------------------------------------------------ dialogs
  function openSymbolDialog() {
    if (!dom.symbolDialog) return;
    state.query = '';
    state.sort = 'count';
    if (dom.symbolSearch) dom.symbolSearch.value = '';
    for (const button of document.querySelectorAll('.sort-button')) {
      const active = button.dataset.sort === state.sort;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-pressed', String(active));
    }
    renderSymbolGrid();
    if (typeof dom.symbolDialog.showModal === 'function') {
      dom.symbolDialog.showModal();
      requestAnimationFrame(() => {
        const active = dom.symbolGrid?.querySelector('.symbol-tile.is-active');
        active?.scrollIntoView({ block: 'center', behavior: 'auto' });
        if (window.matchMedia('(min-width: 861px)').matches) {
          dom.symbolSearch?.focus({ preventScroll: true });
        }
      });
    } else {
      dom.symbolDialog.setAttribute('open', '');
    }
  }

  function closeDialog(dialog) {
    if (!dialog) return;
    if (typeof dialog.close === 'function') dialog.close();
    else dialog.removeAttribute('open');
  }

  function renderSymbolGrid() {
    if (!dom.symbolGrid) return;
    let list = [...site.symbols];
    if (state.query) {
      const q = state.query.trim();
      list = list.filter((symbol) => String(symbol.id).includes(q));
    }
    list.sort(state.sort === 'count'
      ? (a, b) => b.count - a.count || a.id - b.id
      : (a, b) => a.id - b.id);

    dom.symbolGrid.replaceChildren();
    if (!list.length) {
      const empty = document.createElement('p');
      empty.className = 'symbol-grid-empty';
      empty.textContent = '未找到对应编号';
      dom.symbolGrid.appendChild(empty);
    } else {
      const fragment = document.createDocumentFragment();
      for (const symbol of list) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = `symbol-tile${symbol.id === state.symbolId ? ' is-active' : ''}`;
        button.dataset.symbol = symbol.id;
        button.setAttribute('aria-label', `选择 ${symbol.id} 号符号，共 ${symbol.count} 件器物`);
        button.innerHTML = `<img src="${symbol.thumb}" alt="" loading="lazy" decoding="async"><b>${symbol.id}</b><span>${symbol.count} 件</span>`;
        button.addEventListener('click', () => selectSymbol(symbol.id, 'dialog'));
        fragment.appendChild(button);
      }
      dom.symbolGrid.appendChild(fragment);
    }
    if (dom.dialogCount) dom.dialogCount.textContent = `${list.length} 种`;
  }

  function openAbout() {
    if (!dom.aboutDialog) return;
    if (typeof dom.aboutDialog.showModal === 'function') dom.aboutDialog.showModal();
    else dom.aboutDialog.setAttribute('open', '');
  }

  // ------------------------------------------------------------------ events
  function bindEvents() {
    dom.periodList?.addEventListener('click', (event) => {
      const button = event.target.closest('.period-button');
      if (!button) return;
      setPeriod(button.dataset.period);
    });

    dom.playButton?.addEventListener('click', togglePlayback);

    dom.quickGrid?.addEventListener('click', (event) => {
      const button = event.target.closest('.quick-tile');
      if (!button) return;
      selectSymbol(Number(button.dataset.symbol), 'quick');
    });

    dom.topPair?.addEventListener('click', (event) => {
      const button = event.target.closest('[data-select-symbol]');
      if (!button) return;
      selectSymbol(Number(button.dataset.selectSymbol), 'pair');
    });

    dom.heroImageButton?.addEventListener('click', openSymbolDialog);
    dom.allSymbolsButton?.addEventListener('click', openSymbolDialog);

    dom.clearProvince?.addEventListener('click', clearProvince);
    dom.provinceGrid?.addEventListener('click', (event) => {
      const button = event.target.closest('.province-item');
      if (!button) return;
      selectProvince(button.dataset.province);
    });

    for (const reset of document.querySelectorAll('[data-reset-period]')) {
      reset.addEventListener('click', () => setPeriod('all'));
    }

    dom.aboutButton?.addEventListener('click', openAbout);
    dom.universeAboutButton?.addEventListener('click', openAbout);
    dom.closeAboutDialog?.addEventListener('click', () => closeDialog(dom.aboutDialog));
    dom.closeSymbolDialog?.addEventListener('click', () => closeDialog(dom.symbolDialog));

    dom.universeEnterButton?.addEventListener('click', () => enterAtlas(state.universeFocusId));
    dom.universeExploreButton?.addEventListener('click', () => enterAtlas(state.universeFocusId));
    dom.backToUniverse?.addEventListener('click', enterUniverse);
    dom.atlasBrand?.addEventListener('click', (event) => {
      event.preventDefault();
      enterUniverse();
    });
    dom.universeBrand?.addEventListener('click', (event) => {
      event.preventDefault();
      enterUniverse();
    });

    dom.aboutDialog?.addEventListener('click', (event) => {
      if (event.target === dom.aboutDialog) closeDialog(dom.aboutDialog);
    });
    dom.symbolDialog?.addEventListener('click', (event) => {
      if (event.target === dom.symbolDialog) closeDialog(dom.symbolDialog);
    });

    dom.symbolSearch?.addEventListener('input', () => {
      state.query = dom.symbolSearch.value;
      renderSymbolGrid();
    });

    for (const button of document.querySelectorAll('.sort-button')) {
      button.addEventListener('click', () => {
        state.sort = button.dataset.sort;
        for (const sibling of document.querySelectorAll('.sort-button')) {
          const active = sibling === button;
          sibling.classList.toggle('is-active', active);
          sibling.setAttribute('aria-pressed', String(active));
        }
        renderSymbolGrid();
      });
    }

    dom.mapStage?.addEventListener('pointerleave', hideMapTooltip);
    dom.universeStage?.addEventListener('pointerleave', () => {
      if (state.view === 'universe') setUniverseFocus(state.universeFocusId, { dim: false });
    });

    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && state.playing) stopPlayback();
    });
  }

  document.addEventListener('DOMContentLoaded', boot);
})();
