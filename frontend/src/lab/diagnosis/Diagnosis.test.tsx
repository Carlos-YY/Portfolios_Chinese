// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { exampleMarket, type LabProps } from "../shared";
import { Diagnosis } from "./Diagnosis";

afterEach(cleanup);

function fixture(count: number): LabProps {
  const data = exampleMarket();
  data.positions = data.positions.slice(0, count).map(p => ({ ...p, weight: 1 / count }));
  data.dates = data.dates.slice(0, 65);
  data.prices = data.prices.slice(0, 65).map(row => row.slice(0, count));
  return { data, capital: 100000, onApply: vi.fn(), onBlind: vi.fn(), onDiagnose: vi.fn() };
}

it("切换区间，移除及替换后分别回传完整列，原权重保持不变", () => {
  const props = fixture(2);
  render(<Diagnosis {...props} />);
  fireEvent.click(screen.getByRole("button", { name: "近 60 日" }));
  expect(screen.getByText(/60 个日收益样本/)).toBeTruthy();
  const apply = screen.getByRole("button", { name: /应用新权重/ });
  fireEvent.click(apply);
  expect(props.onApply).toHaveBeenCalledWith(props.data.positions.map((p, i) => ({ ...p, weight: i })));
  fireEvent.click(screen.getByRole("button", { name: "部分替换" }));
  fireEvent.change(screen.getByRole("slider"), { target: { value: "20" } });
  fireEvent.click(apply);
  expect(props.onApply).toHaveBeenLastCalledWith(props.data.positions.map((p, i) => ({ ...p, weight: i ? .6 : .4 })));
  expect(props.data.positions.map(p => p.weight)).toEqual([.5, .5]);
});

it("单一资产不提供无效的移除操作", () => {
  render(<Diagnosis {...fixture(1)} />);
  expect(screen.getByText(/暂时没有可承接/)).toBeTruthy();
  expect(screen.queryByRole("button", { name: /应用新权重/ })).toBeNull();
});
