# 配置研究室

面向 A 股、ETF 和 LOF 的本地资产配置、组合回测与多策略优化工具。

V1 面向 PC 桌面浏览器，包含组合管理、周期调仓回测、滚动样本外分析，以及均值-方差、半方差、CVaR、CDaR、HRP、CLA、Black-Litterman 和指数跟踪八类优化策略。

## 结果可信度约定

- 优化默认使用样本外分析；如果未填写首次优化日期，会按“分析开始日期 + 训练窗口”自动推导样本外起点。
- 样本内分析必须显式选择，并在结果中显示可能过拟合的风险提示。
- 回测会报告行情缺失、前值填充天数和数据质量警告，不再把缺失行情静默视为完全正常的数据。
- 优化结果包含训练区间、评估区间和警告信息；页面可直接导出结果 JSON 和净值 CSV。
- 任务失败不会在 API 中暴露本地路径；进程重启时未完成任务会标记为 `ABANDONED`，需要重新提交。
- 优化日期必须在分析区间内，且必须保留样本外评估区间；非法日期在请求校验阶段返回 422。
- 行情收盘价必须为有限正数；调仓目标权重必须非负、有限且合计大于 0。
- HRP 当前不支持全局权重上下限、单资产约束或冻结权重，提交这些约束会返回 `UNSUPPORTED_CONSTRAINT`，不会静默忽略。
- 保存优化结果时会过滤极小权重并重新归一化；没有有效权重时返回 `EMPTY_OPTIMIZATION_RESULT`。
- 更新组合必须携带 `expected_version`，并发修改或组合已删除时返回 409。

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
make coverage
make smoke
make verify
cd frontend && npm run test:e2e
```

`make verify` 会依次运行前后端覆盖率、生产构建、FastAPI 静态托管 smoke、Playwright E2E、后端编译检查和 `git diff --check`。

首次运行端到端测试前执行 `cd frontend && npx playwright install chromium`。

## 生产运行

```bash
make build
make serve
```

生产构建后由 FastAPI 在 http://localhost:8000 同时提供页面与 API。

`make smoke` 会使用临时数据目录验证生产静态首页、静态资源、SPA 深链接和路径穿越防护，不访问真实行情源。

若数据页提示同步失败，网络恢复后点击“同步资产”即可重试，已有组合、行情缓存和分析记录不会丢失。

## 可选安全配置

默认配置面向本机使用。部署到其他环境时，可通过环境变量设置：

```bash
PORTFOLIO_API_KEY=your-secret-key      # 设置后所有 /api 请求（健康检查除外）需要 X-API-Key
PORTFOLIO_CORS_ORIGINS=http://your-web-origin
PORTFOLIO_MAX_PENDING_JOBS=20
```

行情缓存写入采用原子替换，并在同目录生成 `.meta.json` 记录数据源、复权方式和抓取时间。
