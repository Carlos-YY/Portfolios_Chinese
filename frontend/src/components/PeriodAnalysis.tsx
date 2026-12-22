import StudioChart, { useChartColors } from "./StudioChart";
import { useMemo } from "react";
import type { BacktestResult } from "../types";
import { maxDrawdownPeriod, metricsForRange } from "../performance";

const pct = (value: number) => `${(value * 100).toFixed(2)}%`;
const number = (value: number) => Number.isFinite(value) ? value.toFixed(2) : "—";

export function PeriodAnalysis({ result, selection }: {
  result: BacktestResult;
  selection: { start: number; end: number } | null;
}) {
  const colors = useChartColors();
  const performance = result.performance;
  const drawdown = useMemo(() => maxDrawdownPeriod(performance), [performance]);
  const fallback = performance.length
    ? { start: drawdown.troughIndex > drawdown.peakIndex ? drawdown.peakIndex : 0, end: drawdown.troughIndex > drawdown.peakIndex ? drawdown.troughIndex : performance.length - 1 }
    : { start: 0, end: 0 };
  const range = selection ?? fallback;
  const start = Math.max(0, Math.min(range.start, performance.length - 1));
  const end = Math.max(start, Math.min(range.end, performance.length - 1));
  const metrics = useMemo(
    () => metricsForRange(performance, start, end, result.risk_free_rate ?? 0.02),
    [performance, start, end, result.risk_free_rate],
  );
  const dates = performance.slice(start, end + 1).map((point) => point.date);
  const portfolio = performance.slice(start, end + 1).map((point) => point.portfolio / performance[start].portfolio - 1);
  const benchmark = performance.slice(start, end + 1).map((point) => point.benchmark / performance[start].benchmark - 1);
  const rows: Array<[string, string, string, string]> = [
    ["累计收益", pct(metrics.portfolio.total_return), pct(metrics.benchmark.total_return), pct(metrics.portfolio.total_return - metrics.benchmark.total_return)],
    ["年化收益", pct(metrics.portfolio.cagr), pct(metrics.benchmark.cagr), pct(metrics.portfolio.cagr - metrics.benchmark.cagr)],
    ["年化波动", pct(metrics.portfolio.volatility), pct(metrics.benchmark.volatility), pct(metrics.portfolio.volatility - metrics.benchmark.volatility)],
    ["Sharpe", number(metrics.portfolio.sharpe), number(metrics.benchmark.sharpe), number(metrics.portfolio.sharpe - metrics.benchmark.sharpe)],
    ["Sortino", number(metrics.portfolio.sortino), number(metrics.benchmark.sortino), number(metrics.portfolio.sortino - metrics.benchmark.sortino)],
    ["最大回撤", pct(metrics.portfolio.max_drawdown), pct(metrics.benchmark.max_drawdown), pct(metrics.portfolio.max_drawdown - metrics.benchmark.max_drawdown)],
    ["Calmar", number(metrics.portfolio.calmar), number(metrics.benchmark.calmar), number(metrics.portfolio.calmar - metrics.benchmark.calmar)],
  ];
  return (
    <section className="result-section period-analysis">
      <header><h3>自选区间指标</h3><span>{dates[0]} 至 {dates[dates.length - 1]} · {end - start + 1} 个交易日</span></header>
      <p className="chart-note">在「组合表现」图上按住鼠标横向拖动，可重新选择区间；默认显示最大回撤区间。无需重新运行回测。</p>
      <div className="period-grid">
        <div className="period-table-wrap">
          <table className="period-table">
            <thead><tr><th>指标</th><th>组合</th><th>基准</th><th>组合 - 基准</th></tr></thead>
            <tbody>{rows.map(([label, portfolioValue, benchmarkValue, difference]) => (
              <tr key={label}><th>{label}</th><td>{portfolioValue}</td><td>{benchmarkValue}</td><td>{difference}</td></tr>
            ))}</tbody>
          </table>
        </div>
        <div className="period-chart-wrap">
          <StudioChart style={{ height: 226, width: "100%" }} option={{
            grid: { left: 54, right: 14, top: 36, bottom: 30 },
            legend: { top: 0, right: 0 },
            tooltip: { trigger: "axis", confine: true, valueFormatter: (value: number) => pct(value) },
            xAxis: { type: "category", data: dates, boundaryGap: false },
            yAxis: { type: "value", splitNumber: 4, axisLabel: { formatter: pct } },
            series: [
              { name: "组合", type: "line", showSymbol: false, data: portfolio, lineStyle: { width: 2.2 }, color: colors.portfolio, z: 4 },
              { name: "基准", type: "line", showSymbol: false, data: benchmark, lineStyle: { width: 1.5, type: "dashed" }, color: colors.benchmark },
            ],
          }} />
        </div>
      </div>
    </section>
  );
}
