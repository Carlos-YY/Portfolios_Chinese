# 下一轮项目修复与验收执行指令

> 用途：将本文件全文复制给代码代理或开发助手，执行上一轮审查后剩余的高优先级修复。
>
> 目标：先消除约束失效、任务状态竞态和量化数据完整性风险，再补齐真实 API 验收、覆盖率和工程化流程。除非明确要求，不要扩展新的优化策略或连接真实券商。

---

## 一、角色与执行原则

你是一名资深 Python/FastAPI、React/TypeScript、SQLite 和量化研究工程师。

必须遵守：

1. 先阅读本文件、`IMPROVEMENT_EXECUTION_PROMPT.md`、`README.md`、`PROJECT_CONTEXT.md` 和当前源码，再开始修改。
2. 修改前先检查 `git status --short`，不得覆盖用户已有未提交修改。
3. 当前工作树可能包含上一轮改动；不要回滚、删除或重写无关改动。
4. 每完成一个阶段都运行对应测试，失败时先定位原因，不得跳过测试。
5. 所有量化逻辑修改必须增加合成数据测试。
6. 所有 API 变更必须同步更新 schema、前端类型、API client、测试和文档。
7. 不得静默忽略用户提交的约束；不支持的能力必须明确返回 422 和稳定错误码。
8. 不得删除真实数据库、行情缓存、分析结果或密钥。
9. 不得连接真实券商或提交真实交易。
10. 最终必须报告实际修改、测试结果、剩余风险和未完成项，不得把建议写成已完成事实。

---

## 二、阶段 0：建立审查基线

### 0.1 检查工作树和结构

```bash
pwd
ls -la
git status --short
find backend/app backend/tests frontend/src frontend/e2e -maxdepth 4 -type f | sort
```

### 0.2 运行基线验证

```bash
make test
cd frontend && npm run build
cd frontend && npm run test:e2e
PYTHONPATH=backend .venv/bin/python -m compileall -q backend/app
```

记录：

- 测试通过数量；
- 构建警告；
- E2E 是否使用 mock API；
- 是否存在环境依赖问题；
- 当前未提交文件列表。

---

# 三、P0：修复约束失效和量化正确性

## 3.1 HRP 不支持约束时必须显式拒绝

重点文件：

- `backend/app/schemas.py`
- `backend/app/services/optimizer.py`
- `backend/tests/test_optimizer.py`

当前风险：HRP 分支直接使用 `(0, 1)` 权重边界并调用 `HRPOpt`，会静默忽略：

- `global_min_weight`
- `global_max_weight`
- `AssetConstraint.min_weight`
- `AssetConstraint.max_weight`
- `frozen_weight`

### 实施要求

在 schema 或优化入口增加校验：当 `family == HRP` 且满足任意条件时，返回明确的 422 业务错误：

- `global_min_weight != 0`
- `global_max_weight != 1`
- `constraints` 非空

错误码建议：

```json
{
  "code": "UNSUPPORTED_CONSTRAINT",
  "message": "HRP 当前不支持权重上下限或冻结约束，请清除约束或切换其他策略。"
}
```

不要为了通过测试而删除约束字段，也不要在 HRP 结果后静默修正权重。

### 必须新增测试

- HRP 默认约束可以运行；
- HRP 设置全局最小权重返回 422；
- HRP 设置全局最大权重返回 422；
- HRP 设置冻结权重返回 422；
- HRP 设置单资产约束返回 422；
- 其他策略仍按约束运行。

验收标准：任何被 API 接受的约束，必须实际执行；不支持的约束必须明确拒绝。

---

## 3.2 修复保存优化结果后的权重归一化

重点文件：

- `backend/app/main.py`
- `backend/tests/test_api.py`

当前风险：保存优化结果时过滤 `weight <= 1e-6` 后没有重新归一化，可能导致组合权重合计小于 1，从而保存失败。

### 实施要求

1. 过滤无效权重后计算总和；
2. 总和小于或等于 0 时返回 422；
3. 其余权重重新归一化到 1；
4. 处理浮点误差；
5. 返回稳定错误码，例如 `EMPTY_OPTIMIZATION_RESULT`。

### 必须新增测试

- 多个极小权重过滤后仍能成功保存；
- 所有权重都接近 0 时返回 422；
- 保存成功后权重和约等于 1；
- 优化结果中包含未知资产时不会产生幽灵资产。

---

## 3.3 增加优化日期和样本外边界校验

重点文件：

- `backend/app/schemas.py`
- `backend/app/services/optimizer.py`
- `backend/tests/test_optimizer.py`

### 实施要求

对 `analysis_mode=OUT_OF_SAMPLE`：

1. `optimization_date` 如果填写，必须满足：
   - `start_date < optimization_date < end_date`；
2. 未填写时，自动推导的训练终点必须早于 `end_date`；
3. 必须保留最少样本外交易日，例如至少 3 个交易日；
4. 训练窗口必须有足够交易日；
5. 错误在请求校验阶段或任务开始前尽早返回；
6. 错误消息必须说明应如何修改日期。

示例错误码：

- `INVALID_OPTIMIZATION_DATE`
- `INSUFFICIENT_OUT_OF_SAMPLE_DATA`
- `INSUFFICIENT_TRAINING_DATA`

### 必须新增测试

- 优化日期等于开始日期；
- 优化日期晚于结束日期；
- 训练窗口覆盖到结束日期；
- 样本外只有 1～2 个交易日；
- 合法日期能够正常运行。

---

## 3.4 拒绝无效价格和无效调仓权重

重点文件：

- `backend/app/services/data_service.py`
- `backend/app/services/backtest.py`
- `backend/tests/test_data_service.py`
- `backend/tests/test_backtest.py`

### 行情数据要求

标准化行情时：

- `close` 必须是有限数；
- `close` 必须大于 0；
- 对非法价格返回可读的业务错误或质量警告；
- 不要让 `inf`/`NaN` 进入回测核心。

### 回测要求

对以下情况直接抛出 `BacktestError`：

- 价格包含 NaN 或无穷值；
- 价格小于等于 0；
- 调仓目标权重包含 NaN/inf；
- 调仓目标权重出现负数；
- 调仓目标权重总和小于或等于 0。

不要依赖 `_json_number()` 把错误值静默转换为 0。重要指标如果确实无法计算，应返回 `null`、状态字段或明确错误。

### 必须新增测试

- close 为 0；
- close 为负数；
- close 为 NaN；
- close 为 inf；
- weight_schedule 权重和为 0；
- weight_schedule 权重包含 NaN；
- 合法价格和权重仍可回测。

---

# 四、P1：修复任务状态和并发竞态

## 4.1 任务取消必须使用原子状态转换

重点文件：

- `backend/app/database.py`
- `backend/app/services/jobs.py`
- `backend/app/main.py`
- `backend/tests/test_jobs.py`
- `backend/tests/test_api.py`

当前风险：`cancel()` 把任务写成 `CANCELLED` 后，worker 可能继续写 `COMPLETED` 并保存分析记录。

### 实施要求

建议增加：

- `cancel_requested` 字段；或
- 使用带状态条件的 SQL 更新。

状态转换必须满足：

```text
PENDING/RUNNING -> CANCELLED
PENDING/RUNNING -> COMPLETED
PENDING/RUNNING -> FAILED
```

但不能出现：

```text
CANCELLED -> COMPLETED
CANCELLED -> FAILED
COMPLETED -> CANCELLED
FAILED -> COMPLETED
```

### 推荐实现方式

所有终态更新使用条件 SQL：

```sql
UPDATE jobs
SET status = ?, progress = ?, message = ?, updated_at = ?
WHERE id = ? AND status IN ('PENDING', 'RUNNING')
```

worker 在以下节点检查取消状态：

1. 任务开始前；
2. 计算过程中；
3. 写结果前；
4. 写入 `COMPLETED` 前；
5. 保存 `analysis_runs` 前。

如果条件更新的 `rowcount == 0`，worker 不得继续保存 run。

### 必须新增测试

- PENDING 任务取消；
- RUNNING 任务取消；
- 计算完成瞬间取消；
- 重复取消；
- 取消后不得写 `analysis_runs`；
- 取消后不得被覆盖为 `COMPLETED`；
- 已完成任务取消返回 409。

---

## 4.2 任务队列上限检查必须原子化

重点文件：

- `backend/app/services/jobs.py`
- `backend/app/database.py`
- `backend/tests/test_jobs.py`

当前风险：`active_job_count()` 和 `create_job()` 分开执行，并发请求可能超过 `max_pending_jobs`。

### 实施要求

短期可在 `JobManager.submit()` 中使用提交锁；更推荐在数据库事务中完成：

```text
BEGIN IMMEDIATE
检查 PENDING/RUNNING 数量
如果达到上限则回滚并返回队列已满
否则插入新任务
COMMIT
```

### 必须新增测试

- 队列达到上限时返回 429；
- 多线程同时提交时不超过上限；
- 一个任务结束后可以提交新任务；
- 取消任务后队列计数正确释放。

---

## 4.3 防止 PUT 并发复活已删除组合

重点文件：

- `backend/app/main.py`
- `backend/app/database.py`
- `backend/app/schemas.py`
- `backend/tests/test_api.py`

### 实施要求

1. 更新接口必须强制携带 `expected_version`；
2. `PUT` 只能更新已有记录，不能在找不到时 INSERT；
3. 使用单条带版本条件的 UPDATE；
4. `rowcount == 0` 时返回 404 或 409；
5. 删除和更新并发时不得重新创建已删除组合。

### 必须新增测试

- 正确版本更新成功；
- 旧版本返回 409；
- 组合删除后 PUT 不会复活；
- 缺少 `expected_version` 时返回 422 或明确拒绝。

---

# 五、P1：统一错误响应和敏感信息处理

重点文件：

- `backend/app/services/jobs.py`
- `backend/app/main.py`
- `backend/app/schemas.py`
- `frontend/src/api.ts`

当前错误脱敏只覆盖部分 `/Users/...` 路径，不足以作为安全边界。

### 实施要求

区分两类错误：

#### 业务错误

可以返回稳定、可读的错误信息，例如：

- 权重约束不可行；
- 日期范围无效；
- 样本外数据不足；
- 数据不可用；
- 任务队列已满。

#### 系统错误

API 只返回稳定错误，不返回：

- 本地绝对路径；
- traceback；
- 供应商 URL 及响应原文；
- token、密钥或请求头；
- 第三方库内部异常细节。

建议格式：

```json
{
  "code": "INTERNAL_ERROR",
  "message": "任务执行失败，请查看服务日志",
  "request_id": "..."
}
```

详细异常只写受控日志。

### 必须新增测试

- `/Users/...` 路径不泄露；
- `/home/...` 路径不泄露；
- Windows 风格路径不泄露；
- 供应商异常 URL 不直接返回；
- 业务错误仍保留可操作提示；
- 前端可以根据 `code` 显示稳定提示。

---

# 六、P1：补齐真实 API 和生产运行验收

## 6.1 API TestClient 覆盖

重点文件：

- `backend/tests/test_api.py`

至少新增：

- API Key 缺失返回 401；
- API Key 正确时请求成功；
- CORS 允许和拒绝场景；
- `include_result=false` 不返回完整结果；
- 任务不存在返回 404；
- 任务取消成功和重复取消 409；
- 队列满返回 429；
- 组合版本冲突返回 409；
- 保存优化结果成功；
- 保存空优化结果返回 422；
- `/api/optimizer/options`；
- `/api/runs`；
- 资产同步失败；
- SPA 静态文件访问和路径穿越防护。

测试必须使用临时数据目录和 mock 数据源，不依赖真实外网。

## 6.2 生产静态托管 smoke test

当前 Playwright 只验证 Vite dev server，不能证明 FastAPI 生产托管可用。

新增独立 smoke 流程：

```bash
make build
make serve
```

验证：

- `/` 返回 `index.html`；
- `/assets/...` 正常加载；
- SPA 深链接回退到 `index.html`；
- `/api/health` 正常；
- API 和页面可同时访问；
- 静态文件 symlink 不可越界读取。

不要让 smoke test 访问真实 AKShare；使用临时数据和 mock。

## 6.3 E2E 扩展

保留现有 mock E2E，同时增加：

- 真实 FastAPI 静态托管 smoke；
- 任务取消；
- 历史 run 重开；
- API Key 失败提示；
- 移动端 viewport；
- 至少一个 Firefox 或 WebKit 项目。

---

# 七、P1：测试工程化与覆盖率

## 7.1 后端 coverage

确保可以运行：

```bash
PYTHONPATH=backend .venv/bin/python -m pytest backend/tests \
  --cov=backend/app --cov-report=term-missing --cov-fail-under=80
```

在 `pyproject.toml` 中配置：

- coverage source；
- term-missing；
- 最低覆盖率；
- 关键测试警告策略。

不要因为覆盖率门槛而删除或弱化测试。

## 7.2 前端 coverage

安装并锁定兼容版本：

```bash
cd frontend
npm install -D @vitest/coverage-v8
```

然后配置 `vitest.config.ts` 和 `package.json`，确保可以运行：

```bash
npm run test -- --run --coverage
```

优先补充：

- `useJobRunner` 轮询、取消、旧响应隔离；
- `api.ts` HTTP 错误、超时和 abort；
- App hydration 竞态；
- Backtest/Optimization 表单校验；
- 图表导出；
- 数据页和历史记录；
- 移动端布局基础行为。

## 7.3 统一 verify 命令

新增 `make verify`，至少执行：

```text
后端 pytest + coverage
前端 Vitest + coverage
前端 build
Playwright E2E
backend compileall
git diff --check
```

如果某项需要额外环境，必须明确失败原因，不得自动跳过并声称通过。

---

# 八、P2：工程化和性能优化

## 8.1 修复可复现安装

重点文件：

- `Makefile`
- `README.md`
- `backend/pyproject.toml`
- `frontend/package.json`

要求：

1. 不要硬编码 `/opt/homebrew/bin/python3.12`；
2. 检查当前 Python 版本是否满足 `>=3.12,<3.14`；
3. 明确 Node/npm 版本；
4. 有 `package-lock.json` 时使用 `npm ci`；
5. 记录依赖安装和构建命令；
6. 保留本地开发命令兼容性。

## 8.2 清理弃用警告

当前测试出现 Starlette/httpx 弃用警告。

要求：

- 选择兼容版本；或
- 修改测试客户端调用方式；
- 将关键弃用警告纳入 CI 预警；
- 不要简单屏蔽所有 warning。

## 8.3 拆分前端 bundle

当前生产 JS bundle 约 1.5 MB。

要求：

- ECharts 结果区动态 import；
- 图表按页面或 Tab 懒加载；
- 配置 Rollup manual chunks；
- 增加 bundle size budget；
- CI 超过预算时警告或失败；
- 记录拆分前后的 gzip 体积。

---

# 九、暂不实施的产品功能

在 P0/P1 完成之前，不要优先开发：

- 新的优化策略；
- 真实券商连接；
- 自动交易；
- 云端协作；
- 复杂账户体系；
- 付费服务集成。

后续阶段再规划：

1. Scenario 实验快照；
2. 多组合对比；
3. 压力测试；
4. 因子和风险归因；
5. HTML/PDF/Excel 报告；
6. A 股现实交易约束；
7. 再平衡工作台；
8. 组合版本历史和回滚。

---

# 十、最终验收标准

以下全部满足后，才能将本轮标记为完成：

- HRP 不再静默忽略约束；
- 优化结果保存后权重始终归一化；
- 样本外日期边界在请求阶段被校验；
- 无效价格和无效调仓权重无法进入回测；
- 任务取消不会被覆盖为完成；
- 队列上限在并发提交下仍然有效；
- PUT 不会复活已删除组合；
- 系统错误不泄露绝对路径和敏感细节；
- API 错误码和 404/409/422/429 行为有测试；
- FastAPI 生产静态托管有 smoke test；
- 前端 coverage 命令可以运行；
- `make verify` 可以运行；
- 生产 bundle 体积有记录或预算；
- 文档同步说明新的行为和限制。

---

# 十一、最终输出格式

完成后按以下格式报告：

## 已完成

按 P0/P1/P2 列出实际变更，并附文件路径和关键行号。

## 未完成

列出没有实施的项目、原因和风险。

## 测试结果

| 命令 | 结果 | 说明 |
|---|---|---|
| `make test` | PASS/FAIL | ... |
| `make verify` | PASS/FAIL | ... |
| `npm run build` | PASS/FAIL | ... |
| `npm run test:e2e` | PASS/FAIL | ... |
| `npm run test -- --run --coverage` | PASS/FAIL | ... |
| `compileall` | PASS/FAIL | ... |

## 量化口径

明确说明：

- 样本内/样本外规则；
- 训练和评估区间；
- 缺失行情处理；
- 价格有效性规则；
- 风险指标口径；
- 交易成本口径；
- 哪些约束已支持；
- 哪些约束仍不支持。

## 剩余风险

只报告经过验证仍存在的风险，不要把未测试的能力写成已完成。

---

## 执行起点

现在开始：先完成阶段 0 基线检查，然后按以下顺序实施：

1. HRP 约束显式拒绝；
2. 任务取消状态 CAS；
3. 优化结果归一化；
4. 日期、价格和调仓权重校验；
5. PUT update-only；
6. API/生产 smoke 测试；
7. coverage 和 `make verify`；
8. bundle 和安装流程优化。

每个阶段完成后运行测试并汇报。如果发现现有 API 合同与产品预期冲突，暂停并提出具体选择，不要静默改变行为。
