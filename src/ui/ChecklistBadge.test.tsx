import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { ChecklistBadge } from "./ChecklistBadge";

describe("ChecklistBadge", () => {
  it("zeigt erledigte und alle Punkte", () => {
    render(<ChecklistBadge description={"- [x] a\n- [ ] b\n- [x] c\n- [ ] d\n- [ ] e"} />);
    const badge = screen.getByRole("img", { name: "2 von 5 Punkten erledigt" });
    expect(badge).toHaveTextContent("2/5");
    expect(badge).toHaveClass("checklist-badge");
    expect(badge).not.toHaveClass("checklist-badge--complete");
  });

  it("markiert eine vollstaendig erledigte Liste", () => {
    render(<ChecklistBadge variant="kanban" description={"- [x] a\n- [X] b"} />);
    const badge = screen.getByRole("img", { name: "2 von 2 Punkten erledigt" });
    expect(badge).toHaveClass("checklist-badge--kanban");
    expect(badge).toHaveClass("checklist-badge--complete");
  });

  it("rendert nichts ohne Checkboxen", () => {
    const { container } = render(<ChecklistBadge description={"- a\n```\n- [ ] b\n```"} />);
    expect(container).toBeEmptyDOMElement();
  });
});
