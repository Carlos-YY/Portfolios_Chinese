import { expect, test } from '@playwright/test';

test.beforeEach(async ({ page }) => {
  await page.route('**/api/**', route => route.fulfill({json:route.request().url().endsWith('/status') ? {assets:0} : []}));
  await page.goto('/#lab');
  await expect(page.getByRole('heading', {name:'组合实验室'})).toBeVisible();
});

test('从入场窗口调整持仓，比较同月差额并恢复', async ({ page }) => {
  await page.getByRole('button', {name:'分散低波'}).click();
  await page.getByRole('button', {name:'定位最差格'}).click();
  await expect(page.locator('.entry-detail canvas')).toBeVisible();
  await page.getByRole('button', {name:'去拆解持仓'}).click();
  await expect(page.getByText('所选入场窗口')).toBeVisible();
  await page.getByRole('button', {name:'查看完整历史'}).click();
  await page.getByRole('button', {name:'部分替换'}).click();
  await page.getByRole('button', {name:'应用新权重到入场实验'}).click();
  await expect(page.getByText('正在验证调整方案')).toBeVisible();
  await expect(page.getByText(/次改善，/)).toBeVisible();
  await page.getByRole('button', {name:'恢复原配置'}).click();
  await expect(page.getByText('正在验证调整方案')).toHaveCount(0);
});

test('移动端盲测调仓、持有、揭晓、再玩', async ({ page }) => {
  await page.setViewportSize({width:390,height:844});
  const button = (name: string) => page.getByRole('button', {name, exact:true});
  await button('盲测时光机').click();
  await button('开始盲测').click();
  await button('减半').click();
  await button('确认调仓').click();
  await expect(page.getByText('第 2 / 6 月')).toBeVisible();
  await button('持仓拆解台').click();
  await button('盲测时光机').click();
  for (let i = 0; i < 5; i++) await button('继续持有').click();
  await expect(page.getByText('决策回顾')).toBeVisible();
  await expect(page.getByText('现金择时')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(391);
  await button('去拆解持仓').click();
  await expect(page.getByText('本局盲测区间')).toBeVisible();
  await button('盲测时光机').click();
  await button('再来一局').click();
  await expect(button('开始盲测')).toBeVisible();
});
