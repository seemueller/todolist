import { beforeEach, describe, expect, it } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { ReminderSettings } from "./ReminderSettings";
import { loadDueReminderEnabled, saveDueReminderEnabled } from "./listPrefs";

describe("ReminderSettings", () => {
  beforeEach(() => localStorage.clear());

  it("ist standardmaessig eingeschaltet", () => {
    render(<ReminderSettings />);
    expect(screen.getByRole("switch", { name: "Erinnerung an fällige Aufgaben" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
  });

  it("schaltet ab und merkt sich das", () => {
    render(<ReminderSettings />);
    const toggle = screen.getByRole("switch", { name: "Erinnerung an fällige Aufgaben" });

    fireEvent.click(toggle);

    expect(toggle).toHaveAttribute("aria-checked", "false");
    expect(loadDueReminderEnabled()).toBe(false);
  });

  it("zeigt den gespeicherten Zustand", () => {
    saveDueReminderEnabled(false);
    render(<ReminderSettings />);
    expect(screen.getByRole("switch")).toHaveAttribute("aria-checked", "false");
  });
});
