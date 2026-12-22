import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { exampleMarket } from "../shared";
import { Blind } from "./Blind";

vi.mock("echarts-for-react", () => ({default: () => null}));
afterEach(cleanup);

test("keeps the calendar hidden until the final decision, then reveals the ledger and resets", () => {
  const onDiagnose = vi.fn();
  const { container } = render(<Blind data={exampleMarket()} capital={100000} onDiagnose={onDiagnose} onApply={vi.fn()} onBlind={vi.fn()} />);
  fireEvent.click(screen.getByText("开始盲测"));
  const input = screen.getAllByRole("spinbutton")[0];
  fireEvent.change(input, {target: {value: "95"}});
  expect(screen.getByText("确认调仓")).toBeDisabled();
  fireEvent.click(screen.getByText("清仓"));
  expect(container.textContent).not.toMatch(/20\d\d-\d\d/);
  fireEvent.click(screen.getByText("确认调仓"));
  for (let n = 2; n <= 6; n++) {
    expect(screen.getByText(`第 ${n} / 6 月`)).toBeInTheDocument();
    expect(container.textContent).not.toMatch(/20\d\d-\d\d/);
    fireEvent.click(screen.getByText("继续持有"));
  }
  expect(container.textContent).toMatch(/20\d\d-\d\d-\d\d 至 20\d\d-\d\d-\d\d/);
  expect(container.querySelectorAll("details")).toHaveLength(6);
  expect(screen.getByText("现金择时")).toBeInTheDocument();
  fireEvent.click(screen.getByText("去拆解持仓"));
  expect(onDiagnose).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByText("再来一局"));
  fireEvent.click(screen.getByText("长局"));
  fireEvent.click(screen.getByText("开始盲测"));
  expect(screen.getByText("第 1 / 12 月")).toBeInTheDocument();
});
