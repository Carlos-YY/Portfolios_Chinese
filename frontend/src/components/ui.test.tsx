import { render, screen } from "@testing-library/react";
import { expect, test } from "vitest";
import { JobProgress } from "./ui";

test("progress exposes accessible values", () => {
  render(<JobProgress progress={42} message="计算中" />);
  const progress = screen.getByRole("progressbar", { name: "计算中" });
  expect(progress).toHaveAttribute("aria-valuenow", "42");
  expect(progress).toHaveAttribute("aria-valuemin", "0");
  expect(progress).toHaveAttribute("aria-valuemax", "100");
});
