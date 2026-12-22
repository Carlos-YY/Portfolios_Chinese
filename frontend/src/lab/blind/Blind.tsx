import { useRef, useState } from "react";
import ReactECharts, { useChartColors } from "../../components/StudioChart";
import { ArrowRight, Check, ChevronRight, EyeOff, RotateCcw, Shuffle } from "lucide-react";
import { money, monthEnds, pct, type LabProps } from "../shared";
import { attribution, cash, draftFor, initial, market, parseDraft, step, sum, windows, type Action, type Books, type Round } from "./game";
import "./blind.css";

type Source = Pick<LabProps, "data" | "capital">;
type Session = { dates: number[]; rounds: Round[] };
const rules = "月末收盘后决策，下个交易日收盘按目标比例成交。买卖各收万五，现金不计息。";
const tone = (v: number) => v > 1e-10 ? "lab-gain" : v < -1e-10 ? "lab-loss" : "";
const points = (v: number) => `${v >= 0.00005 ? "+" : ""}${(Math.abs(v) < 0.00005 ? 0 : v * 100).toFixed(2)} 个百分点`;

export function Blind(props: LabProps) {
  const { data, capital } = props;
  const top = useRef<HTMLDivElement>(null);
  const key = [data.name, data.demo, capital, data.dates[0], data.dates.at(-1), data.dates.length,
    ...data.positions.map(p => `${p.asset_id}:${p.weight}`)].join("|");
  function showTop() {
    if (top.current && top.current.getBoundingClientRect().top < 0) {
      top.current.scrollIntoView?.({ block: "start" });
    }
  }
  return <div className="blind-lab" ref={top}><Game key={key} {...props} showTop={showTop} /></div>;
}

function Game({ data, capital, onDiagnose, showTop }: LabProps & { showTop: () => void }) {
  const [session, setSession] = useState<Session | null>(null);
  const [length, setLength] = useState(6);
  if (!session) {
    const ends = monthEnds(data.dates);
    const options = [6, 12].map(requested => windows(ends, data.dates.length, requested));
    if (!options[0].length) return <div className="lab-card">需要至少两个可用月末，请换一组历史更长的持仓。</div>;
    const choices = options[length === 6 ? 0 : 1];
    function start() {
      setSession({ dates: choices[Math.floor(Math.random() * choices.length)], rounds: [] });
      showTop();
    }
    return <section className="lab-card blind-launch">
      <div>
        <span className="blind-badge"><EyeOff size={14} /> 随机区间 · 日期隐藏</span>
        <h3>看不到年份，你会怎么调仓？</h3>
        <p>从{data.demo ? "模拟行情" : "历史行情"}中抽取一段时间，带着原组合和 {money(capital)} 出发。每次只看当时已有的走势，做完决定才揭开下一个月。</p>
        <div className="blind-phases"><span>抽取区间</span><ChevronRight size={14} /><span>逐月决策</span><ChevronRight size={14} /><span>揭晓收益与归因</span></div>
      </div>
      <div className="blind-start">
        <strong>选择局长</strong>
        <div className="blind-lengths">
          {options.map((list, i) => {
            const target = i === 0 ? 6 : 12;
            const unavailable = i === 1 && list[0].length === options[0][0].length;
            return <button key={target} disabled={unavailable} aria-pressed={length === target} onClick={() => setLength(target)}>
              {i ? "长局" : "短局"}{length === target && <Check size={15} />}
              <b>{unavailable ? "样本不足" : `${list[0].length - 1} 个月`}</b>
            </button>;
          })}
        </div>
        {choices[0].length - 1 < length && <p className="lab-note">按可用月末缩短本局，末月可能不完整。</p>}
        <button className="lab-btn primary" onClick={start}><Shuffle size={15} /> 开始盲测</button>
        <p className="lab-note">{rules}</p>
      </div>
    </section>;
  }
  const { rounds, dates } = session;
  const weights = data.positions.map(p => p.weight);
  const total = sum(weights);
  const start = initial(weights.map(w => w / total), capital);
  const books = rounds.at(-1)?.books ?? start;
  if (rounds.length === dates.length - 1) {
    return <Results {...{ data, capital, start, rounds, dates, books, onDiagnose }} reset={() => setSession(null)} />;
  }
  function submit(order: Action) {
    const result = step(data.prices, dates[rounds.length], dates[rounds.length + 1], books, order);
    setSession({ dates, rounds: [...rounds, result] });
    showTop();
  }
  return <Decision key={rounds.length} {...{ data, capital, books, dates, rounds, submit }} />;
}

function Sparkline({ series }: { series: number[] }) {
  const min = Math.min(...series), range = Math.max(...series) - min;
  const y = (value: number) => range ? 28 - 26 * (value - min) / range : 15;
  const path = series.map((v, i) => `${i / (series.length - 1) * 120},${y(v)}`).join(" ");
  return <svg viewBox="0 0 120 30" className={`blind-spark ${tone(series.at(-1)!)}`} preserveAspectRatio="none" aria-hidden="true">
    <line x1="0" x2="120" y1={y(0)} y2={y(0)} stroke="var(--line)" strokeDasharray="3 3" />
    <polyline points={path} fill="none" stroke="currentColor" strokeWidth="1.5" vectorEffect="non-scaling-stroke" />
  </svg>;
}

function Decision({ data, capital, books, dates, rounds, submit }: Source & Session & { books: Books; submit: (action: Action) => void }) {
  const current = books.player.weights;
  const [draft, setDraft] = useState(() => draftFor(current));
  const target = parseDraft(draft);
  const today = dates[rounds.length];
  const rows = market(data.prices, today);
  const last = rounds.at(-1);
  const gain = books.player.nav / capital - 1;
  const lookback = Math.min(today, 60);
  const suggested = draftFor(current);
  const changed = draft.some((v, i) => Number(v) !== Number(suggested[i]));
  return <>
    <section className="lab-card blind-status" aria-live="polite">
      <div>
        <span className="blind-badge"><EyeOff size={14} /> 日期已隐藏</span>
        <h3>第 {rounds.length + 1} / {dates.length - 1} 月</h3>
        <div className="blind-track">{dates.slice(1).map((_, i) => <i key={i} data-state={i < rounds.length ? "done" : i === rounds.length ? "now" : ""} />)}</div>
      </div>
      <div><small>账户总值</small><b>{money(books.player.nav)}</b></div>
      <div><small>累计收益</small><b className={tone(gain)}>{pct(gain, 2)}</b></div>
      <div><small>上月收益</small><b className={tone(last?.gain ?? 0)}>{last ? pct(last.gain, 2) : "—"}</b></div>
      <div><small>当前现金</small><b>{pct(cash(current), 2)}</b></div>
    </section>
    <div className="blind-grid">
      <section className="lab-card blind-market">
        <div className="blind-between"><strong>月末行情与持仓</strong><span className="lab-note">近 {lookback} 个交易日 · 走势各自缩放</span></div>
        <div className="blind-assets">
          <div className="blind-row blind-columns"><span>资产</span><span>近 {lookback} 日</span><span>近 {Math.min(20, today)} 日</span><span>现仓</span><span>目标 %</span></div>
          {data.positions.map((p, i) => <div key={p.asset_id} className="blind-row">
            <div title={p.name}><strong>{p.name}</strong><small>{p.code}</small></div>
            <Sparkline series={rows[i].series} />
            <span className={tone(rows[i].recent)}>{pct(rows[i].recent, 2)}</span>
            <span>{pct(current[i], 2)}</span>
            <input aria-label={`${p.name} 目标权重 %`} type="number" inputMode="decimal" min="0" max="100" step="any" value={draft[i]}
              onFocus={e => e.target.select()} onChange={e => setDraft(draft.map((v, j) => i === j ? e.target.value : v))} />
          </div>)}
        </div>
      </section>
      <section className="lab-card blind-ticket">
        <strong>本月决策</strong>
        <div className="blind-presets">
          <button onClick={() => setDraft(suggested)}><RotateCcw size={13} /> 现仓</button>
          <button onClick={() => setDraft(draftFor(current.map(() => 1 / current.length)))}>等权</button>
          <button onClick={() => setDraft(draftFor(current.map(w => w * 0.5)))}>减半</button>
          <button onClick={() => setDraft(current.map(() => "0"))}>清仓</button>
        </div>
        <div className="blind-balance" aria-live="polite">
          <div className="blind-between"><span>目标持仓</span><b>{pct(sum(draft.map(v => Number(v) / 100)), 2)}</b></div>
          <div className="blind-bar"><i style={{width: target ? `${sum(target) * 100}%` : "0"}} /></div>
          {target ? <div className="blind-between"><span>剩余现金</span><b>{pct(cash(target), 2)}</b></div> : <p className="blind-error">请填写非负权重，合计不超过 100%。</p>}
        </div>
        <button className={`lab-btn ${changed ? "" : "primary"}`} onClick={() => submit(null)}>继续持有 <ArrowRight size={15} /></button>
        <button className={`lab-btn ${changed ? "primary" : ""}`} disabled={!target || !changed} onClick={() => target && submit(target)}>确认调仓 <ArrowRight size={15} /></button>
        <p className="lab-note">持有将忽略目标权重，保留原有份额。{rules}</p>
        {last && <div className="blind-last">上月{last.order ? "调仓" : "持有"} · 扣费 {money(last.fee)}<br />原组合上月收益 {pct(last.originalGain, 2)}</div>}
      </section>
    </div>
  </>;
}

function Results({ data, capital, start, rounds, dates, books, reset, onDiagnose }: Source & Session & {
  start: Books; books: Books; reset: () => void; onDiagnose: LabProps['onDiagnose'];
}) {
  const effects = attribution(books, capital);
  const colors = useChartColors();
  const lines = [
    { key: "player", name: "你的决策", color: colors.portfolio },
    { key: "original", name: "原组合不动", color: colors.original },
    { key: "equal", name: "月度等权基准", color: colors.benchmark },
  ] as const;
  const history = [start, ...rounds.map(r => r.books)];
  const breakdown = [
    ["资产配置", effects.allocation, "把每次非现金目标放大至满仓，全现金时沿用上次份额。此免手续费路径减去原组合。"],
    ["现金择时", effects.timing, "按你的实际仓位免手续费回放，减去上述满仓路径。"],
    ["交易费用", effects.costs, `扣费后减去扣费前，含复利影响。实际扣费 ${money(sum(rounds.map(r => r.fee)))}。`],
  ] as const;
  return <>
    <section className="lab-card blind-between blind-reveal">
      <div><span className="blind-badge">{data.demo ? "模拟区间" : "历史区间"}揭晓 · {rounds.length} 个月</span>
        <h3>{data.dates[dates[0]]} 至 {data.dates[dates.at(-1)!]}</h3></div>
      <div className="blind-actions">
        <button className="lab-btn" onClick={reset}><RotateCcw size={14} /> 再来一局</button>
        <button className="lab-btn primary" onClick={() => onDiagnose({start:dates[0], end:dates.at(-1)!, source:'本局盲测区间'})}>去拆解持仓 <ArrowRight size={14} /></button>
      </div>
    </section>
    <div className="blind-grid">
      <section className="lab-card blind-compare">
        <div className="blind-between"><strong>区间累计收益</strong><span className="lab-note">期末资产 {money(books.player.nav)}</span></div>
        <div className="blind-legend">{lines.map(({key, color, name}) => <div key={key}>
          <small><i style={{background: color}} />{name}</small><b>{pct(books[key].nav / capital - 1, 2)}</b>
        </div>)}</div>
        <ReactECharts style={{height: 230}} option={{
          grid: {left: 8, right: 24, top: 15, bottom: 8, containLabel: true},
          tooltip: { trigger: "axis", confine: true, valueFormatter: (value: number) => pct(value, 2) },
          xAxis: {type: "category", boundaryGap: false, data: dates.map(index => data.dates[index]), axisLabel: {hideOverlap: true, formatter: (date: string) => date.slice(0, 7)}},
          yAxis: {type: "value", axisLabel: {formatter: (v: number) => pct(v, 1)}},
          series: lines.map(({ key, name, color }, index) => ({
            type: "line", name, color, z: 5 - index, symbol: "circle", symbolSize: 5,
            lineStyle: {width: index ? 1.5 : 2.2, type: index === 1 ? "dashed" : "solid"},
            data: history.map(row => row[key].nav / capital - 1),
          })),
        }} />
        <p className="lab-note">三条路径同本金、同起始持仓。原组合不交易；等权基准每月调回等权，采用与你相同的成交时间和费率。曲线按月末取值。</p>
      </section>
      <section className="lab-card blind-effects">
        <strong>相比原组合</strong>
        <h3 className={tone(effects.excess)}>{points(effects.excess)}</h3>
        {breakdown.map(([label, value, detail]) => <div key={label}>
          <div className="blind-between"><b>{label}</b><b className={tone(value)}>{points(value)}</b></div>
          <p className="lab-note">{detail}</p>
        </div>)}
        <small>三项相加即超额收益，显示值有舍入差。</small>
      </section>
    </div>
    <section className="lab-card blind-log">
      <div className="blind-between"><strong>决策回顾 · 月度收益</strong><span className="lab-note">调仓 {rounds.filter(r => r.order).length} 次 · 展开查看每笔配置</span></div>
      {rounds.map(r => <details key={r.start}>
        <summary><span>{data.dates[r.end].slice(0, 7)}</span><b>{r.order ? "调仓" : "持有"}</b>
          <span>现金 {pct(cash(r.held), 1)}</span><span className={tone(r.gain)}>{pct(r.gain, 2)}</span><ChevronRight size={14} /></summary>
        <p className="lab-note">{data.dates[r.start]} 决策 · {r.order ? `${data.dates[r.start + 1]} 成交，买卖合计 ${pct(r.traded, 2)}，扣费 ${money(r.fee)}` : "未交易"} · 至 {data.dates[r.end]} 原组合收益 {pct(r.originalGain, 2)}</p>
        <div className="blind-chips">{data.positions.map((p, i) => <span key={p.asset_id}>{p.name} {pct(r.held[i], 2)}</span>)}</div>
      </details>)}
      <p className="lab-note">调仓列示目标，持有列示决策时的实际权重。单次历史表现不能代表未来收益。</p>
    </section>
  </>;
}
