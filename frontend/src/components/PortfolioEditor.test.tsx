import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { PortfolioEditor } from "./PortfolioEditor";

const savedPortfolio = {
  id: "portfolio-1",
  name: "测试组合",
  positions: [{ asset_id: "ETF:510300", code: "510300", name: "沪深300ETF", asset_type: "ETF" as const, weight: 1 }],
  created_at: "2026-07-28T00:00:00Z",
  updated_at: "2026-07-28T00:00:00Z",
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

test("shows an empty portfolio state", () => {
  render(<PortfolioEditor positions={[]} onChange={() => undefined} name="测试组合" onNameChange={() => undefined} saved={[]} activeId={null} onSelect={() => undefined} onCreateNew={() => undefined} onSaved={() => undefined} onDeleted={() => undefined} />);
  expect(screen.getByText("添加组合资产")).toBeInTheDocument();
  expect(screen.getByLabelText("组合名称")).toHaveValue("测试组合");
  fireEvent.click(screen.getByRole("button", { name: "添加组合资产" }));
  expect(screen.getByLabelText("搜索资产")).toHaveFocus();
  expect(screen.getByRole("button", { name: "新建组合" })).toBeInTheDocument();
});

test("confirms before deleting a saved portfolio", async () => {
  const onDeleted = vi.fn();
  const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 204 });
  vi.stubGlobal("fetch", fetchMock);
  const onSelect = vi.fn();
  const onCreateNew = vi.fn();
  render(<PortfolioEditor positions={savedPortfolio.positions} onChange={() => undefined} name={savedPortfolio.name} onNameChange={() => undefined} saved={[savedPortfolio]} activeId={savedPortfolio.id} onSelect={onSelect} onCreateNew={onCreateNew} onSaved={() => undefined} onDeleted={onDeleted} />);

  fireEvent.click(screen.getByRole("button", { name: "新建组合" }));
  expect(onCreateNew).toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "测试组合 1 项资产" }));
  expect(onSelect).toHaveBeenCalledWith(savedPortfolio);
  fireEvent.click(screen.getByRole("button", { name: "删除组合 测试组合" }));
  expect(screen.getByRole("alert")).toHaveTextContent("确认删除？");
  fireEvent.click(screen.getByRole("button", { name: "删除" }));

  await waitFor(() => expect(onDeleted).toHaveBeenCalledWith(savedPortfolio.id));
  expect(fetchMock).toHaveBeenCalledWith("/api/portfolios/portfolio-1", expect.objectContaining({ method: "DELETE" }));
  expect(screen.getByText("已删除“测试组合”")).toHaveClass("success");
});

test("validates portfolio name before saving", () => {
  const fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
  render(<PortfolioEditor positions={savedPortfolio.positions} onChange={() => undefined} name="   " onNameChange={() => undefined} saved={[]} activeId={null} onSelect={() => undefined} onCreateNew={() => undefined} onSaved={() => undefined} onDeleted={() => undefined} />);

  fireEvent.click(screen.getByRole("button", { name: "保存" }));

  expect(screen.getByRole("alert")).toHaveTextContent("请填写组合名称");
  expect(fetchMock).not.toHaveBeenCalled();
});
