import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowDownToLine, CalendarRange, ChevronDown, Dices, Network, RotateCcw, Save, Upload } from 'lucide-react';
import { api } from '../api';
import { useJobRunner } from '../hooks';
import type { Portfolio, Position } from '../types';
import { JobProgress } from '../components/ui';
import { DateField } from '../components/DateField';
import { exampleMarket, money, pct, type LabData, type LabProps } from './shared';
import { parsePanel, panelCsv } from './panel';
import { TrialReview } from './TrialReview';
import { Entry } from './entry/Entry';
import { Blind } from './blind/Blind';
import { Diagnosis } from './diagnosis/Diagnosis';
import './lab.css';

const tabs = [
  { key: 'entry', title: '任意一天入场', icon: CalendarRange },
  { key: 'blind', title: '盲测时光机', icon: Dices },
  { key: 'diagnosis', title: '持仓拆解台', icon: Network },
] as const;
type Tab = typeof tabs[number]['key'];
type Source = 'demo' | 'market' | 'csv';
type LabInputs = {
  current?: {name: string; positions: Position[]};
  portfolios?: Portfolio[];
  onSaved?: (saved: Portfolio) => void;
};
const today = new Date().toISOString().slice(0, 10);

function download(data: LabData) {
  const link = document.createElement('a');
  const url = URL.createObjectURL(new Blob([panelCsv(data)], {type: 'text/csv;charset=utf-8'}));
  link.download = `${data.demo ? '模拟数据-' : ''}${data.name}-实验行情.csv`;
  link.href = url;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export default function Lab({current, portfolios = [], onSaved}: LabInputs) {
  const [base, setBase] = useState(exampleMarket);
  const [source, setSource] = useState<Source>('demo');
  const [trial, setTrial] = useState<LabData | null>(null);
  const data = trial ?? base;
  const [tab, setTab] = useState<Tab>('entry');
  const [played, setPlayed] = useState(false);
  const [range, setRange] = useState<Parameters<LabProps['onDiagnose']>[0]>();
  const scoped = useMemo(() => range ? {...data,
    prices: data.prices.slice(range.start, range.end + 1), dates: data.dates.slice(range.start, range.end + 1),
  } : data, [range, data]);
  const [version, setVersion] = useState(0);
  const [open, setOpen] = useState(false);
  const [capital, setCapital] = useState(100000);
  const [selected, setSelected] = useState('');
  const [start, setStart] = useState(`${+today.slice(0, 4) - 10}-01-01`);
  const [end, setEnd] = useState(today);
  const [reading, setReading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState('');
  const [problem, setProblem] = useState('');
  const file = useRef<HTMLInputElement>(null);
  const top = useRef<HTMLDivElement>(null);
  const {job, error, run, cancel, reset} = useJobRunner<LabData>();
  const pending = !error && (job?.status === 'PENDING' || job?.status === 'RUNNING');
  const busy = pending || reading || saving;
  const chosen = selected ? portfolios.find(p => p.id === selected) : current;
  const go = (key: Tab) => {
    setTab(key);
    if (key !== 'diagnosis') setRange(undefined);
    if (key === 'blind') setPlayed(true);
    top.current?.scrollIntoView?.({block:'start'});
  };
  function swap(next: LabData, origin: Source) {
    setBase(next); setSource(origin); setTrial(null); setOpen(false);
    setProblem(''); setMessage(''); reset(); setVersion(v => v + 1); go('entry');
  }
  useEffect(() => {
    if (job?.status === 'COMPLETED') {
      if (job.result) swap(job.result, 'market');
      else setProblem('行情文件不可用，请重新载入。');
    }
  }, [job]);
  async function load() {
    if (!chosen || !chosen.positions.length || busy) return;
    setProblem(''); setReading(true);
    try {
      await run(() => api.loadLab(chosen.name.trim() || '当前组合', chosen.positions, start, end));
    } finally { setReading(false); }
  }
  async function importFile(input: File) {
    reset(); setReading(true); setProblem('');
    try {
      if (input.size > 12 * 1024 * 1024) throw Error('文件超过 12 MB，请缩短日期区间。');
      swap(parsePanel(await input.text(), input.name.replace(/\.csv$/i, '')), 'csv');
    } catch (e) { setProblem(e instanceof Error ? e.message : '文件解析失败'); }
    finally { setReading(false); }
  }
  async function saveTrial() {
    if (source !== 'market' || !trial || !onSaved || saving) return;
    setSaving(true); setMessage(''); setProblem('');
    try {
      const saved = await api.createPortfolio(`${base.name.slice(0, 65)} · 实验方案`, trial.positions.filter(p => p.weight > 0));
      onSaved(saved); setMessage(`已另存「${saved.name}」，可在组合库中查看。`);
    } catch (e) { setProblem(e instanceof Error ? e.message : '保存失败'); }
    finally { setSaving(false); }
  }
  function apply(positions: Position[] | null) {
    setTrial(positions ? {...base, positions} : null);
    setVersion(v => v + 1); setMessage(''); setProblem(''); go('entry');
  }
  const props: LabProps = {data, capital, onDiagnose: window => {
    setRange(window && window.end - window.start >= 2 ? window : undefined);
    go('diagnosis');
  }, onBlind: () => go('blind'), onApply: apply};
  const canLoad = !!chosen && chosen.positions.length > 0 && chosen.positions.length <= 30 && Math.abs(chosen.positions.reduce((s,p) => s + p.weight, 0) - 1) <= 1e-5;
  return <div className="lab" ref={top}>
    <header className="lab-head">
      <div className="lab-identity">
        <h1>组合实验室</h1>
        <span className={`lab-source lab-source-${source}`}>{source === 'demo' ? '模拟行情 · 非真实收益' : source === 'market' ? '组合行情' : '本机 CSV'}</span>
      </div>
      <button className="lab-btn lab-toggle" aria-controls="lab-settings" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? '收起设置' : '切换数据'}<ChevronDown size={15}/></button>
      <p className="lab-dataset">{data.name} · {data.positions.length} 项资产{tab !== 'blind' && <span>{data.dates[0]} 至 {data.dates.at(-1)}</span>}</p>
    </header>
    <div id="lab-settings" className="lab-fold" inert={!open}>
    <div>
    <section className="lab-card lab-settings" aria-label="实验数据设置">
      {current && <div>
        <h2>使用我的组合</h2>
        <select aria-label="实验组合" value={selected} onChange={e => setSelected(e.target.value)}>
          <option value="">当前编辑 · {current.name}</option>
          {portfolios.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
        <div className="lab-inputs"><DateField ariaLabel="行情起始日" value={start} max={end} onChange={setStart}/>
          <DateField ariaLabel="行情结束日" value={end} min={start} max={today} onChange={setEnd}/></div>
        <button className="lab-btn primary" disabled={!canLoad || busy || !start || !end || start >= end || end > today} onClick={load}>载入组合行情</button>
        <p className="lab-note">{canLoad ? '仅用共同报价日，至少 65 天。首次下载可能需要一些时间。' : '请先建立 1–30 项、合计 100% 的组合，或试用模拟行情。'}</p>
      </div>}
      <div><h2>从本机打开</h2>
        <p className="lab-note">UTF-8 CSV，按日期升序，至少 65 行日收盘价。第二行可填权重，省略则等权。文件只在浏览器内计算。</p>
        <code>日期,资产甲,资产乙<br/>权重,60,40<br/>2022-01-04,100,105.2</code>
        <div className="lab-inputs"><button disabled={busy} className="lab-btn" onClick={() => file.current?.click()}><Upload size={14}/>导入 CSV</button>
        <button disabled={busy} className="lab-btn" onClick={() => swap(exampleMarket(), 'demo')}>使用模拟行情</button></div>
        <input type="file" hidden ref={file} accept=".csv,.tsv" onChange={e => {const f = e.target.files?.[0]; e.target.value = ''; if (f) void importFile(f);}}/>
      </div>
      <div><h2>实验本金</h2>
        <select aria-label="实验本金" value={capital} onChange={e => {setCapital(Number(e.target.value)); setVersion(v => v + 1);}}>
          {[10000,50000,100000,500000,1000000].map(x => <option key={x} value={x}>{money(x)}</option>)}
        </select>
        <button className="lab-btn" onClick={() => download(data)}><ArrowDownToLine size={14}/>导出行情与权重</button>
        <p className="lab-note">更换数据、本金或方案会重置盲测进度。导出后可再次导入，同一份行情可反复试验。</p>
      </div>
    </section>
    </div>
    </div>
    {pending && job && <div className="lab-loader"><JobProgress progress={job.progress} message={job.message}/><button className="lab-btn" onClick={cancel}>取消载入</button></div>}
    {(problem || error) && <div role="alert" className="inline-message error">{problem || error} · 仍在使用原数据。</div>}
    {message && <p className="inline-message success" role="status">{message}</p>}
    {tab !== 'blind' && data.warnings.map(w => <p key={w} className="lab-note">{w}</p>)}
    {trial && <div className="lab-trial"><strong>正在验证调整方案</strong>
      <span>{trial.positions.flatMap((p, i) => Math.abs(p.weight - base.positions[i].weight) > .00001 ? [`${p.name} ${pct(base.positions[i].weight)} → ${pct(p.weight)}`] : []).join(' · ')}</span>
      <button className="lab-btn" disabled={busy} onClick={() => apply(null)}><RotateCcw size={13}/>恢复原配置</button>
      {source === 'market' && onSaved && <button disabled={busy} className="lab-btn primary" onClick={saveTrial}><Save size={13}/>另存为新组合</button>}
    </div>}
    <nav aria-label="实验项目" className="lab-tabs">
      {tabs.map(({key, title, icon: Icon}) => <button key={key} onClick={() => go(key)} aria-pressed={tab === key}><Icon size={17}/>{title}</button>)}
      <span>本金 <b>{money(capital)}</b></span>
    </nav>
    <div key={version} className="lab-body">
      {trial && tab === 'entry' && <TrialReview base={base} trial={trial} capital={capital}/>}
      <div hidden={tab !== 'entry'}><Entry {...props}/></div>
      {played && <div hidden={tab !== 'blind'}><Blind {...props}/></div>}
      {tab === 'diagnosis' && <>
        {range && <div className="lab-trial"><strong>{range.source}</strong><span>按该段行情分析实验组合的起始配置，不使用盲测交易或对照策略权重。</span>
          <button className="lab-btn" onClick={() => setRange(undefined)}>查看完整历史</button></div>}
        <Diagnosis key={range?.start ?? 'all'} {...props} data={scoped}/>
      </>}
    </div>
    <footer className="lab-foot">{data.demo ? '示例以固定随机种子生成，标的与市场事件均为虚构。' : '仅分析所选资产在共同样本内的表现。'} 历史研究和模拟结果不代表未来收益。</footer>
  </div>;
}
