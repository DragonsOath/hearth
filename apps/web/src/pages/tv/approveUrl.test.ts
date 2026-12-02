import { describe, expect, it } from "vitest";
import { phoneApproveUrl } from "./approveUrl";

describe("the address a phone opens to approve a TV", () => {
  it("in a browser, is the one Hearth gave", () => {
    const url = "http://192.168.1.20:7600/tv/approve?code=ABCD-1234";
    expect(phoneApproveUrl(url, undefined)).toBe(url);
  });

  it("in the Hearth app, swaps the app's own forwarder for your real Hearth", () => {
    expect(
      phoneApproveUrl(
        "http://127.0.0.1:47710/tv/approve?code=ABCD-1234",
        "http://192.168.1.20:7600",
      ),
    ).toBe("http://192.168.1.20:7600/tv/approve?code=ABCD-1234");
    expect(
      phoneApproveUrl(
        "http://127.0.0.1:47710/tv/approve?code=ABCD-1234",
        "https://hearth.example.com",
      ),
    ).toBe("https://hearth.example.com/tv/approve?code=ABCD-1234");
  });

  it("ignores an address that isn't a web address", () => {
    const url = "http://127.0.0.1:47710/tv/approve?code=ABCD-1234";
    expect(phoneApproveUrl(url, "not an address")).toBe(url);
    expect(phoneApproveUrl(url, "javascript:alert(1)")).toBe(url);
  });
});
