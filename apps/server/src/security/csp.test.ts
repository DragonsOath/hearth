import { describe, expect, it } from "vitest";
import { CspReports, strictCsp } from "./csp";

describe("the strict policy (security checklist F5)", () => {
  it("nonce scripts only: no 'unsafe-inline', no 'unsafe-eval', no host lists for scripts", () => {
    const p = strictCsp("abc123");
    expect(p).toContain("script-src 'nonce-abc123' 'strict-dynamic' 'wasm-unsafe-eval'");
    expect(p).not.toContain("unsafe-inline");
    expect(p).not.toContain("'unsafe-eval'");
    expect(p).toContain("object-src 'none'");
    expect(p).toContain("report-uri /api/csp-report");
  });

  it("keeps grouped facts from reports: never a full address, a query or a sample of the page", () => {
    const r = new CspReports();
    const report = (blocked: string) => ({
      "csp-report": {
        "document-uri": "https://hearth.local/ember?token=secret",
        "effective-directive": "script-src-elem",
        "blocked-uri": blocked,
        "script-sample": "alert(document.cookie)",
      },
    });
    r.add(report("inline"));
    r.add(report("inline"));
    r.add(report("https://evil.example/x.js?k=1"));
    const list = r.list();
    expect(list[0]).toMatchObject({
      directive: "script-src-elem",
      blocked: "inline",
      page: "/ember",
      count: 2,
    });
    expect(list[1]!.blocked).toBe("https://evil.example");
    expect(JSON.stringify(list)).not.toMatch(/secret|cookie|x\.js/);
    for (let i = 0; i < 500; i++) r.add(report(`https://h${i}.example/`));
    expect(r.list().length).toBeLessThanOrEqual(200);
  });
});
