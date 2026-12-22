import type { Metrics } from "./types";

export type PerformancePoint = { date: string; portfolio: number; benchmark: number };

export interface DrawdownInfo {
  peakIndex: number;
  troughIndex: number;
  value: number;
  peakDate: string;
  troughDate: string;
  peakValue: number;
  troughValue: number;
}

export function maxDrawdownPeriod(performance: PerformancePoint[]): DrawdownInfo {
  if (!performance.length) {
    return { peakIndex: 0, troughIndex: 0, value: 0, peakDate: "", troughDate: "", peakValue: 1, troughValue: 1 };
  }
  let peakIndex = 0;
  let bestPeakIndex = 0;
  let troughIndex = 0;
  let maxDrawdown = 0;
  const first = performance[0].portfolio;
  for (let index = 1; index < performance.length; index++) {
    if (performance[index].portfolio > performance[peakIndex].portfolio) peakIndex = index;
    const drawdown = performance[index].portfolio / performance[peakIndex].portfolio - 1;
    if (drawdown < maxDrawdown) {
      maxDrawdown = drawdown;
      bestPeakIndex = peakIndex;
      troughIndex = index;
    }
  }
  return {
    peakIndex: bestPeakIndex,
    troughIndex,
    value: maxDrawdown,
    peakDate: performance[bestPeakIndex].date,
    troughDate: performance[troughIndex].date,
    peakValue: performance[bestPeakIndex].portfolio / first,
    troughValue: performance[troughIndex].portfolio / first,
  };
}

function navMetrics(values: number[], dates: string[], riskFreeRate: number): Metrics {
  const returns = values.slice(1).map((value, index) => value / values[index] - 1);
  const years = Math.max(
    (Date.parse(dates[dates.length - 1]) - Date.parse(dates[0])) / (365.2425 * 86400000),
    1 / 252,
  );
  const totalReturn = values[values.length - 1] / values[0] - 1;
  const cagr = Math.pow(Math.max(values[values.length - 1] / values[0], 0), 1 / years) - 1;
  const mean = returns.reduce((sum, value) => sum + value, 0) / Math.max(returns.length, 1);
  const variance = returns.length > 1
    ? returns.reduce((sum, value) => sum + (value - mean) ** 2, 0) / (returns.length - 1)
    : 0;
  const volatility = Math.sqrt(variance) * Math.sqrt(252);
  const downside = returns.map((value) => Math.min(0, value - riskFreeRate / 252));
  const downsideDev = Math.sqrt(downside.reduce((sum, value) => sum + value ** 2, 0) / Math.max(returns.length, 1)) * Math.sqrt(252);
  const excess = mean * 252 - riskFreeRate;
  let peak = values[0];
  let maxDrawdown = 0;
  for (const value of values) {
    peak = Math.max(peak, value);
    maxDrawdown = Math.min(maxDrawdown, value / peak - 1);
  }
  return {
    total_return: Number.isFinite(totalReturn) ? totalReturn : 0,
    cagr: Number.isFinite(cagr) ? cagr : 0,
    volatility: Number.isFinite(volatility) ? volatility : 0,
    sharpe: volatility > 0 ? excess / volatility : 0,
    sortino: downsideDev > 0 ? excess / downsideDev : 0,
    calmar: maxDrawdown < 0 ? cagr / Math.abs(maxDrawdown) : 0,
    max_drawdown: maxDrawdown,
  };
}

export function metricsForRange(
  performance: PerformancePoint[],
  start: number,
  end: number,
  riskFreeRate = 0.02,
) {
  const from = Math.max(0, Math.min(start, performance.length - 1));
  const to = Math.max(from + 1, Math.min(end, performance.length - 1));
  const slice = performance.slice(from, to + 1);
  const dates = slice.map((point) => point.date);
  return {
    portfolio: navMetrics(slice.map((point) => point.portfolio), dates, riskFreeRate),
    benchmark: navMetrics(slice.map((point) => point.benchmark), dates, riskFreeRate),
    excessReturn: slice[slice.length - 1].portfolio / slice[0].portfolio - slice[slice.length - 1].benchmark / slice[0].benchmark,
  };
}
