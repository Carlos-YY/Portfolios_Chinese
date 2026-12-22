import * as Tabs from "@radix-ui/react-tabs";
import StudioChart, { useChartColors } from "./StudioChart";
import { useEffect, useMemo, useState } from "react";
import type { BacktestResult, DrawdownEvent, Metrics, OptimizationResult, Position, RiskContribution } from "../types";
import { maxDrawdownPeriod } from "../performance";
import { PeriodAnalysis } from "./PeriodAnalysis";

const pct = (value: number) => Number.isFinite(value) ? `${(value * 100).toFixed(2)}%` : '—';
const number = (value: number) => Number.isFinite(value) ? value.toFixed(2) : "—";
const cumulativeReturn = (value: number | undefined) => value === undefined ? undefined : value - 1;
const currency = (value: number | undefined) => value !== undefined && Number.isFinite(value) ? `¥${value.toLocaleString("zh-CN", { maximumFractionDigits: 2 })}` : "—";
function downloadText(filename: string, content: string, type: string) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  URL.revokeObjectURL(url);
}

function ExportButtons({ result, prefix }: { result: BacktestResult; prefix: string }) {
  const exportJson = () => downloadText(
    `${prefix}-${result.effective_start}-${result.effective_end}.json`,
    JSON.stringify(result, null, 2),
    "application/json",
  );
  const exportCsv = () => {
    const rows = ["date,portfolio,benchmark", ...result.performance.map((item) => `${item.date},${item.portfolio},${item.benchmark}`)];
    downloadText(
      `${prefix}-${result.effective_start}-${result.effective_end}.csv`,
      rows.join("\n"),
      "text/csv;charset=utf-8",
    );
  };
  return <div className="toolbar-actions">
    <button type="button" className="secondary-button" onClick={exportJson}>导出 JSON</button>
    <button type="button" className="secondary-button" onClick={exportCsv}>导出净值 CSV</button>
  </div>;
}

const symmetricReturnExtent = (series: Array<Array<number | undefined>>) => {
  const values = series.flat().filter((value): value is number => value !== undefined && Number.isFinite(value));
  const maxAbs = Math.max(...values.map((value) => Math.abs(value)), 0.01);
  return { min: -maxAbs, max: maxAbs };
};

export function MetricsBand({ metrics, benchmark, improvements }: { metrics: Metrics; benchmark?: Metrics; improvements?: Record<string, number> }) {
  const items = [
    ["累计收益", "total_return", pct(metrics.total_return)], ["年化收益", "cagr", pct(metrics.cagr)],
    ["年化波动", "volatility", pct(metrics.volatility)], ["Sharpe", "sharpe", number(metrics.sharpe)],
    ["Sortino", "sortino", number(metrics.sortino)], ["最大回撤", "max_drawdown", pct(metrics.max_drawdown)],
  ];
  return (
    <div className="metrics-band">
      {items.map(([label, key, value]) => {
        const delta = improvements?.[key];
        const benchmarkValue = benchmark?.[key as keyof Metrics] as number | undefined;
        const format = key === 'sharpe' || key === 'sortino' ? number : pct;
        return <div key={key}><span>{label}</span><strong>{value}</strong>{delta !== undefined ? <small className={delta >= 0 ? "gain" : "loss"}>{delta >= 0 ? "+" : ""}{format(delta)}</small> : benchmarkValue !== undefined ? <small>基准 {format(benchmarkValue)}</small> : null}</div>;
      })}
    </div>
  );
}

function chartBase() {
  return {
    grid: { left: 56, right: 24, top: 38, bottom: 42 },
    tooltip: { trigger: "axis", valueFormatter: pct },
    dataZoom: [{ type: "inside" }],
  };
}

export function PerformanceChart({ result, optimized, brushable = false, onBrush }: {
  result: BacktestResult;
  optimized?: BacktestResult;
  brushable?: boolean;
  onBrush?: (range: { start: number; end: number } | null) => void;
}) {
  const colors = useChartColors();
  const originalMap = new Map(result.performance.map((item) => [item.date, item]));
  const optimizedMap = optimized ? new Map(optimized.performance.map((item) => [item.date, item])) : null;
  const dates = optimized ? optimized.performance.map((item) => item.date) : result.performance.map((item) => item.date);
  const optimizedPortfolio = dates.map((date) => cumulativeReturn(optimizedMap?.get(date)?.portfolio));
  const originalPortfolio = dates.map((date) => cumulativeReturn(originalMap.get(date)?.portfolio));
  const optimizedBenchmark = dates.map((date) => cumulativeReturn(optimizedMap?.get(date)?.benchmark));
  const portfolio = result.performance.map((item) => cumulativeReturn(item.portfolio));
  const benchmark = result.performance.map((item) => cumulativeReturn(item.benchmark));
  const yExtent = optimized
    ? symmetricReturnExtent([optimizedPortfolio, originalPortfolio, optimizedBenchmark])
    : symmetricReturnExtent([portfolio, benchmark]);
  const primary = optimized ? optimized.performance : result.performance;
  const deposits = new Map(result.contribution_events?.map(event => [event.date, event]));
  const investmentPoints = dates.flatMap((date, i) => deposits.has(date) ? [[date, portfolio[i]]] : []);
  const withDeposits = !optimized && investmentPoints.length > 0;
  function investmentTooltip(items: Array<{axisValue: string; seriesName: string; marker: string; value: number | [string, number]}>) {
    const date = items[0]?.axisValue;
    const event = deposits.get(date);
    const lines = items.filter(item => typeof item.value === 'number').map(item =>
      `${item.marker} ${item.seriesName}　${pct(Number(item.value))}`);
    const point = items.find(item => item.seriesName === '定投买入');
    if (event && point) {
      const count = event.scheduled_dates.length;
      lines.push(`${point.marker} 定投买入${count > 1 ? `（${count} 笔）` : ''}　${currency(event.amount)}`,
        `累计投入　${currency(event.cumulative_contributed)}`, `账户市值　${currency(event.account_value)}`);
    }
    return [date, ...lines].join('<br/>');
  }
  const drawdown = maxDrawdownPeriod(primary);
  const peakReturn = drawdown.peakValue - 1;
  const troughReturn = drawdown.troughValue - 1;
  const hasDrawdown = drawdown.value < -1e-12;
  const markPoint = hasDrawdown ? {
    symbol: "circle",
    symbolSize: 8,
    label: { fontSize: 11, lineHeight: 15, backgroundColor: colors.paper, padding: [2, 4] },
    data: [
      { name: "回撤前高", value: peakReturn, coord: [drawdown.peakDate, peakReturn], itemStyle: { color: colors.portfolio },
        label: { position: "top", formatter: `回撤前高\n${drawdown.peakDate}`, color: colors.portfolio } },
      { name: "回撤低点", value: troughReturn, coord: [drawdown.troughDate, troughReturn], itemStyle: { color: colors.negative },
        label: { position: "bottom", formatter: `回撤低点\n${drawdown.troughDate}`, color: colors.negative } },
    ],
  } : undefined;
  const markArea = hasDrawdown ? {
    silent: true,
    itemStyle: { color: colors.negative, opacity: .08 },
    label: { position: "insideTop", formatter: `最大回撤 ${pct(drawdown.value)}`, fontSize: 11, color: colors.negative },
    data: [[{ xAxis: drawdown.peakDate }, { xAxis: drawdown.troughDate }]],
  } : undefined;
  const brushEvents = brushable && onBrush ? {
    brushEnd: (params: { areas?: Array<{ coordRange?: [number | string, number | string]; coordRanges?: Array<[number | string, number | string]> }> }) => {
      const area = params.areas?.[0];
      const range = area?.coordRange ?? area?.coordRanges?.[0];
      if (!range) { onBrush(null); return; }
      const indexOf = (value: number | string) => typeof value === "number" ? Math.round(value) : dates.indexOf(String(value));
      let start = indexOf(range[0]);
      let end = indexOf(range[1]);
      if (start < 0 || end < 0) return;
      if (start > end) [start, end] = [end, start];
      onBrush({ start, end });
    },
  } : undefined;
  const labels = (show: boolean) => ({ series: [{ markPoint: { label: { show } }, markArea: { label: { show } } }] });
  return <><StudioChart key={withDeposits ? 'recurring' : 'standard'} className="chart" option={{
    ...chartBase(), legend: { top: 0, right: 20 }, xAxis: { type: "category", data: dates, boundaryGap: false, axisLabel: { hideOverlap: true } },
    ...(withDeposits ? { tooltip: { trigger: 'axis', formatter: investmentTooltip } } : {}),
    media: hasDrawdown ? [{ query: { maxWidth: 490 }, option: labels(false) }, { option: labels(true) }] : undefined,
    yAxis: { type: "value", ...yExtent, axisLabel: { formatter: (value: number) => `${(value * 100).toFixed(0)}%` } },
    brush: brushable ? { xAxisIndex: 0, brushType: "lineX", brushMode: "single", transformable: true, removeOnClick: true, throttleType: "debounce", throttleDelay: 120,
      brushStyle: { color: colors.portfolio + '24', borderColor: colors.portfolio, borderWidth: 1 } } : undefined,
    toolbox: brushable ? { show: false, feature: { brush: { type: ["lineX"] } } } : undefined,
    series: optimized ? [
      { name: "优化组合", type: "line", showSymbol: false, data: optimizedPortfolio, lineStyle: { width: 2.3 }, color: colors.portfolio, z: 4, markPoint, markArea },
      { name: "原组合", type: "line", showSymbol: false, data: originalPortfolio, lineStyle: { width: 1.6 }, color: colors.original },
      { name: "基准", type: "line", showSymbol: false, data: optimizedBenchmark, lineStyle: { width: 1.6, type: "dashed" }, color: colors.benchmark },
    ] : [
      { name: "组合", type: "line", showSymbol: false, data: portfolio, lineStyle: { width: 2.3 }, color: colors.portfolio, z: 4, markPoint, markArea },
      { name: "基准", type: "line", showSymbol: false, data: benchmark, lineStyle: { width: 1.6, type: "dashed" }, color: colors.benchmark },
      ...(withDeposits ? [{
        name: "定投买入", type: "scatter", data: investmentPoints, symbol: "circle", clip: false,
        symbolSize: investmentPoints.length > 150 ? 5 : 8,
        itemStyle: { color: colors.investment, opacity: 1, borderColor: colors.paper, borderWidth: 1 }, z: 8,
      }] : []),
    ],
  }} onEvents={brushEvents} onChartReady={brushable ? (chart) => {
    chart.dispatchAction({ type: "takeGlobalCursor", key: "brush", brushOption: { brushType: "lineX", brushMode: "single" } });
  } : undefined} />
    {hasDrawdown && <p className="chart-note">最大回撤 <b>{pct(drawdown.value)}</b>：{drawdown.peakDate} 高点至 {drawdown.troughDate} 低点。</p>}
  </>;
}

export function DrawdownChart({ result }: { result: BacktestResult }) {
  const colors = useChartColors();
  return <StudioChart className="chart" option={{
    ...chartBase(), xAxis: { type: "category", data: result.drawdown.map((item) => item.date), boundaryGap: false, axisLabel: { hideOverlap: true } },
    yAxis: { type: "value", axisLabel: { formatter: (value: number) => `${(value * 100).toFixed(0)}%` } },
    series: [{ name: '回撤', type: "line", showSymbol: false, data: result.drawdown.map((item) => item.drawdown), color: colors.negative, lineStyle: { width: 1.6 }, areaStyle: { opacity: .14 } }],
  }} />;
}

export function AllocationChart({ result, positions }: { result: BacktestResult; positions: Position[] }) {
  const names = useMemo(() => new Map(positions.map((item) => [item.asset_id, item.name])), [positions]);
  const assets = useMemo(() => {
    const available = new Set(result.allocations.length ? Object.keys(result.allocations[0]) : []);
    return positions.map((item) => item.asset_id).filter((id) => available.has(id));
  }, [positions, result.allocations]);
  const dates = useMemo(() => result.allocations.map((row) => row.date), [result.allocations]);
  return <StudioChart className="chart tall" option={{
    ...chartBase(), legend: { top: 0, type: "scroll" }, xAxis: { type: "category", data: dates, boundaryGap: false, axisLabel: { hideOverlap: true } },
    yAxis: { type: "value", max: 1, axisLabel: { formatter: (value: number) => `${Math.round(value * 100)}%` } },
    series: assets.map((id) => ({ name: names.get(id) || id, type: "line", stack: "weight", areaStyle: {}, showSymbol: false, lineStyle: { width: 0 }, data: result.allocations.map((row) => row[id] || 0) })),
  }} />;
}

// Hide only labels that no longer fit; values remain available on hover/tap.
function heatLabels(columns: number, margins: number) {
  return [
    { query: { maxWidth: margins + columns * 42 }, option: { series: [{ label: { show: false } }] } },
    { option: { series: [{ label: { show: columns <= 12 } }] } },
  ];
}
const assetLabel = { width: 84, overflow: 'truncate' };

export function CorrelationChart({ result, positions }: { result: BacktestResult; positions: Position[] }) {
  const colors = useChartColors();
  const labels = useMemo(() => Object.keys(result.correlation), [result.correlation]);
  const names = useMemo(() => new Map(positions.map((item) => [item.asset_id, item.name])), [positions]);
  const data = useMemo(
    () => labels.flatMap((row, y) => labels.map((column, x) => [x, y, result.correlation[row][column]])),
    [labels, result.correlation],
  );
  return <StudioChart className="chart tall" option={{
    tooltip: { position: "top", formatter: (params: { value: [number, number, number] }) => `${names.get(labels[params.value[1]])}<br/>${names.get(labels[params.value[0]])}: ${params.value[2].toFixed(2)}` },
    grid: { left: 94, right: 16, top: 14, bottom: 100 }, media: heatLabels(labels.length, 110),
    xAxis: { type: "category", data: labels.map((id) => names.get(id) || id), axisLabel: { rotate: 35, ...assetLabel } },
    yAxis: { type: "category", data: labels.map((id) => names.get(id) || id), axisLabel: assetLabel },
    visualMap: { min: -1, max: 1, calculable: true, orient: "horizontal", left: "center", bottom: 4, itemHeight: 120, inRange: { color: colors.heat } },
    series: [{ type: "heatmap", data, itemStyle: { borderColor: colors.paper, borderWidth: 1 }, label: { color: colors.ink, formatter: (params: { value: [number, number, number] }) => params.value[2].toFixed(2) } }],
  }} />;
}

function ReturnCalendar({ result }: { result: BacktestResult }) {
  const colors = useChartColors();
  const years = [...new Set(result.monthly_returns.map((item) => item.date.slice(0, 4)))];
  const data = result.monthly_returns.map((item) => [Number(item.date.slice(5, 7)) - 1, years.indexOf(item.date.slice(0, 4)), item.return]);
  return <StudioChart className="chart" option={{
    tooltip: { formatter: (params: { value: [number, number, number] }) => `${years[params.value[1]]}年${params.value[0] + 1}月<br/>${pct(params.value[2])}` },
    media: heatLabels(12, 58),
    grid: { left: 42, right: 16, top: 16, bottom: 70 }, xAxis: { type: "category", data: ["1月", "2月", "3月", "4月", "5月", "6月", "7月", "8月", "9月", "10月", "11月", "12月"] },
    yAxis: { type: "category", data: years }, visualMap: { min: -0.15, max: 0.15, orient: "horizontal", left: "center", bottom: 6, inRange: { color: colors.heat } },
    series: [{ type: "heatmap", data, itemStyle: { borderColor: colors.paper, borderWidth: 1 }, label: { color: colors.ink, fontSize: 11, formatter: (params: { value: [number, number, number] }) => `${(params.value[2] * 100).toFixed(1)}%` } }],
  }} />;
}

function ContributionChart({ result, positions }: { result: BacktestResult; positions: Position[] }) {
  const colors = useChartColors();
  const names = new Map(positions.map((item) => [item.asset_id, item.name]));
  const rows = [...result.contributions].sort((a, b) => a.contribution - b.contribution);
  return <StudioChart className="chart" option={{
    grid: { left: 96, right: 24, top: 15, bottom: 30 }, tooltip: { trigger: "axis", axisPointer: { type: "shadow" }, valueFormatter: pct },
    xAxis: { type: "value", axisLabel: { formatter: (value: number) => `${(value * 100).toFixed(0)}%` } },
    yAxis: { type: "category", data: rows.map((item) => names.get(item.asset_id) || item.asset_id), axisLabel: assetLabel },
    series: [{ name: '收益贡献', type: "bar", barMaxWidth: 28, data: rows.map((item) => ({ value: item.contribution, itemStyle: { color: item.contribution >= 0 ? colors.positive : colors.negative } })) }],
  }} />;
}

function DrawdownEventsPanel({ result }: { result: BacktestResult }) {
  const events: DrawdownEvent[] = result.drawdown_events || (() => {
    const peak = result.drawdown.reduce<{ date: string; value: number } | null>((best, item) => !best || item.drawdown < best.value ? { date: item.date, value: item.drawdown } : best, null);
    return peak ? [{ peak_date: result.effective_start, trough_date: peak.date, recovery_date: null, depth: peak.value }] : [];
  })();
  return <div className="diagnostic-table-wrap"><table className="diagnostic-table"><thead><tr><th>峰值</th><th>谷值</th><th>修复</th><th>回撤</th><th>持续</th></tr></thead><tbody>{events.length ? events.map((event, index) => <tr key={`${event.peak_date}-${index}`}><td>{event.peak_date}</td><td>{event.trough_date}</td><td>{event.recovery_date || "尚未修复"}</td><td className="negative-value">{pct(event.depth)}</td><td>{event.duration_days ? `${event.duration_days} 天` : "—"}</td></tr>) : <tr><td colSpan={5} className="diagnostic-empty">区间内没有明显回撤事件</td></tr>}</tbody></table></div>;
}

function BenchmarkAttributionPanel({ result }: { result: BacktestResult }) {
  const row = result.benchmark_attribution;
  if (!row) return <div className="diagnostic-empty">暂无基准归因数据</div>;
  return <div className="diagnostic-table-wrap"><table className="diagnostic-table"><thead><tr><th>Alpha</th><th>Beta</th><th>R²</th><th>跟踪误差</th><th>信息比率</th><th>上行捕获</th><th>下行捕获</th></tr></thead><tbody><tr><td className={row.alpha >= 0 ? "positive-value" : "negative-value"}>{pct(row.alpha)}</td><td>{row.beta.toFixed(2)}</td><td>{pct(row.r2)}</td><td>{pct(row.tracking_error)}</td><td>{row.information_ratio.toFixed(2)}</td><td>{pct(row.upside_capture)}</td><td>{pct(row.downside_capture)}</td></tr></tbody></table></div>;
}

function RiskContributionPanel({ result, positions }: { result: BacktestResult; positions: Position[] }) {
  const names = new Map(positions.map((item) => [item.asset_id, item.name]));
  const rows: RiskContribution[] = result.risk_contributions || result.contributions.map((item) => ({ asset_id: item.asset_id, contribution: item.contribution }));
  return <div className="diagnostic-table-wrap"><table className="diagnostic-table"><thead><tr><th>资产</th><th>权重</th><th>边际风险</th><th>风险贡献</th></tr></thead><tbody>{rows.length ? rows.map((row) => <tr key={row.asset_id}><th>{names.get(row.asset_id) || row.asset_id}</th><td>{row.weight === undefined ? "—" : pct(row.weight)}</td><td>{row.marginal_contribution === undefined ? "—" : pct(row.marginal_contribution)}</td><td>{pct(row.contribution_pct ?? row.contribution)}</td></tr>) : <tr><td colSpan={4} className="diagnostic-empty">暂无风险贡献数据</td></tr>}</tbody></table></div>;
}

export function BacktestResults({ result, positions }: { result: BacktestResult; positions: Position[] }) {
  const [selection, setSelection] = useState<{ start: number; end: number } | null>(null);
  useEffect(() => { setSelection(null); }, [result]);
  const events = result.contribution_events;
  return (
    <div className="results-stack">
      {(result.warnings?.length || 0) > 0 && (
        <div className="inline-message warning" role="status">
          {result.warnings!.map((warning) => <div key={warning}>{warning}</div>)}
        </div>
      )}
      <div className="result-action-row"><h2>回测结果</h2><ExportButtons result={result} prefix="backtest" /></div>
      {events && <section className="recurring-summary" aria-label="定投摘要">
        <header><h3>定投摘要</h3><span>定投 {result.contribution_count} 笔 · {events.length} 个买入日</span></header>
        <div className="recurring-summary-grid">
          <div><span>累计投入</span><strong>{currency(result.total_contributed)}</strong></div>
          <div><span>期末资产</span><strong>{currency(result.terminal_value)}</strong></div>
          <div><span>净收益</span><strong className={(result.net_profit ?? 0) >= 0 ? 'positive-value' : 'negative-value'}>{currency(result.net_profit)}</strong></div>
          <div><span>本金收益率</span><strong>{result.investment_return == null ? '—' : pct(result.investment_return)}</strong></div>
          <div><span>资金加权年化</span><strong>{result.money_weighted_return == null ? '—' : pct(result.money_weighted_return)}</strong></div>
        </div>
        <p className="chart-note">累计投入含初始资金。本金收益率 = 净收益 ÷ 累计投入；资金加权年化（XIRR）考虑每笔资金的投入时间。</p>
      </section>}
      <MetricsBand metrics={result.metrics} benchmark={result.benchmark_metrics} />
      <section className="result-section"><header><h3>组合表现</h3><span>{result.effective_start} 至 {result.effective_end}</span></header>
        <PerformanceChart result={result} brushable onBrush={setSelection} />
        {events && <p className="chart-note">组合指标和曲线按单位净值计算，不计入追加本金和定投买入费用。紫色圆点标记买入日，点击图例可隐藏。</p>}
        {!!events?.length && <details className="purchase-ledger"><summary>定投明细</summary>
          <div className="diagnostic-table-wrap"><table className="diagnostic-table">
            <thead><tr><th>买入日期</th><th>计划日期</th><th>投入金额</th><th>买入费用</th><th>累计投入</th><th>买入后市值</th></tr></thead>
            <tbody>{events.map(event => <tr key={event.date}><th>{event.date}</th><td>{event.scheduled_dates.join('、')}</td>
              <td>{currency(event.amount)}</td><td>{currency(event.fee)}</td><td>{currency(event.cumulative_contributed)}</td><td>{currency(event.account_value)}</td></tr>)}</tbody>
          </table></div>
        </details>}
      </section>
      <PeriodAnalysis result={result} selection={selection} />
       <Tabs.Root defaultValue="drawdown" className="result-tabs">
         <Tabs.List><Tabs.Trigger value="drawdown">回撤</Tabs.Trigger><Tabs.Trigger value="returns">月度收益</Tabs.Trigger><Tabs.Trigger value="contribution">收益贡献</Tabs.Trigger><Tabs.Trigger value="events">回撤事件</Tabs.Trigger><Tabs.Trigger value="attribution">基准归因</Tabs.Trigger><Tabs.Trigger value="risk">风险贡献</Tabs.Trigger></Tabs.List>
         <Tabs.Content value="drawdown"><DrawdownChart result={result} /></Tabs.Content>
         <Tabs.Content value="returns"><ReturnCalendar result={result} /></Tabs.Content>
         <Tabs.Content value="contribution"><ContributionChart result={result} positions={positions} /></Tabs.Content>
         <Tabs.Content value="events"><DrawdownEventsPanel result={result} /></Tabs.Content>
         <Tabs.Content value="attribution"><BenchmarkAttributionPanel result={result} /></Tabs.Content>
         <Tabs.Content value="risk"><RiskContributionPanel result={result} positions={positions} /></Tabs.Content>
       </Tabs.Root>
      <section className="result-section"><header><h3>配置变化</h3><span>调仓间隔内权重自然漂移</span></header><AllocationChart result={result} positions={positions} /></section>
      <section className="result-section"><header><h3>资产相关性</h3><span>日收益率相关系数</span></header><CorrelationChart result={result} positions={positions} /></section>
    </div>
  );
}

const barOptions = {
  grid: { left: 94, right: 24, top: 38, bottom: 30 },
  tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' }, valueFormatter: pct },
  legend: { top: 0 },
};

function WeightComparison({ result, positions }: { result: OptimizationResult; positions: Position[] }) {
  const colors = useChartColors();
  const rows = positions.map((item) => ({ name: item.name, original: item.weight, optimized: result.weights[item.asset_id] || 0 }));
  return <StudioChart className="chart" option={{
    ...barOptions,
    xAxis: { type: "value", axisLabel: { formatter: (value: number) => `${Math.round(value * 100)}%` } }, yAxis: { type: "category", data: rows.map((item) => item.name), axisLabel: assetLabel },
    series: [
      { name: "原权重", type: "bar", barMaxWidth: 22, data: rows.map((item) => item.original), itemStyle: { color: colors.original } },
      { name: "优化权重", type: "bar", barMaxWidth: 22, data: rows.map((item) => item.optimized), itemStyle: { color: colors.portfolio } },
    ],
  }} />;
}

function FrontierChart({ result }: { result: OptimizationResult }) {
  return <StudioChart className="chart" option={{
    grid: { left: 58, right: 44, top: 36, bottom: 44 }, tooltip: { trigger: "item", formatter: (params: { value: [number, number] }) => `风险 ${pct(params.value[0])}<br/>收益 ${pct(params.value[1])}` },
    xAxis: { type: "value", name: "风险", axisLabel: { formatter: (value: number) => `${(value * 100).toFixed(0)}%` } },
    yAxis: { type: "value", name: "收益", axisLabel: { formatter: (value: number) => `${(value * 100).toFixed(0)}%` } },
    series: [{ type: "line", showSymbol: true, symbolSize: 5, data: result.frontier.map((item) => [item.risk, item.return]) }],
  }} />;
}

function BlChart({ result, positions }: { result: OptimizationResult; positions: Position[] }) {
  const colors = useChartColors();
  const prior = result.model_detail.prior_returns || {};
  const posterior = result.model_detail.posterior_returns || {};
  const views = result.model_detail.views || {};
  const ids = Object.keys(posterior);
  const names = new Map(positions.map((item) => [item.asset_id, item.name]));
  return <StudioChart className="chart" option={{
    ...barOptions,
    xAxis: { type: "value", axisLabel: { formatter: (value: number) => `${(value * 100).toFixed(0)}%` } }, yAxis: { type: "category", data: ids.map((id) => names.get(id) || id), axisLabel: assetLabel },
    series: [
      { name: "先验", type: "bar", barMaxWidth: 18, data: ids.map((id) => prior[id] || 0), itemStyle: { color: colors.original } },
      { name: "观点", type: "bar", barMaxWidth: 18, data: ids.map((id) => views[id] ?? null), itemStyle: { color: colors.benchmark } },
      { name: "后验", type: "bar", barMaxWidth: 18, data: ids.map((id) => posterior[id] || 0), itemStyle: { color: colors.portfolio } },
    ],
  }} />;
}

function HrpTree({ result, positions }: { result: OptimizationResult; positions: Position[] }) {
  const colors = useChartColors();
  const labels = Object.keys(result.weights);
  const names = new Map(positions.map((item) => [item.asset_id, item.name]));
  const nodes: Array<{ name: string; children?: unknown[] }> = labels.map((id) => ({ name: names.get(id) || id }));
  result.clusters.forEach((row, index) => {
    const left = nodes[Math.trunc(row[0])];
    const right = nodes[Math.trunc(row[1])];
    nodes[labels.length + index] = { name: `簇 ${index + 1}`, children: [left, right] };
  });
  const root = nodes[nodes.length - 1];
  return <StudioChart className="chart tall" option={{
    tooltip: { trigger: "item" }, series: [{
      type: "tree", data: root ? [root] : [], top: "5%", left: 48, bottom: "5%", right: 100, symbolSize: 7, orient: "LR",
      itemStyle: { color: colors.portfolio, borderColor: colors.portfolio }, lineStyle: { color: colors.muted },
      label: { position: "left", verticalAlign: "middle", align: "right", fontSize: 11, color: colors.muted },
      leaves: { label: { position: "right", align: "left", ...assetLabel, color: colors.ink } }, expandAndCollapse: false,
    }],
  }} />;
}

export function OptimizationResults({ result, positions, onSave, saving = false }: { result: OptimizationResult; positions: Position[]; onSave: () => void; saving?: boolean }) {
  return (
    <div className="results-stack">
      <div className="result-action-row"><div><span className="eyebrow">{result.mode === "OUT_OF_SAMPLE" ? "样本外结果" : "样本内结果（可能过拟合）"}</span><h2>优化配置</h2></div><button className="primary-button" disabled={saving} onClick={onSave}>{saving ? "保存中" : "保存为新组合"}</button></div>
      <div className="result-action-row"><div /><ExportButtons result={result.optimized} prefix="optimization" /></div>
      {(result.warnings?.length || 0) > 0 && (
        <div className="inline-message warning" role="status">
          {result.warnings!.map((warning) => <div key={warning}>{warning}</div>)}
        </div>
      )}
      {result.data_use && (
        <div className="inline-message" role="status">
          训练区间：{result.data_use.training_start} 至 {result.data_use.training_end}；评估区间：{result.data_use.evaluation_start} 至 {result.data_use.evaluation_end}
        </div>
      )}
      <MetricsBand metrics={result.optimized.metrics} improvements={result.improvements} />
      <section className="result-section"><header><h3>原始与优化权重</h3><span>零权重资产不会进入新组合</span></header><WeightComparison result={result} positions={positions} /></section>
      <section className="result-section"><header><h3>样本表现</h3><span>优化、原组合与基准</span></header><PerformanceChart result={result.original} optimized={result.optimized} /></section>
      {result.frontier.length > 0 && <section className="result-section"><header><h3>有效前沿</h3><span>风险与预期收益</span></header><FrontierChart result={result} /></section>}
      {result.clusters.length > 0 && <section className="result-section"><header><h3>层次聚类</h3><span>HRP 资产关系</span></header><HrpTree result={result} positions={positions} /></section>}
      {result.model_detail.posterior_returns && <section className="result-section"><header><h3>Black-Litterman 收益</h3><span>先验、输入观点与后验</span></header><BlChart result={result} positions={positions} /></section>}
      <section className="result-section"><header><h3>优化配置变化</h3><span>{result.weight_history.length} 个优化窗口</span></header><AllocationChart result={result.optimized} positions={positions} /></section>
      <section className="result-section"><header><h3>优化组合回撤</h3><span>峰值至谷值</span></header><DrawdownChart result={result.optimized} /></section>
      <section className="result-section"><header><h3>资产相关性</h3><span>训练资产日收益率</span></header><CorrelationChart result={result.optimized} positions={positions} /></section>
    </div>
  );
}
