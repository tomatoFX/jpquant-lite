/* jpquant 数据台前端 —— 无构建，原生 JS + ECharts
   同一份代码跑两种模式：
   - 本地模式：fetch /api/*
   - 静态模式：window.__STATIC_DATA__ 里取预计算结果
*/

const IS_STATIC = !!window.__STATIC__;
const STATIC = window.__STATIC_DATA__ || {};
const MAX_CHARTS = [];
const $ = (sel, root = document) => root.querySelector(sel);

/* ------------------------------------------------------------------ API */

async function http(path, opts = {}) {
  const res = await fetch(path, opts);
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    let msg = body.detail;
    if (msg && typeof msg === 'object') msg = JSON.stringify(msg);
    throw new Error(msg || `${res.status} ${res.statusText}`);
  }
  return body;
}

function staticGet(key) {
  if (STATIC[key] === undefined) throw new Error(`静态模式数据未包含「${key}」，请用本地模式或扩大导出范围`);
  return STATIC[key];
}
const P = (v) => Promise.resolve(v);   // 静态分支统一包成 Promise，调用处可无差别 .catch()

const Api = {
  overview: () => IS_STATIC ? P(staticGet('overview')) : http('/api/overview'),
  catalog: () => IS_STATIC ? P(staticGet('catalog')) : http('/api/catalog'),
  tickers: () => IS_STATIC ? P(staticGet('tickers')) : http('/api/prices/tickers'),

  prices: (ticker, start) => {
    if (!IS_STATIC) return http(`/api/prices/${encodeURIComponent(ticker)}?start=${start}`);
    const one = (staticGet('prices') || {})[ticker];
    if (!one) throw new Error(`静态版只预置了部分标的，${ticker} 未包含；请用本地模式查看全部`);
    return P({ ...one, ticker });
  },

  compare: (list, start) => {
    if (!IS_STATIC) return http(`/api/prices/compare/multi?tickers=${list.join(',')}&start=${start}`);
    const series = list.map((tk) => {
      const p = (STATIC.prices || {})[tk];
      if (!p) return null;
      const bars = (p.bars || []).filter((b) => b.date >= start && b.adj_close);
      if (!bars.length) return null;
      const base = bars[0].adj_close || 1;
      return {
        ticker: tk,
        dates: bars.map((b) => b.date),
        values: bars.map((b) => +(b.adj_close / base * 100).toFixed(2)),
      };
    }).filter(Boolean);
    return P({ series });
  },

  factors: () => IS_STATIC ? P(staticGet('factors')) : http('/api/factors'),
  factorDates: () => IS_STATIC ? P(staticGet('factor_dates')) : http('/api/factors/dates?limit=150'),
  crossSection: (f, d) => {
    if (!IS_STATIC) return http(`/api/factors/cross-section?factor=${f}&date=${d || ''}`);
    const one = (staticGet('cross_sections') || {})[f];
    if (!one) throw new Error(`静态版未预置因子 ${f} 的横截面`);
    return P(one);
  },
  factorCorr: () => IS_STATIC ? P(staticGet('factor_corr')) : http('/api/factors/corr'),

  backtest: (opts) => {
    if (!IS_STATIC) {
      return http('/api/backtest', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(opts),
      });
    }
    const one = (staticGet('backtests') || {})[opts.factor];
    if (!one) throw new Error(`静态版未预置 ${opts.factor} 的回测`);
    if (one.error) throw new Error(one.error);
    return P({ ...one, hint: '静态版参数锁定为默认值（5 组 / 10bps / 2017 起）' });
  },

  marginSeries: (start) => IS_STATIC ? P(staticGet('margin_series')) : http(`/api/margin/series?start=${start}`),
  marginDaily: () => IS_STATIC ? P(staticGet('margin_daily')) : http('/api/margin/daily'),
  shortDaily: () => IS_STATIC ? P(staticGet('short_daily')) : http('/api/short/daily'),
  shortSector: () => IS_STATIC ? P(staticGet('short_sector')) : http('/api/short/sector'),

  macroList: () => IS_STATIC ? P(staticGet('macro_list')) : http('/api/macro/list'),
  macro: (series, start) => {
    if (!IS_STATIC) return http(`/api/macro/${series}?start=${start}`);
    const one = (staticGet('macro') || {})[series];
    if (!one) throw new Error(`静态版未包含宏观序列 ${series}`);
    return P(one);
  },

  sql: (sql) => {
    if (IS_STATIC) throw new Error('静态模式不支持 SQL 查询台，请用 `python -m jpquant serve` 本地运行');
    return http('/api/sql', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sql }),
    });
  },
};

/* ------------------------------------------------------------------ 工具 */

const fmt = {
  int: (v) => v == null ? '—' : Number(v).toLocaleString('en-US'),
  num: (v, d = 2) => v == null ? '—' : Number(v).toFixed(d),
  pct: (v, d = 1) => v == null ? '—' : (Number(v) * 100).toFixed(d) + '%',
  bytes: (b) => {
    if (b == null) return '—';
    const u = ['B', 'KB', 'MB', 'GB'];
    let i = 0, n = b;
    while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
    return `${n.toFixed(n < 10 && i > 0 ? 1 : 0)} ${u[i]}`;
  },
};

function clearCharts() {
  while (MAX_CHARTS.length) MAX_CHARTS.pop().dispose();
}

function mkChart(el, cls = 'chart') {
  const box = document.createElement('div');
  box.className = cls;
  el.appendChild(box);
  const c = echarts.init(box, null, { renderer: 'canvas' });
  MAX_CHARTS.push(c);
  return c;
}

const AXIS = {
  axisLine: { lineStyle: { color: '#e5e7eb' } },
  axisTick: { show: false },
  axisLabel: { color: '#9ca3af', fontSize: 11 },
  splitLine: { lineStyle: { color: '#f0f1f3' } },
};

function baseOpt(extra = {}) {
  return Object.assign({
    animationDuration: 300,
    textStyle: { fontFamily: 'system-ui, -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif' },
    grid: { left: 58, right: 24, top: 28, bottom: 34 },
    tooltip: {
      trigger: 'axis',
      backgroundColor: 'rgba(255,255,255,.97)',
      borderColor: '#e5e7eb',
      borderWidth: 1,
      textStyle: { color: '#111827', fontSize: 12 },
      axisPointer: { lineStyle: { color: '#d1d5db' } },
    },
  }, extra);
}

function el(html) {
  const t = document.createElement('template');
  t.innerHTML = html.trim();
  return t.content.firstElementChild;
}

function tableView(columns, rows, opts = {}) {
  if (!rows || !rows.length) return '<div class="empty">暂无数据</div>';
  const head = columns.map((c) => `<th class="${c.num ? 'num' : ''}">${c.label}</th>`).join('');
  const body = rows.map((r) => '<tr>' + columns.map((c) => {
    let v = typeof c.get === 'function' ? c.get(r) : r[c.key];
    let cls = c.num ? 'num' : '';
    if (c.sign && v != null) cls += Number(v) > 0 ? ' pos' : (Number(v) < 0 ? ' neg' : '');
    if (typeof c.fmt === 'function') v = c.fmt(v, r);
    return `<td class="${cls}">${v == null || v === '' ? '—' : v}</td>`;
  }).join('') + '</tr>').join('');
  return `<div class="tbl-wrap"><table><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table></div>`;
}

/* ------------------------------------------------------------------ 视图 */

const VIEWS = {};

/* 1. 数据总览 */
VIEWS.overview = {
  title: '数据总览',
  desc: '已采集数据的规模、覆盖区间与采集状态',
  async render(root) {
    root.innerHTML = '<div class="loading">加载中…</div>';
    const [ov, cat] = await Promise.all([Api.overview(), Api.catalog().catch(() => ({ views: [] }))]);

    const cards = ov.cards.map((c) => `
      <div class="card">
        <div class="card-label">${c.label} <span class="pill">${c.group}</span></div>
        <div class="card-value">${fmt.int(c.rows)}</div>
        <div class="card-meta">${c.start || '—'} → ${c.end || '—'}</div>
        <div class="card-meta">${c.entities ? fmt.int(c.entities) + ' 个实体' : '&nbsp;'}</div>
      </div>`).join('');

    root.innerHTML = `
      <div class="grid cards">${cards}</div>

      <div class="panel">
        <div class="panel-head">
          <div class="panel-title">覆盖时间轴<span class="panel-sub">每张表实际覆盖的日期区间，一眼看出哪块数据只有滚动窗口</span></div>
          <div class="kv"><span>数据总体积 <b>${fmt.bytes(ov.total_bytes)}</b></span>
            <span>因子 <b>${(ov.factors || []).length}</b> 个</span></div>
        </div>
        <div class="panel-body" id="timeline"></div>
      </div>

      <div class="panel">
        <div class="panel-head"><div class="panel-title">采集状态<span class="panel-sub">来自 manifest.csv</span></div></div>
        <div class="panel-body flush" id="manifest"></div>
      </div>

      <div class="panel">
        <div class="panel-head"><div class="panel-title">表结构<span class="panel-sub">DuckDB 视图（直挂 parquet）</span></div></div>
        <div class="panel-body flush" id="catalog"></div>
      </div>`;

    // 时间轴：横向条形（DOM 实现；ECharts time 轴的 bar 不支持区间，custom 坐标映射也不稳）
    const withDates = ov.cards.filter((c) => c.start && c.end);
    const startMs = Math.min(...withDates.map((c) => new Date(c.start).getTime()));
    const endMs = Math.max(...withDates.map((c) => new Date(c.end).getTime()));
    const span = (endMs - startMs) || 1;
    const rows = withDates.map((c) => {
      const s = new Date(c.start).getTime();
      const e = new Date(c.end).getTime();
      const left = ((s - startMs) / span) * 100;
      const width = Math.max(((e - s) / span) * 100, 0.5);
      return `<div class="tl-row"><span class="tl-label" title="${c.label}｜${c.start.slice(0, 10)} → ${c.end.slice(0, 10)}">${c.label}</span>`
        + `<div class="tl-track"><i style="left:${left.toFixed(2)}%;width:${width.toFixed(2)}%"></i></div></div>`;
    }).join('');
    let ticks = '';
    for (let y = Math.ceil(new Date(startMs).getFullYear() / 10) * 10; y <= new Date(endMs).getFullYear(); y += 10) {
      const p = ((new Date(y + '-01-01').getTime() - startMs) / span) * 100;
      ticks += `<span style="left:${p.toFixed(2)}%">${y}</span>`;
    }
    $('#timeline').innerHTML = `<div class="tl">${rows}<div class="tl-axis">${ticks}</div></div>`;

    $('#manifest').innerHTML = tableView([
      { label: '源', key: 'source' },
      { label: '数据集', key: 'dataset' },
      { label: '状态', key: 'status', fmt: (v) => `<span class="pill ${String(v).toLowerCase()}">${v}</span>` },
      { label: '行数', key: 'rows', num: true, fmt: (v) => v === '' || v == null ? '—' : fmt.int(v) },
      { label: '时间', key: 'ts' },
      { label: '备注', key: 'note' },
    ], ov.manifest);

    $('#catalog').innerHTML = tableView([
      { label: '视图', key: 'view', fmt: (v) => `<span class="mono">${v}</span>` },
      { label: '行数', key: 'rows', num: true, fmt: (v) => fmt.int(v) },
      { label: '列', get: (r) => r.columns.length, num: true },
      { label: '列名', get: (r) => `<span class="mono">${r.columns.slice(0, 8).map((c) => c.name).join(', ')}${r.columns.length > 8 ? ' …' : ''}</span>` },
    ], cat.views);
  },
};

/* 2. 个股 K 线 */
VIEWS.kline = {
  title: '个股 K 线',
  desc: '日线 OHLC + 成交量，可切换前复权/未复权',
  async render(root) {
    root.innerHTML = '<div class="loading">加载中…</div>';
    const tk = await Api.tickers();
    const stocks = tk.tickers.filter((t) => t.ticker.endsWith('.T')
      && (!IS_STATIC || (STATIC.prices || {})[t.ticker]));
    const opts = stocks.map((t) => `<option value="${t.ticker}">${t.ticker} ${t.name}</option>`).join('');

    root.innerHTML = `
      <div class="panel">
        <div class="panel-head">
          <div class="controls">
            <label class="fld">标的 <select id="tk">${opts}</select></label>
            <label class="fld">起 <input type="date" id="d0" value="2020-01-01"></label>
            <label class="fld">止 <input type="date" id="d1" value="2026-12-31"></label>
            <label class="fld"><input type="checkbox" id="adj" checked> 前复权</label>
            <button class="primary" id="go">加载</button>
          </div>
          <div class="status-line" id="kstat"></div>
        </div>
        <div class="panel-body" id="kchart"></div>
      </div>`;

    const draw = async () => {
      const ticker = $('#tk').value;
      const start = $('#d0').value, end = $('#d1').value;
      const adj = $('#adj').checked;
      $('#kstat').textContent = '加载中…';
      try {
        const data = await Api.prices(ticker, start);
        let bars = data.bars.filter((b) => b.date <= end);
        if (!bars.length) throw new Error('该区间无数据');
        const dates = bars.map((b) => b.date);
        const ohlc = bars.map((b) => {
          const f = adj && b.adj_close && b.close ? b.adj_close / b.close : 1;
          return [b.open * f, b.close * f, b.low * f, b.high * f].map((x) => +x.toFixed(2));
        });
        const vol = bars.map((b) => b.volume);

        $('#kchart').innerHTML = '';
        const chart = mkChart($('#kchart'), 'chart lg');
        chart.setOption(baseOpt({
          grid: [
            { left: 60, right: 24, top: 20, height: '58%' },
            { left: 60, right: 24, top: '72%', height: '16%' },
          ],
          axisPointer: { link: [{ xAxisIndex: 'all' }] },
          xAxis: [
            { type: 'category', data: dates, ...AXIS, splitLine: { show: false }, axisLabel: { show: false } },
            { type: 'category', gridIndex: 1, data: dates, ...AXIS, splitLine: { show: false }, axisLabel: { color: '#9ca3af', fontSize: 10 } },
          ],
          yAxis: [
            { scale: true, ...AXIS },
            { gridIndex: 1, splitNumber: 2, ...AXIS, axisLabel: { show: false }, splitLine: { show: false } },
          ],
          dataZoom: [{ type: 'inside', xAxisIndex: [0, 1] }, { type: 'slider', xAxisIndex: [0, 1], height: 16, bottom: 4, borderColor: '#e5e7eb' }],
          series: [
            {
              name: ticker, type: 'candlestick', data: ohlc,
              itemStyle: { color: '#dc2626', color0: '#059669', borderColor: '#dc2626', borderColor0: '#059669' },
            },
            {
              name: '成交量', type: 'bar', xAxisIndex: 1, yAxisIndex: 1, data: vol,
              itemStyle: { color: '#cbd5e1' },
            },
          ],
        }));

        const last = bars[bars.length - 1], first = bars[0];
        const ret = (last.adj_close || last.close) / (first.adj_close || first.close) - 1;
        $('#kstat').innerHTML = `${data.name} · ${bars.length} 根 · 区间涨跌 <b>${(ret * 100).toFixed(1)}%</b>`;
      } catch (e) {
        $('#kchart').innerHTML = `<div class="err">${e.message}</div>`;
        $('#kstat').textContent = '';
      }
    };
    $('#go').onclick = draw;
    draw();
  },
};

/* 3. 多股对比 */
VIEWS.compare = {
  title: '多股对比',
  desc: '多个标的归一化到首日 = 100，看相对强弱',
  async render(root) {
    root.innerHTML = '<div class="loading">加载中…</div>';
    const tk = await Api.tickers();
    const stocks = tk.tickers.filter((t) => t.ticker.endsWith('.T')
      && (!IS_STATIC || (STATIC.prices || {})[t.ticker])).slice(0, 60);
    const presets = ['7203.T', '6758.T', '9984.T', '6861.T', '8306.T'];
    const checked = (t) => presets.includes(t) ? 'checked' : '';

    root.innerHTML = `
      <div class="panel">
        <div class="panel-head">
          <div class="panel-title">选择标的<span class="panel-sub">最多 8 个</span></div>
          <div class="controls">
            <label class="fld">起 <input type="date" id="c0" value="2018-01-01"></label>
            <button class="primary" id="cgo">对比</button>
          </div>
        </div>
        <div class="panel-body">
          <div class="controls" id="pick" style="gap:6px 14px">
            ${stocks.map((t) => `<label class="fld"><input type="checkbox" value="${t.ticker}" ${checked(t.ticker)}> ${t.ticker} ${t.name.slice(0, 10)}</label>`).join('')}
          </div>
        </div>
      </div>
      <div class="panel"><div class="panel-body" id="cchart"></div></div>`;

    const draw = async () => {
      const list = [...document.querySelectorAll('#pick input:checked')].map((i) => i.value).slice(0, 8);
      if (list.length < 1) { $('#cchart').innerHTML = '<div class="empty">至少选一个标的</div>'; return; }
      $('#cchart').innerHTML = '<div class="loading">加载中…</div>';
      try {
        const data = await Api.compare(list, $('#c0').value);
        $('#cchart').innerHTML = '';
        const chart = mkChart($('#cchart'), 'chart lg');
        const palette = ['#2563eb', '#dc2626', '#059669', '#d97706', '#7c3aed', '#0891b2', '#db2777', '#65a30d'];
        chart.setOption(baseOpt({
          legend: { top: 0, textStyle: { fontSize: 11, color: '#4b5563' } },
          grid: { left: 56, right: 20, top: 40, bottom: 50 },
          xAxis: { type: 'category', data: data.series[0]?.dates || [], ...AXIS, splitLine: { show: false } },
          yAxis: { type: 'value', scale: true, ...AXIS, name: '首日=100', nameTextStyle: { color: '#9ca3af', fontSize: 11 } },
          dataZoom: [{ type: 'inside' }, { type: 'slider', height: 16, bottom: 6, borderColor: '#e5e7eb' }],
          series: data.series.map((s, i) => ({
            name: s.ticker, type: 'line', data: s.values, showSymbol: false,
            lineStyle: { width: 1.6 }, itemStyle: { color: palette[i % palette.length] },
          })),
        }));
      } catch (e) {
        $('#cchart').innerHTML = `<div class="err">${e.message}</div>`;
      }
    };
    $('#cgo').onclick = draw;
    draw();
  },
};

/* 4. 因子面板 */
VIEWS.factors = {
  title: '因子面板',
  desc: '单日横截面排名 + 因子间相关性',
  async render(root) {
    root.innerHTML = '<div class="loading">加载中…</div>';
    const [fl, dates, corr] = await Promise.all([Api.factors(), Api.factorDates(), Api.factorCorr()]);
    const fopts = fl.factors.map((f) => `<option value="${f.factor}">${f.factor} · ${f.desc}</option>`).join('');
    const dopts = (dates.dates || []).slice(0, 60).map((d) => `<option value="${d}">${d}</option>`).join('');

    root.innerHTML = `
      <div class="panel">
        <div class="panel-head">
          <div class="controls">
            <label class="fld">因子 <select id="fsel">${fopts}</select></label>
            <label class="fld">日期 <select id="dsel">${dopts}</select></label>
            <button class="primary" id="fgo">查询</button>
          </div>
          <div class="status-line" id="fstat"></div>
        </div>
        <div class="panel-body flush" id="ftbl"></div>
      </div>
      <div class="panel">
        <div class="panel-head"><div class="panel-title">因子覆盖率<span class="panel-sub">行数 / 标的数 / 时间范围</span></div></div>
        <div class="panel-body flush" id="fcov"></div>
      </div>
      <div class="panel">
        <div class="panel-head"><div class="panel-title">因子相关性矩阵<span class="panel-sub">最近 250 个交易日的横截面 z 值</span></div></div>
        <div class="panel-body" id="fcorr"></div>
      </div>`;

    $('#fcov').innerHTML = tableView([
      { label: '因子', key: 'factor', fmt: (v) => `<span class="mono">${v}</span>` },
      { label: '说明', key: 'desc' },
      { label: '行数', key: 'rows', num: true, fmt: (v) => fmt.int(v) },
      { label: '标的数', key: 'tickers', num: true },
      { label: '起', key: 'start' },
      { label: '止', key: 'end' },
    ], fl.factors);

    const draw = async () => {
      const f = $('#fsel').value, d = $('#dsel').value;
      $('#ftbl').innerHTML = '<div class="loading">加载中…</div>';
      try {
        const cs = await Api.crossSection(f, d);
        $('#fstat').innerHTML = `${cs.date} · ${cs.rows.length} 只`;
        $('#ftbl').innerHTML = tableView([
          { label: '#', get: (r) => cs.rows.indexOf(r) + 1, num: true },
          { label: '代码', key: 'ticker', fmt: (v) => `<span class="mono">${v}</span>` },
          { label: '名称', key: 'name' },
          { label: '行业', key: 'sector' },
          { label: '原始值', key: 'raw', num: true, fmt: (v) => fmt.num(v, 4) },
          { label: 'z', key: 'z', num: true, sign: true, fmt: (v) => fmt.num(v, 3) },
          { label: '分位', key: 'rank_pct', num: true, sign: true, fmt: (v) => fmt.num(v, 3) },
        ], cs.rows);
      } catch (e) {
        $('#ftbl').innerHTML = `<div class="err">${e.message}</div>`;
      }
    };
    $('#fgo').onclick = draw;
    draw();

    if (corr.factors && corr.factors.length) {
      const chart = mkChart($('#fcorr'), 'chart');
      const data = [];
      corr.matrix.forEach((row, i) => row.forEach((v, j) => data.push([j, i, v == null ? '-' : v])));
      chart.setOption(baseOpt({
        grid: { left: 90, right: 20, top: 16, bottom: 70 },
        tooltip: { formatter: (p) => `${corr.factors[p.value[1]]} × ${corr.factors[p.value[0]]}<br/>corr = ${p.value[2]}` },
        xAxis: { type: 'category', data: corr.factors, ...AXIS, axisLabel: { rotate: 40, color: '#9ca3af', fontSize: 10 }, splitLine: { show: false } },
        yAxis: { type: 'category', data: corr.factors, ...AXIS, axisLabel: { color: '#9ca3af', fontSize: 10 }, splitLine: { show: false } },
        visualMap: {
          min: -1, max: 1, calculable: false, orient: 'horizontal', left: 'center', bottom: 6,
          inRange: { color: ['#dc2626', '#fef3f2', '#ffffff', '#eff6ff', '#2563eb'] },
          textStyle: { fontSize: 10, color: '#9ca3af' },
        },
        series: [{ type: 'heatmap', data, label: { show: true, fontSize: 9, color: '#4b5563' } }],
      }));
    }
  },
};

/* 5. 回测 */
VIEWS.backtest = {
  title: '分组回测',
  desc: '月末调仓 · 分位分组 · 换手成本 · Rank IC',
  async render(root) {
    root.innerHTML = '<div class="loading">加载中…</div>';
    const fl = await Api.factors();
    const fopts = fl.factors.map((f) => `<option value="${f.factor}" ${f.factor === 'mom_12_1' ? 'selected' : ''}>${f.factor} · ${f.desc}</option>`).join('');

    root.innerHTML = `
      <div class="panel">
        <div class="panel-head">
          <div class="controls">
            <label class="fld">因子 <select id="bf">${fopts}</select></label>
            <label class="fld">分组 <input type="number" id="bg" value="5" min="2" max="10" style="width:64px"></label>
            <label class="fld">成本 <input type="number" id="bc" value="10" min="0" max="100" style="width:64px"> bps</label>
            <label class="fld">起 <input type="date" id="bs" value="2017-01-01"></label>
            <button class="primary" id="bgo">运行回测</button>
          </div>
          <div class="status-line" id="bstat"></div>
        </div>
      </div>
      <div id="bout"></div>`;

    const draw = async () => {
      $('#bgo').disabled = true;
      $('#bout').innerHTML = '<div class="loading">回测运行中（约 5-10 秒）…</div>';
      try {
        const r = await Api.backtest({
          factor: $('#bf').value,
          groups: +$('#bg').value,
          cost: +$('#bc').value,
          start: $('#bs').value,
        });
        $('#bout').innerHTML = `
          <div class="panel">
            <div class="panel-head"><div class="panel-title">净值曲线<span class="panel-sub">${r.dates[0]} ~ ${r.dates.at(-1)} · ${r.dates.length} 期月度</span></div></div>
            <div class="panel-body" id="bnav"></div>
          </div>
          <div class="chart-grid">
            <div class="panel"><div class="panel-head"><div class="panel-title">分组年化</div></div><div class="panel-body" id="bbar"></div></div>
            <div class="panel"><div class="panel-head"><div class="panel-title">Rank IC 序列</div></div><div class="panel-body" id="bic"></div></div>
          </div>
          <div class="panel">
            <div class="panel-head"><div class="panel-title">指标<span class="panel-sub">绝对收益含生存偏差，看超额与多空</span></div></div>
            <div class="panel-body flush" id="btbl"></div>
          </div>`;

        const palette = ['#93c5fd', '#60a5fa', '#3b82f6', '#1d4ed8', '#1e3a8a'];
        const navChart = mkChart($('#bnav'), 'chart');
        navChart.setOption(baseOpt({
          legend: { top: 0, textStyle: { fontSize: 11, color: '#4b5563' }, type: 'scroll' },
          grid: { left: 58, right: 20, top: 40, bottom: 40 },
          xAxis: { type: 'category', data: r.dates, ...AXIS, splitLine: { show: false } },
          yAxis: { type: 'log', scale: true, ...AXIS, name: '净值(对数)', nameTextStyle: { color: '#9ca3af', fontSize: 11 } },
          dataZoom: [{ type: 'inside' }, { type: 'slider', height: 14, bottom: 4, borderColor: '#e5e7eb' }],
          series: Object.keys(r.nav).map((k, i) => ({
            name: k, type: 'line', data: r.nav[k], showSymbol: false,
            lineStyle: {
              width: k === 'BENCH' ? 2.2 : (k.startsWith('LS') ? 2 : 1.3),
              type: k === 'BENCH' ? 'dashed' : 'solid',
            },
            itemStyle: { color: k === 'BENCH' ? '#111827' : (k.startsWith('LS') ? '#dc2626' : palette[i % palette.length]) },
          })),
        }));

        const gKeys = Object.keys(r.stats).filter((k) => /^G\d+$/.test(k));
        const barChart = mkChart($('#bbar'), 'chart sm');
        barChart.setOption(baseOpt({
          grid: { left: 48, right: 16, top: 24, bottom: 28 },
          xAxis: { type: 'category', data: gKeys, ...AXIS, splitLine: { show: false } },
          yAxis: { type: 'value', ...AXIS, axisLabel: { formatter: (v) => (v * 100).toFixed(0) + '%', color: '#9ca3af', fontSize: 10 } },
          tooltip: { formatter: (p) => `${p.name}<br/>年化 ${(p.value * 100).toFixed(1)}%` },
          series: [{
            type: 'bar', barWidth: '52%',
            data: gKeys.map((k) => +r.stats[k]['年化'].toFixed(4)),
            itemStyle: { color: (p) => p.value >= 0 ? '#dc2626' : '#059669', borderRadius: 3 },
            label: { show: true, position: 'top', fontSize: 10, color: '#4b5563', formatter: (p) => (p.value * 100).toFixed(0) + '%' },
          }],
        }));

        const icChart = mkChart($('#bic'), 'chart sm');
        icChart.setOption(baseOpt({
          grid: { left: 48, right: 16, top: 24, bottom: 28 },
          xAxis: { type: 'category', data: r.dates.slice(-r.ic['IC期数']), ...AXIS, splitLine: { show: false }, axisLabel: { show: false } },
          yAxis: { type: 'value', ...AXIS },
          series: [{
            type: 'bar', data: r.ic_series || [],
            itemStyle: { color: (p) => p.value >= 0 ? '#dc2626' : '#059669' },
          }],
        }));

        const cols = [
          { label: '组别', key: '_k' },
          { label: '总收益', get: (r0) => r0['总收益'], num: true, fmt: (v) => fmt.pct(v, 1), sign: true },
          { label: '年化', get: (r0) => r0['年化'], num: true, fmt: (v) => fmt.pct(v, 1), sign: true },
          { label: '超额', get: (r0) => r0['超额年化'], num: true, fmt: (v) => v == null ? '—' : fmt.pct(v, 1), sign: true },
          { label: '波动', get: (r0) => r0['年化波动'], num: true, fmt: (v) => fmt.pct(v, 1) },
          { label: '夏普', get: (r0) => r0['夏普'], num: true, fmt: (v) => fmt.num(v, 2) },
          { label: '最大回撤', get: (r0) => r0['最大回撤'], num: true, fmt: (v) => fmt.pct(v, 1) },
          { label: '月胜率', get: (r0) => r0['月胜率'], num: true, fmt: (v) => fmt.pct(v, 0) },
        ];
        const rows = Object.entries(r.stats).map(([k, v]) => ({ _k: k, ...v }));
        $('#btbl').innerHTML = tableView(cols, rows);
        $('#bstat').innerHTML = `IC 均值 <b>${fmt.num(r.ic['IC均值'], 3)}</b> · ICIR <b>${fmt.num(r.ic['ICIR'], 3)}</b> · 期数 ${r.ic['IC期数']}`
          + (r.hint ? ` <span class="pill skip">${r.hint}</span>` : '');
      } catch (e) {
        $('#bout').innerHTML = `<div class="err">${e.message}</div>`;
      } finally {
        $('#bgo').disabled = false;
      }
    };
    $('#bgo').onclick = draw;
    draw();
  },
};

/* 6. 信用残高 */
VIEWS.margin = {
  title: '信用残高',
  desc: '2002 年起周频全市场信用取引残高 + 逐铭柄日次残高',
  async render(root) {
    root.innerHTML = '<div class="loading">加载中…</div>';
    const [ser, daily] = await Promise.all([Api.marginSeries('2002-01-01'), Api.marginDaily()]);

    root.innerHTML = `
      <div class="panel">
        <div class="panel-head">
          <div class="panel-title">全市场信用残高<span class="panel-sub">单位：百万股 · 周频</span></div>
          <div class="controls">
            <label class="fld">起 <input type="date" id="m0" value="2010-01-01"></label>
            <button id="mgo">刷新</button>
          </div>
        </div>
        <div class="panel-body" id="mchart"></div>
      </div>
      <div class="panel">
        <div class="panel-head"><div class="panel-title">逐铭柄信用残高<span class="panel-sub">日々公表銘柄 · 最新 1 个交易日</span></div></div>
        <div class="panel-body flush" id="mtbl"></div>
      </div>`;

    const draw = () => {
      const start = $('#m0').value;
      const rows = ser.series.filter((r) => r.date >= start);
      $('#mchart').innerHTML = '';
      const chart = mkChart($('#mchart'), 'chart lg');
      chart.setOption(baseOpt({
        legend: { top: 0, textStyle: { fontSize: 11, color: '#4b5563' } },
        grid: { left: 62, right: 62, top: 40, bottom: 44 },
        xAxis: { type: 'category', data: rows.map((r) => r.date), ...AXIS, splitLine: { show: false } },
        yAxis: [
          { type: 'value', ...AXIS, name: '百万股', nameTextStyle: { color: '#9ca3af', fontSize: 11 }, axisLabel: { color: '#9ca3af', fontSize: 10, formatter: (v) => (v / 1000).toFixed(0) + 'k' } },
          { type: 'value', ...AXIS, name: '信用倍率', nameTextStyle: { color: '#9ca3af', fontSize: 11 }, splitLine: { show: false } },
        ],
        dataZoom: [{ type: 'inside' }, { type: 'slider', height: 14, bottom: 4, borderColor: '#e5e7eb' }],
        series: [
          { name: '买残高', type: 'line', data: rows.map((r) => r.long_ml_shares), showSymbol: false, lineStyle: { width: 1.5 }, itemStyle: { color: '#dc2626' }, areaStyle: { opacity: .06 } },
          { name: '卖残高', type: 'line', data: rows.map((r) => r.short_ml_shares), showSymbol: false, lineStyle: { width: 1.5 }, itemStyle: { color: '#2563eb' }, areaStyle: { opacity: .06 } },
          { name: '信用倍率', type: 'line', yAxisIndex: 1, data: rows.map((r) => r.margin_ratio), showSymbol: false, lineStyle: { width: 1.2, type: 'dashed' }, itemStyle: { color: '#d97706' } },
        ],
      }));
    };
    $('#mgo').onclick = draw;
    draw();

    $('#mtbl').innerHTML = tableView([
      { label: '代码', key: 'code', fmt: (v) => `<span class="mono">${v}</span>` },
      { label: '名称', key: 'name' },
      { label: '市场', key: 'market' },
      { label: '区分', key: 'issue_type' },
      { label: '売残高', key: 'short_balance', num: true, fmt: (v) => fmt.int(v) },
      { label: '買残高', key: 'long_balance', num: true, fmt: (v) => fmt.int(v) },
      { label: '净残高', key: 'net_balance', num: true, sign: true, fmt: (v) => fmt.int(v) },
      { label: '売/上場比', key: 'short_ratio_listed', num: true, fmt: (v) => fmt.num(v, 1) + '%' },
      { label: '売買倍率', key: 'short_long_ratio', num: true, fmt: (v) => fmt.num(v, 2) },
    ], daily.rows);
  },
};

/* 7. 空卖比率 */
VIEWS.short = {
  title: '空卖比率',
  desc: '全市场日次空卖占总成交比 + 34 业种别',
  async render(root) {
    root.innerHTML = '<div class="loading">加载中…</div>';
    const [d, s] = await Promise.all([Api.shortDaily(), Api.shortSector()]);

    root.innerHTML = `
      <div class="panel">
        <div class="panel-head"><div class="panel-title">全市场日次<span class="panel-sub">价格规制有 / 无 · 单位：百万日元</span></div></div>
        <div class="panel-body" id="schart"></div>
      </div>
      <div class="panel">
        <div class="panel-head"><div class="panel-title">业种别空卖比率<span class="panel-sub">最新交易日</span></div></div>
        <div class="panel-body" id="secchart"></div>
      </div>
      <div class="panel">
        <div class="panel-body flush" id="stbl"></div>
      </div>`;

    const rows = d.rows;
    const c1 = mkChart($('#schart'), 'chart');
    c1.setOption(baseOpt({
      legend: { top: 0, textStyle: { fontSize: 11, color: '#4b5563' } },
      grid: { left: 58, right: 56, top: 40, bottom: 34 },
      xAxis: { type: 'category', data: rows.map((r) => r.date), ...AXIS, splitLine: { show: false } },
      yAxis: [
        { type: 'value', ...AXIS, name: '成交额', nameTextStyle: { color: '#9ca3af', fontSize: 11 }, axisLabel: { color: '#9ca3af', fontSize: 10, formatter: (v) => (v / 1e6).toFixed(1) + 'T' } },
        { type: 'value', ...AXIS, name: '%', nameTextStyle: { color: '#9ca3af', fontSize: 11 }, splitLine: { show: false } },
      ],
      series: [
        { name: '规制有', type: 'bar', stack: 'a', data: rows.map((r) => r.short_restricted), itemStyle: { color: '#93c5fd' } },
        { name: '规制无', type: 'bar', stack: 'a', data: rows.map((r) => r.short_unrestricted), itemStyle: { color: '#2563eb' } },
        { name: '空卖占比', type: 'line', yAxisIndex: 1, data: rows.map((r) => (r.short_restricted_ratio || 0) + (r.short_unrestricted_ratio || 0)), itemStyle: { color: '#dc2626' }, symbolSize: 6, lineStyle: { width: 2 } },
      ],
    }));

    const latest = s.latest || [];
    const c2 = mkChart($('#secchart'), 'chart');
    c2.setOption(baseOpt({
      grid: { left: 120, right: 40, top: 16, bottom: 30 },
      xAxis: { type: 'value', ...AXIS, axisLabel: { color: '#9ca3af', fontSize: 10, formatter: '{value}%' } },
      yAxis: { type: 'category', data: latest.map((r) => r.sector).reverse(), ...AXIS, splitLine: { show: false }, axisLabel: { color: '#4b5563', fontSize: 10 } },
      tooltip: { formatter: (p) => `${p.name}<br/>空卖占比 ${p.value.toFixed(1)}%` },
      series: [{
        type: 'bar', barWidth: '60%',
        data: latest.map((r) => +((r.short_restricted_ratio || 0)).toFixed(2)).reverse(),
        itemStyle: { color: '#3b82f6', borderRadius: [0, 3, 3, 0] },
      }],
    }));

    $('#stbl').innerHTML = tableView([
      { label: '日期', key: 'date' },
      { label: '总成交', key: 'total_turnover', num: true, fmt: (v) => fmt.int(v) + ' 百万円' },
      { label: '规制有', key: 'short_restricted', num: true, fmt: (v) => fmt.int(v) },
      { label: '占比', key: 'short_restricted_ratio', num: true, fmt: (v) => fmt.num(v, 1) + '%' },
      { label: '规制无', key: 'short_unrestricted', num: true, fmt: (v) => fmt.int(v) },
      { label: '占比', key: 'short_unrestricted_ratio', num: true, fmt: (v) => fmt.num(v, 1) + '%' },
      { label: '空卖合计占比', get: (r) => (r.short_restricted_ratio || 0) + (r.short_unrestricted_ratio || 0), num: true, fmt: (v) => fmt.num(v, 1) + '%' },
    ], rows);
  },
};

/* 8. 宏观 */
VIEWS.macro = {
  title: '宏观序列',
  desc: '汇率 / 利率 / 波动率 / 油价 / 日经，可叠加对比',
  async render(root) {
    root.innerHTML = '<div class="loading">加载中…</div>';
    const ml = await Api.macroList();
    const names = {
      usdjpy: 'USDJPY 美元兑日元', nikkei225: '日经 225', jgb_10y: '日本 10Y 国债',
      ust_10y: '美债 10Y', ust_2y: '美债 2Y', ust_10y_2y: '美债 2Y10Y 利差',
      vix: 'VIX 波动率', brent: '布伦特原油', jp_cpi: '日本 CPI',
    };
    const opts = ml.series.map((s) => `<option value="${s.series}">${names[s.series] || s.series}</option>`).join('');

    root.innerHTML = `
      <div class="panel">
        <div class="panel-head">
          <div class="controls">
            <label class="fld">序列 <select id="msel" multiple size="7" style="min-width:220px">${opts}</select></label>
            <div style="display:flex;flex-direction:column;gap:6px">
              <label class="fld">起 <input type="date" id="ms0" value="2010-01-01"></label>
              <label class="fld"><input type="checkbox" id="mnorm"> 归一化对比（首值=100）</label>
              <button class="primary" id="mrun">绘制</button>
            </div>
          </div>
          <div class="status-line" id="mstat"></div>
        </div>
        <div class="panel-body" id="mchart"></div>
      </div>
      <div class="panel">
        <div class="panel-head"><div class="panel-title">序列清单</div></div>
        <div class="panel-body flush" id="mtbl"></div>
      </div>`;

    $('#mtbl').innerHTML = tableView([
      { label: '序列', key: 'series', fmt: (v) => `<span class="mono">${v}</span> ${names[v] || ''}` },
      { label: '行数', key: 'rows', num: true, fmt: (v) => fmt.int(v) },
      { label: '起', key: 'start' },
      { label: '止', key: 'end' },
    ], ml.series);

    const draw = async () => {
      const picked = [...$('#msel').selectedOptions].map((o) => o.value).slice(0, 4);
      if (!picked.length) return;
      $('#mchart').innerHTML = '<div class="loading">加载中…</div>';
      try {
        const data = await Promise.all(picked.map((s) => Api.macro(s, $('#ms0').value)));
        $('#mchart').innerHTML = '';
        const chart = mkChart($('#mchart'), 'chart lg');
        const norm = $('#mnorm').checked;
        const palette = ['#2563eb', '#dc2626', '#059669', '#d97706'];
        chart.setOption(baseOpt({
          legend: { top: 0, textStyle: { fontSize: 11, color: '#4b5563' } },
          grid: { left: 60, right: 20, top: 40, bottom: 46 },
          xAxis: { type: 'category', data: data[0].rows.map((r) => r.date), ...AXIS, splitLine: { show: false } },
          yAxis: { type: 'value', scale: true, ...AXIS, name: norm ? '首值=100' : '', nameTextStyle: { color: '#9ca3af', fontSize: 11 } },
          dataZoom: [{ type: 'inside' }, { type: 'slider', height: 14, bottom: 6, borderColor: '#e5e7eb' }],
          series: data.map((d, i) => {
            const base = d.rows[0]?.value || 1;
            return {
              name: names[d.series] || d.series,
              type: 'line', showSymbol: false, lineStyle: { width: 1.6 }, itemStyle: { color: palette[i % palette.length] },
              data: d.rows.map((r) => norm ? +(r.value / base * 100).toFixed(2) : r.value),
            };
          }),
        }));
        $('#mstat').textContent = `${data[0].rows.length} 个数据点`;
      } catch (e) {
        $('#mchart').innerHTML = `<div class="err">${e.message}</div>`;
      }
    };
    $('#mrun').onclick = draw;
    [...$('#msel').options].slice(0, 2).forEach((o) => { o.selected = true; });
    draw();
  },
};

/* 9. 数据目录 */
VIEWS.catalog = {
  title: '数据目录',
  desc: 'DuckDB 视图、列名与类型',
  async render(root) {
    root.innerHTML = '<div class="loading">加载中…</div>';
    const c = await Api.catalog();
    root.innerHTML = `
      <div class="panel">
        <div class="panel-head"><div class="panel-title">视图列表<span class="panel-sub">${c.views.length} 个</span></div></div>
        <div class="panel-body flush" id="ct"></div>
      </div>
      <div class="panel">
        <div class="panel-head"><div class="panel-title">字段明细</div></div>
        <div class="panel-body flush" id="cc"></div>
      </div>`;
    $('#ct').innerHTML = tableView([
      { label: '视图', key: 'view', fmt: (v) => `<span class="mono">${v}</span>` },
      { label: '行数', key: 'rows', num: true, fmt: (v) => fmt.int(v) },
      { label: '列数', get: (r) => r.columns.length, num: true },
    ], c.views);

    const rows = [];
    c.views.forEach((v) => v.columns.forEach((col) => rows.push({ view: v.view, name: col.name, type: col.type })));
    $('#cc').innerHTML = tableView([
      { label: '视图', key: 'view', fmt: (v) => `<span class="mono">${v}</span>` },
      { label: '字段', key: 'name', fmt: (v) => `<span class="mono">${v}</span>` },
      { label: '类型', key: 'type', fmt: (v) => `<span class="pill">${v}</span>` },
    ], rows);
  },
};

/* 10. SQL 查询台 */
VIEWS.sql = {
  title: 'SQL 查询台',
  desc: 'DuckDB 只读查询，支持 SELECT / WITH / DESCRIBE',
  async render(root) {
    root.innerHTML = `
      <div class="panel">
        <div class="panel-head">
          <div class="panel-title">SQL<span class="panel-sub">只读 · 单条语句 · 最多 500 行</span></div>
          <div class="controls">
            <button id="sq1">示例 1</button>
            <button id="sq2">示例 2</button>
            <button class="primary" id="sqgo">运行 Ctrl+Enter</button>
          </div>
        </div>
        <div class="panel-body">
          <textarea id="sql" spellcheck="false" style="width:100%;height:150px;resize:vertical;font-family:ui-monospace,Menlo,Consolas,monospace;font-size:12.5px;line-height:1.6"
>SELECT date, ticker, round(close, 1) AS close, volume
FROM prices
WHERE ticker = '7203.T'
ORDER BY date DESC
LIMIT 20</textarea>
        </div>
      </div>
      <div class="panel">
        <div class="panel-head"><div class="panel-title">结果</div><div class="status-line" id="sqstat"></div></div>
        <div class="panel-body flush" id="sqout"></div>
      </div>`;

    const run = async () => {
      const sql = $('#sql').value.trim();
      if (!sql) return;
      $('#sqout').innerHTML = '<div class="loading">执行中…</div>';
      $('#sqstat').textContent = '';
      try {
        const r = await Api.sql(sql);
        $('#sqstat').textContent = `${r.count} 行`;
        const cols = r.columns.map((c) => ({
          label: c, key: c,
          num: r.rows.length && typeof r.rows[0][c] === 'number',
          fmt: (v) => typeof v === 'number' ? fmt.num(v, 2) : v,
        }));
        $('#sqout').innerHTML = tableView(cols, r.rows);
      } catch (e) {
        $('#sqout').innerHTML = `<div class="err">${e.message}</div>`;
      }
    };
    $('#sqgo').onclick = run;
    $('#sql').addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); run(); }
    });
    $('#sq1').onclick = () => {
      $('#sql').value = `SELECT m.sector33 AS 行业, count(*) AS 只数,
       round(avg(p.close), 1) AS 均价
FROM prices p JOIN master m ON p.ticker = m.code || '.T'
WHERE p.date = (SELECT max(date) FROM prices)
GROUP BY 1 ORDER BY 只数 DESC`;
    };
    $('#sq2').onclick = () => {
      $('#sql').value = `SELECT f.date, f.ticker, m.name, round(f.z, 2) AS z
FROM factor_panel f JOIN master m ON f.ticker = m.code || '.T'
WHERE f.factor = 'mom_12_1'
  AND f.date = (SELECT max(date) FROM factor_panel)
ORDER BY f.z DESC LIMIT 15`;
    };
  },
};

/* ------------------------------------------------------------------ 路由 */

let currentView = null;

async function route(view) {
  const v = VIEWS[view];
  if (!v) return;
  currentView = view;
  if (location.hash !== '#' + view) history.replaceState(null, '', '#' + view);
  clearCharts();
  document.querySelectorAll('.menu-item').forEach((a) => {
    a.classList.toggle('active', a.dataset.view === view);
  });
  $('#page-title').textContent = v.title;
  $('#page-desc').textContent = v.desc;
  const root = $('#content');
  try {
    await v.render(root);
  } catch (e) {
    root.innerHTML = `<div class="err"><b>渲染失败</b><br>${e.message}</div>`;
  }
  window.scrollTo({ top: 0 });
}

window.addEventListener('resize', () => MAX_CHARTS.forEach((c) => c.resize()));

document.addEventListener('DOMContentLoaded', async () => {
  const badge = $('#mode-badge');
  if (IS_STATIC) {
    // 快照版最要紧的是「数据停在哪天」，直接标在角标上
    const asof = (STATIC.data_asof && STATIC.data_asof.prices) || STATIC.generated_at;
    badge.textContent = asof ? `静态版 · 数据截至 ${asof}` : '静态离线版';
    badge.title = STATIC.generated_at ? `快照生成于 ${STATIC.generated_at}` : '';
    badge.classList.add('static');
    document.querySelector('[data-view="sql"]').classList.add('disabled');
  }
  document.querySelectorAll('.menu-item').forEach((a) => {
    a.addEventListener('click', (e) => {
      e.preventDefault();
      if (a.classList.contains('disabled')) return;
      route(a.dataset.view);
    });
  });
  try {
    const ov = IS_STATIC ? STATIC.overview : null;
    if (ov) $('#status-line').textContent = `${ov.cards.length} 张表 · ${fmt.bytes(ov.total_bytes)}`;
    else {
      const m = await http('/api/meta');
      $('#status-line').textContent = `${m.tables.length} 个 parquet · 本地服务`;
    }
  } catch (e) {
    $('#status-line').textContent = '服务未连接';
  }
  const initial = (location.hash || '').replace('#', '');
  route(VIEWS[initial] ? initial : 'overview');
  window.addEventListener('hashchange', () => {
    const v = location.hash.replace('#', '');
    if (VIEWS[v] && v !== currentView) route(v);
  });
});
