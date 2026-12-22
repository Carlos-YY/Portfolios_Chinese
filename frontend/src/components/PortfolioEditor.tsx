import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from 'react-dom';
import { ArrowRight, Check, Equal, FlaskConical, Layers, Pencil, Plus, Save, Search, Trash2 } from "lucide-react";
import { AllocationRing, assetColor } from './AllocationRing';
import { api } from "../api";
import type { Asset, Portfolio, Position } from "../types";

const typeNames = { A_STOCK: "A股", ETF: "ETF", LOF: "LOF", INDEX: "指数" } as const;

function WeightField({ id, value, onChange }: { id: string; value: number; onChange: (weight: number) => void }) {
  // Only keep unformatted input during an edit. Equalizing must update every row synchronously.
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <label className="weight-input">
      <input
        id={id} type="number" min="0" max="100" step="0.1" value={draft ?? (value * 100).toFixed(1)} aria-label="目标权重"
        onChange={(event) => {
          const raw = event.target.value;
          setDraft(raw);
          const percent = Number(raw);
          if (raw.trim() !== "" && Number.isFinite(percent)) {
            onChange(Math.max(0, Math.min(100, percent)) / 100);
          }
        }}
        onBlur={() => setDraft(null)}
      />
      <span>%</span>
    </label>
  );
}

export function PortfolioEditor({
  positions, onChange, name, onNameChange, saved, activeId, onSelect, onCreateNew, onSaved, onDeleted,
  libraryTarget, onExplore, onBacktest,
}: {
  positions: Position[];
  onChange: (positions: Position[]) => void;
  name: string;
  onNameChange: (name: string) => void;
  saved: Portfolio[];
  activeId: string | null;
  onSelect: (portfolio: Portfolio) => void;
  onCreateNew: () => void;
  onSaved: (portfolio: Portfolio) => void;
  onDeleted: (portfolioId: string) => void;
  libraryTarget?: HTMLElement | null;
  onExplore?: () => void;
  onBacktest?: () => void;
}) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<Asset[]>([]);
  const [activeIndex, setActiveIndex] = useState(0);
  const [searchStatus, setSearchStatus] = useState<"idle" | "searching" | "done" | "error">("idle");
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [highlighted, highlight] = useState<string | null>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const total = useMemo(() => positions.reduce((sum, item) => sum + item.weight, 0), [positions]);
  const balanced = Math.abs(total - 1) <= 0.0001;

  useEffect(() => {
    if (query) document.getElementById(`asset-option-${results[activeIndex]?.id}`)?.scrollIntoView?.({block: 'nearest'});
  }, [activeIndex, results, query]);

  useEffect(() => {
    const normalized = query.trim();
    if (!normalized) { setResults([]); setSearchStatus("idle"); return; }
    let active = true;
    const controller = new AbortController();
    setSearchStatus("searching");
    setResults([]);
    setActiveIndex(0);
    const handle = window.setTimeout(async () => {
      try {
        const matches = (await api.assets(normalized, controller.signal)).filter((item) => item.asset_type !== "INDEX");
        if (active) { setResults(matches); setSearchStatus("done"); }
      } catch (reason) {
        if (reason instanceof Error && reason.name === "AbortError") return;
        if (active) { setResults([]); setSearchStatus("error"); }
      }
    }, 180);
    return () => { active = false; controller.abort(); window.clearTimeout(handle); };
  }, [query]);

  const focusSearch = () => searchInput.current?.focus();

  const equalize = (items: Position[]) => items.map((item) => ({ ...item, weight: 1 / items.length }));

  const add = (asset: Asset) => {
    if (positions.some((item) => item.asset_id === asset.id)) return;
    setMessage(null);
    onChange(equalize([...positions, {
      asset_id: asset.id, code: asset.code, name: asset.name, asset_type: asset.asset_type, weight: 0,
    }]));
    setQuery("");
    setResults([]);
    setActiveIndex(0);
  };

  const remove = (assetId: string) => {
    setMessage(null);
    highlight(null);
    const next = positions.filter((item) => item.asset_id !== assetId);
    onChange(next.length ? equalize(next) : []);
  };

  const save = async () => {
    setMessage(null);
    if (!name.trim()) { setMessage("请填写组合名称"); return; }
    if (!positions.length) { setMessage("请至少添加一项资产"); return; }
    if (Math.abs(total - 1) > 0.0001) { setMessage("权重合计必须为 100%"); return; }
    if (saving) return;
    setSaving(true);
    try {
      const existing = saved.find((item) => item.id === activeId);
      const portfolio = existing
        ? await api.updatePortfolio(existing.id, name, positions, existing.version ?? 1)
        : await api.createPortfolio(name, positions);
      onSaved(portfolio);
      setMessage("组合已保存");
    } catch (reason) { setMessage(reason instanceof Error ? reason.message : "保存失败"); }
    finally { setSaving(false); }
  };

  const load = (portfolio: Portfolio) => {
    setQuery('');
    highlight(null);
    setConfirmDeleteId(null);
    setMessage(null);
    onSelect(portfolio);
  };

  const deleteSaved = async (portfolio: Portfolio) => {
    setDeletingId(portfolio.id);
    setMessage(null);
    try {
      await api.deletePortfolio(portfolio.id);
      onDeleted(portfolio.id);
      setConfirmDeleteId(null);
      setMessage(`已删除“${portfolio.name}”`);
    } catch (reason) {
      setMessage(reason instanceof Error ? reason.message : "删除失败");
    } finally {
      setDeletingId(null);
    }
  };

  const library = (
      <section className="saved-list" aria-label="组合库">
        <h2>组合库 <span>{saved.length}</span></h2>
        {saved.length === 0 ? <p className="muted compact">保存的组合会出现在这里</p> : saved.map((portfolio) => (
          <div key={portfolio.id} className={portfolio.id === activeId ? "saved-entry active" : "saved-entry"}>
            <div className="saved-entry-row">
              <button className="saved-item" onClick={() => load(portfolio)} aria-pressed={portfolio.id === activeId}>
                <Layers size={16}/><strong title={portfolio.name}>{portfolio.name}</strong><span>{portfolio.positions.length} 项资产</span>
              </button>
              <button className="saved-delete-button" title="删除组合" aria-label={`删除组合 ${portfolio.name}`} onClick={() => setConfirmDeleteId(portfolio.id)}><Trash2 size={14} /></button>
            </div>
            {confirmDeleteId === portfolio.id && <div className="saved-delete-confirm" role="alert">
              <span>确认删除？</span>
              <button onClick={() => setConfirmDeleteId(null)}>取消</button>
              <button className="confirm-danger" disabled={deletingId === portfolio.id} onClick={() => void deleteSaved(portfolio)}>{deletingId === portfolio.id ? "删除中" : "删除"}</button>
            </div>}
          </div>
        ))}
      </section>
  );

  return (
    <main className="portfolio-page">
      <div className="page-heading">
        <h1>我的组合</h1>
        <button className="secondary-button" onClick={onCreateNew}><Plus size={17}/>新建组合</button>
      </div>
      {libraryTarget ? createPortal(library, libraryTarget) : saved.length > 0 && library}
      <div className="portfolio-layout">
      <div className="portfolio-tool">
        <div className="portfolio-title-row">
          <label className="title-editor">
            <input className="title-input" value={name} placeholder="输入组合名称" onChange={(event) => {setMessage(null); onNameChange(event.target.value);}} aria-label="组合名称" />
            <Pencil size={14}/>
          </label>
          <div className="toolbar-actions">
            <button className="secondary-button equalize" disabled={positions.length < 2} title="等权分配" aria-label="等权分配" onClick={() => {setMessage(null); onChange(equalize(positions));}}><Equal size={16} /><span>等权分配</span></button>
            <button className="primary-button" disabled={saving || !balanced} onClick={save}><Save size={15} />{saving ? "保存中" : "保存"}</button>
          </div>
        </div>
        <div className="asset-search" onBlur={event => {
          if (!event.currentTarget.contains(event.relatedTarget)) setQuery('');
        }}>
          <Search size={17} />
          <input
            ref={searchInput} value={query} onChange={(event) => { setQuery(event.target.value); setActiveIndex(0); }}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing) return;
              if (event.key === "ArrowDown") {
                event.preventDefault();
                setActiveIndex((index) => results.length ? Math.min(index + 1, results.length - 1) : 0);
              } else if (event.key === "ArrowUp") {
                event.preventDefault();
                setActiveIndex((index) => Math.max(index - 1, 0));
              } else if (event.key === "Enter" && results[activeIndex]) {
                event.preventDefault();
                add(results[activeIndex]);
              } else if (event.key === "Escape") {
                setQuery("");
                setResults([]);
              }
            }}
            placeholder="搜索资产名称或代码" aria-label="搜索资产" autoComplete="off"
            role="combobox" aria-expanded={Boolean(query.trim() && ['done','error'].includes(searchStatus))} aria-controls="asset-search-results"
            aria-activedescendant={results[activeIndex] ? `asset-option-${results[activeIndex].id}` : undefined}
          />
          {!query && <span className="search-scope">A 股、ETF、LOF</span>}
          {searchStatus === "searching" && <span className="muted">检索中</span>}
          {query.trim() && searchStatus !== "searching" && (results.length > 0 || searchStatus === "done" || searchStatus === "error") && (
            <div className="search-results" id="asset-search-results" role="listbox" aria-label="资产搜索结果">
              {results.length > 0 ? results.map((asset, index) => (
                <button
                  key={asset.id} id={`asset-option-${asset.id}`} role="option" aria-selected={index === activeIndex}
                  onMouseDown={e => e.preventDefault()}
                  onMouseEnter={() => setActiveIndex(index)}
                  onClick={() => add(asset)} disabled={positions.some((item) => item.asset_id === asset.id)}
                >
                  <span className="asset-mark">{typeNames[asset.asset_type]}</span>
                  <span><strong>{asset.name}</strong><small>{asset.code} · {asset.exchange}</small></span>
                  <Plus size={16} />
                </button>
              )) : <p className="search-empty">{searchStatus === "error" ? "搜索失败，请检查本地服务" : "没有匹配标的，请先在数据页同步资产"}</p>}
            </div>
          )}
        </div>
        {positions.length === 0 ? (
          <div className="builder-empty">
            <button onClick={focusSearch}><Plus size={18}/>添加组合资产</button>
            <p>输入名称或代码，也可以从这些常用标的开始。</p>
            <div>{[['沪深300 ETF', '510300'], ['中证500 ETF', '510500'], ['黄金 ETF', '518880']].map(([label, code]) => <button key={code} onClick={() => {setQuery(code); focusSearch();}}>{label}</button>)}</div>
          </div>
        ) : (
          <div className="position-table">
            <div className="position-head"><span>资产</span><span>类型</span><span>目标权重</span><span /></div>
            {positions.map((item, index) => (
              <div className="position-row" key={item.asset_id} data-active={highlighted === item.asset_id}
                onMouseEnter={() => highlight(item.asset_id)} onMouseLeave={() => highlight(null)}
                onFocus={() => highlight(item.asset_id)} onBlur={() => highlight(null)}>
                <div className="asset-label"><i style={{background:assetColor(index)}}/><strong title={item.name}>{item.name}</strong><small>{item.code}</small></div>
                <span className="asset-mark">{typeNames[item.asset_type]}</span>
                <div className="weight-cell">
                  <div className="weight-track"><i style={{width:`${item.weight * 100}%`, background:assetColor(index)}}/></div>
                  <WeightField id={`weight-${item.asset_id}`} value={item.weight} onChange={(weight) => {
                    setMessage(null);
                    onChange(positions.map((position) => position.asset_id === item.asset_id ? { ...position, weight } : position));
                  }} />
                </div>
                <button className="icon-button danger" title="移除资产" aria-label={`移除资产 ${item.name}`} onClick={() => remove(item.asset_id)}><Trash2 size={16} /></button>
              </div>
            ))}
            <div className="weight-total" aria-live="polite"><span>权重合计</span><strong className={balanced ? 'valid' : 'invalid'}>{balanced && <Check size={16}/>}{(total * 100).toFixed(1)}%</strong></div>
          </div>
        )}
        {message && <div role={message.includes("已保存") || message.includes("已删除") ? "status" : "alert"} className={message.includes("已保存") || message.includes("已删除") ? "inline-message success" : "inline-message error"}>{message}</div>}
        {positions.length > 0 && <div className="builder-footer">
          <span className={balanced ? 'muted' : 'invalid'}>{balanced ? '增删资产时，所有权重将重新等分。' : `权重合计需为 100%，请${total > 1 ? '减少' : '增加'} ${Number((Math.abs(1 - total) * 100).toFixed(2))} 个百分点。`}</span>
          {onBacktest && <button className="secondary-button" onClick={onBacktest} disabled={!balanced}>组合回测<ArrowRight size={16}/></button>}
        </div>}
      </div>
      <aside className="portfolio-insights">
        <AllocationRing positions={positions} total={total} activeId={highlighted} highlight={highlight}/>
        {onExplore && <button className="explore-lab" onClick={onExplore}><FlaskConical size={19}/>体验组合实验室<ArrowRight size={16}/></button>}
      </aside>
      </div>
    </main>
  );
}
