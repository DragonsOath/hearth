"""Fails when a ZAP JSON report has a high-risk alert. Prints every alert, so medium and low ones
can be triaged in docs/SECURITY_CHECKLIST.md. Usage: zap-gate.py report.json
"""

import json
import sys

RISK = {"3": "High", "2": "Medium", "1": "Low", "0": "Info"}


def main(path: str) -> int:
    with open(path, encoding="utf-8") as f:
        report = json.load(f)
    high = 0
    for site in report.get("site", []):
        for alert in site.get("alerts", []):
            risk = str(alert.get("riskcode", "0"))
            high += risk == "3"
            count = alert.get("count") or len(alert.get("instances", []))
            print(f"{RISK.get(risk, risk):<6} {alert.get('pluginid')}: {alert.get('name')} ({count})")
    print(f"\n{high} high-risk alert(s).")
    return 1 if high else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1]))
