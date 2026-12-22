import { useEffect, useRef, useState } from "react";
import { Check, Pencil, Play, SlidersHorizontal, X } from "lucide-react";
import { api } from "../api";
import { useJobRunner } from "../hooks";
import type { Job, OptimizationResult, Portfolio, Position } from "../types";
import { OptimizationResults } from "./Charts";
import { EmptyState, JobProgress, SelectField, SwitchField } from "./ui";
import { DateField } from "./DateField";
import { PositionPreview } from './PositionPreview';

const today = new Date().toISOString().slice(0, 10);
const yearsAgo = (years: number) => { const value = new Date(); value.setFullYear(value.getFullYear() - years); return value.toISOString().slice(0, 10); };

const familyOptions = [
  ["MEAN_VARIANCE", "均值-方差"], ["SEMIVARIANCE", "均值-半方差"], ["CVAR", "均值-CVaR"], ["CDAR", "均值-CDaR"],
  ["HRP", "层次风险平价"], ["CLA", "临界线算法"], ["BLACK_LITTERMAN", "Black-Litterman"], ["TRACKING_ERROR", "指数跟踪"],
].map(([value, label]) => ({ value, label }));

const toOptions = (rows: string[][]) => rows.map(([value, label]) => ({ value, label }));
const objectiveMap: Record<string, Array<{ value: string; label: string }>> = {
  MEAN_VARIANCE: toOptions([["MAX_SHARPE", "最大 Sharpe"], ["MIN_VOLATILITY", "最小波动"], ["MAX_RETURN", "最大预期收益"], ["TARGET_RETURN", "目标收益"], ["TARGET_RISK", "目标风险"], ["MAX_QUADRATIC_UTILITY", "最大二次效用"]]),
  SEMIVARIANCE: toOptions([["MIN_SEMIVARIANCE", "最小半方差"], ["TARGET_RETURN", "目标收益"], ["TARGET_SEMIDEVIATION", "目标半偏差"], ["MAX_QUADRATIC_UTILITY", "下行二次效用"]]),
  CVAR: toOptions([["MIN_CVAR", "最小 CVaR"], ["TARGET_RETURN", "目标收益"], ["TARGET_CVAR", "目标 CVaR"]]),
  CDAR: toOptions([["MIN_CDAR", "最小 CDaR"], ["TARGET_RETURN", "目标收益"], ["TARGET_CDAR", "目标 CDaR"]]),
  HRP: toOptions([["HRP", "层次风险平价"]]),
  CLA: toOptions([["MAX_SHARPE", "最大 Sharpe"], ["MIN_VOLATILITY", "最小波动"]]),
  BLACK_LITTERMAN: toOptions([["MAX_SHARPE", "最大 Sharpe"], ["MIN_VOLATILITY", "最小波动"], ["TARGET_RETURN", "目标收益"], ["TARGET_RISK", "目标风险"], ["MAX_QUADRATIC_UTILITY", "最大二次效用"]]),
  TRACKING_ERROR: toOptions([["MIN_TRACKING_ERROR", "最小跟踪误差"]]),
};

type ConstraintDraft = { min: string; max: string; frozen: boolean; frozenWeight: string };
type BlViewDraft = { enabled: boolean; expected: string; confidence: string };

export function OptimizationWorkspace({ positions, portfolioName, portfolios, activePortfolioId, onPortfolioSelect, onPortfolioSaved, initialJob = null }: {
  positions: Position[];
  portfolioName: string;
  portfolios: Portfolio[];
  activePortfolioId: string | null;
  onPortfolioSelect: (portfolio: Portfolio) => void;
  onPortfolioSaved: (portfolio: Portfolio) => void;
  initialJob?: Job<OptimizationResult> | null;
}) {
  const [family, setFamily] = useState("MEAN_VARIANCE");
  const [objective, setObjective] = useState("MAX_SHARPE");
  const [startDate, setStartDate] = useState(yearsAgo(8));
  const [endDate, setEndDate] = useState(today);
  const [optimizationDate, setOptimizationDate] = useState(yearsAgo(3));
  const [trainingYears, setTrainingYears] = useState("3");
  const [reoptimize, setReoptimize] = useState("QUARTERLY");
  const [analysisMode, setAnalysisMode] = useState("OUT_OF_SAMPLE");
  const [returnEstimator, setReturnEstimator] = useState("HISTORICAL_MEAN");
  const [riskEstimator, setRiskEstimator] = useState("LW_VARIANCE");
  const [benchmark, setBenchmark] = useState("INDEX:000300");
  const [riskFree, setRiskFree] = useState(2);
  const [targetReturn, setTargetReturn] = useState(8);
  const [targetRisk, setTargetRisk] = useState(15);
  const [riskAversion, setRiskAversion] = useState(1);
  const [confidence, setConfidence] = useState(95);
  const [minWeight, setMinWeight] = useState(0);
  const [maxWeight, setMaxWeight] = useState(100);
  const [assetConstraints, setAssetConstraints] = useState<Record<string, ConstraintDraft>>({});
  const [dropCorrelated, setDropCorrelated] = useState(false);
  const [advanced, setAdvanced] = useState(false);
  const [l2, setL2] = useState(0);
  const [turnover, setTurnover] = useState(0);
  const [hrpLinkage, setHrpLinkage] = useState("single");
  const [blPrior, setBlPrior] = useState("market");
  const [blViews, setBlViews] = useState<Record<string, BlViewDraft>>({});
  const [blDialogOpen, setBlDialogOpen] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const [saveMessage, setSaveMessage] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const dialogRef = useRef<HTMLDivElement>(null);
  const { job, error, run, reset, cancel } = useJobRunner<OptimizationResult>(initialJob);

  useEffect(() => {
    setObjective(objectiveMap[family][0].value);
    setLocalError(null);
    if (family === "BLACK_LITTERMAN") setBlDialogOpen(true);
  }, [family]);
  useEffect(() => {
    setBlViews((current) => Object.fromEntries(positions.map((item) => [item.asset_id, current[item.asset_id] || { enabled: false, expected: "8", confidence: "60" }])));
    setAssetConstraints((current) => Object.fromEntries(positions.map((item) => [
      item.asset_id,
      current[item.asset_id] || { min: "", max: "", frozen: false, frozenWeight: (item.weight * 100).toFixed(1) },
    ])));
    setLocalError(null);
  }, [positions]);

  useEffect(() => {
    if (!blDialogOpen) return;
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    dialogRef.current?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setBlDialogOpen(false);
    };
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      previous?.focus();
    };
  }, [blDialogOpen]);

  const updateConstraint = (assetId: string, change: Partial<ConstraintDraft>) => {
    setAssetConstraints((current) => ({
      ...current,
      [assetId]: { ...(current[assetId] || { min: "", max: "", frozen: false, frozenWeight: "0" }), ...change },
    }));
  };

  const updateBlView = (assetId: string, change: Partial<BlViewDraft>) => {
    setLocalError(null);
    setBlViews((current) => ({
      ...current,
      [assetId]: { ...(current[assetId] || { enabled: false, expected: "8", confidence: "60" }), ...change },
    }));
  };

  const setAllBlViewsEnabled = (enabled: boolean) => {
    setLocalError(null);
    setBlViews((current) => Object.fromEntries(positions.map((item) => [
      item.asset_id,
      { ...(current[item.asset_id] || { expected: "8", confidence: "60" }), enabled },
    ])));
  };

  const usesCovariance = ["MEAN_VARIANCE", "CLA", "BLACK_LITTERMAN"].includes(family);
  const supportsConstraints = family !== "HRP";
  const supportsSecondary = !["HRP", "CLA"].includes(family) && objective !== "MAX_SHARPE";
  const needsTargetReturn = objective === "TARGET_RETURN";
  const needsTargetRisk = ["TARGET_RISK", "TARGET_SEMIDEVIATION", "TARGET_CVAR", "TARGET_CDAR"].includes(objective);
  const isTail = ["CVAR", "CDAR"].includes(family);
  const estimatedLoad = positions.length > 50 || (isTail && trainingYears === "5");
  const activeBlViews = positions.flatMap((item) => {
    const draft = blViews[item.asset_id];
    return draft?.enabled ? [{ item, draft }] : [];
  });

  const validateBlViews = () => {
    if (family !== "BLACK_LITTERMAN") return null;
    if (!activeBlViews.length) return "Black-Litterman 至少需要启用一个资产观点";
    const invalid = activeBlViews.find(({ draft }) => {
      const expected = Number(draft.expected);
      const confidenceValue = Number(draft.confidence);
      return !Number.isFinite(expected) || expected < -100 || expected > 300 || !Number.isFinite(confidenceValue) || confidenceValue <= 0 || confidenceValue > 100;
    });
    return invalid ? "观点收益需在 -100% 到 300% 之间，置信度需在 1% 到 100% 之间" : null;
  };

  const validateForm = () => {
    if (positions.length < 2) return "至少需要添加两项资产";
    if (!startDate || !endDate || startDate >= endDate) return "分析结束日期必须晚于开始日期";
    const total = positions.reduce((sum, item) => sum + item.weight, 0);
    if (Math.abs(total - 1) > 0.0001) return "组合权重合计必须为 100%";
    if (![minWeight, maxWeight, riskFree, riskAversion, confidence, l2, turnover].every(Number.isFinite)) {
      return "参数中包含无效数字";
    }
    if (minWeight < 0 || maxWeight > 100 || minWeight > maxWeight) return "单项权重范围必须在 0% 到 100% 之间，且最小值不大于最大值";
    if (riskFree < -100 || riskFree > 100) return "无风险利率必须在 -100% 到 100% 之间";
    if (riskAversion <= 0) return "风险厌恶系数必须大于 0";
    if (confidence < 90 || confidence > 99) return "尾部置信度必须在 90% 到 99% 之间";
    if (l2 < 0 || turnover < 0) return "二级目标参数不能为负数";
    if (needsTargetReturn && (!Number.isFinite(targetReturn) || targetReturn < -100 || targetReturn > 300)) {
      return "目标年化收益必须在 -100% 到 300% 之间";
    }
    if (needsTargetRisk && (!Number.isFinite(targetRisk) || targetRisk <= 0 || targetRisk > 300)) {
      return "目标风险必须大于 0% 且不超过 300%";
    }
    for (const item of positions) {
      const draft = assetConstraints[item.asset_id];
      if (!draft || (!draft.frozen && draft.min === "" && draft.max === "")) continue;
      const lower = draft.min === "" ? minWeight : Number(draft.min);
      const upper = draft.max === "" ? maxWeight : Number(draft.max);
      if (!Number.isFinite(lower) || !Number.isFinite(upper) || lower < 0 || upper > 100 || lower > upper) {
        return `${item.name} 的单资产权重范围无效`;
      }
      if (draft.frozen) {
        const frozen = Number(draft.frozenWeight);
        if (!Number.isFinite(frozen) || frozen < lower || frozen > upper) {
          return `${item.name} 的冻结权重必须位于其最小与最大权重之间`;
        }
      }
    }
    return validateBlViews();
  };

  const blViewPayload = () => activeBlViews.map(({ item, draft }) => ({
    asset_id: item.asset_id,
    expected_return: Number(draft.expected) / 100,
    confidence: Number(draft.confidence) / 100,
  }));

  const selectPortfolio = (portfolio: Portfolio) => {
    reset();
    onPortfolioSelect(portfolio);
    setSaveMessage(null);
  };

  const submit = () => {
    const validationError = validateForm();
    if (validationError) {
      setLocalError(validationError);
      return;
    }
    setLocalError(null);
    void run(() => api.runOptimization({
      positions, start_date: startDate, end_date: endDate, initial_capital: 100000, rebalance: "QUARTERLY",
      benchmark_id: benchmark, risk_free_rate: riskFree / 100, fees: { enabled: false, commission_bps: 2.5, stamp_duty_bps: 5, slippage_bps: 0 },
      family, objective, return_estimator: returnEstimator, risk_estimator: riskEstimator, ema_span: 500, exp_cov_span: 180,
      training_years: Number(trainingYears),
      optimization_date: analysisMode === "IN_SAMPLE" ? null : (optimizationDate || null),
      analysis_mode: analysisMode as "OUT_OF_SAMPLE" | "IN_SAMPLE", reoptimize,
      target_return: needsTargetReturn ? targetReturn / 100 : null, target_risk: needsTargetRisk ? targetRisk / 100 : null,
      risk_aversion: riskAversion, tail_confidence: confidence / 100,
      global_min_weight: minWeight / 100, global_max_weight: maxWeight / 100,
      constraints: supportsConstraints ? positions.flatMap((item) => {
        const draft = assetConstraints[item.asset_id];
        if (!draft || (!draft.frozen && draft.min === "" && draft.max === "")) return [];
        return [{
          asset_id: item.asset_id,
          min_weight: draft.min === "" ? null : Number(draft.min) / 100,
          max_weight: draft.max === "" ? null : Number(draft.max) / 100,
          frozen_weight: draft.frozen ? Number(draft.frozenWeight) / 100 : null,
        }];
      }) : [],
      drop_correlated: dropCorrelated, hrp_linkage: hrpLinkage, bl_prior: blPrior,
      bl_views: family === "BLACK_LITTERMAN" ? blViewPayload() : [],
      secondary: { l2_gamma: supportsSecondary ? l2 : 0, turnover_penalty: supportsSecondary ? turnover / 10000 : 0 },
    }));
  };

  const save = async () => {
    if (!job?.id || !job.result || saving) return;
    setSaving(true);
    try {
      const portfolio = await api.saveOptimization(job.id, `${portfolioName} · 优化`);
      onPortfolioSaved(portfolio);
      setSaveMessage("优化组合已保存到组合库");
    } catch (reason) { setSaveMessage(reason instanceof Error ? reason.message : "保存失败"); }
    finally { setSaving(false); }
  };

  return (
    <div className="workspace-grid optimization-grid">
      <aside className="settings-panel">
        <div className="settings-title"><h1>组合优化</h1></div>
        <section className="backtest-portfolio-picker optimization-portfolio-picker" aria-label="选择优化组合">
          <header><span className="field-label">优化组合</span><small>{portfolios.length} 个已保存</small></header>
          {portfolios.length ? <div className="backtest-portfolio-list">
            {portfolios.map((portfolio) => <button key={portfolio.id} className={portfolio.id === activePortfolioId ? "active" : ""} aria-pressed={portfolio.id === activePortfolioId} onClick={() => selectPortfolio(portfolio)}>
              <span><strong>{portfolio.name}</strong><small>{portfolio.positions.length} 项资产</small></span>
              {portfolio.id === activePortfolioId && <Check size={15} />}
            </button>)}
          </div> : <div className="portfolio-picker-empty"><strong>{portfolioName}</strong><span>{positions.length ? `${positions.length} 项未保存资产` : "请先在组合页保存配置"}</span></div>}
        </section>
        <SelectField label="策略族" value={family} onChange={setFamily} options={familyOptions} />
        <SelectField label="优化目标" value={objective} onChange={setObjective} options={objectiveMap[family]} />
        {(needsTargetReturn || needsTargetRisk) && <label className="field"><span>{needsTargetReturn ? "目标年化收益" : "目标风险上限"}</span><div className="suffix-input"><input type="number" step="0.5" value={needsTargetReturn ? targetReturn : targetRisk} onChange={(event) => needsTargetReturn ? setTargetReturn(Number(event.target.value)) : setTargetRisk(Number(event.target.value))} /><span>%</span></div></label>}
        {objective === "MAX_QUADRATIC_UTILITY" && <label className="field"><span>风险厌恶系数</span><input type="number" min="0.1" step="0.5" value={riskAversion} onChange={(event) => setRiskAversion(Number(event.target.value))} /></label>}
        {isTail && <label className="field"><span>尾部置信度</span><div className="suffix-input"><input type="number" min="90" max="99" value={confidence} onChange={(event) => setConfidence(Number(event.target.value))} /><span>%</span></div></label>}
        {family === "HRP" && <SelectField label="聚类方法" value={hrpLinkage} onChange={setHrpLinkage} options={[{ value: "single", label: "单链" }, { value: "complete", label: "全链" }, { value: "average", label: "平均链" }]} />}
        <div className="setting-divider" />
        <div className="field-grid two">
          <label className="field"><span>分析开始</span><DateField ariaLabel="分析开始" value={startDate} onChange={setStartDate} /></label>
          <label className="field"><span>分析结束</span><DateField ariaLabel="分析结束" value={endDate} onChange={setEndDate} /></label>
        </div>
        <label className="field"><span>首次优化日期</span><DateField ariaLabel="首次优化日期" value={optimizationDate} onChange={setOptimizationDate} /></label>
        <SelectField label="数据使用模式" value={analysisMode} onChange={setAnalysisMode} options={[
          { value: "OUT_OF_SAMPLE", label: "样本外（推荐）" },
          { value: "IN_SAMPLE", label: "样本内（仅研究，可能过拟合）" },
        ]} />
        <div className="field-grid two">
          <SelectField label="训练窗口" value={trainingYears} onChange={setTrainingYears} options={[{ value: "1", label: "1年" }, { value: "3", label: "3年" }, { value: "5", label: "5年" }]} />
          <SelectField label="滚动再优化" value={reoptimize} onChange={setReoptimize} options={[{ value: "ONCE", label: "仅一次" }, { value: "QUARTERLY", label: "每季度" }, { value: "YEARLY", label: "每年" }]} />
        </div>
        <SelectField label="业绩基准" value={benchmark} onChange={setBenchmark} options={[{ value: "INDEX:000300", label: "沪深300" }, { value: "INDEX:000905", label: "中证500" }, { value: "INDEX:000852", label: "中证1000" }, { value: "INDEX:399006", label: "创业板指" }]} />
        <div className="setting-divider" />
        <SwitchField checked={advanced} onChange={setAdvanced} label="高级模型设置" />
        {advanced && <div className="advanced-settings">
          {family !== "HRP" && <SelectField label="预期收益模型" value={returnEstimator} onChange={setReturnEstimator} options={[{ value: "HISTORICAL_MEAN", label: "历史几何均值" }, { value: "EMA", label: "EMA历史收益" }, { value: "CAPM", label: "CAPM" }]} />}
          {usesCovariance && <SelectField label="风险模型" value={riskEstimator} onChange={setRiskEstimator} options={[{ value: "LW_VARIANCE", label: "Ledoit-Wolf 恒定方差" }, { value: "LW_FACTOR", label: "Ledoit-Wolf 单因子" }, { value: "LW_CORRELATION", label: "Ledoit-Wolf 恒定相关" }, { value: "ORACLE", label: "Oracle Approximating" }, { value: "EXPONENTIAL", label: "指数加权协方差" }, { value: "SEMICOVARIANCE", label: "半协方差" }, { value: "SAMPLE", label: "样本协方差" }]} />}
          <label className="field"><span>年化无风险利率</span><div className="suffix-input"><input type="number" step="0.1" value={riskFree} onChange={(event) => setRiskFree(Number(event.target.value))} /><span>%</span></div></label>
          {supportsSecondary && <div className="field-grid two"><label className="field"><span>L2 分散化</span><input type="number" min="0" step="0.1" value={l2} onChange={(event) => setL2(Number(event.target.value))} /></label><label className="field"><span>换手惩罚 bp</span><input type="number" min="0" step="1" value={turnover} onChange={(event) => setTurnover(Number(event.target.value))} /></label></div>}
        </div>}
        {supportsConstraints && <>
          <div className="field-grid two"><label className="field"><span>单项最小权重</span><div className="suffix-input"><input type="number" value={minWeight} onChange={(event) => setMinWeight(Number(event.target.value))} /><span>%</span></div></label><label className="field"><span>单项最大权重</span><div className="suffix-input"><input type="number" value={maxWeight} onChange={(event) => setMaxWeight(Number(event.target.value))} /><span>%</span></div></label></div>
          <div className="asset-constraints">
            <span className="field-label">单资产约束</span>
            {positions.map((item) => {
              const draft = assetConstraints[item.asset_id] || { min: "", max: "", frozen: false, frozenWeight: (item.weight * 100).toFixed(1) };
              return <div className="constraint-row" key={item.asset_id}>
                <strong title={item.name}>{item.name}</strong>
                <label title="最小权重"><input type="number" min="0" max="100" placeholder="最小" value={draft.min} onChange={(event) => updateConstraint(item.asset_id, { min: event.target.value })} /><span>%</span></label>
                <label title="最大权重"><input type="number" min="0" max="100" placeholder="最大" value={draft.max} onChange={(event) => updateConstraint(item.asset_id, { max: event.target.value })} /><span>%</span></label>
                <label className="freeze-check"><input type="checkbox" checked={draft.frozen} onChange={(event) => updateConstraint(item.asset_id, { frozen: event.target.checked })} />冻结</label>
                {draft.frozen && <label className="frozen-weight"><input type="number" min="0" max="100" value={draft.frozenWeight} onChange={(event) => updateConstraint(item.asset_id, { frozenWeight: event.target.value })} /><span>%</span></label>}
              </div>;
            })}
          </div>
          {family !== "HRP" && <SwitchField checked={dropCorrelated} onChange={setDropCorrelated} label="剔除高度相关资产" detail="相关系数超过 0.95" />}
        </>}
        {family === "BLACK_LITTERMAN" && <div className="bl-views">
          <SelectField label="先验模型" value={blPrior} onChange={setBlPrior} options={[{ value: "market", label: "市场隐含先验" }, { value: "equal", label: "等权先验" }, { value: "estimator", label: "收益模型先验" }]} />
          <div className="bl-summary">
            <div><span className="field-label">资产观点</span><strong>{activeBlViews.length}/{positions.length} 已启用</strong></div>
            <button type="button" className="secondary-button" onClick={() => setBlDialogOpen(true)}><Pencil size={14} />输入观点</button>
          </div>
          {activeBlViews.length ? <div className="bl-active-list">
            {activeBlViews.map(({ item, draft }) => <span key={item.asset_id}>{item.name} {draft.expected}% / {draft.confidence}%</span>)}
          </div> : <p className="muted compact">启用至少一个资产观点后，Black-Litterman 才会融合主观收益判断。</p>}
        </div>}
        {estimatedLoad && <div className="inline-message warning">资产数或尾部模型窗口较大，计算可能需要较长时间。</div>}
        <div className="run-actions">
        <button className="run-button" onClick={submit} disabled={positions.length < 2 || ["PENDING", "RUNNING"].includes(job?.status || "")}><Play size={17} fill="currentColor" />开始优化</button>
        {(["PENDING", "RUNNING"].includes(job?.status || "")) && <button type="button" className="secondary-button" onClick={() => void cancel()}>取消任务</button>}
        {(localError || error) && <div className="inline-message error" role="alert">{localError || error}</div>}
        </div>
      </aside>
      {family === "BLACK_LITTERMAN" && blDialogOpen && <div className="modal-backdrop">
        <div ref={dialogRef} className="bl-dialog" role="dialog" aria-modal="true" aria-labelledby="bl-dialog-title" tabIndex={-1}>
          <header>
            <div><span className="eyebrow">Black-Litterman</span><h3 id="bl-dialog-title">观点输入</h3></div>
            <button type="button" className="icon-button" aria-label="关闭观点输入" onClick={() => setBlDialogOpen(false)}><X size={16} /></button>
          </header>
          <div className="bl-dialog-actions">
            <button type="button" onClick={() => setAllBlViewsEnabled(true)}>启用全部</button>
            <button type="button" onClick={() => setAllBlViewsEnabled(false)}>清空观点</button>
          </div>
          <div className="bl-dialog-table">
            <div className="bl-dialog-head"><span>资产</span><span>预期年化收益</span><span>置信度</span></div>
            {positions.map((item) => {
              const draft = blViews[item.asset_id] || { enabled: false, expected: "8", confidence: "60" };
              return <div className="bl-dialog-row" key={item.asset_id}>
                <label className="bl-enable"><input type="checkbox" aria-label={`启用${item.name}观点`} checked={draft.enabled} onChange={(event) => updateBlView(item.asset_id, { enabled: event.target.checked })} /><span title={item.name}>{item.name}</span><small>{item.code}</small></label>
                <label><input type="number" aria-label={`${item.name}预期年化收益`} step="0.5" min="-100" max="300" value={draft.expected} disabled={!draft.enabled} onChange={(event) => updateBlView(item.asset_id, { expected: event.target.value })} /><span>%</span></label>
                <label><input type="number" aria-label={`${item.name}置信度`} step="1" min="1" max="100" value={draft.confidence} disabled={!draft.enabled} onChange={(event) => updateBlView(item.asset_id, { confidence: event.target.value })} /><span>%</span></label>
              </div>;
            })}
          </div>
          <footer>
            <span>{activeBlViews.length ? `${activeBlViews.length} 条观点将用于本次优化` : "还没有启用观点"}</span>
            <button type="button" className="primary-button" onClick={() => setBlDialogOpen(false)}>应用观点</button>
          </footer>
        </div>
      </div>}
      <main className="analysis-pane">
        {job && (job.status === "PENDING" || job.status === "RUNNING") && <JobProgress progress={job.progress} message={job.message} />}
        {job?.status === 'COMPLETED' && job.result ? <OptimizationResults result={job.result} positions={positions} onSave={save} saving={saving} /> :
          !job && (positions.length >= 2 ? <PositionPreview name={portfolioName} positions={positions}
            detail={`以当前权重为对照，使用${familyOptions.find(item => item.value === family)?.label}策略，目标为${objectiveMap[family].find(item => item.value === objective)?.label ?? objectiveMap[family][0].label}。`}/> :
            <EmptyState icon={<SlidersHorizontal size={28}/>} title="选择优化策略" detail="至少添加两项资产，再配置目标和训练窗口"/>)}
        {saveMessage && <div role={saveMessage.includes("已保存") ? "status" : "alert"} className={saveMessage.includes("已保存") ? "toast success" : "toast error"}>{saveMessage}</div>}
      </main>
    </div>
  );
}
