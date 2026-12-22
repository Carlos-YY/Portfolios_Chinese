import { useMemo, useState } from 'react';
import type { LabData } from './shared';
import { money, pct } from './shared';
import { dayAtOrAfter, shiftMonths, terms } from './entry/windows';

/** Pair each trial with the original on the exact same entry and exit dates. */
export function pairedOutcomes(base: LabData, trial: LabData, months: number) {
  const samples = base.dates.flatMap((date, start) => {
    if (base.dates[start - 1]?.slice(0, 7) === date.slice(0, 7)) return [];
    const end = dayAtOrAfter(base.dates, shiftMonths(date, months));
    if (!base.dates[end]) return [];
    const returns = base.prices[end].map((v, i) => v / base.prices[start][i] - 1);
    const gain = (data: LabData) => data.positions.reduce((s, p, i) => s + p.weight * returns[i], 0);
    const before = gain(base), after = gain(trial);
    return [{date, before, after, delta: after - before}];
  });
  return samples.sort((a, b) => a.delta - b.delta);
}

export function TrialReview({base, trial, capital}: {base: LabData; trial: LabData; capital: number}) {
  const available = terms.filter(t => shiftMonths(base.dates[0], t) <= base.dates.at(-1)!);
  const [term, setTerm] = useState(available.filter(t => t <= 12).at(-1) ?? 1);
  const rows = useMemo(() => pairedOutcomes(base, trial, term), [base, trial, term]);
  if (!rows.length) return null;
  const wins = rows.filter(r => r.delta > 1e-10).length;
  const losses = rows.filter(r => r.delta < -1e-10).length;
  return <section className="lab-card lab-review">
    <div className="lab-inputs"><strong>这次调整，在哪些月份更有用？</strong>
      <select aria-label="方案对照期限" value={term} onChange={e => setTerm(+e.target.value)}>
        {available.map(t => <option key={t} value={t}>持有 {t} 个月</option>)}
      </select>
      <span>同月入场 · {wins} 次改善，{losses} 次变差，{rows.length - wins - losses} 次持平</span>
    </div>
    <details><summary>相对原配置，最少 {money(rows[0].delta * capital)}，最多 {money(rows.at(-1)!.delta * capital)} · 展开逐月对照</summary>
      <div>{rows.map(r => <div key={r.date}><span>{r.date}</span><span>{pct(r.before, 2)} → {pct(r.after, 2)}</span><strong className={r.delta > 1e-10 ? 'lab-gain' : r.delta < -1e-10 ? 'lab-loss' : ''}>{money(r.delta * capital)}</strong></div>)}</div>
    </details>
    <p className="lab-note">按每月首个报价日买入并持有，按差额从低到高排列。下方「原组合」使用调整后的权重，等权与低波仍以全部候选资产计算。回看调整方案属于事后模拟。</p>
  </section>;
}
