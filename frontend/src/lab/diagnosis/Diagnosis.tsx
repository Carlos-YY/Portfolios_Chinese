import { useMemo, useState } from "react";
import { ArrowRight, ArrowRightLeft, Layers, TrendingDown } from "lucide-react";
import type { Position } from "../../types";
import { money, pct, type LabProps } from "../shared";
import { dailyReturns, diagnose, LINK_THRESHOLD, measure, normalize, reallocate } from "./analysis";
import "./diagnosis.css";

const windows = [60, 252, 756, 0];
const metrics = [
  ["gain", "累计收益"], ["volatility", "年化波动"], ["drawdown", "最大回撤"],
] as const;
type Report = ReturnType<typeof diagnose>;
type Portfolio = { positions: Position[] };

function share(value: number | null) {
  return value === null ? "—" : pct(value, 1);
}

function difference(value: number) {
  if (Math.abs(value) < 0.00005) return "0.00";
  return `${value > 0 ? "+" : ""}${(value * 100).toFixed(2)}`;
}

function RiskGroups({ positions, report }: Portfolio & { report: Report }) {
  const { groups, active, risk } = report;
  const top = groups[0];
  const scale = Math.max(1, ...groups.map(g => Math.abs(g.risk ?? 0)));
  return <section className="lab-card dx-card">
    <h3><Layers size={16} />风险集中在哪一组？</h3>
    <div className="dx-highlight">
      <strong>{active.length} 只持仓，{groups.length} 个联动组</strong>
      <span>{top.risk === null ? "组合几乎没有波动，无法归因。" :
        `第 1 组占资金 ${share(top.weight)}，贡献了 ${share(top.risk)} 的组合波动。`}</span>
    </div>
    <div className="dx-scroll">
      <div className="dx-group dx-head"><span>联动组 · 点击展开</span><span>资金占比</span><span>风险贡献</span></div>
      {groups.map((group, index) => <details className="dx-detail" key={group.members.join(":")}>
        <summary className="dx-group">
          <span><b>{index + 1}</b>{group.members.map(i => positions[i].name).join("、")}</span>
          <span>{share(group.weight)}</span>
          <span>{share(group.risk)}</span>
          <span className="dx-bar" aria-hidden="true">
            <i style={{ width: `${group.weight / scale * 100}%` }} />
            {group.risk !== null && <i className={group.risk < 0 ? "dx-hedge" : ""} style={{ width: `${Math.abs(group.risk) / scale * 100}%` }} />}
          </span>
        </summary>
        {group.members.map(i => <div key={i} className="dx-group dx-member">
          <span>{positions[i].name} · {positions[i].code}</span>
          <span>{share(positions[i].weight)}</span><span>{share(risk[i])}</span>
        </div>)}
      </details>)}
    </div>
    <p className="lab-note">灰条为资金占比，青条为波动贡献（权重 × 与组合的协方差 ÷ 组合方差）。负值表示抵消了部分波动，以金色显示，其他组贡献可超过 100%。</p>
  </section>;
}

function JointLosses({ positions, report }: Portfolio & { report: Report }) {
  const [filter, setFilter] = useState(-1);
  const selected = report.active.includes(filter) ? filter : -1;
  const pairs = report.pairs.filter(p => selected < 0 || p.a === selected || p.b === selected);
  return <section className="lab-card dx-card">
    <div className="dx-between">
      <h3><TrendingDown size={17} />谁经常一起跌？</h3>
      {pairs.length > 0 && <select aria-label="筛选同跌资产" value={selected} onChange={e => setFilter(Number(e.target.value))}>
        <option value={-1}>全部持仓</option>
        {report.active.map(i => <option key={i} value={i}>{positions[i].name} · {positions[i].code}</option>)}
      </select>}
    </div>
    {pairs.length === 0 ? <p className="dx-highlight">只有一只正权重资产，无法比较同跌情况。</p> : <>
      <div className="dx-scroll" role="region" aria-label="同跌资产对" tabIndex={0}>
        <div className="dx-pair dx-head"><span>资产对</span><span>相关系数</span><span>同跌率 ↓</span></div>
        {pairs.map(({ a, b, both, either, correlation, rate }) => <div className="dx-pair" key={`${a}:${b}`}>
          <span title={`${positions[a].code} / ${positions[b].code}`}>{positions[a].name} <em>×</em> {positions[b].name}</span>
          <span>{correlation === null ? "—" : correlation.toFixed(2)}</span>
          <span><strong>{share(rate)}</strong><small>{both} / {either} 天</small></span>
          <i aria-hidden="true" style={{ width: `${(rate ?? 0) * 100}%` }} />
        </div>)}
      </div>
      <p className="lab-note">同跌率 = 两者都下跌的天数 ÷ 至少一方下跌的天数。没有下跌日或收益无波动时，对应统计显示为「—」。</p>
    </>}
  </section>;
}

function Simulation({ positions, rows, capital, onApply }: Portfolio & Pick<LabProps, "capital" | "onApply"> & { rows: number[][] }) {
  const active = positions.flatMap((p, i) => p.weight > 0 ? [i] : []);
  const [picked, setPicked] = useState(active[0]);
  const [recipient, setRecipient] = useState(-1);
  const [swap, setSwap] = useState(false);
  const [portion, setPortion] = useState(50);
  const source = active.includes(picked) ? picked : active[0];
  const target = positions[recipient] && recipient !== source ? recipient : source === 0 ? 1 : 0;
  const replacing = swap || active.length === 1;
  const before = useMemo(() => measure(rows, positions), [rows, positions]);
  const removals = useMemo(() => positions.map((p, i) => {
    if (p.weight === 0 || !positions.some((other, j) => j !== i && other.weight > 0)) return null;
    return measure(rows, reallocate(positions, i));
  }), [positions, rows]);
  if (positions.length === 1) return <section className="lab-card dx-card">
    <h3>模拟调仓</h3><p className="lab-note">组合里只有一只资产，暂时没有可承接权重的其他资产。</p>
  </section>;
  const next = reallocate(positions, source, replacing ? target : undefined, portion / 100);
  const after = measure(rows, next);
  const moved = positions[source].weight - next[source].weight;
  return <section className="lab-card dx-card">
    <div className="dx-between">
      <h3><ArrowRightLeft size={16} />模拟调仓</h3>
      <div className="dx-switch" role="group" aria-label="模拟方式">
        <button type="button" disabled={active.length < 2} aria-pressed={!replacing} onClick={() => setSwap(false)}>逐个移除</button>
        <button type="button" aria-pressed={replacing} onClick={() => setSwap(true)}>部分替换</button>
      </div>
    </div>
    <div className="dx-columns dx-simulation">
      <div className="dx-stack">
        {!replacing ? <>
          <p>点击一行查看方案。每次仅移除一只，按其余持仓原比例分配资金。</p>
          <div className="dx-scroll" role="group" aria-label="逐个移除的收益与风险变化">
            <div className="dx-row dx-head"><span>移除对象</span><span>收益变化</span><span>波动变化</span><span>回撤变化</span></div>
            {removals.map((result, i) => result && <button key={i} type="button" className="dx-row dx-removal" aria-pressed={source === i} onClick={() => setPicked(i)}>
              <span>{positions[i].name}<small>{positions[i].code}</small></span>
              {metrics.map(([key]) => <span key={key}>{difference(result[key] - before[key])}</span>)}
            </button>)}
          </div>
          <p className="lab-note">单位为百分点。回撤按负值计算，变化为正表示回撤缩小。</p>
        </> : <>
          <label className="dx-control">从哪只资产转出
            <select value={source} onChange={e => setPicked(Number(e.target.value))}>
              {active.map(i => <option key={i} value={i}>{positions[i].name} · {positions[i].code}（{share(positions[i].weight)}）</option>)}
            </select>
          </label>
          <label className="dx-control">转入组合内资产
            <select value={target} onChange={e => setRecipient(Number(e.target.value))}>
              {positions.map((p, i) => i !== source && <option key={i} value={i}>{p.name} · {p.code}（{share(p.weight)}）</option>)}
            </select>
          </label>
          <label className="dx-control">转出原持仓的 {portion}%
            <input type="range" aria-label="转出原持仓比例" min={1} max={100} step={1} value={portion} onChange={e => setPortion(Number(e.target.value))} />
          </label>
          <p className="lab-note">相当于组合的 {pct(moved, 2)}，按当前本金约为 {money(moved * capital)}。</p>
        </>}
      </div>
      <div className="dx-stack dx-preview" aria-live="polite">
        <strong>{replacing ? `${positions[source].name} 的 ${portion}% → ${positions[target].name}` : `移除 ${positions[source].name}`}</strong>
        <div>
          <div className="dx-row dx-head"><span>区间表现</span><span>改前</span><span>改后</span><span>变化值¹</span></div>
          {metrics.map(([key, label]) => <div className="dx-row" key={key}>
            <span>{label}</span><span>{pct(before[key], 2)}</span><strong>{pct(after[key], 2)}</strong>
            <span>{difference(after[key] - before[key])}</span>
          </div>)}
        </div>
        <p className="lab-note">¹ 改后减改前，单位为百分点。两方案均每日恢复目标权重，不计交易成本；年化波动按 252 个交易日计算。历史模拟不代表未来表现。</p>
        <div className="dx-scroll dx-weights" role="region" aria-label="调整前后持仓权重" tabIndex={0}>
          <div className="dx-row dx-head"><span>持仓权重</span><span>改前</span><span>改后</span><span>变化值¹</span></div>
          {next.map(({ name, weight, code }, i) => <div key={i} className="dx-row" title={code}>
            <span>{name}</span><span>{pct(positions[i].weight, 2)}</span><strong>{pct(weight, 2)}</strong>
            <span>{difference(weight - positions[i].weight)}</span>
          </div>)}
        </div>
        <div className="dx-between">
          <span className="lab-note">仅在实验室生效，不改动已保存组合。</span>
          <button type="button" className="lab-btn primary" onClick={() => onApply(next)}>应用新权重到入场实验 <ArrowRight size={15} /></button>
        </div>
      </div>
    </div>
  </section>;
}

export function Diagnosis({ data, capital, onApply }: LabProps) {
  const [days, setDays] = useState(0);
  const length = days < data.dates.length ? days : 0;
  const start = length ? data.dates.length - length - 1 : 0;
  const rows = useMemo(() => dailyReturns(data.prices, start), [data.prices, start]);
  const positions = useMemo(() => normalize(data.positions), [data.positions]);
  const report = useMemo(() => diagnose(rows, positions), [rows, positions]);
  return <div className="dx-root">
    <div className="dx-between">
      <div className="dx-switch" role="group" aria-label="拆解区间">
        {windows.filter(d => d < data.dates.length).map(d => <button key={d} type="button" aria-pressed={length === d} onClick={() => setDays(d)}>
          {d ? `近 ${d} 日` : "全部"}
        </button>)}
      </div>
      <span className="lab-note">{data.dates[start]} 至 {data.dates.at(-1)} · {rows.length} 个日收益样本</span>
    </div>
    <p className="dx-method">按日收益相关性分组，组内任意两只的皮尔逊相关系数均 ≥ {LINK_THRESHOLD.toFixed(2)}。<strong>收益联动不等于持仓重叠</strong>，未穿透底层持仓。零权重资产不参与分组。</p>
    <div className="dx-columns">
      <RiskGroups positions={positions} report={report} />
      <JointLosses positions={positions} report={report} />
    </div>
    <Simulation positions={positions} rows={rows} capital={capital} onApply={onApply} />
  </div>;
}
