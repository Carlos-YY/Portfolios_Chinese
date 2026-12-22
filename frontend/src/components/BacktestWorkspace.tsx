import { useState } from "react";
import { BarChart3, Check, Play } from "lucide-react";
import { api } from "../api";
import { useJobRunner } from "../hooks";
import type { BacktestRequest, BacktestResult, Job, Portfolio, Position, RecurringInvestmentInterval } from "../types";
import { BacktestResults } from "./Charts";
import { EmptyState, JobProgress, SelectField, SwitchField } from "./ui";
import { DateField } from "./DateField";
import { PositionPreview } from './PositionPreview';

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
  const previous = initialJob?.request as Partial<BacktestRequest> | undefined;
  const plan = previous?.recurring_investment;
  const [startDate, setStartDate] = useState(previous?.start_date ?? yearsAgo(8));
  const [endDate, setEndDate] = useState(previous?.end_date ?? today);
  const [capital, setCapital] = useState(previous?.initial_capital ?? 100000);
  const [rebalance, setRebalance] = useState(previous?.rebalance ?? "QUARTERLY");
  const [benchmark, setBenchmark] = useState(previous?.benchmark_id ?? "INDEX:000300");
  const [riskFree, setRiskFree] = useState((previous?.risk_free_rate ?? .02) * 100);
  const [feesEnabled, setFeesEnabled] = useState(previous?.fees?.enabled ?? false);
  const [commission, setCommission] = useState(previous?.fees?.commission_bps ?? 2.5);
  const [stampDuty, setStampDuty] = useState(previous?.fees?.stamp_duty_bps ?? 5);
  const [slippage, setSlippage] = useState(previous?.fees?.slippage_bps ?? 0);
  const [recurringEnabled, setRecurringEnabled] = useState(plan?.enabled ?? false);
  const [recurringAmount, setRecurringAmount] = useState(String(plan?.amount ?? 1000));
  const [interval, setIntervalCount] = useState(String(plan?.interval ?? 1));
  const [frequency, setFrequency] = useState<RecurringInvestmentInterval>(plan?.frequency ?? "MONTHLY");
  const [firstDate, setFirstDate] = useState<string | undefined>(plan?.first_date);
  const recurringStartDate = firstDate ?? startDate;
  const [localError, setLocalError] = useState<string | null>(null);
  // An older server may silently discard unknown request fields. Check the
  // submitted plan, not the switch (which can change while a job is running).
  const [submittedPlan, setSubmittedPlan] = useState(plan?.enabled ?? false);
  const { job, error, run, reset, cancel } = useJobRunner<BacktestResult>(initialJob);
  const missingPlan = submittedPlan && job?.status === 'COMPLETED' && (
    !Array.isArray(job.result?.contribution_events) || job.result.total_contributed == null
  );

  const selectPortfolio = (portfolio: Portfolio) => {
    reset();
    onPortfolioSelect(portfolio);
  };

  const submit = () => {
    setLocalError(null);
    if (!positions.length) { setLocalError("请先添加组合资产"); return; }
    if (!startDate || !endDate || startDate >= endDate) { setLocalError("结束日期必须晚于开始日期"); return; }
    if (!Number.isFinite(capital) || capital < 0 || (!recurringEnabled && capital === 0)) {
      setLocalError(recurringEnabled ? "初始资金不能为负数" : "初始资金必须大于 0"); return;
    }
    if (!Number.isFinite(riskFree) || riskFree < -100 || riskFree > 100) { setLocalError("无风险利率必须在 -100% 到 100% 之间"); return; }
    if (feesEnabled && [commission, stampDuty, slippage].some((value) => !Number.isFinite(value) || value < 0)) {
      setLocalError("交易费率不能为负数"); return;
    }
    if (recurringEnabled && (!Number.isFinite(Number(recurringAmount)) || Number(recurringAmount) <= 0)) {
      setLocalError("定投金额必须大于 0"); return;
    }
    if (recurringEnabled && (!Number.isInteger(Number(interval)) || Number(interval) < 1 || Number(interval) > 3650)) {
      setLocalError("定投间隔请填写 1 至 3650 的整数"); return;
    }
    if (recurringEnabled && (!recurringStartDate || recurringStartDate < startDate || recurringStartDate > endDate)) {
      setLocalError("首次定投日期必须在回测区间内"); return;
    }
    const total = positions.reduce((sum, item) => sum + item.weight, 0);
    if (Math.abs(total - 1) > 0.0001) { setLocalError("组合权重合计必须为 100%"); return; }
    setSubmittedPlan(recurringEnabled);
    void run(() => api.runBacktest({
      positions, start_date: startDate, end_date: endDate, initial_capital: capital,
      rebalance, benchmark_id: benchmark, risk_free_rate: riskFree / 100,
      fees: { enabled: feesEnabled, commission_bps: commission, stamp_duty_bps: stampDuty, slippage_bps: slippage },
      recurring_investment: recurringEnabled ? {
        enabled: true, amount: Number(recurringAmount), interval: Number(interval), frequency, first_date: recurringStartDate,
      } : undefined,
    }));
  };

  return (
    <div className="workspace-grid">
      <aside className="settings-panel">
        <div className="settings-title"><h1>组合回测</h1></div>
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
          <label className="field"><span>开始日期</span><DateField ariaLabel="开始日期" value={startDate} onChange={setStartDate} /></label>
          <label className="field"><span>结束日期</span><DateField ariaLabel="结束日期" value={endDate} onChange={setEndDate} /></label>
        </div>
        <label className="field"><span>初始资金</span><input type="number" min={recurringEnabled ? 0 : 0.01} step="10000" value={capital} onChange={(event) => setCapital(Number(event.target.value))} /></label>
        <SwitchField checked={recurringEnabled} onChange={setRecurringEnabled} label="定投计划" detail="只想定投？将初始资金设为 0" />
        {recurringEnabled && <div className="recurring-fields">
          <label className="field"><span>每次定投金额（元）</span><input aria-label="每次定投金额" type="number" min="0.01" step="0.01" value={recurringAmount} onChange={event => setRecurringAmount(event.target.value)} /></label>
          <div className="field-grid two">
            <label className="field"><span>每隔</span><input aria-label="定投间隔" type="number" min="1" max="3650" step="1" value={interval} onChange={event => setIntervalCount(event.target.value)}/></label>
            <SelectField label="间隔单位" value={frequency} onChange={value => setFrequency(value as RecurringInvestmentInterval)} options={[
              { value: "DAILY", label: "天" }, { value: "WEEKLY", label: "周" }, { value: "MONTHLY", label: "个月" },
              { value: "QUARTERLY", label: "个季度" }, { value: "SEMIANNUAL", label: "个半年" }, { value: "YEARLY", label: "年" },
            ]} />
          </div>
          <label className="field"><span>首次定投日期</span><DateField ariaLabel="首次定投日期" min={startDate} max={endDate} value={recurringStartDate} onChange={setFirstDate} /></label>
          <p className="chart-note">首笔定投另计，不含初始资金。按自然日排期，休市顺延至下一个可买入日，按收盘价和目标权重买入。</p>
        </div>}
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
        <SwitchField checked={feesEnabled} onChange={setFeesEnabled} label="计入交易摩擦" detail={recurringEnabled ? "调仓计费，定投买入扣除佣金与滑点" : "按调仓换手比例扣减"} />
        {feesEnabled && <div className="field-grid three compact-fields">
          <label className="field"><span>佣金 bp</span><input type="number" value={commission} onChange={(event) => setCommission(Number(event.target.value))} /></label>
          <label className="field"><span>印花税 bp</span><input type="number" value={stampDuty} onChange={(event) => setStampDuty(Number(event.target.value))} /></label>
          <label className="field"><span>滑点 bp</span><input type="number" value={slippage} onChange={(event) => setSlippage(Number(event.target.value))} /></label>
        </div>}
        <div className="run-actions">
        <button className="run-button" onClick={submit} disabled={positions.length === 0 || ["PENDING", "RUNNING"].includes(job?.status || "")}><Play size={17} fill="currentColor" />运行回测</button>
        {(["PENDING", "RUNNING"].includes(job?.status || "")) && <button type="button" className="secondary-button" onClick={() => void cancel()}>取消任务</button>}
        {(localError || error) && <div className="inline-message error" role="alert">{localError || error}</div>}
        </div>
      </aside>
      <main className="analysis-pane">
        {job && (job.status === "PENDING" || job.status === "RUNNING") && <JobProgress progress={job.progress} message={job.message} />}
        {missingPlan ? <div role="alert" className="inline-message error">本次回测未返回定投数据，已隐藏普通回测结果。请重启配置研究室后端，再点击「运行回测」。</div> :
          job?.status === 'COMPLETED' && job.result ? <BacktestResults result={job.result} positions={positions} /> :
          !job && (positions.length ? <PositionPreview name={portfolioName} positions={positions} capital={capital} detail="按当前权重预览初始资金分配。运行回测后，可对照基准查看收益与回撤。"/> :
            <EmptyState icon={<BarChart3 size={28}/>} title="等待回测" detail="请先在组合页添加资产，再设置日期、调仓频率和业绩基准。"/>)}
      </main>
    </div>
  );
}
