import { useEffect, useMemo, useRef, useState } from "react";
import { Equal, Plus, Save, Search, Trash2 } from "lucide-react";
import { api } from "../api";
import type { Asset, Portfolio, Position } from "../types";
import { EmptyState } from "./ui";

const typeNames = { A_STOCK: "A股", ETF: "ETF", LOF: "LOF", INDEX: "指数" } as const;

function WeightField({ value, onChange }: { value: number; onChange: (weight: number) => void }) {
  const [draft, setDraft] = useState((value * 100).toFixed(1));
  const focused = useRef(false);
  useEffect(() => {
    if (!focused.current) setDraft((value * 100).toFixed(1));
  }, [value]);
  return (
    <label className="weight-input">
      <input
        type="number" min="0" max="100" step="0.1" value={draft} aria-label="目标权重"
        onFocus={() => { focused.current = true; }}
        onChange={(event) => {
          const raw = event.target.value;
          setDraft(raw);
          const percent = Number(raw);
          if (raw.trim() !== "" && Number.isFinite(percent)) {
            onChange(Math.max(0, Math.min(100, percent)) / 100);
          }
        }}
        onBlur={() => {
          focused.current = false;
          const percent = Number(draft);
          if (draft.trim() === "" || !Number.isFinite(percent)) {
            setDraft((value * 100).toFixed(1));
          } else {
            const next = Math.max(0, Math.min(100, percent));
            setDraft(next.toFixed(1));
            onChange(next / 100);
          }
        }}
      />
      <span>%</span>
    </label>
  );
}

export function PortfolioEditor({
  positions, onChange, name, onNameChange, saved, activeId, onSelect, onCreateNew, onSaved, onDeleted,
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
}) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<Asset[]>([]);
  const [activeIndex, setActiveIndex] = useState(0);
  const [searchStatus, setSearchStatus] = useState<"idle" | "searching" | "done" | "error">("idle");
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const searchInput = useRef<HTMLInputElement>(null);
  const total = useMemo(() => positions.reduce((sum, item) => sum + item.weight, 0), [positions]);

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
    onChange(equalize([...positions, {
      asset_id: asset.id, code: asset.code, name: asset.name, asset_type: asset.asset_type, weight: 0,
    }]));
    setQuery("");
    setResults([]);
    setActiveIndex(0);
  };

  const remove = (assetId: string) => {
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

  return (
    <div className="portfolio-layout">
      <aside className="saved-list">
        <div className="section-heading">
          <div><span>组合库</span><strong>{saved.length}</strong></div>
          <button className="new-portfolio-button" onClick={onCreateNew}><Plus size={14} />新建组合</button>
        </div>
        {saved.length === 0 ? <p className="muted compact">保存的组合会出现在这里</p> : saved.map((portfolio) => (
          <div key={portfolio.id} className={portfolio.id === activeId ? "saved-entry active" : "saved-entry"}>
            <div className="saved-entry-row">
              <button className="saved-item" onClick={() => load(portfolio)} aria-pressed={portfolio.id === activeId}>
                <strong>{portfolio.name}</strong><span>{portfolio.positions.length} 项资产</span>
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
      </aside>
      <div className="portfolio-tool">
        <div className="portfolio-title-row">
          <input className="title-input" value={name} onChange={(event) => onNameChange(event.target.value)} aria-label="组合名称" />
          <div className="toolbar-actions">
            <button className="icon-button" title="等权分配" aria-label="等权分配" onClick={() => positions.length && onChange(equalize(positions))}><Equal size={18} /></button>
            <button className="primary-button" disabled={saving || !positions.length || Math.abs(total - 1) > 0.0001} onClick={save}><Save size={16} />{saving ? "保存中" : "保存"}</button>
          </div>
        </div>
        <div className="asset-search">
          <Search size={17} />
          <input
            ref={searchInput} value={query} onChange={(event) => { setQuery(event.target.value); setActiveIndex(0); }}
            onKeyDown={(event) => {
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
            placeholder="输入代码前缀或资产名称" aria-label="搜索资产" autoComplete="off"
            role="combobox" aria-expanded={Boolean(query.trim() && searchStatus !== "searching")} aria-controls="asset-search-results"
            aria-activedescendant={results[activeIndex] ? `asset-option-${results[activeIndex].id}` : undefined}
          />
          {searchStatus === "searching" && <span className="muted">检索中</span>}
          {query.trim() && searchStatus !== "searching" && (results.length > 0 || searchStatus === "done" || searchStatus === "error") && (
            <div className="search-results" id="asset-search-results" role="listbox" aria-label="资产搜索结果">
              {results.length > 0 ? results.map((asset, index) => (
                <button
                  key={asset.id} id={`asset-option-${asset.id}`} role="option" aria-selected={index === activeIndex}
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
          <div className="empty-state-trigger" role="button" tabIndex={0} aria-label="添加组合资产" onClick={focusSearch} onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); focusSearch(); } }}>
            <EmptyState icon={<Plus size={24} />} title="添加组合资产" detail="点击后输入代码前缀或名称，从 A 股、ETF 和 LOF 中选择" />
          </div>
        ) : (
          <div className="position-table">
            <div className="position-head"><span>资产</span><span>类型</span><span>目标权重</span><span /></div>
            {positions.map((item) => (
              <div className="position-row" key={item.asset_id}>
                <div><strong>{item.name}</strong><small>{item.code}</small></div>
                <span className="asset-mark">{typeNames[item.asset_type]}</span>
                <WeightField value={item.weight} onChange={(weight) => onChange(positions.map((position) => position.asset_id === item.asset_id ? { ...position, weight } : position))} />
                <button className="icon-button danger" title="移除资产" aria-label={`移除资产 ${item.name}`} onClick={() => remove(item.asset_id)}><Trash2 size={16} /></button>
              </div>
            ))}
            <div className="weight-total"><span>权重合计</span><strong className={Math.abs(total - 1) < 0.0001 ? "valid" : "invalid"}>{(total * 100).toFixed(1)}%</strong></div>
          </div>
        )}
        {message && <div role={message.includes("已保存") || message.includes("已删除") ? "status" : "alert"} className={message.includes("已保存") || message.includes("已删除") ? "inline-message success" : "inline-message error"}>{message}</div>}
      </div>
    </div>
  );
}
