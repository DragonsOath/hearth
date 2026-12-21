import { afterEach, describe, expect, it } from "vitest";
import { exposureAnalyzer } from "../findings/analyzers/exposure";
import { directReach, forgetDirectReach, noteDirectReach } from "./exposure";

afterEach(() => forgetDirectReach());

describe("reached straight from the internet (security checklist F10)", () => {
  it("notes a public address with no proxy, and never a home one or a proxied one", () => {
    noteDirectReach("192.168.1.20", { host: "hearth.local:7700" });
    noteDirectReach("100.64.1.2", { host: "hearth:7700" });
    noteDirectReach("203.0.113.9", { "x-forwarded-for": "203.0.113.9", host: "x:7700" });
    noteDirectReach("203.0.113.9", { "cf-connecting-ip": "203.0.113.9", host: "x:7700" });
    expect(directReach()).toBeUndefined();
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
