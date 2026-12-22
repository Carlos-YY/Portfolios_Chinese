export type AssetType = "A_STOCK" | "ETF" | "LOF" | "INDEX";

export interface Asset {
  id: string;
  code: string;
  name: string;
  asset_type: AssetType;
  exchange: string;
  market_cap?: number;
}

export interface Position {
  asset_id: string;
  code: string;
  name: string;
  asset_type: AssetType;
  weight: number;
}

export interface Portfolio {
  id: string;
  name: string;
  positions: Position[];
  version?: number;
  created_at: string;
  updated_at: string;
}

export interface Metrics {
  total_return: number;
  cagr: number;
  volatility: number;
  sharpe: number;
  sortino: number;
  calmar: number;
  max_drawdown: number;
  turnover?: number;
  fees?: number;
}

export interface BacktestResult {
  effective_start: string;
  effective_end: string;
  risk_free_rate?: number;
  metrics: Metrics;
  benchmark_metrics: Metrics;
  performance: Array<{ date: string; portfolio: number; benchmark: number }>;
  drawdown: Array<{ date: string; drawdown: number }>;
  rolling: Array<{ date: string; volatility: number; sharpe: number }>;
  allocations: Array<Record<string, number | string>>;
  monthly_returns: Array<{ date: string; return: number }>;
  yearly_returns: Array<{ year: number; return: number }>;
  contributions: Array<{ asset_id: string; contribution: number }>;
  correlation: Record<string, Record<string, number>>;
  data_quality?: {
    rows: number;
    assets: Record<string, { missing_days: number; coverage: number }>;
    warnings: string[];
  };
  warnings?: string[];
  drawdown_events?: DrawdownEvent[];
  benchmark_attribution?: BenchmarkAttribution;
  risk_contributions?: RiskContribution[];
  /** Optional details returned when recurring investment is enabled. */
  total_contributed?: number;
  terminal_value?: number;
  net_profit?: number;
  investment_return?: number;
  money_weighted_return?: number | null;
  contribution_count?: number;
  contribution_events?: Array<{
    date: string; scheduled_dates: string[]; amount: number; cumulative_contributed: number;
    nav_after: number; account_value: number; fee: number;
  }>;
}

export type RecurringInvestmentInterval = "DAILY" | "WEEKLY" | "MONTHLY" | "QUARTERLY" | "SEMIANNUAL" | "YEARLY";

export interface RecurringInvestmentRequest {
  enabled: boolean;
  amount: number;
  interval: number;
  frequency: RecurringInvestmentInterval;
  first_date: string;
}

export interface DrawdownEvent {
  peak_date: string;
  trough_date: string;
  recovery_date?: string | null;
  depth: number;
  days_to_trough?: number;
  days_to_recovery?: number | null;
  duration_days?: number;
  recovered?: boolean;
}

export interface BenchmarkAttribution {
  alpha: number;
  beta: number;
  r2: number;
  tracking_error: number;
  information_ratio: number;
  upside_capture: number;
  downside_capture: number;
}

export interface RiskContribution {
  asset_id: string;
  weight?: number;
  target_weight?: number;
  marginal_contribution?: number;
  contribution: number;
  contribution_pct?: number;
}

export interface PortfolioComparisonResult {
  effective_start: string;
  effective_end: string;
  benchmark_id: string;
  portfolios: Array<{
    name: string;
    metrics: Metrics;
    performance: Array<{ date: string; portfolio: number; benchmark: number }>;
  }>;
  warnings?: string[];
}

export interface PortfolioComparisonRequest {
  portfolios: Array<{ name: string; positions: Position[] }>;
  start_date: string;
  end_date: string;
  initial_capital?: number;
  rebalance?: string;
  benchmark_id: string;
  risk_free_rate?: number;
  fees?: FeeRequest;
}

export interface OptimizationResult {
  mode: "IN_SAMPLE" | "OUT_OF_SAMPLE";
  family: string;
  objective: string;
  weights: Record<string, number>;
  expected: { return: number | null; risk: number | null; ratio: number | null };
  excluded: Array<{ asset_id: string; kept_asset_id: string; correlation: number }>;
  frontier: Array<{ return: number; risk: number }>;
  clusters: number[][];
  model_detail: {
    prior_mode?: string;
    prior_returns?: Record<string, number>;
    posterior_returns?: Record<string, number>;
    views?: Record<string, number>;
    view_confidences?: Record<string, number>;
    tracking_error?: number;
  };
  weight_history: Array<{ date: string; weights: Record<string, number> }>;
  original: BacktestResult;
  optimized: BacktestResult;
  improvements: Record<string, number>;
  data_use?: {
    mode: string;
    date_source: string;
    training_start: string;
    training_end: string;
    evaluation_start: string;
    evaluation_end: string;
  };
  warnings?: string[];
}

export interface Job<T = unknown> {
  id: string;
  kind: string;
  status: "PENDING" | "RUNNING" | "COMPLETED" | "FAILED" | "CANCELLED" | "ABANDONED";
  progress: number;
  message?: string;
  result?: T;
  request?: Record<string, unknown>;
  created_at: string;
  updated_at: string;
}

export interface FeeRequest {
  enabled: boolean;
  commission_bps: number;
  stamp_duty_bps: number;
  slippage_bps: number;
}

export interface BacktestRequest {
  positions: Position[];
  start_date: string;
  end_date: string;
  initial_capital: number;
  rebalance: string;
  benchmark_id: string;
  risk_free_rate: number;
  fees: FeeRequest;
  recurring_investment?: RecurringInvestmentRequest | null;
}

export interface OptimizationRequest extends BacktestRequest {
  family: string;
  objective: string;
  return_estimator: string;
  risk_estimator: string;
  ema_span: number;
  exp_cov_span: number;
  training_years: number;
  optimization_date: string | null;
  reoptimize: string;
  analysis_mode?: "OUT_OF_SAMPLE" | "IN_SAMPLE";
  target_return: number | null;
  target_risk: number | null;
  risk_aversion: number;
  tail_confidence: number;
  global_min_weight: number;
  global_max_weight: number;
  constraints: Array<{
    asset_id: string;
    min_weight: number | null;
    max_weight: number | null;
    frozen_weight: number | null;
  }>;
  drop_correlated: boolean;
  hrp_linkage: string;
  bl_prior: string;
  bl_views: Array<{ asset_id: string; expected_return: number; confidence: number }>;
  secondary: { l2_gamma: number; turnover_penalty: number };
}

export interface RunSummary {
  id: string;
  job_id: string;
  kind: string;
  title: string;
  summary: Record<string, number>;
  created_at: string;
}
