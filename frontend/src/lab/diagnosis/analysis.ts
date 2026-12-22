import type { Position } from "../../types";

export const LINK_THRESHOLD = 0.7;
const TRADING_DAYS = 252;
const MIN_VARIANCE = 1e-24;

export function dailyReturns(prices: number[][], start: number) {
  return prices.slice(start + 1).map((row, t) => row.map((price, i) => price / prices[start + t][i] - 1));
}

function sum(values: number[]) {
  return values.reduce((total, x) => total + x, 0);
}

function dot(a: number[], b: number[]) {
  return a.reduce((total, x, i) => total + x * b[i], 0);
}

function centered(values: number[]) {
  const mean = sum(values) / values.length;
  return values.map(x => x - mean);
}

export function normalize(positions: Position[]): Position[] {
  const weights = positions.map(p => Math.max(0, p.weight));
  const total = sum(weights);
  if (!Number.isFinite(total) || total <= 0) throw new Error("组合需要至少一项正权重");
  const result = positions.map((p, i) => ({ ...p, weight: weights[i] / total }));
  // Keep correction away from removed assets and very small positions.
  const largest = weights.indexOf(Math.max(...weights));
  result[largest].weight += 1 - sum(result.map(p => p.weight));
  return result;
}

/** No target = remove entirely and retain the relative weights of the other holdings. */
export function reallocate(positions: Position[], source: number, target?: number, fraction = 1) {
  const result = normalize(positions);
  if (!(result[source]?.weight > 0)) throw new Error("请选择持有的资产");
  if (target === undefined) {
    result[source].weight = 0;
  } else {
    if (source === target || !result[target] || !(fraction > 0 && fraction <= 1)) {
      throw new Error("无效的替换方案");
    }
    const moved = result[source].weight * fraction;
    result[source].weight -= moved;
    result[target].weight += moved;
  }
  return normalize(result);
}

/** Daily constant-mix, gross of trading costs. Drawdown includes initial unit NAV. */
export function measure(rows: number[][], positions: Position[]) {
  const weights = positions.map(p => p.weight);
  const returns = rows.map(day => dot(day, weights));
  const deviations = centered(returns);
  const variance = dot(deviations, deviations) / (returns.length - 1);
  let value = 1, peak = 1, drawdown = 0;
  for (const r of returns) {
    value *= 1 + r;
    peak = Math.max(peak, value);
    drawdown = Math.min(drawdown, value / peak - 1);
  }
  return { gain: value - 1, volatility: Math.sqrt(variance * TRADING_DAYS), drawdown };
}

type Correlations = (number | null)[][];

/** Complete linkage prevents A–B–C chains where A and C do not co-move. */
export function cluster(indices: number[], correlations: Correlations) {
  const groups = indices.map(i => [i]);
  while (groups.length > 1) {
    let best = -Infinity, left = -1, right = -1;
    for (let i = 0; i < groups.length; i++) {
      for (let j = i + 1; j < groups.length; j++) {
        let weakest = 1;
        for (const a of groups[i]) {
          for (const b of groups[j]) weakest = Math.min(weakest, correlations[a][b] ?? -1);
        }
        if (weakest > best) {
          best = weakest;
          left = i;
          right = j;
        }
      }
    }
    if (best < LINK_THRESHOLD) break;
    groups[left].push(...groups.splice(right, 1)[0]);
  }
  return groups;
}

export function diagnose(rows: number[][], positions: Position[]) {
  const weights = positions.map(p => p.weight);
  const active = weights.flatMap((w, i) => w > 0 ? [i] : []);
  const columns = positions.map((_, i) => centered(rows.map(day => day[i])));
  const portfolio = centered(rows.map(day => dot(day, weights)));
  const squared = dot(portfolio, portfolio);
  const canAttribute = squared / (rows.length - 1) > MIN_VARIANCE;
  // Euler shares: w_i Cov(r_i, r_p) / Var(r_p). A hedge can contribute negatively.
  const risk = columns.map((col, i) => canAttribute ? weights[i] * dot(col, portfolio) / squared : null);
  const norms = columns.map(col => Math.sqrt(dot(col, col)));
  const correlations: Correlations = columns.map((col, i) => columns.map((other, j) => {
    if (Math.min(norms[i], norms[j]) ** 2 / (rows.length - 1) <= MIN_VARIANCE) return null;
    return Math.max(-1, Math.min(1, dot(col, other) / (norms[i] * norms[j])));
  }));
  const pairs = active.flatMap((a, i) => active.slice(i + 1).map(b => {
    let both = 0, either = 0;
    for (const row of rows) {
      if (row[a] < 0 || row[b] < 0) either++;
      if (row[a] < 0 && row[b] < 0) both++;
    }
    return { a, b, both, either, rate: either ? both / either : null, correlation: correlations[a][b] };
  })).sort((x, y) => (y.rate ?? -1) - (x.rate ?? -1) || y.both - x.both);
  const groups = cluster(active, correlations).map(members => ({
    members,
    weight: sum(members.map(i => weights[i])),
    risk: canAttribute ? sum(members.map(i => risk[i] ?? 0)) : null,
  })).sort((a, b) => (b.risk ?? b.weight) - (a.risk ?? a.weight));
  return { groups, risk, pairs, active };
}
