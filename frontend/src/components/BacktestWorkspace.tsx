import { useState } from "react";
import { BarChart3, Check, Play } from "lucide-react";
import { api } from "../api";
import { useJobRunner } from "../hooks";
import type { BacktestResult, Job, Portfolio, Position } from "../types";
import { BacktestResults } from "./Charts";
import { EmptyState, JobProgress, SelectField, SwitchField } from "./ui";

const today = new Date().toISOString().slice(0, 10);
const yearsAgo = (years: number) => {
  const value = new Date(); value.setFullYear(value.getFullYear() - years); return value.toISOString().slice(0, 10);
};

export function BacktestWorkspace({
  positions, portfolioName, portfolios, activePortfolioId, onPortfolioSelect, initialJob = null,
}: {
  positions: Position[];
  portfolioName: string;
  portfolios: Portfolio[];
  activePortfolioId: string | null;
  onPortfolioSelect: (portfolio: Portfolio) => void;
  initialJob?: Job<BacktestResult> | null;
}) {
  const [startDate, setStartDate] = useState(yearsAgo(8));
  const [endDate, setEndDate] = useState(today);
  const [capital, setCapital] = useState(100000);
  const [rebalance, setRebalance] = useState("QUARTERLY");
  const [benchmark, setBenchmark] = useState("INDEX:000300");
  const [riskFree, setRiskFree] = useState(2);
  const [feesEnabled, setFeesEnabled] = useState(false);
  const [commission, setCommission] = useState(2.5);
  const [stampDuty, setStampDuty] = useState(5);
  const [slippage, setSlippage] = useState(0);
  const [localError, setLocalError] = useState<string | null>(null);
  const { job, error, run, reset, cancel } = useJobRunner<BacktestResult>(initialJob);

  const selectPortfolio = (portfolio: Portfolio) => {
    reset();
    onPortfolioSelect(portfolio);
  };

  const submit = () => {
    setLocalError(null);
    if (!positions.length) { setLocalError("请先添加组合资产"); return; }
    if (!startDate || !endDate || startDate >= endDate) { setLocalError("结束日期必须晚于开始日期"); return; }
    if (!Number.isFinite(capital) || capital <= 0) { setLocalError("初始资金必须大于 0"); return; }
    if (!Number.isFinite(riskFree) || riskFree < -100 || riskFree > 100) { setLocalError("无风险利率必须在 -100% 到 100% 之间"); return; }
    if (feesEnabled && [commission, stampDuty, slippage].some((value) => !Number.isFinite(value) || value < 0)) {
      setLocalError("交易费率不能为负数"); return;
    }
    const total = positions.reduce((sum, item) => sum + item.weight, 0);
    if (Math.abs(total - 1) > 0.0001) { setLocalError("组合权重合计必须为 100%"); return; }
    void run(() => api.runBacktest({
      positions, start_date: startDate, end_date: endDate, initial_capital: capital,
      rebalance, benchmark_id: benchmark, risk_free_rate: riskFree / 100,
      fees: { enabled: feesEnabled, commission_bps: commission, stamp_duty_bps: stampDuty, slippage_bps: slippage },
    }));
  };

  return (
    <div className="workspace-grid">
      <aside className="settings-panel">
        <div className="settings-title"><span className="eyebrow">Portfolio backtest</span><h2>组合回测</h2></div>
        <section className="backtest-portfolio-picker" aria-label="选择回测组合">
          <header><span className="field-label">回测组合</span><small>{portfolios.length} 个已保存</small></header>
          {portfolios.length ? <div className="backtest-portfolio-list">
            {portfolios.map((portfolio) => <button key={portfolio.id} className={portfolio.id === activePortfolioId ? "active" : ""} aria-pressed={portfolio.id === activePortfolioId} onClick={() => selectPortfolio(portfolio)}>
              <span><strong>{portfolio.name}</strong><small>{portfolio.positions.length} 项资产</small></span>
              {portfolio.id === activePortfolioId && <Check size={15} />}
            </button>)}
          </div> : <div className="portfolio-picker-empty"><strong>{portfolioName}</strong><span>{positions.length ? `${positions.length} 项未保存资产` : "请先在组合页保存配置"}</span></div>}
        </section>
        <div className="field-grid two">
          <label className="field"><span>开始日期</span><input type="date" value={startDate} onChange={(event) => setStartDate(event.target.value)} /></label>
          <label className="field"><span>结束日期</span><input type="date" value={endDate} onChange={(event) => setEndDate(event.target.value)} /></label>
        </div>
        <label className="field"><span>初始资金</span><input type="number" min="1000" step="10000" value={capital} onChange={(event) => setCapital(Number(event.target.value))} /></label>
        <SelectField label="调仓频率" value={rebalance} onChange={setRebalance} options={[
          { value: "NONE", label: "不调仓" }, { value: "MONTHLY", label: "每月" }, { value: "QUARTERLY", label: "每季度" },
          { value: "SEMIANNUAL", label: "每半年" }, { value: "YEARLY", label: "每年" },
        ]} />
        <SelectField label="业绩基准" value={benchmark} onChange={setBenchmark} options={[
          { value: "INDEX:000300", label: "沪深300" }, { value: "INDEX:000001", label: "上证指数" },
          { value: "INDEX:000905", label: "中证500" }, { value: "INDEX:000852", label: "中证1000" }, { value: "INDEX:399006", label: "创业板指" },
        ]} />
        <label className="field"><span>年化无风险利率</span><div className="suffix-input"><input type="number" step="0.1" value={riskFree} onChange={(event) => setRiskFree(Number(event.target.value))} /><span>%</span></div></label>
        <div className="setting-divider" />
        <SwitchField checked={feesEnabled} onChange={setFeesEnabled} label="计入交易摩擦" detail="按调仓换手比例扣减" />
        {feesEnabled && <div className="field-grid three compact-fields">
          <label className="field"><span>佣金 bp</span><input type="number" value={commission} onChange={(event) => setCommission(Number(event.target.value))} /></label>
          <label className="field"><span>印花税 bp</span><input type="number" value={stampDuty} onChange={(event) => setStampDuty(Number(event.target.value))} /></label>
          <label className="field"><span>滑点 bp</span><input type="number" value={slippage} onChange={(event) => setSlippage(Number(event.target.value))} /></label>
        </div>}
        <button className="run-button" onClick={submit} disabled={positions.length === 0 || ["PENDING", "RUNNING"].includes(job?.status || "")}><Play size={17} fill="currentColor" />运行回测</button>
        {(["PENDING", "RUNNING"].includes(job?.status || "")) && <button type="button" className="secondary-button" onClick={() => void cancel()}>取消任务</button>}
        {(localError || error) && <div className="inline-message error" role="alert">{localError || error}</div>}
      </aside>
      <main className="analysis-pane">
        {job && (job.status === "PENDING" || job.status === "RUNNING") && <JobProgress progress={job.progress} message={job.message} />}
        {job?.status === "COMPLETED" && job.result ? <BacktestResults result={job.result} positions={positions} /> : !job && <EmptyState icon={<BarChart3 size={28} />} title="等待回测" detail="设置日期、调仓与基准后运行组合历史分析" />}
      </main>
    </div>
  );
}
