from __future__ import annotations

from datetime import date, datetime
from enum import StrEnum
from typing import Any

from pydantic import BaseModel, Field, model_validator


class AssetType(StrEnum):
    A_STOCK = "A_STOCK"
    ETF = "ETF"
    LOF = "LOF"
    INDEX = "INDEX"


class RebalanceFrequency(StrEnum):
    NONE = "NONE"
    MONTHLY = "MONTHLY"
    QUARTERLY = "QUARTERLY"
    SEMIANNUAL = "SEMIANNUAL"
    YEARLY = "YEARLY"


class RecurringInvestmentFrequency(StrEnum):
    DAILY = "DAILY"
    WEEKLY = "WEEKLY"
    MONTHLY = "MONTHLY"
    QUARTERLY = "QUARTERLY"
    SEMIANNUAL = "SEMIANNUAL"
    YEARLY = "YEARLY"


class OptimizationMode(StrEnum):
    OUT_OF_SAMPLE = "OUT_OF_SAMPLE"
    IN_SAMPLE = "IN_SAMPLE"


class OptimizerFamily(StrEnum):
    MEAN_VARIANCE = "MEAN_VARIANCE"
    SEMIVARIANCE = "SEMIVARIANCE"
    CVAR = "CVAR"
    CDAR = "CDAR"
    HRP = "HRP"
    CLA = "CLA"
    BLACK_LITTERMAN = "BLACK_LITTERMAN"
    TRACKING_ERROR = "TRACKING_ERROR"


class OptimizationObjective(StrEnum):
    MAX_SHARPE = "MAX_SHARPE"
    MIN_VOLATILITY = "MIN_VOLATILITY"
    MAX_RETURN = "MAX_RETURN"
    TARGET_RETURN = "TARGET_RETURN"
    TARGET_RISK = "TARGET_RISK"
    MAX_QUADRATIC_UTILITY = "MAX_QUADRATIC_UTILITY"
    MIN_SEMIVARIANCE = "MIN_SEMIVARIANCE"
    TARGET_SEMIDEVIATION = "TARGET_SEMIDEVIATION"
    MIN_CVAR = "MIN_CVAR"
    TARGET_CVAR = "TARGET_CVAR"
    MIN_CDAR = "MIN_CDAR"
    TARGET_CDAR = "TARGET_CDAR"
    HRP = "HRP"
    MIN_TRACKING_ERROR = "MIN_TRACKING_ERROR"


class ReturnEstimator(StrEnum):
    HISTORICAL_MEAN = "HISTORICAL_MEAN"
    EMA = "EMA"
    CAPM = "CAPM"


class RiskEstimator(StrEnum):
    SAMPLE = "SAMPLE"
    SEMICOVARIANCE = "SEMICOVARIANCE"
    EXPONENTIAL = "EXPONENTIAL"
    LW_VARIANCE = "LW_VARIANCE"
    LW_FACTOR = "LW_FACTOR"
    LW_CORRELATION = "LW_CORRELATION"
    ORACLE = "ORACLE"


OPTIMIZER_OBJECTIVES: dict[OptimizerFamily, set[OptimizationObjective]] = {
    OptimizerFamily.MEAN_VARIANCE: {
        OptimizationObjective.MAX_SHARPE, OptimizationObjective.MIN_VOLATILITY,
        OptimizationObjective.MAX_RETURN, OptimizationObjective.TARGET_RETURN,
        OptimizationObjective.TARGET_RISK, OptimizationObjective.MAX_QUADRATIC_UTILITY,
    },
    OptimizerFamily.SEMIVARIANCE: {
        OptimizationObjective.MIN_SEMIVARIANCE, OptimizationObjective.TARGET_RETURN,
        OptimizationObjective.TARGET_SEMIDEVIATION, OptimizationObjective.MAX_QUADRATIC_UTILITY,
    },
    OptimizerFamily.CVAR: {
        OptimizationObjective.MIN_CVAR, OptimizationObjective.TARGET_RETURN, OptimizationObjective.TARGET_CVAR,
    },
    OptimizerFamily.CDAR: {
        OptimizationObjective.MIN_CDAR, OptimizationObjective.TARGET_RETURN, OptimizationObjective.TARGET_CDAR,
    },
    OptimizerFamily.HRP: {OptimizationObjective.HRP},
    OptimizerFamily.CLA: {OptimizationObjective.MAX_SHARPE, OptimizationObjective.MIN_VOLATILITY},
    OptimizerFamily.BLACK_LITTERMAN: {
        OptimizationObjective.MAX_SHARPE, OptimizationObjective.MIN_VOLATILITY,
        OptimizationObjective.TARGET_RETURN, OptimizationObjective.TARGET_RISK,
        OptimizationObjective.MAX_QUADRATIC_UTILITY,
    },
    OptimizerFamily.TRACKING_ERROR: {OptimizationObjective.MIN_TRACKING_ERROR},
}


class Asset(BaseModel):
    id: str
    code: str
    name: str
    asset_type: AssetType
    exchange: str
    market_cap: float | None = None
    active: bool = True
    updated_at: datetime | None = None


class PortfolioPosition(BaseModel):
    asset_id: str
    code: str | None = None
    name: str | None = None
    asset_type: AssetType | None = None
    weight: float = Field(ge=0, le=1)


class PortfolioCreate(BaseModel):
    name: str = Field(min_length=1, max_length=80)
    positions: list[PortfolioPosition] = Field(min_length=1, max_length=100)

    @model_validator(mode="after")
    def validate_weights(self) -> "PortfolioCreate":
        if abs(sum(item.weight for item in self.positions) - 1) > 1e-5:
            raise ValueError("组合权重合计必须为 100%")
        if len({item.asset_id for item in self.positions}) != len(self.positions):
            raise ValueError("组合中存在重复资产")
        return self


class Portfolio(PortfolioCreate):
    id: str
    version: int = 1
    created_at: datetime
    updated_at: datetime


class PortfolioUpdate(PortfolioCreate):
    expected_version: int = Field(ge=1)


class LabRequest(PortfolioCreate):
    positions: list[PortfolioPosition] = Field(min_length=1, max_length=30)
    start_date: date
    end_date: date

    @model_validator(mode="after")
    def validate_period(self) -> "LabRequest":
        if not date(1990, 1, 1) <= self.start_date < self.end_date <= date.today():
            raise ValueError("实验区间须在 1990 年至今天之间，且结束日期晚于开始日期")
        return self


class FeeConfig(BaseModel):
    enabled: bool = False
    commission_bps: float = Field(default=2.5, ge=0, le=100)
    stamp_duty_bps: float = Field(default=5.0, ge=0, le=100)
    slippage_bps: float = Field(default=0.0, ge=0, le=100)


class RecurringInvestmentConfig(BaseModel):
    """Optional cash contribution plan for a backtest."""

    enabled: bool = False
    amount: float = Field(default=0, ge=0, allow_inf_nan=False)
    interval: int = Field(default=1, ge=1, le=3650, strict=True)
    frequency: RecurringInvestmentFrequency = RecurringInvestmentFrequency.MONTHLY
    first_date: date | None = None

    @model_validator(mode="after")
    def validate_amount(self) -> "RecurringInvestmentConfig":
        if self.enabled and self.amount <= 0:
            raise ValueError("启用定投时金额必须大于 0")
        return self


class ComparisonPortfolio(BaseModel):
    """A portfolio snapshot supplied to the multi-portfolio comparison API."""
    name: str = Field(min_length=1, max_length=80)
    positions: list[PortfolioPosition] = Field(min_length=1, max_length=100)

    @model_validator(mode="after")
    def validate_weights(self) -> "ComparisonPortfolio":
        if abs(sum(item.weight for item in self.positions) - 1) > 1e-5:
            raise ValueError("组合权重合计必须为 100%")
        if len({item.asset_id for item in self.positions}) != len(self.positions):
            raise ValueError("组合中存在重复资产")
        return self


class ComparisonRequest(BaseModel):
    portfolios: list[ComparisonPortfolio] = Field(min_length=2, max_length=20)
    start_date: date
    end_date: date
    initial_capital: float = Field(default=100_000, gt=0)
    rebalance: RebalanceFrequency = RebalanceFrequency.QUARTERLY
    benchmark_id: str = "INDEX:000300"
    risk_free_rate: float = Field(default=0.02, ge=-0.2, le=1)
    fees: FeeConfig = Field(default_factory=FeeConfig)

    @model_validator(mode="after")
    def validate_period(self) -> "ComparisonRequest":
        if self.start_date >= self.end_date:
            raise ValueError("结束日期必须晚于开始日期")
        names = [portfolio.name for portfolio in self.portfolios]
        if len(set(names)) != len(names):
            raise ValueError("比较组合名称不能重复")
        return self


class BacktestRequest(BaseModel):
    positions: list[PortfolioPosition] = Field(min_length=1, max_length=100)
    start_date: date
    end_date: date
    initial_capital: float = Field(default=100_000, ge=0, allow_inf_nan=False)
    rebalance: RebalanceFrequency = RebalanceFrequency.QUARTERLY
    benchmark_id: str = "INDEX:000300"
    risk_free_rate: float = Field(default=0.02, ge=-0.2, le=1)
    fees: FeeConfig = Field(default_factory=FeeConfig)
    recurring_investment: RecurringInvestmentConfig | None = None

    @model_validator(mode="after")
    def validate_request(self) -> "BacktestRequest":
        if self.start_date >= self.end_date:
            raise ValueError("结束日期必须晚于开始日期")
        plan = self.recurring_investment
        if plan and plan.enabled:
            if plan.first_date and not self.start_date <= plan.first_date <= self.end_date:
                raise ValueError("首次定投日期必须在回测区间内")
        elif not self.initial_capital:
            raise ValueError("未开启定投时初始资金必须大于 0")
        if abs(sum(item.weight for item in self.positions) - 1) > 1e-5:
            raise ValueError("组合权重合计必须为 100%")
        if len({item.asset_id for item in self.positions}) != len(self.positions):
            raise ValueError("组合中存在重复资产")
        return self


class AssetConstraint(BaseModel):
    asset_id: str
    min_weight: float | None = Field(default=None, ge=0, le=1)
    max_weight: float | None = Field(default=None, ge=0, le=1)
    frozen_weight: float | None = Field(default=None, ge=0, le=1)


class BlackLittermanView(BaseModel):
    asset_id: str
    expected_return: float = Field(ge=-1, le=3)
    confidence: float = Field(gt=0, le=1)


class SecondaryObjectives(BaseModel):
    l2_gamma: float = Field(default=0, ge=0, le=100)
    turnover_penalty: float = Field(default=0, ge=0, le=1)


class OptimizationRequest(BacktestRequest):
    family: OptimizerFamily = OptimizerFamily.MEAN_VARIANCE
    objective: OptimizationObjective = OptimizationObjective.MAX_SHARPE
    return_estimator: ReturnEstimator = ReturnEstimator.HISTORICAL_MEAN
    risk_estimator: RiskEstimator = RiskEstimator.LW_VARIANCE
    ema_span: int = Field(default=500, ge=20, le=2000)
    exp_cov_span: int = Field(default=180, ge=20, le=2000)
    training_years: int = Field(default=3)
    optimization_date: date | None = None
    reoptimize: str = Field(default="ONCE", pattern="^(ONCE|QUARTERLY|YEARLY)$")
    analysis_mode: OptimizationMode = OptimizationMode.OUT_OF_SAMPLE
    target_return: float | None = Field(default=None, ge=-1, le=3)
    target_risk: float | None = Field(default=None, gt=0, le=3)
    risk_aversion: float = Field(default=1, gt=0, le=1000)
    tail_confidence: float = Field(default=0.95, ge=0.9, le=0.99)
    global_min_weight: float = Field(default=0, ge=0, le=1)
    global_max_weight: float = Field(default=1, ge=0, le=1)
    constraints: list[AssetConstraint] = Field(default_factory=list)
    drop_correlated: bool = False
    hrp_linkage: str = Field(default="single", pattern="^(single|complete|average)$")
    bl_views: list[BlackLittermanView] = Field(default_factory=list)
    bl_prior: str = Field(default="market", pattern="^(market|equal|estimator)$")
    secondary: SecondaryObjectives = Field(default_factory=SecondaryObjectives)

    @model_validator(mode="after")
    def validate_optimization(self) -> "OptimizationRequest":
        if self.recurring_investment and self.recurring_investment.enabled:
            raise ValueError("定投计划仅支持历史回测")
        if self.objective not in OPTIMIZER_OBJECTIVES[self.family]:
            raise ValueError("所选优化目标与策略族不兼容")
        if self.training_years not in {1, 3, 5}:
            raise ValueError("训练窗口只能为 1、3 或 5 年")
        if self.analysis_mode == OptimizationMode.OUT_OF_SAMPLE:
            if self.optimization_date is not None:
                if not (self.start_date < self.optimization_date < self.end_date):
                    raise ValueError("首次优化日期必须位于分析开始日期和结束日期之间")
            else:
                try:
                    derived = self.start_date.replace(year=self.start_date.year + self.training_years)
                except ValueError:
                    derived = date(self.start_date.year + self.training_years, 2, 28)
                if derived >= self.end_date:
                    raise ValueError("训练窗口必须早于分析结束日期，以保留样本外评估区间")
        if self.global_min_weight > self.global_max_weight:
            raise ValueError("全局最小权重不能大于最大权重")
        position_ids = {item.asset_id for item in self.positions}
        constraint_ids = [item.asset_id for item in self.constraints]
        if len(set(constraint_ids)) != len(constraint_ids):
            raise ValueError("单资产约束不能重复")
        for constraint in self.constraints:
            if constraint.asset_id not in position_ids:
                raise ValueError(f"约束资产 {constraint.asset_id} 不在当前组合中")
            lower = constraint.min_weight if constraint.min_weight is not None else self.global_min_weight
            upper = constraint.max_weight if constraint.max_weight is not None else self.global_max_weight
            if lower > upper:
                raise ValueError(f"{constraint.asset_id} 的最小权重大于最大权重")
            if constraint.frozen_weight is not None and not (lower - 1e-9 <= constraint.frozen_weight <= upper + 1e-9):
                raise ValueError(f"{constraint.asset_id} 的冻结权重必须位于最小与最大权重之间")
            if constraint.frozen_weight is not None and not (self.global_min_weight - 1e-9 <= constraint.frozen_weight <= self.global_max_weight + 1e-9):
                raise ValueError(f"{constraint.asset_id} 的冻结权重必须位于全局权重范围内")
        if self.family == OptimizerFamily.BLACK_LITTERMAN:
            if not self.bl_views:
                raise ValueError("Black-Litterman 至少需要一个资产看法")
            view_ids = [item.asset_id for item in self.bl_views]
            if len(set(view_ids)) != len(view_ids):
                raise ValueError("Black-Litterman 资产看法不能重复")
            if any(asset_id not in position_ids for asset_id in view_ids):
                raise ValueError("Black-Litterman 资产看法必须来自当前组合")
        if self.objective in {OptimizationObjective.TARGET_RETURN} and self.target_return is None:
            raise ValueError("该目标需要填写目标收益")
        if self.objective in {
            OptimizationObjective.TARGET_RISK,
            OptimizationObjective.TARGET_SEMIDEVIATION,
            OptimizationObjective.TARGET_CVAR,
            OptimizationObjective.TARGET_CDAR,
        } and self.target_risk is None:
            raise ValueError("该目标需要填写目标风险")
        return self


class JobResponse(BaseModel):
    id: str
    kind: str
    status: str
    progress: int = 0
    message: str | None = None
    result: dict[str, Any] | None = None
    created_at: datetime
    updated_at: datetime


class SaveOptimizationRequest(BaseModel):
    name: str = Field(min_length=1, max_length=80)
