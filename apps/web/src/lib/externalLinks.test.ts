import { describe, expect, it } from "vitest";
import { browseLink, otherSite } from "./externalLinks";

describe("links to other sites from Hearth's window", () => {
  const here = "http://localhost:7600/apps/seerr";
  it("sends another site to the default browser", () => {
    expect(otherSite("https://seerr.example.com/requests?a=1", here)).toBe(
      "https://seerr.example.com/requests?a=1",
    );
    expect(otherSite("http://192.168.1.20:5055/", here)).toBe("http://192.168.1.20:5055/");
    expect(browseLink("https://seerr.example.com/r?a=1&b=2")).toBe(
      "hearth://browse/?u=https%3A%2F%2Fseerr.example.com%2Fr%3Fa%3D1%26b%3D2",
    );
  });
  it("keeps Hearth's own pages and anything that isn't a web address", () => {
    expect(otherSite("/settings", here)).toBeUndefined();
    expect(otherSite("http://localhost:7600/home", here)).toBeUndefined();
    expect(otherSite("mailto:someone@example.com", here)).toBeUndefined();
    expect(otherSite("hearth://open/", here)).toBeUndefined();
    expect(otherSite("javascript:alert(1)", here)).toBeUndefined();
  });
});
