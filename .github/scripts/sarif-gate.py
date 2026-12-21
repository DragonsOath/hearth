"""Fails when a SARIF report (CodeQL, Semgrep) has a high or critical finding.

High and critical mean a security-severity of 7.0 or more (GitHub's own cut-off for "high"), or,
for rules without one, SARIF level "error". Every finding is printed, so lower ones can be triaged
in docs/SECURITY_CHECKLIST.md. Usage: sarif-gate.py report.sarif [more.sarif ...]
"""

import json
import sys


def severity(rule: dict, result: dict) -> float | None:
    for source in (result.get("properties", {}), rule.get("properties", {})):
        value = source.get("security-severity")
        if value is not None:
            try:
                return float(value)
            except ValueError:
                pass
    return None


def main(paths: list[str]) -> int:
    blocking = 0
    total = 0
    for path in paths:
        with open(path, encoding="utf-8") as f:
            sarif = json.load(f)
        for run in sarif.get("runs", []):
            rules = {}
            driver = run.get("tool", {}).get("driver", {})
            for rule in driver.get("rules", []):
                rules[rule.get("id")] = rule
            for ext in run.get("tool", {}).get("extensions", []):
                for rule in ext.get("rules", []):
                    rules[rule.get("id")] = rule
            for result in run.get("results", []):
                if result.get("suppressions"):
                    continue
                total += 1
                rule = rules.get(result.get("ruleId"), {})
                score = severity(rule, result)
                level = result.get("level") or rule.get("defaultConfiguration", {}).get("level")
                high = score >= 7.0 if score is not None else level == "error"
                blocking += high
                where = result.get("locations", [{}])[0].get("physicalLocation", {})
                file = where.get("artifactLocation", {}).get("uri", "?")
                line = where.get("region", {}).get("startLine", "?")
                label = f"{score:.1f}" if score is not None else (level or "?")
                mark = "HIGH" if high else "low "
                print(f"{mark} {label:>5}  {file}:{line}  {result.get('ruleId')}")
    print(f"\n{total} finding(s), {blocking} high or critical.")
    return 1 if blocking else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
