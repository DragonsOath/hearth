import { afterEach, describe, expect, it } from "vitest";
import { exposureAnalyzer } from "../findings/analyzers/exposure";
import { directReach, forgetDirectReach, noteDirectReach, onThisNetwork } from "./exposure";

afterEach(() => forgetDirectReach());

describe("reached straight from the internet (security checklist F10)", () => {
  it("notes a public address connecting straight in, never a home one or the owner's proxy", () => {
    noteDirectReach("192.168.1.20", { host: "hearth.local:7700" });
    noteDirectReach("100.64.1.2", { host: "hearth:7700" });
    // The owner's own proxy connects from home: never noted, whatever it forwards.
    noteDirectReach("192.168.1.5", { host: "hearth.example.com" });
    expect(directReach()).toBeUndefined();
    // A public address that writes its own forwarding header is still a direct connection.
    noteDirectReach("203.0.113.9", { host: "x:7700" }, 500);
    expect(directReach()?.count).toBe(1);
    forgetDirectReach();
    noteDirectReach("::ffff:203.0.113.9", { host: "203.0.113.1:7700" }, 1000);
    noteDirectReach("198.51.100.4", { host: "203.0.113.1:7700" }, 2000);
    expect(directReach()).toEqual({ first: 1000, last: 2000, count: 2, port: 7700 });
    // Only when and where: never who.
    expect(JSON.stringify(directReach())).not.toContain("203.0.113.9");
  });

  it("raises one finding that says to close the port, on a real machine only", async () => {
    const seen = { first: Date.now() - 60_000, last: Date.now(), count: 3, port: 7700 };
    const run = (environment: "real" | "demo") =>
      exposureAnalyzer(() => seen).run({ environment } as never);
    const real = await run("real");
    expect(real.drafts).toHaveLength(1);
    expect(real.drafts[0]!.title).toBe("Hearth was reached straight from the internet");
    expect(real.drafts[0]!.nextSteps.join(" ")).toContain("close port 7700 on your router");
    expect((await run("demo")).drafts).toHaveLength(0);
    const quiet = await exposureAnalyzer(() => undefined).run({ environment: "real" } as never);
    expect(quiet.drafts).toHaveLength(0);
  });
});

describe("IPv6 neighbours are home, not the internet", () => {
  const nics = {
    eth0: [
      {
        address: "2a02:8070:0:1::10",
        family: "IPv6",
        internal: false,
        netmask: "ffff:ffff:ffff:ffff::",
        mac: "",
        cidr: null,
        scopeid: 0,
      },
    ],
  } as never;
  it("an address in this machine's own /64 is a neighbour; another network's is not", () => {
    expect(onThisNetwork("2a02:8070:0:1:abcd:1234:5678:9abc", nics)).toBe(true);
    expect(onThisNetwork("2a02:8070:0:2::5", nics)).toBe(false);
    expect(onThisNetwork("203.0.113.9", nics)).toBe(false);
  });
});
