import { useEffect, useMemo, useState } from "react";
import type { CSSProperties } from "react";
import { Check, GitCompareArrows, Play } from "lucide-react";
import { api } from "../api";
import { useJobRunner } from "../hooks";
import type { Job, Portfolio, PortfolioComparisonResult } from "../types";
import { EmptyState, JobProgress, SelectField } from "./ui";
import { DateField } from "./DateField";
import StudioChart, { useChartColors } from "./StudioChart";

const today = new Date().toISOString().slice(0, 10);
const yearsAgo = (years: number) => { const value = new Date(); value.setFullYear(value.getFullYear() - years); return value.toISOString().slice(0, 10); };
const pct = (value: number) => `${(value * 100).toFixed(2)}%`;
const num = (value: number) => Number.isFinite(value) ? value.toFixed(2) : "—";

export function ComparisonWorkspace({ portfolios, initialJob = null }: { portfolios: Portfolio[]; initialJob?: Job<PortfolioComparisonResult> | null }) {
  const [selected, setSelected] = useState<string[]>(portfolios.slice(0, 2).map((item) => item.id));
  const [startDate, setStartDate] = useState(yearsAgo(5));
  const [endDate, setEndDate] = useState(today);
  const [benchmark, setBenchmark] = useState("INDEX:000300");
  const [localError, setLocalError] = useState<string | null>(null);
  const { job, error, run } = useJobRunner<PortfolioComparisonResult>(initialJob);

  const submit = () => {
    setLocalError(null);
    if (selected.length < 2) { setLocalError("至少选择两个组合进行比较"); return; }
    if (!startDate || !endDate || startDate >= endDate) { setLocalError("结束日期必须晚于开始日期"); return; }
    const selectedPortfolios = portfolios.filter((portfolio) => selected.includes(portfolio.id)).map((portfolio) => ({ name: portfolio.name, positions: portfolio.positions }));
    void run(() => api.comparePortfolios({ portfolios: selectedPortfolios, start_date: startDate, end_date: endDate, benchmark_id: benchmark }));
  };
  const result = job?.status === "COMPLETED" ? job.result : null;
  return <div className="workspace-grid comparison-workspace">
    <aside className="settings-panel">
      <div className="settings-title"><h1>组合比较</h1><span className="eyebrow">横向观察</span></div>
      <section className="comparison-picker" aria-label="选择比较组合">
        <header><span className="field-label">已保存组合</span><small>选择 2–6 个</small></header>
        {portfolios.length ? <div className="comparison-list">{portfolios.map((portfolio) => {
          const checked = selected.includes(portfolio.id);
          return <button key={portfolio.id} type="button" className={checked ? "active" : ""} aria-pressed={checked} onClick={() => setSelected((current) => checked ? current.filter((id) => id !== portfolio.id) : current.length < 6 ? [...current, portfolio.id] : current)}>
            <span><strong>{portfolio.name}</strong><small>{portfolio.positions.length} 项资产</small></span>{checked && <Check size={15} />}
          </button>;
        })}</div> : <div className="portfolio-picker-empty">请先在组合页保存配置</div>}
      </section>
      <div className="field-grid two"><label className="field"><span>开始日期</span><DateField ariaLabel="开始日期" value={startDate} onChange={setStartDate} /></label><label className="field"><span>结束日期</span><DateField ariaLabel="结束日期" value={endDate} onChange={setEndDate} /></label></div>
      <SelectField label="业绩基准" value={benchmark} onChange={setBenchmark} options={[{ value: "INDEX:000300", label: "沪深300" }, { value: "INDEX:000001", label: "上证指数" }, { value: "INDEX:000905", label: "中证500" }]} />
      <div className="run-actions"><button className="run-button" onClick={submit} disabled={selected.length < 2 || ["PENDING", "RUNNING"].includes(job?.status || "")}><Play size={17} fill="currentColor" />提交比较</button>{(localError || error) && <div className="inline-message error" role="alert">{localError || error}</div>}</div>
    </aside>
    <main className="analysis-pane">{job && ["PENDING", "RUNNING"].includes(job.status) && <JobProgress progress={job.progress} message={job.message} />}{result ? <ComparisonResults result={result} /> : !job && <EmptyState icon={<GitCompareArrows size={28} />} title="等待比较" detail="选择已保存组合，提交后查看同一市场区间内的收益、风险与净值轨迹。" />}</main>
  </div>;
}

function ComparisonResults({ result }: { result: PortfolioComparisonResult }) {
  const [selectedName, setSelectedName] = useState(result.portfolios[0]?.name);
  const colors = useChartColors();
  const max = Math.max(...result.portfolios.map((item) => item.metrics.cagr), 0.01);
  const selected = result.portfolios.find((item) => item.name === selectedName) || result.portfolios[0];
  useEffect(() => { setSelectedName(result.portfolios[0]?.name); }, [result]);
  const dates = useMemo(() => selected?.performance.map((point) => point.date) || [], [selected]);
  const lines = useMemo(() => result.portfolios.map((item, index) => ({
    name: item.name,
    color: [colors.portfolio, colors.original, '#ac8ec4', '#da896c', '#81a258', '#5ca8d6'][index % 6],
    values: dates.map((date) => {
      const point = item.performance.find((value) => value.date === date);
      return point ? (point.portfolio - 1) : null;
    }),
  })), [colors, dates, result.portfolios]);
  const benchmark = dates.map((date) => (selected?.performance.find((point) => point.date === date)?.benchmark ?? 1) - 1);
  const metricRows: Array<[string, (item: typeof result.portfolios[number]) => string]> = [
    ["累计收益", item => pct(item.metrics.total_return)], ["年化收益", item => pct(item.metrics.cagr)],
    ["年化波动", item => pct(item.metrics.volatility)], ["Sharpe", item => num(item.metrics.sharpe)],
    ["Sortino", item => num(item.metrics.sortino)], ["Calmar", item => num(item.metrics.calmar)],
    ["最大回撤", item => pct(item.metrics.max_drawdown)], ["换手率", item => pct(item.metrics.turnover || 0)],
    ["交易费用", item => `¥${(item.metrics.fees || 0).toLocaleString("zh-CN", { maximumFractionDigits: 2 })}`],
  ];
  return <div className="results-stack comparison-results">
    <div className="result-action-row"><div><span className="eyebrow">{result.effective_start} 至 {result.effective_end}</span><h2>比较结果</h2></div><span className="comparison-benchmark">基准：{result.benchmark_id.replace("INDEX:", "")}</span></div>
    {result.warnings?.map((warning) => <div className="inline-message warning" role="status" key={warning}>{warning}</div>)}
    <section className="result-section"><header><h3>收益与风险快照</h3><span>选择组合后高亮对应轨迹</span></header><div className="comparison-table-wrap"><table className="comparison-table"><thead><tr><th>指标</th>{result.portfolios.map((item) => <th key={item.name}>{item.name}</th>)}</tr></thead><tbody>{metricRows.map(([label, format]) => <tr key={label}><th>{label}</th>{result.portfolios.map((item) => <td key={item.name}>{format(item)}</td>)}</tr>)}<tr className="comparison-benchmark-row"><th>基准累计收益</th><td colSpan={result.portfolios.length}>{pct(selected?.performance.at(-1)?.benchmark ? selected.performance.at(-1)!.benchmark - 1 : 0)}</td></tr></tbody></table></div></section>
    <section className="result-section comparison-chart-section"><header><div><h3>完整收益轨迹</h3><p className="chart-note">全历史区间的累计净值变化；点击下方组合行或图例聚焦。</p></div><span>{selected?.name || "组合"}</span></header>
      <StudioChart className="chart comparison-chart" option={{
        grid: { left: 58, right: 24, top: 40, bottom: 48 },
        legend: { top: 0, right: 0, selected: Object.fromEntries(result.portfolios.map(item => [item.name, true])) },
        tooltip: { trigger: "axis", valueFormatter: pct },
        dataZoom: [{ type: "inside" }, { type: "slider", height: 16, bottom: 8 }],
        xAxis: { type: "category", data: dates, boundaryGap: false, axisLabel: { hideOverlap: true } },
        yAxis: { type: "value", axisLabel: { formatter: (value: number) => `${(value * 100).toFixed(0)}%` } },
        series: [...lines.map((line) => ({ name: line.name, type: "line", data: line.values, showSymbol: false, smooth: false, color: line.color, lineStyle: { width: line.name === selectedName ? 3 : 1.5, opacity: line.name === selectedName ? 1 : .55 } })), { name: "基准", type: "line", data: benchmark, showSymbol: false, color: colors.benchmark, lineStyle: { type: "dashed", width: 1.5 } }],
      }} />
    </section>
    <section className="result-section"><header><h3>组合选择</h3><span>点击整行切换高亮</span></header><div className="comparison-focus-list">{result.portfolios.map((item, index) => <button key={item.name} type="button" className={selectedName === item.name ? "selected" : ""} onClick={() => setSelectedName(item.name)} aria-pressed={selectedName === item.name}><i style={{ background: lines[index]?.color }} /><strong>{item.name}</strong><span>年化 {pct(item.metrics.cagr)} · 回撤 {pct(item.metrics.max_drawdown)} · Sharpe {num(item.metrics.sharpe)}</span></button>)}</div></section>
  </div>;
}
