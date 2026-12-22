import type { Position } from '../types';

export interface LabData {
  name: string;
  demo: boolean;
  positions: Position[];
  dates: string[];
  prices: number[][];
  warnings: string[];
}

export interface LabProps {
  data: LabData;
  capital: number;
  onDiagnose: (range?: {start: number; end: number; source: string}) => void;
  onBlind: () => void;
  onApply: (positions: Position[]) => void;
}

export const pct = (value: number, digits = 1) => Number.isFinite(value) ? `${(100 * value).toFixed(digits)}%` : '—';
const yuan = new Intl.NumberFormat('zh-CN', { style: 'currency', currency: 'CNY', maximumFractionDigits: 0 });
export const money = (value: number) => Number.isFinite(value) ? yuan.format(value) : '—';

/** Last observed trading session of each month, including the last available month. */
export function monthEnds(dates: string[]): number[] {
  const ends: number[] = [];
  dates.forEach((date, i) => {
    if (date.slice(0, 7) !== dates[i + 1]?.slice(0, 7)) ends.push(i);
  });
  return ends;
}

// Reproducible fictional markets. Two growth funds intentionally share most of their risk.
export function exampleMarket(): LabData {
  const names = ['大盘精选', '成长先锋', '科技创新', '红利价值', '中长债券', '黄金主题'];
  const weights = [.22, .24, .18, .14, .14, .08];
  const positions = names.map((name, i): Position => ({
    name, code: `SIM0${i + 1}`, asset_id: `DEMO:${i + 1}`, asset_type: 'ETF', weight: weights[i],
  }));
  let seed = 24681357;
  function uniform() {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    return (seed + 1) / 4294967297;
  }
  const shock = () => Math.sqrt(-2 * Math.log(uniform())) * Math.cos(2 * Math.PI * uniform());
  const dates: string[] = [];
  const prices: number[][] = [];
  let last = names.map(() => 100);
  for (let t = Date.UTC(2016, 0, 1); t < Date.UTC(2026, 0, 1); t += 86400000) {
    const date = new Date(t);
    if ([0, 6].includes(date.getUTCDay())) continue;
    dates.push(date.toISOString().slice(0, 10));
    const day = dates.length;
    const stress = (day > 485 && day < 590) || (day > 1580 && day < 1660) || (day > 2100 && day < 2150);
    const market = (stress ? -.003 : .00065) + .00065 * Math.sin(day / 107) + (stress ? .019 : .009) * shock();
    const style = .00095 * Math.cos(day / 149) + .008 * shock();
    const moves = [market + .003 * shock(), 1.08 * market + style + .003 * shock(),
      1.17 * market + style + .004 * shock(), .66 * market - .32 * style + .006 * shock(),
      .00014 - .04 * market + .0017 * shock(), .00025 - .15 * market + .009 * shock()];
    last = last.map((price, i) => price * Math.exp(moves[i]));
    prices.push(last.map(value => +value.toFixed(5)));
  }
  return { name: '多资产示例', positions, dates, prices, demo: true, warnings: [] };
}
