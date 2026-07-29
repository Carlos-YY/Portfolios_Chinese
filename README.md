# 配置研究室

面向 A 股、ETF 和 LOF 的本地资产配置、组合回测与多策略优化工具。

V1 面向 PC 桌面浏览器，包含组合管理、周期调仓回测、滚动样本外分析，以及均值-方差、半方差、CVaR、CDaR、HRP、CLA、Black-Litterman 和指数跟踪八类优化策略。

## 本地开发

```bash
make install
make dev
```

- 前端：http://localhost:5173
- 后端 API：http://localhost:8000/docs

首次启动会在后台通过 AKShare 同步当前上市资产。A 股主数据和全部历史行情优先使用腾讯，腾讯不可用时回退新浪；AKShare 没有腾讯基金列表接口，因此 ETF/LOF 主数据直接使用新浪。历史行情按需下载并缓存在 `backend/data/prices/tencent_sina`。

## 测试

```bash
make test
cd frontend && npm run test:e2e
```

首次运行端到端测试前执行 `cd frontend && npx playwright install chromium`。

## 生产运行

```bash
make build
make serve
```

生产构建后由 FastAPI 在 http://localhost:8000 同时提供页面与 API。

若数据页提示同步失败，网络恢复后点击“同步资产”即可重试，已有组合、行情缓存和分析记录不会丢失。
