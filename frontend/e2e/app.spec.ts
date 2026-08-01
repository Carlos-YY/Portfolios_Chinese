import { expect, test, type Page } from "@playwright/test";

const assets = [
  { id: "A_STOCK:000001", code: "000001", name: "平安银行", asset_type: "A_STOCK", exchange: "SZ" },
  { id: "ETF:510300", code: "510300", name: "沪深300ETF", asset_type: "ETF", exchange: "SH" },
];

const positions = assets.map((asset) => ({ ...asset, asset_id: asset.id, weight: 0.5 }));
const metrics = { total_return: 0.12, cagr: 0.1, volatility: 0.14, sharpe: 0.58, sortino: 0.9, calmar: 0.7, max_drawdown: -0.08, turnover: 0.3, fees: 0 };
const dates = Array.from({ length: 45 }, (_, index) => `2024-${String(Math.floor(index / 20) + 1).padStart(2, "0")}-${String(index % 20 + 1).padStart(2, "0")}`);

function backtest(multiplier = 1) {
  return {
    effective_start: dates[0], effective_end: dates.at(-1), metrics,
    benchmark_metrics: { ...metrics, cagr: 0.07 },
    performance: dates.map((date, index) => ({ date, portfolio: 1 + index * 0.003 * multiplier, benchmark: 1 + index * 0.002 })),
    drawdown: dates.map((date, index) => ({ date, drawdown: -Math.abs(Math.sin(index / 8)) * 0.05 })),
    rolling: dates.slice(20).map((date) => ({ date, volatility: 0.14, sharpe: 0.6 })),
    allocations: dates.map((date, index) => ({ date, "A_STOCK:000001": 0.5 + Math.sin(index / 9) * 0.05, "ETF:510300": 0.5 - Math.sin(index / 9) * 0.05 })),
    monthly_returns: [
      { date: "2024-02", return: 0.02 }, { date: "2024-03", return: -0.01 }, { date: "2024-04", return: 0.035 },
    ],
    yearly_returns: [{ year: 2024, return: 0.12 }],
    contributions: [{ asset_id: "A_STOCK:000001", contribution: 0.07 }, { asset_id: "ETF:510300", contribution: 0.05 }],
    correlation: { "A_STOCK:000001": { "A_STOCK:000001": 1, "ETF:510300": 0.62 }, "ETF:510300": { "A_STOCK:000001": 0.62, "ETF:510300": 1 } },
  };
}

const optimizationResult = {
  mode: "OUT_OF_SAMPLE", family: "BLACK_LITTERMAN", objective: "MAX_SHARPE",
  weights: { "A_STOCK:000001": 0.35, "ETF:510300": 0.65 },
  expected: { return: 0.11, risk: 0.13, ratio: 0.7 }, excluded: [],
  frontier: [{ risk: 0.11, return: 0.07 }, { risk: 0.13, return: 0.11 }, { risk: 0.17, return: 0.15 }], clusters: [],
  model_detail: { prior_mode: "equal", prior_returns: { "A_STOCK:000001": 0.05, "ETF:510300": 0.05 }, posterior_returns: { "A_STOCK:000001": 0.08, "ETF:510300": 0.1 }, views: { "A_STOCK:000001": 0.09 } },
  weight_history: [{ date: "2024-01-31", weights: { "A_STOCK:000001": 0.35, "ETF:510300": 0.65 } }],
  original: backtest(0.7), optimized: backtest(1), improvements: { cagr: 0.03, volatility: -0.01, sharpe: 0.2, sortino: 0.25, max_drawdown: 0.02 },
};

async function mockApi(page: Page) {
  let optimizationCalls = 0;
  await page.route("**/api/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.pathname === "/api/status") return route.fulfill({ json: { assets: 2 } });
    if (url.pathname === "/api/portfolios" && request.method() === "GET") return route.fulfill({ json: [] });
    if (url.pathname === "/api/runs") return route.fulfill({ json: [] });
    if (url.pathname === "/api/assets") return route.fulfill({ json: assets.filter((asset) => `${asset.code}${asset.name}`.includes(url.searchParams.get("query") || "")) });
    if (url.pathname === "/api/portfolios" && request.method() === "POST") return route.fulfill({ status: 201, json: { id: "portfolio-1", name: "我的配置组合", positions, created_at: new Date().toISOString(), updated_at: new Date().toISOString() } });
    if (url.pathname === "/api/optimizations") {
      optimizationCalls += 1;
      if (optimizationCalls === 1) return route.fulfill({ status: 422, json: { detail: "模拟求解失败，请调整约束" } });
      return route.fulfill({ status: 202, json: { job_id: "job-1" } });
    }
    if (url.pathname === "/api/jobs/job-1") return route.fulfill({ json: { id: "job-1", kind: "OPTIMIZATION", status: "COMPLETED", progress: 100, result: optimizationResult, created_at: new Date().toISOString(), updated_at: new Date().toISOString() } });
    if (url.pathname === "/api/optimizations/job-1/save") return route.fulfill({ status: 201, json: { id: "portfolio-2", name: "我的配置组合 · 优化", positions, created_at: new Date().toISOString(), updated_at: new Date().toISOString() } });
    return route.fulfill({ status: 404, json: { detail: "未模拟的接口" } });
  });
}

test("创建组合并完成多策略优化、错误恢复和保存", async ({ page }) => {
  await mockApi(page);
  await page.goto("/");
  for (const query of ["000001", "510300"]) {
    await page.getByLabel("搜索资产").fill(query);
    await page.getByRole("button", { name: query === "000001" ? /平安银行/ : /沪深300ETF/ }).click();
  }
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await expect(page.getByText("组合已保存")).toBeVisible();

  await page.getByRole("button", { name: "优化" }).click();
  await page.getByLabel("策略族").click();
  for (const label of ["均值-方差", "均值-半方差", "均值-CVaR", "均值-CDaR", "层次风险平价", "临界线算法", "Black-Litterman", "指数跟踪"]) {
    await expect(page.getByRole("option", { name: label })).toBeVisible();
  }
  await page.getByRole("option", { name: "Black-Litterman" }).click();
  await expect(page.getByText("资产观点", { exact: true })).toBeVisible();
  await expect(page.getByRole("dialog", { name: "观点输入" })).toBeVisible();
  await page.getByRole("button", { name: "应用观点" }).click();
  await page.getByRole("button", { name: "开始优化" }).click();
  await expect(page.getByText("Black-Litterman 至少需要启用一个资产观点")).toBeVisible();
  await page.getByRole("button", { name: "输入观点" }).click();
  await page.getByLabel("启用平安银行观点").check();
  await page.getByLabel("平安银行预期年化收益").fill("9");
  await page.getByLabel("平安银行置信度").fill("70");
  await page.getByRole("button", { name: "应用观点" }).click();
  await page.getByLabel("滚动再优化").click();
  await page.getByRole("option", { name: "每年" }).click();

  await page.getByRole("button", { name: "开始优化" }).click();
  await expect(page.getByText("模拟求解失败，请调整约束")).toBeVisible();
  await page.getByRole("button", { name: "开始优化" }).click();
  await expect(page.getByRole("heading", { name: "优化配置", exact: true })).toBeVisible();
  await expect(page.locator("canvas").first()).toBeVisible();
  const rendered = await page.locator("canvas").first().evaluate((canvas) => (canvas as HTMLCanvasElement).toDataURL().length);
  expect(rendered).toBeGreaterThan(1000);
  await page.getByRole("button", { name: "保存为新组合" }).click();
  await expect(page.getByText("优化组合已保存到组合库")).toBeVisible();
});

test("PC 首屏没有横向溢出", async ({ page }) => {
  await mockApi(page);
  await page.goto("/");
  const dimensions = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth }));
  expect(dimensions.scroll).toBeLessThanOrEqual(dimensions.client + 1);
  await expect(page.getByRole("button", { name: "组合", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "数据", exact: true })).toBeVisible();
});
