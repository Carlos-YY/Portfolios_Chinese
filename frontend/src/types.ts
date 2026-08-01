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
}

export interface Job<T = unknown> {
  id: string;
  kind: string;
  status: "PENDING" | "RUNNING" | "COMPLETED" | "FAILED";
  progress: number;
  message?: string;
  result?: T;
  request?: Record<string, unknown>;
  created_at: string;
  updated_at: string;
}
