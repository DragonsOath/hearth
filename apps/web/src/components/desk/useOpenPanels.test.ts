import { describe, expect, it } from "vitest";
import { openedPanel } from "./useOpenPanels";

describe("openedPanel", () => {
  it("reads the panel and tab from Ember's open_panel step", () => {
    expect(openedPanel("open:service:seerr")).toEqual({ kind: "service", id: "seerr" });
    expect(openedPanel("open:tool:shared-vault@invite:f1:n:Mindy")).toEqual({
      kind: "tool",
      id: "shared-vault",
      tab: "invite:f1:n:Mindy",
    });
    // Ember's open_vault_setup: Shared Vault at Set up outside access.
    expect(openedPanel("open:tool:shared-vault@outside")).toEqual({
      kind: "tool",
      id: "shared-vault",
      tab: "outside",
    });
    // Only Shared Vault among the tool panels.
    expect(openedPanel("open:tool:browser")).toBeUndefined();
    expect(openedPanel("open:service:qbit@torrents")).toEqual({
      kind: "service",
      id: "qbit",
      tab: "torrents",
    });
  });
  it("ignores every other step", () => {
    expect(openedPanel("service:seerr")).toBeUndefined();
    expect(openedPanel(undefined)).toBeUndefined();
  });
});
