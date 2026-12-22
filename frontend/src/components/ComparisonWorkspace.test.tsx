import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import { vi } from "vitest";
import { api } from "../api";
import type { Portfolio } from "../types";
import { ComparisonWorkspace } from "./ComparisonWorkspace";

const portfolios: Portfolio[] = [
  { id: "one", name: "稳健配置", positions: [{ asset_id: "a", code: "a", name: "资产 A", asset_type: "ETF", weight: 1 }], created_at: "", updated_at: "" },
  { id: "two", name: "成长配置", positions: [{ asset_id: "b", code: "b", name: "资产 B", asset_type: "ETF", weight: 1 }], created_at: "", updated_at: "" },
  { id: "three", name: "平衡配置", positions: [{ asset_id: "c", code: "c", name: "资产 C", asset_type: "ETF", weight: 1 }], created_at: "", updated_at: "" },
];

afterEach(() => cleanup());

test("allows selecting saved portfolios for comparison", () => {
  render(<ComparisonWorkspace portfolios={portfolios} />);
  expect(screen.getByRole("button", { name: /稳健配置 1 项资产/ })).toHaveAttribute("aria-pressed", "true");
  expect(screen.getByRole("button", { name: /成长配置 1 项资产/ })).toHaveAttribute("aria-pressed", "true");
  fireEvent.click(screen.getByRole("button", { name: /平衡配置 1 项资产/ }));
  expect(screen.getByRole("button", { name: /平衡配置 1 项资产/ })).toHaveAttribute("aria-pressed", "true");
});

test("requires at least two portfolios before submitting", () => {
  render(<ComparisonWorkspace portfolios={portfolios.slice(0, 1)} />);
  expect(screen.getByRole("button", { name: /提交比较/ })).toBeDisabled();
});

test("renders complete comparison chart and metric rows after a run", async () => {
  vi.spyOn(api, "comparePortfolios").mockResolvedValue({ job_id: "comparison-1" });
  vi.spyOn(api, "job").mockResolvedValue({ id: "comparison-1", kind: "COMPARISON", status: "COMPLETED", progress: 100, result: {
    effective_start: "2021-01-01", effective_end: "2025-01-01", benchmark_id: "INDEX:000300", portfolios: [
      { name: "稳健配置", metrics: { total_return: .2, cagr: .05, volatility: .1, sharpe: .5, sortino: .7, calmar: .4, max_drawdown: -.12 }, performance: [{date:"2021-01-01", portfolio:1, benchmark:1}, {date:"2025-01-01", portfolio:1.2, benchmark:1.1}] },
      { name: "成长配置", metrics: { total_return: .5, cagr: .1, volatility: .2, sharpe: .6, sortino: .8, calmar: .5, max_drawdown: -.2 }, performance: [{date:"2021-01-01", portfolio:1, benchmark:1}, {date:"2025-01-01", portfolio:1.5, benchmark:1.1}] },
    ],
  }, created_at: "", updated_at: "" });
  render(<ComparisonWorkspace portfolios={portfolios} />);
  fireEvent.click(screen.getByRole("button", {name: /提交比较/}));
  expect(await screen.findByText("完整收益轨迹")).toBeInTheDocument();
  expect(screen.getByText("年化波动")).toBeInTheDocument();
  expect(screen.getAllByText("稳健配置", {exact: true}).length).toBeGreaterThan(0);
  expect(screen.getByText("组合选择")).toBeInTheDocument();
});
