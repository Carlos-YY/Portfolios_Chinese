import { fireEvent, render, screen } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import { DateField } from "./DateField";

test("quick picker supports direct year and month selection", () => {
  const onChange = vi.fn();
  render(<DateField ariaLabel="开始日期" value="2018-12-22" onChange={onChange} />);
  const input = screen.getByLabelText("开始日期") as HTMLInputElement;
  fireEvent.click(input);
  expect(screen.getByRole("dialog", { name: "开始日期选择器" })).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText("选择年份"), { target: { value: "2020" } });
  fireEvent.change(screen.getByLabelText("选择月份"), { target: { value: "0" } });
  fireEvent.click(screen.getByRole("button", { name: "2020-01-02" }));
  expect(onChange).toHaveBeenCalledWith("2020-01-02");
});
