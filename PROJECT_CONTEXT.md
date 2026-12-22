# 配置研究室项目速览

这个文件用于让新的 Codex 对话快速理解本项目。需要接手开发时，优先阅读本文件，再按需打开对应源码。

## 一句话概况

配置研究室是一个面向 A 股、ETF、LOF 的本地资产配置、组合回测和多策略优化工具。当前版本面向 PC 桌面浏览器，也做了移动端响应式适配。

## 技术栈

- 后端：FastAPI、Pydantic、SQLite、pandas、numpy、AKShare、PyPortfolioOpt、uvicorn。
- 前端：React 19、TypeScript、Vite、Tailwind CSS 4、Radix UI、lucide-react、ECharts。
- 测试：pytest、Vitest、Testing Library、Playwright。
- 本地数据：SQLite 数据库、Parquet 行情缓存、JSON 分析结果。

## 本地运行

项目根目录：包含 `Makefile` 的目录。

常用命令：

```bash
make install
make dev
make test
make build
make serve
```

- `make dev` 同时启动后端和前端。
- 开发前端地址：http://localhost:5173
- 后端 API 文档：http://localhost:8000/docs
- `make serve` 用 FastAPI 在 http://localhost:8000 同时提供生产构建页面和 API。
- 端到端测试：`cd frontend && npm run test:e2e`
- 首次运行端到端测试前需要：`cd frontend && npx playwright install chromium`

## 目录地图

```text
.
├── README.md
├── PROJECT_CONTEXT.md
├── Makefile
├── backend
│   ├── pyproject.toml
│   ├── app
│   │   ├── main.py              # FastAPI 入口、API 路由、静态前端托管
│   │   ├── config.py            # PORTFOLIO_ 环境配置和数据目录
│   │   ├── database.py          # SQLite schema、资产/组合/job/run 存取
│   │   ├── schemas.py           # API 请求/响应模型和校验
│   │   └── services
│   │       ├── data_service.py  # 资产同步、行情下载、Parquet 缓存
│   │       ├── backtest.py      # 回测引擎和指标计算
│   │       ├── optimizer.py     # 八类优化策略和样本内/样本外分析
│   │       └── jobs.py          # 后台任务执行、进度、结果落盘
│   ├── tests                    # 后端单元/API 测试
│   └── data                     # 本地运行数据，不是纯源码
│       ├── portfolio.db         # SQLite 数据库
│       ├── prices               # 历史行情 Parquet 缓存
│       └── results              # job 结果 JSON
└── frontend
    ├── package.json
    ├── vite.config.ts
    ├── playwright.config.ts
    ├── src
    │   ├── App.tsx              # 单页应用总状态和四个页面入口
    │   ├── api.ts               # 前端 API client
    │   ├── types.ts             # 前端类型
    │   ├── hooks.ts             # job 轮询 Hook
    │   ├── styles.css           # 全局样式和响应式布局
    │   └── components
    │       ├── PortfolioEditor.tsx
    │       ├── BacktestWorkspace.tsx
    │       ├── OptimizationWorkspace.tsx
    │       ├── Charts.tsx
    │       └── ui.tsx
    └── e2e
        └── app.spec.ts          # 端到端流程测试
```

## 产品功能

应用左侧有五个主工作区：

- 实验室：`frontend/src/lab/Lab.tsx` 接入模拟、CSV 和组合行情，串联入场窗口、盲测、拆解与方案复核。`POST /api/lab` 创建 LAB 任务，由 `backend/app/services/lab.py` 对齐真实报价。`frontend/build-offline.mjs` 可生成独立单文件版。

- 组合：搜索 A 股/ETF/LOF，创建、保存、加载、删除组合，维护目标权重。
- 回测：选择组合、日期、初始资金、调仓频率、基准、无风险利率和交易摩擦，运行历史回测。
- 优化：在已有组合基础上运行多策略优化，支持样本内或样本外滚动再优化，并可把优化权重保存成新组合。
- 数据：查看资产同步状态、手动同步资产、打开最近回测/优化记录。

## 后端结构和数据流

后端入口是 `backend/app/main.py`。模块加载时会创建：

- `settings`：来自 `backend/app/config.py`，支持 `PORTFOLIO_` 前缀环境变量。
- `database`：SQLite 数据库封装。
- `market_data`：资产和行情数据服务。
- `optimizer`：组合优化服务。
- `jobs`：后台任务管理器。

启动生命周期中，如果 `auto_refresh_assets=True` 且数据库没有非指数资产，会自动提交一个 `ASSET_REFRESH` 后台任务同步资产。

主要 API：

- `GET /api/health`：健康检查和资产数量。
- `GET /api/status`：资产数量和最近资产同步任务。
- `GET /api/assets`：按代码前缀或名称搜索资产。
- `POST /api/assets/refresh`：提交资产同步任务。
- `GET/POST/PUT/DELETE /api/portfolios`：组合 CRUD。
- `POST /api/backtests`：提交回测任务。
- `GET /api/optimizer/options`：返回策略族和目标映射。
- `POST /api/optimizations`：提交优化任务。
- `POST /api/optimizations/{job_id}/save`：把完成的优化结果保存为新组合。
- `GET /api/jobs/{job_id}`：查询任务状态和结果。
- `GET /api/runs`：最近回测/优化记录。

长耗时工作都通过 `JobManager` 异步执行：

1. API 创建 job，状态为 `PENDING`。
2. 线程池执行实际任务，期间写入进度和消息。
3. 完成后结果保存到 `backend/data/results/{job_id}.json`。
4. 回测和优化任务会额外写入 `analysis_runs`，供数据页展示历史记录。

## 本地数据约定

SQLite 表：

- `assets`：资产主数据，包含 A 股、ETF、LOF 和内置指数。
- `portfolios`：组合名称和 positions JSON。
- `jobs`：后台任务状态、请求、结果路径。
- `analysis_runs`：已完成回测/优化的摘要和结果路径。

行情和资产来源：

- 资产主数据通过 AKShare 同步。
- A 股主数据优先腾讯，失败回退新浪。
- ETF/LOF 主数据使用新浪，因为 AKShare 没有腾讯基金列表接口。
- 历史行情优先腾讯，失败回退新浪。
- 历史行情按需下载并缓存到 `backend/data/prices/tencent_sina/{asset_type}/{code}.parquet`。

内置指数资产在数据库初始化时写入：

- `INDEX:000300` 沪深300
- `INDEX:000001` 上证指数
- `INDEX:000905` 中证500
- `INDEX:000852` 中证1000
- `INDEX:399006` 创业板指

## 回测逻辑

回测核心在 `backend/app/services/backtest.py`。

输入包括价格矩阵、基准价格、目标权重、资产类型和 `BacktestConfig`。回测会：

- 对齐所有资产和基准的共同交易日期。
- 按调仓频率执行目标权重再平衡。
- 可选计入佣金、印花税和滑点。
- 股票卖出才计入印花税。
- 记录净值、回撤、滚动波动/Sharpe、配置漂移、收益贡献、相关性、月度和年度收益。

输出的核心指标包括：

- 累计收益
- 年化收益
- 年化波动
- Sharpe
- Sortino
- Calmar
- 最大回撤
- 换手
- 费用

## 优化逻辑

优化核心在 `backend/app/services/optimizer.py`，主要基于 PyPortfolioOpt。

支持的策略族：

- `MEAN_VARIANCE`：均值-方差
- `SEMIVARIANCE`：均值-半方差
- `CVAR`：均值-CVaR
- `CDAR`：均值-CDaR
- `HRP`：层次风险平价
- `CLA`：临界线算法
- `BLACK_LITTERMAN`：Black-Litterman
- `TRACKING_ERROR`：指数跟踪

重要能力：

- 收益估计：历史均值、EMA、CAPM。
- 风险估计：样本协方差、半协方差、指数加权、Ledoit-Wolf 系列、Oracle Approximating。
- 权重约束：全局最小/最大、单资产最小/最大、冻结权重；HRP 暂不支持这些约束，提交非默认约束会返回 `UNSUPPORTED_CONSTRAINT`。
- 可选剔除高度相关资产，阈值为绝对相关系数 0.95。
- 二级目标：L2 分散化、换手惩罚；部分策略/目标不支持。
- Black-Litterman 支持市场隐含、等权、收益模型三类先验，以及资产观点和置信度。
- 优化默认是样本外分析；未填写首次优化日期时，会按分析开始日期加训练窗口自动推导样本外起点。样本内分析必须显式设置 `analysis_mode=IN_SAMPLE`，结果会给出过拟合警告。
- 样本外日期必须位于分析开始和结束日期之间；训练窗口必须早于分析结束日期，且必须保留最少样本外交易日。
- 样本外模式可按季度或年度滚动再优化，并把优化权重作为调度表交给回测引擎。
- 优化结果新增 `data_use`（训练/评估区间和日期推导方式）与 `warnings`；回测结果新增 `data_quality`（缺失天数、覆盖率和警告）。

优化结果会同时包含：

- 最新优化权重。
- 预期收益/风险/比率。
- 被相关性过滤剔除的资产。
- CLA 有效前沿。
- HRP 聚类树。
- Black-Litterman 先验/后验收益。
- 原组合回测、优化组合回测、指标改善。
- 历史优化窗口的权重。

## 前端结构

前端入口是 `frontend/src/App.tsx`。它维护全局页面、当前组合、已保存组合、资产数量、刷新任务、历史记录，以及重新打开历史 job 的状态。

关键组件：

- `PortfolioEditor.tsx`：资产搜索、添加/删除资产、等权、权重编辑、组合保存/更新/删除。
- `BacktestWorkspace.tsx`：回测参数表单、选择保存组合、提交回测 job、展示回测结果。
- `OptimizationWorkspace.tsx`：优化策略和高级参数表单、约束、Black-Litterman 观点、提交优化 job、保存优化组合。
- `Charts.tsx`：所有 ECharts 图表和结果展示区。
- `ui.tsx`：Select、Switch、空状态、job 进度等通用小组件。
- `hooks.ts`：`useJobRunner` 封装 job 提交后的轮询逻辑。
- `api.ts`：统一封装 fetch，错误信息从 FastAPI `detail` 中提取。

前端页面默认直接请求相对路径 `/api/...`。开发时由 Vite 页面访问后端；生产构建后由 FastAPI 托管 `frontend/dist`。

## 测试入口

后端测试：

- `backend/tests/test_database.py`：数据库初始化、组合存取、资产搜索等。
- `backend/tests/test_data_service.py`：行情标准化、缓存、数据服务行为。
- `backend/tests/test_backtest.py`：回测指标、费用影响。
- `backend/tests/test_optimizer.py`：八类优化策略是否返回有效权重。
- `backend/tests/test_api.py`：组合 CRUD、异步回测 job、API 校验。
- `backend/tests/test_jobs.py`：任务失败信息脱敏和重启后中断任务恢复。

前端测试：

- `frontend/src/components/*.test.tsx`：组合、回测、优化组件交互。
- `frontend/e2e/app.spec.ts`：模拟 API，覆盖创建组合、优化错误恢复、保存优化结果，以及 PC 首屏横向溢出检查。

常用验证：

```bash
make test
cd frontend && npm run test:e2e
```

## 常见改动入口

- 改 API 合同或校验：先看 `backend/app/schemas.py`，再改 `backend/app/main.py` 和 `frontend/src/types.ts`。
- 改数据同步或行情源：`backend/app/services/data_service.py`。
- 改回测指标、费用、调仓逻辑：`backend/app/services/backtest.py`。
- 改优化策略、约束、样本外流程：`backend/app/services/optimizer.py`。
- 改后台任务、进度、结果保存：`backend/app/services/jobs.py`。
- 改组合编辑体验：`frontend/src/components/PortfolioEditor.tsx`。
- 改回测参数或结果页：`frontend/src/components/BacktestWorkspace.tsx` 和 `frontend/src/components/Charts.tsx`。
- 改优化参数或结果页：`frontend/src/components/OptimizationWorkspace.tsx` 和 `frontend/src/components/Charts.tsx`。
- 改整体布局、配色、响应式：`frontend/src/styles.css`。
- 改前后端字段类型：同步修改 `backend/app/schemas.py`、`frontend/src/types.ts`、相关测试。

## 开发注意事项

- 项目当前目录是 Git 仓库；改动前仍应先查看 `git status`，不要覆盖已有未提交修改。
- `backend/data` 是本地运行状态，包含数据库、行情缓存和分析结果；通常不要把它当作源码重构目标。
- `frontend/node_modules` 和 `.venv` 是依赖目录，阅读项目时应跳过。
- 组合权重在后端强校验，合计必须接近 100%。
- 回测和优化任务是异步的，前端必须通过 `/api/jobs/{job_id}` 轮询结果。
- 轮询时可以传 `include_result=false` 只取状态，任务完成后再读取完整结果；任务支持取消，进程重启后旧任务会变为 `ABANDONED`。
- 优化器对数据量和约束可行性敏感，新增策略或约束时要补后端测试。
- 涉及真实行情下载的逻辑依赖外部网络和数据源可用性；测试里通常使用 mock 或合成数据。
- FastAPI 只有在 `frontend/dist` 存在时才会托管前端静态文件；生产运行前先 `make build`。
- 后端测试通过 `PYTHONPATH=backend` 运行，`make test` 已包含该设置。
- 行情缓存写入是原子的，并附带 `.meta.json` 元数据；损坏缓存会自动隔离并重建。
- 组合更新必须携带 `expected_version`，前端使用当前版本提交；并发更新返回 409，不得通过 PUT 复活已删除组合。
- 后台任务状态更新使用条件状态转换（CAS）；取消后不得被覆盖为完成，队列上限检查在提交锁内完成。
- `make verify` 运行覆盖率、构建、生产静态托管 smoke、E2E、编译检查和 diff 检查；前端覆盖率依赖 `@vitest/coverage-v8`。
