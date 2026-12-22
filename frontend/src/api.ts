import type {
  Asset, BacktestRequest, Job, OptimizationRequest, Portfolio, Position, RunSummary, PortfolioComparisonRequest, PortfolioComparisonResult,
} from "./types";

export class ApiError extends Error {
  status: number;
  code?: string;

  constructor(message: string, status: number, code?: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
  }
}

async function request<T>(path: string, options: RequestInit = {}, timeoutMs = 30_000): Promise<T> {
  const controller = new AbortController();
  let timedOut = false;
  const abortHandler = () => controller.abort();
  if (options.signal) {
    if (options.signal.aborted) controller.abort();
    else options.signal.addEventListener("abort", abortHandler, { once: true });
  }
  const timer = globalThis.setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  try {
    const response = await fetch(path, {
      ...options,
      signal: controller.signal,
      headers: { "Content-Type": "application/json", ...(options.headers || {}) },
    });
    if (!response.ok) {
      const body = await response.json().catch(() => null);
      const detail = body?.detail;
      const message = Array.isArray(detail) ? detail.map((item) => item.msg).join("；") : detail;
      throw new ApiError(message || `请求失败 (${response.status})`, response.status, body?.code);
    }
    if (response.status === 204) return undefined as T;
    return response.json() as Promise<T>;
  } catch (reason) {
    if (timedOut) throw new ApiError("请求超时，请稍后重试", 408, "TIMEOUT");
    if (reason instanceof Error && reason.name === "AbortError") throw reason;
    if (reason instanceof ApiError) throw reason;
    throw new ApiError(reason instanceof Error ? reason.message : "网络请求失败", 0, "NETWORK_ERROR");
  } finally {
    globalThis.clearTimeout(timer);
    options.signal?.removeEventListener("abort", abortHandler);
  }
}

export const api = {
  status: () => request<{ assets: number; refresh_job?: Job }>("/api/status"),
  assets: (query: string, signal?: AbortSignal) =>
    request<Asset[]>(`/api/assets?query=${encodeURIComponent(query)}&limit=30`, { signal }),
  refreshAssets: () => request<{ job_id: string }>("/api/assets/refresh", { method: "POST" }),
  portfolios: () => request<Portfolio[]>("/api/portfolios"),
  createPortfolio: (name: string, positions: Position[]) =>
    request<Portfolio>("/api/portfolios", { method: "POST", body: JSON.stringify({ name, positions }) }),
  updatePortfolio: (id: string, name: string, positions: Position[], expectedVersion: number) =>
    request<Portfolio>(`/api/portfolios/${id}`, {
      method: "PUT",
      body: JSON.stringify({ name, positions, expected_version: expectedVersion }),
    }),
  deletePortfolio: (id: string) => request<void>(`/api/portfolios/${id}`, { method: "DELETE" }),
  loadLab: (name: string, positions: Position[], start_date: string, end_date: string) =>
    request<{ job_id: string }>("/api/lab", { method: "POST", body: JSON.stringify({ name, positions, start_date, end_date }) }),
  runBacktest: (payload: BacktestRequest) =>
    request<{ job_id: string }>("/api/backtests", { method: "POST", body: JSON.stringify(payload) }),
  runOptimization: (payload: OptimizationRequest) =>
    request<{ job_id: string }>("/api/optimizations", { method: "POST", body: JSON.stringify(payload) }),
  comparePortfolios: (payload: PortfolioComparisonRequest) =>
    request<{ job_id: string }>("/api/comparisons", { method: "POST", body: JSON.stringify(payload) }),
  job: <T>(id: string, includeResult = true, signal?: AbortSignal) =>
    request<Job<T>>(`/api/jobs/${id}?include_result=${includeResult}`, { signal }),
  cancelJob: (id: string) => request<{ cancelled: boolean }>(`/api/jobs/${id}/cancel`, { method: "POST" }),
  saveOptimization: (id: string, name: string) =>
    request<Portfolio>(`/api/optimizations/${id}/save`, { method: "POST", body: JSON.stringify({ name }) }),
  runs: () => request<RunSummary[]>("/api/runs"),
};
