import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { RecurrenceSelect } from "./RecurrenceSelect";
import { RecurrenceMark } from "./RecurrenceMark";

describe("RecurrenceSelect", () => {
  it("bietet Einmalig und die fuenf Wiederholungen an", () => {
    render(<RecurrenceSelect value={null} onValueChange={() => {}} aria-label="Wiederholung" />);
    const options = screen.getAllByRole("option").map((o) => o.textContent);
    expect(options).toEqual(["Einmalig", "Täglich", "Werktags", "Wöchentlich", "Monatlich", "Jährlich"]);
    expect(screen.getByLabelText("Wiederholung")).toHaveValue("");
  });

  it("meldet die Auswahl zurueck, Einmalig als null", () => {
    const onValueChange = vi.fn();
    render(<RecurrenceSelect value="weekly" onValueChange={onValueChange} aria-label="Wiederholung" />);
    const select = screen.getByLabelText("Wiederholung");
    fireEvent.change(select, { target: { value: "monthly" } });
    expect(onValueChange).toHaveBeenLastCalledWith("monthly");
    fireEvent.change(select, { target: { value: "" } });
    expect(onValueChange).toHaveBeenLastCalledWith(null);
  });

  it("traegt die Pille des Typ-Felds und einen eigenen Griff", () => {
    render(<RecurrenceSelect value={null} onValueChange={() => {}} aria-label="Wiederholung" />);
    const select = screen.getByLabelText("Wiederholung");
    expect(select).toHaveClass("type-select");
    expect(select).toHaveClass("recurrence-select");
  });
});

describe("RecurrenceMark", () => {
  it("spricht die Wiederholung aus und zeigt sie als Tooltip", () => {
    render(<RecurrenceMark recurrence="weekdays" />);
    const mark = screen.getByRole("img", { name: "Wiederholt sich werktags" });
    expect(mark).toHaveAttribute("title", "Wiederholt sich werktags");
    expect(mark).toHaveClass("recurrence-mark");
  });
});
