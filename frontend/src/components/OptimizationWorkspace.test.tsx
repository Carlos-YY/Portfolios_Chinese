import { fireEvent, render, screen } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import type { Portfolio } from "../types";
import { OptimizationWorkspace } from "./OptimizationWorkspace";

const portfolios: Portfolio[] = [
  {
    id: "portfolio-1",
    name: "稳健配置",
    positions: [{ asset_id: "ETF:510300", code: "510300", name: "沪深300ETF", asset_type: "ETF", weight: 1 }],
    created_at: "2026-07-28T00:00:00Z",
    updated_at: "2026-07-28T00:00:00Z",
  },
  {
    id: "portfolio-2",
    name: "成长配置",
    positions: [
      { asset_id: "ETF:159995", code: "159995", name: "芯片ETF", asset_type: "ETF", weight: 0.6 },
      { asset_id: "ETF:560390", code: "560390", name: "电网设备ETF", asset_type: "ETF", weight: 0.4 },
    ],
    created_at: "2026-07-28T00:00:00Z",
    updated_at: "2026-07-28T00:00:00Z",
  },
];

test("switches the portfolio from the optimization quick list", () => {
  const onPortfolioSelect = vi.fn();
  render(
    <OptimizationWorkspace
      positions={portfolios[0].positions}
      portfolioName={portfolios[0].name}
      portfolios={portfolios}
      activePortfolioId={portfolios[0].id}
      onPortfolioSelect={onPortfolioSelect}
      onPortfolioSaved={() => undefined}
    />,
  );

  expect(screen.getByRole("button", { name: "稳健配置 1 项资产" })).toHaveAttribute("aria-pressed", "true");
  fireEvent.click(screen.getByRole("button", { name: "成长配置 2 项资产" }));
  expect(onPortfolioSelect).toHaveBeenCalledWith(portfolios[1]);
});
