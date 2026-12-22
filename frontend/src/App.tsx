import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { Activity, ChartNoAxesCombined, Database, FlaskConical, ChartPie, PanelLeft, RefreshCw, Blend, GitCompareArrows } from "lucide-react";
import { ThemeToggle } from './theme';
import { QuickSearch } from './components/QuickSearch';
import { api } from "./api";
import { PortfolioEditor } from "./components/PortfolioEditor";
import { ComparisonWorkspace } from "./components/ComparisonWorkspace";
import type { BacktestResult, Job, OptimizationResult, Portfolio, Position } from "./types";

const Lab = lazy(() => import('./lab/Lab'));
const BacktestWorkspace = lazy(() => import('./components/BacktestWorkspace').then(m => ({default: m.BacktestWorkspace})));
const OptimizationWorkspace = lazy(() => import('./components/OptimizationWorkspace').then(m => ({default: m.OptimizationWorkspace})));
type Page = "portfolio" | "backtest" | "optimize" | "compare" | "lab" | "data";

const navItems: Array<{ id: Page; label: string; title: string; icon: typeof ChartPie }> = [
  { id: 'portfolio', label: '组合', title: '我的组合', icon: ChartPie },
  { id: 'lab', label: '实验室', title: '组合实验室', icon: FlaskConical },
  { id: 'backtest', label: '回测', title: '历史回测', icon: ChartNoAxesCombined },
  { id: 'optimize', label: '优化', title: '策略优化', icon: Blend },
  { id: 'compare', label: '比较', title: '组合比较', icon: GitCompareArrows },
  { id: 'data', label: '数据', title: '数据与运行记录', icon: Database },
];

export default function App() {
  const [page, setPage] = useState<Page>(location.hash === '#lab' ? 'lab' : 'portfolio');
  const [labVisited, setLabVisited] = useState(page === 'lab');
  const [collapsed, setCollapsed] = useState(false);
  const [library, setLibrary] = useState<HTMLDivElement | null>(null);
  const [compact, setCompact] = useState(() => window.matchMedia('(max-width: 1080px)').matches);
  useEffect(() => {
    const screen = window.matchMedia('(max-width: 1080px)');
    const resize = () => setCompact(screen.matches);
    screen.addEventListener('change', resize);
    return () => screen.removeEventListener('change', resize);
  }, []);
  function navigate(next: Page) {
    if (next === 'lab') setLabVisited(true);
    if (next === 'lab' || location.hash === '#lab') history.replaceState(null, '', next === 'lab' ? '#lab' : location.pathname + location.search);
    setPage(next);
    window.scrollTo(0, 0);
  }
  const [positions, setPositions] = useState<Position[]>([]);
  const [portfolioName, setPortfolioName] = useState("我的配置组合");
  const [portfolios, setPortfolios] = useState<Portfolio[]>([]);
  const [activePortfolioId, setActivePortfolioId] = useState<string | null>(null);
  const [editorVersion, setEditorVersion] = useState(0);
  const [assetCount, setAssetCount] = useState(0);
  const [refreshJob, setRefreshJob] = useState<Job | null>(null);
  const [runs, setRuns] = useState<Array<{ id: string; job_id: string; kind: string; title: string; summary: Record<string, number>; created_at: string }>>([]);
  const [loadingError, setLoadingError] = useState<string | null>(null);
  const [reopenedBacktest, setReopenedBacktest] = useState<Job<BacktestResult> | null>(null);
  const [reopenedOptimization, setReopenedOptimization] = useState<Job<OptimizationResult> | null>(null);
  const hydratedDefaultPortfolio = useRef(false);
  const dirty = useRef(false);
  const [initialLoading, setInitialLoading] = useState(true);

  const load = async () => {
    try {
      const [saved, status, history] = await Promise.all([api.portfolios(), api.status(), api.runs()]);
      setPortfolios(saved);
      setAssetCount(status.assets);
      setRefreshJob(status.refresh_job || null);
      setRuns(history);
      if (!dirty.current && !hydratedDefaultPortfolio.current && !activePortfolioId && !positions.length && saved.length) {
        setPositions(saved[0].positions);
        setPortfolioName(saved[0].name);
        setActivePortfolioId(saved[0].id);
        hydratedDefaultPortfolio.current = true;
      }
    } catch (reason) { setLoadingError(reason instanceof Error ? reason.message : "无法连接本地服务"); }
    finally { setInitialLoading(false); }
  };

  useEffect(() => { void load(); }, []);
  useEffect(() => {
    if (!refreshJob || !["PENDING", "RUNNING"].includes(refreshJob.status)) return;
    const refreshStatus = async () => {
      try {
        const status = await api.status();
        setAssetCount(status.assets);
        setRefreshJob(status.refresh_job || null);
      } catch (reason) {
        setLoadingError(reason instanceof Error ? reason.message : "无法读取数据同步状态");
      }
    };
    const timer = window.setInterval(() => void refreshStatus(), 1500);
    return () => window.clearInterval(timer);
  }, [refreshJob?.id, refreshJob?.status]);

  const handlePositionsChange = (next: Position[]) => {
    dirty.current = true;
    setPositions(next);
  };

  const handleNameChange = (name: string) => {
    dirty.current = true;
    setPortfolioName(name);
  };

  const storePortfolio = (portfolio: Portfolio) => {
    setPortfolios((current) => [portfolio, ...current.filter((item) => item.id !== portfolio.id)]);
  };

  const selectPortfolio = (portfolio: Portfolio) => {
    hydratedDefaultPortfolio.current = true;
    dirty.current = false;
    setActivePortfolioId(portfolio.id);
    setPortfolioName(portfolio.name);
    setPositions(portfolio.positions);
    setReopenedBacktest(null);
    setReopenedOptimization(null);
  };

  const createPortfolioDraft = () => {
    hydratedDefaultPortfolio.current = true;
    dirty.current = false;
    setActivePortfolioId(null);
    setPortfolioName("新建组合");
    setPositions([]);
    setReopenedBacktest(null);
    setReopenedOptimization(null);
    setEditorVersion((value) => value + 1);
  };

  const handleEditorSaved = (portfolio: Portfolio) => {
    hydratedDefaultPortfolio.current = true;
    dirty.current = false;
    storePortfolio(portfolio);
    setActivePortfolioId(portfolio.id);
  };

  const handlePortfolioDeleted = (portfolioId: string) => {
    const remaining = portfolios.filter((portfolio) => portfolio.id !== portfolioId);
    setPortfolios(remaining);
    if (activePortfolioId !== portfolioId) return;
    dirty.current = false;
    const next = remaining[0];
    if (next) {
      selectPortfolio(next);
    } else {
      hydratedDefaultPortfolio.current = true;
      setActivePortfolioId(null);
      setPortfolioName("我的配置组合");
      setPositions([]);
      setReopenedBacktest(null);
      setReopenedOptimization(null);
    }
  };

  const refresh = async () => {
    setLoadingError(null);
    try {
      const { job_id } = await api.refreshAssets();
      setRefreshJob({ id: job_id, kind: "ASSET_REFRESH", status: "PENDING", progress: 0, created_at: "", updated_at: "" });
    } catch (reason) { setLoadingError(reason instanceof Error ? reason.message : "无法启动同步"); }
  };

  const openRun = async (jobId: string) => {
    setLoadingError(null);
    try {
      const job = await api.job<BacktestResult | OptimizationResult>(jobId);
      const requestPositions = job.request?.positions;
      if (Array.isArray(requestPositions)) {
        dirty.current = false;
        setPositions(requestPositions as Position[]);
      }
      if (job.kind === "BACKTEST") {
        setReopenedBacktest(job as Job<BacktestResult>);
        navigate("backtest");
      } else {
        setReopenedOptimization(job as Job<OptimizationResult>);
        navigate("optimize");
      }
    } catch (reason) { setLoadingError(reason instanceof Error ? reason.message : "无法打开运行记录"); }
  };

  return (
    <div className="app-shell" data-collapsed={collapsed}>
      <aside className="app-sidebar">
        <div className="brand"><img src="/studio.svg" alt=""/><strong>PORTFOLIOS<span>STUDIO</span></strong></div>
        <nav aria-label="主导航">{navItems.map(({id, label, title, icon: Icon}) => (
          <button key={id} aria-label={label} title={title} aria-current={page === id ? 'page' : undefined} onClick={() => navigate(id)}>
            <Icon size={20}/><span>{title}</span><small>{label}</small>
          </button>
        ))}</nav>
        <div ref={setLibrary} className="sidebar-library" />
        <div className="data-indicator" aria-live="polite"><i className={assetCount > 0 ? 'online' : ''}/><span>{initialLoading ? '正在连接服务' : assetCount > 0 ? `本地资产库　${assetCount.toLocaleString()}` : loadingError ? '服务未连接' : '等待数据同步'}</span></div>
      </aside>
      <div className="app-main">
        <header className="topbar">
          <button className="icon-button collapse-nav" aria-expanded={!collapsed} title={collapsed ? '展开侧栏' : '收起侧栏'} onClick={() => setCollapsed(!collapsed)}><PanelLeft size={19}/></button>
          <img className="mobile-mark" src="/studio.svg" alt="配置研究室"/>
          <QuickSearch tools={navItems.map(item => ({...item, open: () => navigate(item.id)}))} portfolios={portfolios}
            onSelect={item => { selectPortfolio(item); setEditorVersion(v => v + 1); navigate('portfolio'); }}/>
          <ThemeToggle/>
        </header>
        <div className="page-content">
          <Suspense fallback={<p role="status">正在打开工作区…</p>}>
          {labVisited && <div hidden={page !== 'lab'}><Lab current={{name:portfolioName, positions}} portfolios={portfolios} onSaved={storePortfolio}/></div>}
          {page === 'portfolio' && <PortfolioEditor key={editorVersion} positions={positions} onChange={handlePositionsChange} name={portfolioName} onNameChange={handleNameChange} saved={portfolios} activeId={activePortfolioId} onSelect={selectPortfolio} onCreateNew={createPortfolioDraft} onSaved={handleEditorSaved} onDeleted={handlePortfolioDeleted}
            libraryTarget={compact || collapsed ? null : library} onExplore={() => navigate('lab')}
            onBacktest={() => {setReopenedBacktest(null); navigate('backtest');}} />}
          {page === "backtest" && <BacktestWorkspace key={reopenedBacktest?.id || "new"} positions={positions} portfolioName={portfolioName} portfolios={portfolios} activePortfolioId={activePortfolioId} onPortfolioSelect={selectPortfolio} initialJob={reopenedBacktest} />}
           {page === "optimize" && <OptimizationWorkspace key={reopenedOptimization?.id || "new"} positions={positions} portfolioName={portfolioName} portfolios={portfolios} activePortfolioId={activePortfolioId} onPortfolioSelect={selectPortfolio} onPortfolioSaved={storePortfolio} initialJob={reopenedOptimization} />}
           {page === "compare" && <ComparisonWorkspace portfolios={portfolios} />}
          {page === "data" && <div className="data-page">
            <div className="page-heading"><h1>数据与运行记录</h1><button className="primary-button" onClick={refresh} disabled={["PENDING", "RUNNING"].includes(refreshJob?.status || "")}><RefreshCw size={16} className={refreshJob?.status === "RUNNING" ? "spin" : ""} />同步资产</button></div>
            <section className="data-status-band"><div><Activity size={21} /><span>资产主数据</span><strong>{assetCount.toLocaleString()}</strong><small>AKShare · 腾讯优先 · 新浪备用</small></div><div><Database size={21} /><span>同步状态</span><strong>{refreshJob?.status === "RUNNING" ? `${refreshJob.progress}%` : refreshJob?.status === "PENDING" ? "排队中" : refreshJob?.status === "FAILED" ? "失败" : refreshJob?.status === "CANCELLED" ? "已取消" : refreshJob?.status === "ABANDONED" ? "已中断" : "可用"}</strong><small>{refreshJob?.message || "历史行情按需缓存"}</small></div></section>
            {loadingError && <div className="inline-message error" role="alert">{loadingError}</div>}
            <section className="run-history"><header><h2>最近分析</h2><span>{runs.length} 条记录</span></header>{runs.length === 0 ? <p className="muted">完成回测或优化后会保留在这里</p> : <div className="history-table">{runs.map((run) => <button key={run.id} onClick={() => void openRun(run.job_id)} title="打开本次分析"><span className={`run-kind ${run.kind.toLowerCase()}`}>{run.kind === "BACKTEST" ? "回测" : "优化"}</span><strong>{run.title}</strong><span>{new Date(run.created_at).toLocaleString("zh-CN")}</span><b>{run.summary.cagr !== undefined ? `${(run.summary.cagr * 100).toFixed(1)}%` : "—"}</b></button>)}</div>}</section>
          </div>}
          </Suspense>
        </div>
      </div>
    </div>
  );
}
