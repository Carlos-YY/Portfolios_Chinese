import type { Asset, Job, Portfolio, Position } from "./types";

async function request<T>(path: string, options?: RequestInit): Promise<T> {
  const response = await fetch(path, {
    ...options,
    headers: { "Content-Type": "application/json", ...(options?.headers || {}) },
  });
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    const detail = body?.detail;
    const message = Array.isArray(detail) ? detail.map((item) => item.msg).join("；") : detail;
    throw new Error(message || `请求失败 (${response.status})`);
  }
  if (response.status === 204) return undefined as T;
  return response.json() as Promise<T>;
}

export const api = {
  status: () => request<{ assets: number; refresh_job?: Job }>("/api/status"),
  assets: (query: string) => request<Asset[]>(`/api/assets?query=${encodeURIComponent(query)}&limit=30`),
  refreshAssets: () => request<{ job_id: string }>("/api/assets/refresh", { method: "POST" }),
  portfolios: () => request<Portfolio[]>("/api/portfolios"),
  createPortfolio: (name: string, positions: Position[]) =>
    request<Portfolio>("/api/portfolios", { method: "POST", body: JSON.stringify({ name, positions }) }),
  updatePortfolio: (id: string, name: string, positions: Position[]) =>
    request<Portfolio>(`/api/portfolios/${id}`, { method: "PUT", body: JSON.stringify({ name, positions }) }),
  deletePortfolio: (id: string) => request<void>(`/api/portfolios/${id}`, { method: "DELETE" }),
  runBacktest: (payload: unknown) => request<{ job_id: string }>("/api/backtests", { method: "POST", body: JSON.stringify(payload) }),
  runOptimization: (payload: unknown) => request<{ job_id: string }>("/api/optimizations", { method: "POST", body: JSON.stringify(payload) }),
  job: <T>(id: string) => request<Job<T>>(`/api/jobs/${id}`),
  saveOptimization: (id: string, name: string) =>
    request<Portfolio>(`/api/optimizations/${id}/save`, { method: "POST", body: JSON.stringify({ name }) }),
  runs: () => request<Array<{ id: string; job_id: string; kind: string; title: string; summary: Record<string, number>; created_at: string }>>("/api/runs"),
};

