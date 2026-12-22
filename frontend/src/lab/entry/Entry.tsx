import { useMemo, useRef, useState, type CSSProperties } from 'react'
import ReactECharts, { useChartColors } from '../../components/StudioChart'
import { ArrowRight, ChevronLeft, ChevronRight, LocateFixed } from 'lucide-react'
import { money, pct, type LabProps } from '../shared'
import { DateField } from '../../components/DateField'
import {
  dayAtOrAfter, entryRow, monthlyRows, shiftMonths, strategies, summarize, terms, trajectory,
  type Cell, type EntryRow, type Lookback, type Strategy,
} from './windows'
import './entry.css'

const labels = { original: '原组合', equal: '等权', low: '分散低波' }
const signed = (v: number, digits = 1) => (v > 0 ? '+' : '') + pct(v, digits)
const tone = (v: number) => v > 0 ? 'lab-gain' : v < 0 ? 'lab-loss' : ''
const yearOf = (date: string) => date.slice(0, 4)

function heat(v: number) {
  if (Math.abs(v) < 0.0005) return { backgroundColor: 'var(--heat-flat)' }
  const color = v < 0 ? 'var(--heat-loss)' : 'var(--heat-gain)'
  const magnitude = Math.sqrt(Math.min(Math.abs(v) / 0.25, 1))
  return { backgroundColor: `color-mix(in srgb, ${color} ${10 + 90 * magnitude}%, var(--heat-flat))` }
}

function PathDetail({ data, capital, row, cell, active }: Pick<LabProps, 'data' | 'capital'> & {
  row: EntryRow; cell: Cell; active: Strategy
}) {
  const { dates, prices } = data
  const colors = useChartColors()
  const palette = { original: colors.portfolio, equal: colors.original, low: colors.benchmark }
  const paths = useMemo(() => strategies.flatMap(key => {
    const weights = row.weights[key]
    return weights ? [{ key, ...trajectory(prices, cell, weights) }] : []
  }), [row, prices, cell])
  const selected = paths.find(p => p.key === active)
  const value = cell[active]
  if (!selected || value === null) return <p className="entry-empty">入场前历史不足，无法计算低波权重。请选较晚的入场日，或切换至原组合。</p>
  const { recoveryDays, lowest, trough, drawdown } = selected
  return <>
    <div className="entry-between entry-period">
      <span>{labels[active]} · {dates[cell.start]} 至 {dates[cell.end]}</span>
      <span>{cell.end - cell.start} 个交易日</span>
    </div>
    <div className="entry-facts" aria-live="polite">
      <div>累计收益<strong className={tone(value)}>{signed(value, 2)}</strong></div>
      <div>期末资产<strong>{money(capital * (1 + value))}</strong></div>
      <div>盈亏金额<strong className={tone(value)}>{money(capital * value)}</strong></div>
    </div>
    <div className="entry-between entry-legend">
      {paths.map(({ key }) => <span key={key}><i style={{ background: palette[key] }} />{labels[key]} {signed(cell[key]!)}</span>)}
    </div>
    <ReactECharts style={{ height: 225, width: '100%' }} replaceMerge={['series']} option={{
      grid: { top: 12, bottom: 32, left: 50, right: 24 },
      tooltip: { trigger: 'axis', confine: true, textStyle: { fontSize: 12 },
        valueFormatter: (n: number) => `${signed(n, 2)} · ${money(capital * (1 + n))}` },
      xAxis: { type: 'category', data: dates.slice(cell.start, cell.end + 1), boundaryGap: false,
        axisLine: { onZero: false }, axisTick: { show: false },
        axisLabel: { fontSize: 11, hideOverlap: true, formatter: (s: string) => s.slice(2) } },
      yAxis: { type: 'value', splitNumber: 4, axisLabel: { fontSize: 11, formatter: (n: number) => pct(n, Math.abs(n) < .01 && n !== 0 ? 1 : 0) } },
      series: paths.map(p => ({ id: p.key, name: labels[p.key], type: 'line', showSymbol: false,
        z: p.key === active ? 4 : 2, data: p.path, color: palette[p.key],
        lineStyle: { width: p.key === active ? 2.2 : 1.3, opacity: p.key === active ? 1 : .75 },
        markLine: p.key === active ? { silent: true, symbol: 'none', label: { show: false },
          lineStyle: { color: colors.muted, opacity: .65, type: 'dashed' }, data: [{ yAxis: 0 }] } : { data: [] },
      })),
    }} />
    <div className="entry-path-note">
      <div className="entry-between"><span>最大回撤 <b>{pct(drawdown, 2)}</b></span>
        <span>低点后回本 <b>{recoveryDays === null ? '期末仍未回本' : recoveryDays ? `${recoveryDays} 个交易日` : '未跌破本金'}</b></span></div>
      <p>{lowest < 0 ? `${dates[trough]} 触底，${money(capital)} 一度降至 ${money(capital * (1 + lowest))}（${pct(lowest, 2)}）。` : '持有期内，收盘资产未低于初始本金。'}
        {recoveryDays ? `${dates[trough + recoveryDays]} 首次从低点回到本金。` : ''}</p>
    </div>
    {row.weights.from !== null && row.weights.low && <details className="entry-weights">
      <summary>查看入场权重 · 训练期 {dates[row.weights.from]} 至 {dates[row.start - 1]}</summary>
      <div className="entry-scroll"><table><thead><tr><th>资产</th>{strategies.map(s => <th key={s}>{labels[s]}</th>)}</tr></thead>
        <tbody>{data.positions.map((p, i) => <tr key={p.asset_id}><td>{p.name}</td>
          {strategies.map(s => <td key={s}>{pct(row.weights[s]![i])}</td>)}</tr>)}</tbody></table></div>
    </details>}
    {row.weights.low === null && <p className="lab-note">入场前历史不足，暂不展示分散低波。</p>}
  </>
}

export function Entry({ data, capital, onDiagnose }: LabProps) {
  const { dates } = data
  const [loss, flat, gain] = useChartColors().heat
  const [lookback, setLookback] = useState<Lookback>(12)
  const [strategy, setStrategy] = useState<Strategy>('original')
  const [term, setTerm] = useState(() => {
    const last = dates[dates.length - 1]
    return terms.filter(t => t <= 12 && shiftMonths(dates[0], t) <= last).at(-1) ?? 1
  })
  const [picked, setPicked] = useState('')
  const [customDate, setCustomDate] = useState(false)
  const [page, setPage] = useState('')
  const matrixRef = useRef<HTMLDivElement>(null)
  const rows = useMemo(() => monthlyRows(data, lookback), [data, lookback])
  const years = [...new Set(rows.map(r => yearOf(dates[r.start])))]
  const summary = summarize(rows, term, strategy)
  const common = summarize(rows, term, 'low') !== null
  const pickedDay = picked >= dates[0] && picked <= dates[dates.length - 1] ? picked : ''
  const start = pickedDay ? dayAtOrAfter(dates, pickedDay) : summary?.worst.cell.start ?? 0
  const row = useMemo(() => rows.find(r => r.start === start) ?? entryRow(data, start, lookback), [data, rows, start, lookback])
  const year = years.includes(page) ? page : yearOf(dates[start])
  const yearIndex = years.indexOf(year)
  const current = row.cells[terms.indexOf(term)]
  const visible = rows.filter(r => yearOf(dates[r.start]) === year)
  function pick(date: string, manual = false) {
    setPicked(date)
    setCustomDate(manual)
    setPage('')
  }
  function locate(cell: Cell, key: Strategy) {
    pick(dates[cell.start])
    setTerm(cell.term)
    setStrategy(key)
  }
  function changeTerm(t: number) {
    setTerm(t)
    pick('')
  }
  return <div className="entry-lab">
    <section className="lab-card entry-overview">
      <div className="entry-between">
        <div className="entry-group" role="group" aria-label="热力图策略">
          {strategies.map(key => <button type="button" key={key} aria-pressed={strategy === key}
            onClick={() => { setStrategy(key); if (!customDate) pick('') }}>{labels[key]}</button>)}
        </div>
        <div className="entry-controls">
          <label>低波回看<select value={lookback} onChange={e => { setLookback(Number(e.target.value) as Lookback); if (strategy === 'low' && !customDate) pick('') }}>
            {[12, 24].map(t => <option key={t} value={t}>{t} 个月</option>)}</select></label>
          <label>持有期限<select value={term} onChange={e => customDate ? setTerm(Number(e.target.value)) : changeTerm(Number(e.target.value))}>
            {terms.map(t => <option key={t} value={t}>{t} 个月</option>)}</select></label>
        </div>
      </div>
      <div className="entry-between entry-brief">
        {summary ? <p>持有 <b>{term} 个月</b>，{summary.total} 个完整月度入场窗口中，<b>{summary.losses} 个亏损（{pct(summary.ratio)}）</b>，最差收益 <b className={tone(summary.worst.value)}>{signed(summary.worst.value, 2)}</b>。</p> :
          <p>暂无完整窗口，请缩短持有期限{strategy === 'low' ? '或改用原组合' : ''}。</p>}
        <button type="button" className="lab-btn" disabled={!summary} onClick={() => summary && locate(summary.worst.cell, strategy)}><LocateFixed size={14} />定位最差格</button>
      </div>
    </section>
    <div className="entry-columns" ref={matrixRef}>
      <section className="lab-card entry-matrix" style={{'--heat-loss': loss, '--heat-flat': flat, '--heat-gain': gain} as CSSProperties}>
        <div className="entry-between">
          <h3>入场月份 × 持有月数</h3>
          <div className="entry-years">
            <button type="button" aria-label="上一年" disabled={!yearIndex} onClick={() => setPage(years[yearIndex - 1])}><ChevronLeft size={16} /></button>
            <select aria-label="入场年份" value={year} onChange={e => setPage(e.target.value)}>{years.map(y => <option key={y} value={y}>{y} 年</option>)}</select>
            <button type="button" aria-label="下一年" disabled={yearIndex === years.length - 1} onClick={() => setPage(years[yearIndex + 1])}><ChevronRight size={16} /></button>
          </div>
        </div>
        <div className="entry-between entry-scale"><span>点击收益格查看逐日路径</span><span>亏损<i />盈利</span></div>
        <div className="entry-scroll"><table className="entry-heat" aria-label={`${year} 年${labels[strategy]}收益热力图`}>
          <thead><tr><th scope="col">入场</th>{terms.map(t => <th scope="col" key={t}>
            <button type="button" aria-pressed={term === t} title="查看该期限最差窗口" onClick={() => changeTerm(t)}>{t} 月</button></th>)}</tr></thead>
          <tbody>{visible.map(r => <tr key={r.start}>
            <th scope="row">{Number(dates[r.start].slice(5, 7))} 月</th>
            {r.cells.map((cell, i) => {
              const value = cell?.[strategy]
              if (!cell || value == null) return <td key={terms[i]}><span title={!cell ? '尚未到期' : '入场前历史不足'}>—</span></td>
              const caption = `${dates[r.start]} 入场，持有 ${cell.term} 个月，收益 ${signed(value, 2)}`
              return <td key={cell.term}><button type="button" style={heat(value)} title={caption} aria-label={caption}
                aria-pressed={r.start === start && cell.term === term} onClick={() => locate(cell, strategy)}>{signed(value)}</button></td>
            })}
          </tr>)}</tbody>
        </table></div>
        <p className="lab-note">每月取样本首个交易日，按自然月持有，到期遇休市顺延。横线表示未到期或入场前历史不足。</p>
      </section>
      <section className="lab-card entry-detail">
        <div className="entry-between"><h3>持有 {term} 个月的收益路径</h3>
          <label>入场日期<DateField ariaLabel="入场日期" min={dates[0]} max={dates[dates.length - 1]} value={pickedDay || dates[start]} onChange={value => pick(value, !!value)} /></label>
        </div>
        {pickedDay && dates[start] !== pickedDay && <p className="lab-note">非交易日，顺延至 {dates[start]}。</p>}
        {!rows.includes(row) && <p className="lab-note">自选交易日仅用于本次测算，不计入月度统计。</p>}
        {current ? <PathDetail data={data} capital={capital} row={row} cell={current} active={strategy} /> :
          <p className="entry-empty">{dates[start]} 入场尚不足 {term} 个月，请选择更早的交易日或较短的期限。</p>}
      </section>
    </div>
    <section className="lab-card entry-comparison">
      <div className="entry-between"><h3>同一起点对照 · 持有 {term} 个月</h3><button type="button" className="lab-btn" onClick={() => onDiagnose(current ? {start:current.start, end:current.end, source:'所选入场窗口'} : undefined)}>去拆解持仓 <ArrowRight size={14} /></button></div>
        <div className="entry-scroll" tabIndex={0} role="region" aria-label="入场策略对照表"><table><thead><tr><th>入场策略</th><th>亏损比例</th><th>收益中位数</th><th>最差窗口（点击查看）</th><th>最差盈亏</th></tr></thead>
        <tbody>{strategies.map(key => {
          const stats = summarize(rows, term, key, common)
          return <tr key={key}><th>{labels[key]}</th>{stats ? <>
            <td>{pct(stats.ratio)} <small>({stats.losses}/{stats.total})</small></td>
            <td className={tone(stats.median)}>{signed(stats.median)}</td>
            <td><button type="button" onClick={() => {
              locate(stats.worst.cell, key)
              matrixRef.current?.scrollIntoView?.({ block: 'start' })
            }}>{dates[stats.worst.cell.start]} 至 {dates[stats.worst.cell.end]}</button></td>
            <td className={tone(stats.worst.value)}>{signed(stats.worst.value, 2)} · {money(capital * stats.worst.value)}</td>
          </> : <td colSpan={4}>{key === 'low' ? '回看期或持有期不足' : '无完整持有窗口'}</td>}</tr>
        })}</tbody>
      </table></div>
      <p className="lab-note">{common ? '仅比较三种策略均可计算的月份，样本数可能少于上方热力图。' : '低波样本不足，原组合和等权使用全部完整窗口。'}入场后不调仓，未计税费和滑点。窗口有重叠，历史亏损比例不代表未来概率。</p>
      <p className="lab-note">分散低波仅用入场日前 {lookback} 个月的日收益（至少 60 条），将逆波动权重与等权各取一半，日波动率下限为 0.1%。这是简化配权规则，未使用优化求解器，不保证降低亏损。</p>
    </section>
  </div>
}
