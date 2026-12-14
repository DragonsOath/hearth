import { describe, expect, it } from "vitest";
import { bookSearchQuery, cleanTitle } from "./bookSearch";

describe("bookSearchQuery", () => {
  it("drops edition and series text so book sites find the book", () => {
    expect(cleanTitle("Project Hail Mary (Unabridged)")).toBe("Project Hail Mary");
    expect(cleanTitle("The Primal Hunter 6 [Dramatized Adaptation]")).toBe("The Primal Hunter 6");
    expect(cleanTitle("Dungeon Crawler Carl, Book 2")).toBe("Dungeon Crawler Carl");
    expect(cleanTitle("Mistborn: The Final Empire - Book One")).toBe("Mistborn: The Final Empire");
    expect(cleanTitle("Red Rising #3 Unabridged")).toBe("Red Rising");
    expect(cleanTitle("Gone Girl: A Novel")).toBe("Gone Girl");
  });

  it("keeps a real title alone", () => {
    expect(cleanTitle("Dune")).toBe("Dune");
    expect(cleanTitle("Star Wars: Thrawn")).toBe("Star Wars: Thrawn");
    expect(cleanTitle("Booked")).toBe("Booked");
    expect(cleanTitle("The Notebook 2")).toBe("The Notebook 2");
    expect(cleanTitle("(Unabridged)")).toBe("(Unabridged)");
  });

  it("searches the clean title and the first author", () => {
    expect(
      bookSearchQuery({
        name: "The Way of Kings (Unabridged)",
        title: "The Way of Kings (Unabridged) · Brandon Sanderson",
        author: "Brandon Sanderson, Kate Reading",
      }),
    ).toBe("The Way of Kings Brandon Sanderson");
    expect(bookSearchQuery({ title: "Project Hail Mary · Andy Weir", author: "Andy Weir" })).toBe(
      "Project Hail Mary Andy Weir",
    );
  });
});
