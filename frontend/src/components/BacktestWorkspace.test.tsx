import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { cleanup } from "@testing-library/react";
import type { Portfolio } from "../types";
import { BacktestWorkspace } from "./BacktestWorkspace";
import { api } from "../api";

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const portfolios: Portfolio[] = [
  {
    id: "portfolio-1", name: "稳健配置",
    positions: [{ asset_id: "ETF:510300", code: "510300", name: "沪深300ETF", asset_type: "ETF", weight: 1 }],
    created_at: "2026-07-28T00:00:00Z", updated_at: "2026-07-28T00:00:00Z",
  },
  {
    id: "portfolio-2", name: "成长配置",
    positions: [
      { asset_id: "ETF:159995", code: "159995", name: "芯片ETF", asset_type: "ETF", weight: 0.6 },
      { asset_id: "ETF:560390", code: "560390", name: "电网设备ETF", asset_type: "ETF", weight: 0.4 },
    ],
    created_at: "2026-07-28T00:00:00Z", updated_at: "2026-07-28T00:00:00Z",
  },
];

test("switches the portfolio from the backtest quick list", () => {
  const onPortfolioSelect = vi.fn();
  render(<BacktestWorkspace positions={portfolios[0].positions} portfolioName={portfolios[0].name} portfolios={portfolios} activePortfolioId={portfolios[0].id} onPortfolioSelect={onPortfolioSelect} />);

  expect(screen.getByRole("button", { name: "稳健配置 1 项资产" })).toHaveAttribute("aria-pressed", "true");
  fireEvent.click(screen.getByRole("button", { name: "成长配置 2 项资产" }));
  expect(onPortfolioSelect).toHaveBeenCalledWith(portfolios[1]);
});

test("submits recurring investment settings with the backtest request", () => {
  const onPortfolioSelect = vi.fn();
  const runBacktest = vi.spyOn(api, "runBacktest").mockResolvedValue({ job_id: "job-1" });
  render(<BacktestWorkspace positions={portfolios[0].positions} portfolioName={portfolios[0].name} portfolios={portfolios} activePortfolioId={portfolios[0].id} onPortfolioSelect={onPortfolioSelect} />);

  fireEvent.click(screen.getByRole("switch", { name: "定投计划" }));
  fireEvent.change(screen.getByLabelText('开始日期'), { target: { value: '2024-01-31' } });
  expect(screen.getByLabelText('首次定投日期')).toHaveValue('2024-01-31');
  fireEvent.change(screen.getByLabelText('初始资金'), {target: {value: '0'}});
  fireEvent.change(screen.getByLabelText('定投间隔'), {target: {value: '0'}});
  fireEvent.click(screen.getByRole('button', {name:'运行回测'}));
  expect(runBacktest).not.toHaveBeenCalled();
  fireEvent.change(screen.getByLabelText('定投间隔'), {target: {value: '2'}});
  fireEvent.change(screen.getByRole("spinbutton", { name: "每次定投金额" }), { target: { value: "2500" } });
  fireEvent.click(screen.getByRole("button", { name: "运行回测" }));

  expect(runBacktest).toHaveBeenCalledWith(expect.objectContaining({
    initial_capital: 0,
    recurring_investment: { enabled: true, amount: 2500, frequency: "MONTHLY", interval: 2, first_date: '2024-01-31' },
  }));
  runBacktest.mockRestore();
});

test('旧后端忽略定投时，不把普通回测展示为定投结果', async () => {
  vi.spyOn(api, 'runBacktest').mockResolvedValue({job_id: 'legacy'});
  vi.spyOn(api, 'job').mockResolvedValue({
    id: 'legacy', kind: 'BACKTEST', status: 'COMPLETED', progress: 100,
    request: {initial_capital: 100000}, result: {metrics: {total_return: .1008}}, created_at: '', updated_at: '',
  });
  render(<BacktestWorkspace positions={portfolios[0].positions} portfolioName={portfolios[0].name} portfolios={portfolios} activePortfolioId={portfolios[0].id} onPortfolioSelect={vi.fn()} />);
  fireEvent.click(screen.getByRole('switch', {name: '定投计划'}));
  fireEvent.click(screen.getByRole('button', {name: '运行回测'}));
  expect(await screen.findByRole('alert')).toHaveTextContent('未返回定投数据');
  expect(screen.queryByText('10.08%')).toBeNull();
});
