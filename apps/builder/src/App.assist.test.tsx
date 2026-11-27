// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { App } from "./App.js";

// No WebGL in jsdom: the 3D view is replaced by a recording fake.
vi.mock("./three/modelView.js", async () => (await import("./test/fakeModelView.js")).fakeModule);

const field = (label: string) => screen.getByLabelText(`Maschen von ${label} als Text`) as HTMLInputElement;
const findField = async (label: string) => (await screen.findByLabelText(`Maschen von ${label} als Text`)) as HTMLInputElement;
const soll = (label: string) => screen.getByLabelText(`Soll-Maschenzahl von ${label}`) as HTMLInputElement;
const ist = (label: string) => screen.getByLabelText(`Ist-Maschenzahl von ${label}`).textContent;
const card = (label: string) => screen.getByRole("article", { name: label });
const cardNames = () => screen.getAllByRole("article").map((a) => a.getAttribute("aria-labelledby") && a.querySelector("h3")?.textContent);

async function renderApp() {
  render(<App />);
  await findField("Runde 1");
}

async function loadBall() {
  fireEvent.click(screen.getByRole("button", { name: "Weitere Demos" }));
  fireEvent.click(screen.getByRole("menuitem", { name: /^Ball/ }));
  await findField("Runde 11");
}

const enter = (input: HTMLElement) => fireEvent.keyDown(input, { key: "Enter" });
const type = (input: HTMLElement, value: string) => fireEvent.change(input, { target: { value } });

beforeEach(() => {
  localStorage.clear();
});
afterEach(() => {
  cleanup();
});

describe("Enter flow with suggestions", () => {
  it("offers the next round, Enter takes it and moves on", async () => {
    await renderApp();
    const first = field("Runde 1");
    act(() => first.focus());
    expect(first.value).toBe("1 MR, 6 fM");
    expect(screen.getByText(/Vorschlag: ergibt/).textContent).toContain("6 M");

    enter(first);
    let next = await findField("Runde 2");
    await waitFor(() => expect(document.activeElement).toBe(next));
    expect(next.value).toBe("6 Zun");
    enter(next);
    next = await findField("Runde 3");
    await waitFor(() => expect(document.activeElement).toBe(next));
    expect(next.value).toBe("6× (1 fM, 1 Zun)");
    expect(screen.getByText(/Vorschlag: ergibt/).textContent).toContain("18 M");
    enter(next);
    next = await findField("Runde 4");
    await waitFor(() => expect(document.activeElement).toBe(next));

    expect([ist("Runde 1"), ist("Runde 2"), ist("Runde 3")]).toEqual(["6", "12", "18"]);
    expect(screen.getByText(/Keine Befunde/)).toBeTruthy();

    // Leaving without touching the suggestion leaves the round empty.
    expect(next.value).toBe("6× (2 fM, 1 Zun)");
    fireEvent.blur(next);
    expect(field("Runde 4").value).toBe("");
    expect(ist("Runde 4")).toBe("0");
  });

  it("typing replaces the suggestion; Tab takes it and stays", async () => {
    await renderApp();
    const first = field("Runde 1");
    act(() => first.focus());
    type(first, "1 MR, 8 fM");
    enter(first);
    const second = await findField("Runde 2");
    await waitFor(() => expect(second.value).toBe("8 Zun"));
    fireEvent.keyDown(second, { key: "Tab" });
    expect(ist("Runde 2")).toBe("16");
    await waitFor(() => expect(document.activeElement).toBe(field("Runde 2")));
    expect(screen.queryByText(/Vorschlag: ergibt/)).toBeNull();
    // Escape drops a suggestion.
    fireEvent.click(screen.getByRole("button", { name: "+ Runde" }));
    const third = await findField("Runde 3");
    await waitFor(() => expect(third.value).toBe("8× (1 fM, 1 Zun)"));
    fireEvent.keyDown(third, { key: "Escape" });
    expect(third.value).toBe("");
  });

  it("knows the previous round: 'fM rundherum' and '(…)*'", async () => {
    await renderApp();
    const first = field("Runde 1");
    act(() => first.focus());
    enter(first);
    const second = await findField("Runde 2");
    type(second, "(1 fM, 1 Zun)*");
    enter(second);
    expect(field("Runde 2").value).toBe("3× (1 fM, 1 Zun)");
    const third = await findField("Runde 3");
    type(third, "fM rundherum");
    fireEvent.blur(third);
    expect(field("Runde 3").value).toBe("9 fM");
  });

  it("'(4 Runden)' makes four rounds in one undo step, and parser guesses are shown", async () => {
    await renderApp();
    const first = field("Runde 1");
    act(() => first.focus());
    enter(first);
    const second = await findField("Runde 2");
    type(second, "6 fM (4 Runden)");
    enter(second);
    expect(await findField("Runde 2–5")).toBeTruthy();
    expect(within(card("Runde 2–5")).getByText("4 Runden")).toBeTruthy();
    // Enter went on to a new round after the group.
    await waitFor(() => expect(document.activeElement).toBe(field("Runde 6")));
    // Two steps: the new round after the group, then the four rounds.
    fireEvent.click(screen.getByRole("button", { name: "Rückgängig" }));
    fireEvent.click(screen.getByRole("button", { name: "Rückgängig" }));
    await waitFor(() => expect(screen.queryByLabelText("Maschen von Runde 2–5 als Text")).toBeNull());

    const r = field("Runde 2");
    type(r, "fM, Zun x6");
    fireEvent.blur(r);
    expect(field("Runde 2").value).toBe("1 fM, 6 Zun");
    expect(screen.getByText(/„×n“ ist mehrdeutig/)).toBeTruthy();
  });
});

describe("automatic Soll", () => {
  it("follows the Ist until typed; an emptied Soll follows again", async () => {
    await renderApp();
    const first = field("Runde 1");
    type(first, "1 MR, 6 fM");
    fireEvent.blur(first);
    expect(soll("Runde 1").value).toBe("6");
    expect(soll("Runde 1").dataset.auto).toBe("true");
    type(field("Runde 1"), "1 MR, 7 fM");
    fireEvent.blur(field("Runde 1"));
    expect(soll("Runde 1").value).toBe("7");

    // A typed Soll is explicit and checked.
    fireEvent.change(soll("Runde 1"), { target: { value: "8" } });
    expect(soll("Runde 1").dataset.auto).toBeUndefined();
    expect(within(card("Runde 1")).getByText("Maschenzahl stimmt nicht: Soll 8, Ist 7.")).toBeTruthy();

    // Emptying it hands it back to the Ist.
    fireEvent.change(soll("Runde 1"), { target: { value: "" } });
    fireEvent.blur(soll("Runde 1"));
    expect(soll("Runde 1").value).toBe("7");
    expect(soll("Runde 1").dataset.auto).toBe("true");
  });
});

describe("groups of identical rounds", () => {
  it("shows identical rounds as one card; editing it edits all; aufteilen splits it", async () => {
    await renderApp();
    await loadBall();
    expect(cardNames()).toContain("Runde 5–8");
    expect(screen.queryByRole("article", { name: "Runde 6" })).toBeNull();
    const group = card("Runde 5–8");
    expect(within(group).getByText("4 Runden")).toBeTruthy();

    const text = field("Runde 5–8");
    type(text, "24 hStb");
    fireEvent.blur(text);
    expect(field("Runde 5–8").value).toBe("24 hStb");
    // One undo step brings all four back.
    fireEvent.click(screen.getByRole("button", { name: "Rückgängig" }));
    expect(field("Runde 5–8").value).toBe("24 fM");

    fireEvent.click(within(group).getByRole("button", { name: "Runde 5–8 aufteilen" }));
    for (const n of [5, 6, 7, 8]) expect(field(`Runde ${n}`).value).toBe("24 fM");
  });

  it("Runde ×N sets how often a round is worked, as one undo step", async () => {
    await renderApp();
    await loadBall();
    fireEvent.click(screen.getByRole("button", { name: "Runde 5–8 wiederholen" }));
    const dialog = screen.getByRole("dialog", { name: "Runde 5–8 wiederholen" });
    const times = within(dialog).getByLabelText("Wie oft Runde 5–8 insgesamt");
    fireEvent.change(times, { target: { value: "6" } });
    fireEvent.keyDown(times, { key: "Enter" });
    expect(await findField("Runde 5–10")).toBeTruthy();
    expect(field("Runde 13").value).toBe("6 Abn");
    fireEvent.click(screen.getByRole("button", { name: "Rückgängig" }));
    expect(await findField("Runde 5–8")).toBeTruthy();

    // A single round ×3: two copies follow it. Worked into 12 stitches they leave 6 free, so
    // they share a card of their own, apart from the original.
    fireEvent.click(screen.getByRole("button", { name: "Runde 2 wiederholen" }));
    const single = screen.getByRole("dialog", { name: "Runde 2 wiederholen" });
    fireEvent.change(within(single).getByLabelText("Wie oft Runde 2 insgesamt"), { target: { value: "3" } });
    fireEvent.click(within(single).getByRole("button", { name: "Übernehmen" }));
    expect(await findField("Runde 3–4")).toBeTruthy();
    expect(field("Runde 2").value).toBe("6 Zun");
    expect(within(card("Runde 3–4")).getByText(/Wird nur in 6 von 12 Maschen gearbeitet/)).toBeTruthy();
  });

  it("a finding inside a run splits the row off, so it names the right round", async () => {
    await renderApp();
    await loadBall();
    // Round 4 now ends at 30: round 5 (24 fM) leaves stitches free, rounds 6–8 are fine.
    const r4 = field("Runde 4");
    type(r4, "6× (3 fM, 1 Zun) (30)");
    fireEvent.blur(r4);
    expect(cardNames()).toEqual(expect.arrayContaining(["Runde 5", "Runde 6–8"]));
    expect(within(card("Runde 5")).getByText(/Wird nur in 24 von 30 Maschen gearbeitet/)).toBeTruthy();
    expect(screen.getByRole("button", { name: /Runde 5:.*24 von 30/ })).toBeTruthy();
  });
});

describe("quick fixes", () => {
  it("fixes a wrong repeat count with one click, undoable", async () => {
    await renderApp();
    await loadBall();
    const r9 = field("Runde 9");
    type(r9, "4× (2 fM, 1 Abn) (18)");
    fireEvent.blur(r9);
    const row = card("Runde 9");
    expect(within(row).getByText("Maschenzahl stimmt nicht: Soll 18, Ist 12.")).toBeTruthy();
    fireEvent.click(within(row).getAllByRole("button", { name: "Wiederholung auf ×6 ändern" })[0]!);
    expect(field("Runde 9").value).toBe("6× (2 fM, 1 Abn)");
    expect(screen.getByText(/Keine Befunde/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Rückgängig" }));
    expect(field("Runde 9").value).toBe("4× (2 fM, 1 Abn)");
  });

  it("offers fixes in the findings panel too", async () => {
    await renderApp();
    await loadBall();
    const r9 = field("Runde 9");
    type(r9, "6× (2 fM, 1 Abn), 3 fM");
    fireEvent.blur(r9);
    const panel = screen.getByRole("region", { name: /^Prüfung/ });
    fireEvent.click(within(panel).getByRole("button", { name: "Soll auf Ist setzen" }));
    expect(soll("Runde 9").value).toBe("21");
    // Now round 10 works into 18 of 21: fill the rest. Its Soll 12 was declared by the
    // pattern, so the fix says that it changes it.
    fireEvent.click(within(panel).getByRole("button", { name: "Rest mit 3 fM auffüllen (Soll 15)" }));
    expect(field("Runde 10").value).toBe("6× (1 fM, 1 Abn), 3 fM");
    expect(soll("Runde 10").value).toBe("15");
  });

  it("a group's finding shows once in the panel and its fix goes to every round", async () => {
    await renderApp();
    await loadBall();
    fireEvent.change(soll("Runde 5–8"), { target: { value: "30" } });
    const panel = screen.getByRole("region", { name: /^Prüfung/ });
    const entries = within(panel).getAllByRole("button", { name: /Maschenzahl stimmt nicht/ });
    expect(entries.map((e) => e.textContent)).toEqual(["Runde 5–8: Maschenzahl stimmt nicht: Soll 30, Ist 24."]);
    fireEvent.click(within(panel).getByRole("button", { name: "Soll auf Ist setzen" }));
    expect(soll("Runde 5–8").value).toBe("24");
    expect(screen.getByText(/Keine Befunde/)).toBeTruthy();
  });
});

describe("cards stay put while they are edited", () => {
  it("a round that becomes equal to its neighbours joins them only when the focus leaves", async () => {
    await renderApp();
    await loadBall();
    // Round 9 becomes "24 fM"; its declared Soll 18 makes it a mismatch, so it stays apart.
    const r9 = field("Runde 9");
    type(r9, "24 fM");
    fireEvent.blur(r9);
    expect(cardNames()).toContain("Runde 9");
    // Working in the card: "Soll übernehmen" makes it equal to rounds 5–8.
    act(() => soll("Runde 9").focus());
    fireEvent.click(within(card("Runde 9")).getByRole("button", { name: "Soll übernehmen" }));
    // Identical to rounds 5–8 now, but still its own card, with the focus kept in it.
    expect(cardNames()).toContain("Runde 9");
    await waitFor(() => expect(document.activeElement).toBe(field("Runde 9")));
    act(() => field("Runde 1").focus());
    await waitFor(() => expect(cardNames()).toContain("Runde 5–9"));
  });

  it("aufteilen, zusammenfassen, and ×N on a split round groups the copies with it", async () => {
    await renderApp();
    await loadBall();
    fireEvent.click(screen.getByRole("button", { name: "Runde 5–8 aufteilen" }));
    expect(cardNames()).toEqual(expect.arrayContaining(["Runde 5", "Runde 6", "Runde 7", "Runde 8"]));
    fireEvent.click(screen.getByRole("button", { name: "Runde 5 zusammenfassen" }));
    act(() => field("Runde 1").focus());
    await waitFor(() => expect(cardNames()).toContain("Runde 5–8"));

    fireEvent.click(screen.getByRole("button", { name: "Runde 5–8 aufteilen" }));
    fireEvent.click(screen.getByRole("button", { name: "Runde 6 wiederholen" }));
    const dialog = screen.getByRole("dialog", { name: "Runde 6 wiederholen" });
    fireEvent.change(within(dialog).getByLabelText("Wie oft Runde 6 insgesamt"), { target: { value: "3" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Übernehmen" }));
    act(() => field("Runde 1").focus());
    await waitFor(() => expect(cardNames()).toContain("Runde 5–10"));
  });
});

describe("suggestions on blur", () => {
  it("an untouched suggestion is dropped, a pasted one is kept", async () => {
    await renderApp();
    const first = field("Runde 1");
    act(() => first.focus());
    expect(first.value).toBe("1 MR, 6 fM");
    fireEvent.blur(first);
    expect(ist("Runde 1")).toBe("0");

    act(() => field("Runde 1").focus());
    // Pasting (or autofilling) exactly the suggested text makes it the user's text.
    fireEvent.paste(field("Runde 1"));
    fireEvent.input(field("Runde 1"), { target: { value: "1 MR, 6 fM" } });
    fireEvent.blur(field("Runde 1"));
    expect(ist("Runde 1")).toBe("6");
  });
});

describe("snippets", () => {
  it("inserts a ball start into a new pattern as one undo step", async () => {
    await renderApp();
    fireEvent.click(screen.getByRole("button", { name: "+ Baustein" }));
    const dialog = screen.getByRole("dialog", { name: "Baustein einfügen" });
    expect(within(dialog).getByRole("radio", { name: "Kugelanfang" }).getAttribute("aria-checked")).toBe("true");
    fireEvent.click(within(dialog).getByRole("button", { name: "24" }));
    expect(within(dialog).getByRole("status").textContent).toBe("4 Runden: 6 → 24 M · am Ende");
    fireEvent.click(within(dialog).getByRole("button", { name: "Einfügen" }));

    expect(["1", "2", "3", "4"].map((n) => ist(`Runde ${n}`))).toEqual(["6", "12", "18", "24"]);
    expect(screen.queryByLabelText("Maschen von Runde 5 als Text")).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(field("Runde 4")));

    // Even rounds and decreases follow the current count.
    fireEvent.click(screen.getByRole("button", { name: "+ Baustein" }));
    fireEvent.click(screen.getByRole("radio", { name: "Abnehmen bis" }));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Einfügen" }));
    expect(["5", "6", "7"].map((n) => ist(`Runde ${n}`))).toEqual(["18", "12", "6"]);
    expect(screen.getByText(/Keine Befunde/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Rückgängig" }));
    expect(screen.queryByLabelText("Maschen von Runde 5 als Text")).toBeNull();
  });

  it("in a piece worked in rows: rows with turning chains, no magic ring", async () => {
    await renderApp();
    fireEvent.click(screen.getByRole("button", { name: "Weitere Demos" }));
    fireEvent.click(screen.getByRole("menuitem", { name: /^Topflappen/ }));
    await findField("Reihe 2–21");
    fireEvent.click(screen.getByRole("button", { name: "+ Baustein" }));
    const dialog = screen.getByRole("dialog", { name: "Baustein einfügen" });
    expect(within(dialog).getByRole("radio", { name: "Gerade Runden" }).getAttribute("aria-checked")).toBe("true");
    expect(within(dialog).getByRole("status").textContent).toBe("4 Reihen mit 20 M · am Ende");
    expect(within(dialog).getByRole("radio", { name: "Kugelanfang" }).getAttribute("aria-disabled")).toBe("true");
    expect(within(dialog).getByRole("radio", { name: "Gerade Runden" }).getAttribute("aria-disabled")).toBeNull();
    fireEvent.click(within(dialog).getByRole("radio", { name: "Kugelanfang" }));
    expect(within(dialog).getByRole("status").textContent).toMatch(/in Reihen gehäkelt/);
    expect((within(dialog).getByRole("button", { name: "Einfügen" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(within(dialog).getByRole("radio", { name: "Gerade Runden" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Einfügen" }));
    expect(await findField("Reihe 2–25")).toBeTruthy();
    expect(field("Reihe 2–25").value).toBe("1 Lm, 20 fM");
  });

  it("inserts an oval start: chain, the round around it, increase rounds", async () => {
    await renderApp();
    fireEvent.click(screen.getByRole("button", { name: "+ Baustein" }));
    const dialog = screen.getByRole("dialog", { name: "Baustein einfügen" });
    fireEvent.click(within(dialog).getByRole("radio", { name: "Ovaler Anfang" }));
    expect(within(dialog).getByRole("status").textContent).toBe("7 Lm, 3 Runden: 14 → 26 M · am Ende");
    fireEvent.click(within(dialog).getByRole("button", { name: "9" }));
    fireEvent.change(within(dialog).getByLabelText("Anzahl Zunahmerunden"), { target: { value: "1" } });
    expect(within(dialog).getByRole("status").textContent).toBe("9 Lm, 2 Runden: 18 → 24 M · am Ende");
    fireEvent.click(within(dialog).getByRole("button", { name: "Einfügen" }));

    expect(field("Runde 1").value).toBe("9 Lm");
    expect(field("Runde 2").value).toBe("um die Lm-Kette: 7 fM, (3 fM) in dieselbe M, 6 fM, 1 Zun");
    expect(["2", "3"].map((n) => ist(`Runde ${n}`))).toEqual(["18", "24"]);
    expect(screen.getByText(/Keine Befunde/)).toBeTruthy();
    const chip = within(card("Runde 2")).getByRole("button", { name: "Runde 2: um die Kette herum" });
    expect(chip.getAttribute("aria-pressed")).toBe("true");
    // Only the round right after the chain offers it.
    expect(within(card("Runde 3")).queryByRole("button", { name: /um die Kette herum/ })).toBeNull();
  });

  it("toggles a round around the chain with the chip or the text, and suggests it after a chain", async () => {
    await renderApp();
    const first = field("Runde 1");
    act(() => first.focus());
    type(first, "7 Lm");
    enter(first);
    const second = await findField("Runde 2");
    await waitFor(() => expect(second.value).toBe("um die Lm-Kette: 5 fM, (3 fM) in dieselbe M, 4 fM, 1 Zun"));
    enter(second);
    await findField("Runde 3");
    expect(ist("Runde 2")).toBe("14");
    const chip = () => within(card("Runde 2")).getByRole("button", { name: "Runde 2: um die Kette herum" });
    expect(chip().getAttribute("aria-pressed")).toBe("true");

    // The chip turns it off: one side of the chain only, now too many stitches for it.
    fireEvent.click(chip());
    expect(chip().getAttribute("aria-pressed")).toBe("false");
    expect(field("Runde 2").value).toBe("5 fM, (3 fM) in dieselbe M, 4 fM, 1 Zun");
    expect(within(card("Runde 2")).getByText(/die Vorrunde hat nur 7/)).toBeTruthy();

    // Typing the mark turns it on again.
    const text = field("Runde 2");
    act(() => text.focus());
    type(text, "um die Kette herum: 5 fM, (3 fM) in dieselbe M, 4 fM, 1 Zun");
    fireEvent.blur(text);
    expect(chip().getAttribute("aria-pressed")).toBe("true");
    expect(field("Runde 2").value).toBe("um die Lm-Kette: 5 fM, (3 fM) in dieselbe M, 4 fM, 1 Zun");
    expect(screen.getByText(/Keine Befunde/)).toBeTruthy();
  });

  it("joins a chain into a ring with the text or the chip, and then suggests a plain round into it", async () => {
    await renderApp();
    const first = field("Runde 1");
    act(() => first.focus());
    type(first, "12 Lm, zum Ring schließen");
    enter(first);
    const second = await findField("Runde 2");
    const chip = () => within(card("Runde 1")).getByRole("button", { name: "Runde 1: zum Ring schließen" });
    expect(chip().getAttribute("aria-pressed")).toBe("true");
    expect(field("Runde 1").value).toBe("12 Lm, zum Ring schließen");
    // Into a ring, not around a chain.
    await waitFor(() => expect(second.value).toBe("12 fM"));
    expect(within(card("Runde 2")).queryByRole("button", { name: /um die Kette herum/ })).toBeNull();
    enter(second);
    await findField("Runde 3");
    expect(screen.getByText(/Keine Befunde/)).toBeTruthy();

    // The chip opens the ring again.
    fireEvent.click(chip());
    expect(chip().getAttribute("aria-pressed")).toBe("false");
    expect(field("Runde 1").value).toBe("12 Lm");
  });

  it("explains why a snippet does not fit", async () => {
    await renderApp();
    fireEvent.click(screen.getByRole("button", { name: "+ Baustein" }));
    fireEvent.click(screen.getByRole("radio", { name: "Gerade Runden" }));
    const dialog = screen.getByRole("dialog", { name: "Baustein einfügen" });
    expect(within(dialog).getByRole("status").textContent).toMatch(/Erst eine Runde mit Maschen anlegen/);
    expect((within(dialog).getByRole("button", { name: "Einfügen" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.keyDown(dialog, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
