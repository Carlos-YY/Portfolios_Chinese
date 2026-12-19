import * as Tabs from "@radix-ui/react-tabs";
import ReactECharts from "echarts-for-react";
import { useMemo } from "react";
import type { BacktestResult, Metrics, OptimizationResult, Position } from "../types";

const COLORS = { portfolio: "#11877a", original: "#59636b", benchmark: "#c58a1b", positive: "#d44c42", negative: "#25855a" };

const pct = (value: number) => `${(value * 100).toFixed(2)}%`;
const number = (value: number) => Number.isFinite(value) ? value.toFixed(2) : "—";
const cumulativeReturn = (value: number | undefined) => value === undefined ? undefined : value - 1;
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
        return <div key={key}><span>{label}</span><strong>{value}</strong>{delta !== undefined ? <small className={delta >= 0 ? "gain" : "loss"}>{delta >= 0 ? "+" : ""}{key.includes("sharpe") ? number(delta) : pct(delta)}</small> : benchmarkValue !== undefined ? <small>基准 {key.includes("sharpe") ? number(benchmarkValue) : pct(benchmarkValue)}</small> : null}</div>;
      })}
    </div>
  );
}

function chartBase() {
  return {
    animationDuration: 450,
    textStyle: { fontFamily: "Inter, PingFang SC, sans-serif", color: "#40484d" },
    grid: { left: 56, right: 24, top: 38, bottom: 42 },
    tooltip: { trigger: "axis", backgroundColor: "#202628", borderWidth: 0, textStyle: { color: "#fff" } },
    dataZoom: [{ type: "inside" }],
  };
}

export function PerformanceChart({ result, optimized }: { result: BacktestResult; optimized?: BacktestResult }) {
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
  return <ReactECharts className="chart" option={{
    ...chartBase(), legend: { top: 0, right: 20 }, xAxis: { type: "category", data: dates, boundaryGap: false, axisLabel: { hideOverlap: true } },
    tooltip: { ...chartBase().tooltip, valueFormatter: (value: number) => pct(value) },
    yAxis: { type: "value", ...yExtent, axisLabel: { formatter: (value: number) => `${(value * 100).toFixed(0)}%` } },
    series: optimized ? [
      { name: "优化组合", type: "line", showSymbol: false, data: optimizedPortfolio, lineStyle: { width: 2.5, color: COLORS.portfolio }, itemStyle: { color: COLORS.portfolio } },
      { name: "原组合", type: "line", showSymbol: false, data: originalPortfolio, lineStyle: { width: 1.5, color: COLORS.original }, itemStyle: { color: COLORS.original } },
      { name: "基准", type: "line", showSymbol: false, data: optimizedBenchmark, lineStyle: { width: 1.5, type: "dashed", color: COLORS.benchmark }, itemStyle: { color: COLORS.benchmark } },
    ] : [
      { name: "组合", type: "line", showSymbol: false, data: portfolio, lineStyle: { width: 2.5, color: COLORS.portfolio }, itemStyle: { color: COLORS.portfolio } },
      { name: "基准", type: "line", showSymbol: false, data: benchmark, lineStyle: { width: 1.5, type: "dashed", color: COLORS.benchmark }, itemStyle: { color: COLORS.benchmark } },
    ],
  }} />;
}

export function DrawdownChart({ result }: { result: BacktestResult }) {
  return <ReactECharts className="chart" option={{
    ...chartBase(), xAxis: { type: "category", data: result.drawdown.map((item) => item.date), boundaryGap: false, axisLabel: { hideOverlap: true } },
    yAxis: { type: "value", axisLabel: { formatter: (value: number) => `${(value * 100).toFixed(0)}%` } },
    series: [{ type: "line", showSymbol: false, data: result.drawdown.map((item) => item.drawdown), lineStyle: { color: COLORS.negative, width: 1.6 }, areaStyle: { color: "rgba(37,133,90,.16)" } }],
  }} />;
}

export function AllocationChart({ result, positions }: { result: BacktestResult; positions: Position[] }) {
  const names = useMemo(() => new Map(positions.map((item) => [item.asset_id, item.name])), [positions]);
  const assets = useMemo(() => {
    const available = new Set(result.allocations.length ? Object.keys(result.allocations[0]) : []);
    return positions.map((item) => item.asset_id).filter((id) => available.has(id));
  }, [positions, result.allocations]);
  const dates = useMemo(() => result.allocations.map((row) => row.date), [result.allocations]);
  return <ReactECharts className="chart tall" option={{
    ...chartBase(), legend: { top: 0, type: "scroll" }, xAxis: { type: "category", data: dates, boundaryGap: false, axisLabel: { hideOverlap: true } },
    yAxis: { type: "value", max: 1, axisLabel: { formatter: (value: number) => `${Math.round(value * 100)}%` } },
    series: assets.map((id) => ({ name: names.get(id) || id, type: "line", stack: "weight", areaStyle: {}, showSymbol: false, lineStyle: { width: 0 }, data: result.allocations.map((row) => row[id] || 0) })),
  }} />;
}

export function CorrelationChart({ result, positions }: { result: BacktestResult; positions: Position[] }) {
  const labels = useMemo(() => Object.keys(result.correlation), [result.correlation]);
  const names = useMemo(() => new Map(positions.map((item) => [item.asset_id, item.name])), [positions]);
  const data = useMemo(
    () => labels.flatMap((row, y) => labels.map((column, x) => [x, y, result.correlation[row][column]])),
    [labels, result.correlation],
  );
  return <ReactECharts className="chart tall" option={{
    tooltip: { position: "top", formatter: (params: { value: [number, number, number] }) => `${names.get(labels[params.value[1]])}<br/>${names.get(labels[params.value[0]])}: ${params.value[2].toFixed(2)}` },
    grid: { left: 110, right: 32, top: 24, bottom: 82 },
    xAxis: { type: "category", data: labels.map((id) => names.get(id) || id), axisLabel: { rotate: 35 } },
    yAxis: { type: "category", data: labels.map((id) => names.get(id) || id) },
    visualMap: { min: -1, max: 1, calculable: true, orient: "horizontal", left: "center", bottom: 4, inRange: { color: ["#25855a", "#f4f5f3", "#d44c42"] } },
    series: [{ type: "heatmap", data, label: { show: labels.length <= 12, formatter: (params: { value: [number, number, number] }) => params.value[2].toFixed(2) } }],
  }} />;
}

function ReturnCalendar({ result }: { result: BacktestResult }) {
  const years = [...new Set(result.monthly_returns.map((item) => item.date.slice(0, 4)))];
  const data = result.monthly_returns.map((item) => [Number(item.date.slice(5, 7)) - 1, years.indexOf(item.date.slice(0, 4)), item.return]);
  return <ReactECharts className="chart" option={{
    tooltip: { formatter: (params: { value: [number, number, number] }) => `${years[params.value[1]]}年${params.value[0] + 1}月<br/>${pct(params.value[2])}` },
    grid: { left: 58, right: 42, top: 20, bottom: 70 }, xAxis: { type: "category", data: ["1月", "2月", "3月", "4月", "5月", "6月", "7月", "8月", "9月", "10月", "11月", "12月"] },
    yAxis: { type: "category", data: years }, visualMap: { min: -0.15, max: 0.15, orient: "horizontal", left: "center", bottom: 6, inRange: { color: ["#25855a", "#f4f5f3", "#d44c42"] } },
    series: [{ type: "heatmap", data, label: { show: true, formatter: (params: { value: [number, number, number] }) => `${(params.value[2] * 100).toFixed(1)}%` } }],
  }} />;
}

function ContributionChart({ result, positions }: { result: BacktestResult; positions: Position[] }) {
  const names = new Map(positions.map((item) => [item.asset_id, item.name]));
  const rows = [...result.contributions].sort((a, b) => a.contribution - b.contribution);
  return <ReactECharts className="chart" option={{
    grid: { left: 110, right: 40, top: 15, bottom: 30 }, tooltip: { trigger: "axis", axisPointer: { type: "shadow" } },
    xAxis: { type: "value", axisLabel: { formatter: (value: number) => `${(value * 100).toFixed(0)}%` } },
    yAxis: { type: "category", data: rows.map((item) => names.get(item.asset_id) || item.asset_id) },
    series: [{ type: "bar", data: rows.map((item) => ({ value: item.contribution, itemStyle: { color: item.contribution >= 0 ? COLORS.positive : COLORS.negative } })) }],
  }} />;
}

export function BacktestResults({ result, positions }: { result: BacktestResult; positions: Position[] }) {
  return (
    <div className="results-stack">
      {(result.warnings?.length || 0) > 0 && (
        <div className="inline-message warning" role="status">
          {result.warnings!.map((warning) => <div key={warning}>{warning}</div>)}
        </div>
      )}
      <div className="result-action-row"><div /><ExportButtons result={result} prefix="backtest" /></div>
      <MetricsBand metrics={result.metrics} benchmark={result.benchmark_metrics} />
      <section className="result-section"><header><h3>组合表现</h3><span>{result.effective_start} 至 {result.effective_end}</span></header><PerformanceChart result={result} /></section>
      <Tabs.Root defaultValue="drawdown" className="result-tabs">
        <Tabs.List><Tabs.Trigger value="drawdown">回撤</Tabs.Trigger><Tabs.Trigger value="returns">月度收益</Tabs.Trigger><Tabs.Trigger value="contribution">收益贡献</Tabs.Trigger></Tabs.List>
        <Tabs.Content value="drawdown"><DrawdownChart result={result} /></Tabs.Content>
        <Tabs.Content value="returns"><ReturnCalendar result={result} /></Tabs.Content>
        <Tabs.Content value="contribution"><ContributionChart result={result} positions={positions} /></Tabs.Content>
      </Tabs.Root>
      <section className="result-section"><header><h3>配置变化</h3><span>调仓间隔内权重自然漂移</span></header><AllocationChart result={result} positions={positions} /></section>
      <section className="result-section"><header><h3>资产相关性</h3><span>日收益率相关系数</span></header><CorrelationChart result={result} positions={positions} /></section>
    </div>
  );
}

function WeightComparison({ result, positions }: { result: OptimizationResult; positions: Position[] }) {
  const rows = positions.map((item) => ({ name: item.name, original: item.weight, optimized: result.weights[item.asset_id] || 0 }));
  return <ReactECharts className="chart" option={{
    grid: { left: 92, right: 28, top: 36, bottom: 30 }, tooltip: { trigger: "axis", axisPointer: { type: "shadow" } }, legend: { top: 0 },
    xAxis: { type: "value", axisLabel: { formatter: (value: number) => `${Math.round(value * 100)}%` } }, yAxis: { type: "category", data: rows.map((item) => item.name) },
    series: [
      { name: "原权重", type: "bar", data: rows.map((item) => item.original), itemStyle: { color: COLORS.original } },
      { name: "优化权重", type: "bar", data: rows.map((item) => item.optimized), itemStyle: { color: COLORS.portfolio } },
    ],
  }} />;
}

function FrontierChart({ result }: { result: OptimizationResult }) {
  return <ReactECharts className="chart" option={{
    grid: { left: 58, right: 30, top: 28, bottom: 44 }, tooltip: { trigger: "item", formatter: (params: { value: [number, number] }) => `风险 ${pct(params.value[0])}<br/>收益 ${pct(params.value[1])}` },
    xAxis: { type: "value", name: "风险", axisLabel: { formatter: (value: number) => `${(value * 100).toFixed(0)}%` } },
    yAxis: { type: "value", name: "收益", axisLabel: { formatter: (value: number) => `${(value * 100).toFixed(0)}%` } },
    series: [{ type: "line", showSymbol: true, symbolSize: 5, data: result.frontier.map((item) => [item.risk, item.return]), lineStyle: { color: COLORS.portfolio } }],
  }} />;
}

function BlChart({ result, positions }: { result: OptimizationResult; positions: Position[] }) {
  const prior = result.model_detail.prior_returns || {};
  const posterior = result.model_detail.posterior_returns || {};
  const views = result.model_detail.views || {};
  const ids = Object.keys(posterior);
  const names = new Map(positions.map((item) => [item.asset_id, item.name]));
  return <ReactECharts className="chart" option={{
    grid: { left: 92, right: 28, top: 36, bottom: 30 }, tooltip: { trigger: "axis", axisPointer: { type: "shadow" } }, legend: { top: 0 },
    xAxis: { type: "value", axisLabel: { formatter: (value: number) => `${(value * 100).toFixed(0)}%` } }, yAxis: { type: "category", data: ids.map((id) => names.get(id) || id) },
    series: [
      { name: "先验", type: "bar", data: ids.map((id) => prior[id] || 0), itemStyle: { color: COLORS.original } },
      { name: "观点", type: "bar", data: ids.map((id) => views[id] ?? null), itemStyle: { color: COLORS.benchmark } },
      { name: "后验", type: "bar", data: ids.map((id) => posterior[id] || 0), itemStyle: { color: COLORS.portfolio } },
    ],
  }} />;
}

function HrpTree({ result, positions }: { result: OptimizationResult; positions: Position[] }) {
  const labels = Object.keys(result.weights);
  const names = new Map(positions.map((item) => [item.asset_id, item.name]));
  const nodes: Array<{ name: string; children?: unknown[] }> = labels.map((id) => ({ name: names.get(id) || id }));
  result.clusters.forEach((row, index) => {
    const left = nodes[Math.trunc(row[0])];
    const right = nodes[Math.trunc(row[1])];
    nodes[labels.length + index] = { name: `簇 ${index + 1}`, children: [left, right] };
  });
  const root = nodes[nodes.length - 1];
  return <ReactECharts className="chart tall" option={{
    tooltip: { trigger: "item" }, series: [{ type: "tree", data: root ? [root] : [], top: "5%", left: "12%", bottom: "5%", right: "22%", symbolSize: 7, orient: "LR", label: { position: "left", verticalAlign: "middle", align: "right", fontSize: 11 }, leaves: { label: { position: "right", align: "left" } }, expandAndCollapse: false, animationDuration: 400 }],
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
