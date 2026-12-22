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
    await page.getByRole("option", { name: query === "000001" ? /平安银行/ : /沪深300ETF/ }).click();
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

test('定投摘要、买入日圆点与明细使用同一笔实际成交', async ({page}) => {
  await mockApi(page);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.route('**/api/portfolios', route => route.fulfill({json:[{id:'saved',name:'测试组合',positions}]}));
  const date = dates[22];
  const result = {...backtest(), total_contributed: 11000, terminal_value: 12300, net_profit: 1300,
    investment_return: 1300 / 11000, contribution_count: 1,
    contribution_events: [{date, scheduled_dates: [date], amount:1000, cumulative_contributed:11000, account_value:11660, fee:0}]};
  await page.route('**/api/backtests', route => route.fulfill({json:{job_id:'recurring'}}));
  await page.route('**/api/jobs/recurring**', route => route.fulfill({json:{status:'COMPLETED',result}}));
  await page.goto('/');
  await page.getByRole('button',{name:'回测',exact:true}).click();
  await page.getByRole('switch',{name:'定投计划'}).click();
  await page.getByLabel('初始资金').fill('10000');
  await page.getByLabel('首次定投日期').fill(date);
  await page.getByRole('button',{name:'运行回测'}).click();
  await expect(page.getByLabel('定投摘要')).toContainText('¥1,300');
  const chart = page.locator('.chart').first();
  await chart.scrollIntoViewIfNeeded();
  // This installment is exactly halfway along the time axis, between the two grid margins.
  const width = await chart.evaluate(el => el.clientWidth);
  await chart.hover({position:{x:56+(width-80)/2, y:130}});
  await expect(chart).toContainText('定投买入');
  await expect(chart).toContainText('¥1,000');
  await page.getByText('定投明细').click();
  await expect(page.locator('.purchase-ledger tbody')).toContainText(date);
});

test("PC 首屏没有横向溢出", async ({ page }) => {
  await mockApi(page);
  await page.goto("/");
  const dimensions = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth }));
  expect(dimensions.scroll).toBeLessThanOrEqual(dimensions.client + 1);
  await expect(page.getByRole("button", { name: "组合", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "数据", exact: true })).toBeVisible();
});

test('权重联动、快捷搜索与双主题保留编辑状态', async ({page}) => {
  await mockApi(page);
  await page.goto('/');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await page.getByRole('button', {name: '沪深300 ETF'}).click();
  await page.getByRole('option', {name: /沪深300ETF/}).click();
  await page.getByLabel('搜索资产').fill('000001');
  await page.getByRole('option', {name: /平安银行/}).click();
  await page.getByLabel('目标权重').first().fill('35');
  await expect(page.locator('.weight-total')).toContainText('85.0%');
  await expect(page.getByRole('button', {name:'保存', exact:true})).toBeDisabled();
  await page.getByRole('button', {name:'切换到浅色模式'}).click();
  await expect(page.locator('.ring-label')).toContainText('85%');
  await page.getByTitle('收起侧栏').click();
  await page.getByRole('button', {name:'等权分配'}).click();
  await expect(page.getByLabel('目标权重').first()).toHaveValue('50.0');
  await page.keyboard.press('Control+k');
  const quick = page.getByLabel('搜索组合或工具');
  await expect(quick).toBeFocused();
  await quick.fill('历史');
  await quick.press('Enter');
  await expect(page.locator('.position-preview')).toContainText('50,000.00');
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
});

test('窄屏可切换组合、打开日期选择器及查看实验图表', async ({page}) => {
  await mockApi(page);
  await page.route('**/api/portfolios', r => r.fulfill({json:[{id:'p1',name:'双资产',positions}]}));
  await page.emulateMedia({reducedMotion:'reduce'});
  await page.goto('/');
  await page.setViewportSize({width: 390, height: 844});
  await page.getByRole('button', {name:'双资产 2 项资产'}).click();
  await page.getByRole('button', {name:'组合回测'}).click();
  await page.getByLabel('开始日期').click();
  await expect(page.getByRole('dialog', {name:'开始日期选择器'})).toBeVisible();
  await page.keyboard.press('Escape');
  await page.getByRole('button',{name:'实验室',exact:true}).click();
  await page.getByRole('button',{name:'切换数据'}).click();
  await expect(page.getByLabel('实验组合')).toBeVisible();
  await page.getByRole('button',{name:'收起设置'}).click();
  await expect(page.locator('.entry-detail canvas')).toBeVisible();
  await page.setViewportSize({width: 320, height: 740});
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
});
