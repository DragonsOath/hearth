import { describe, expect, it } from "vitest";
import { isKeyUrl } from "./app-api";
import { fieldShape } from "./servarr-panel";

// A webhook address is a key (12-08): shown only as set or not, like a password.
describe("web addresses that are keys", () => {
  it("knows Discord, Slack and webhook fields with a token, not ordinary addresses", () => {
    expect(isKeyUrl("webHookUrl", "https://discord.com/api/webhooks/123/abcDEF")).toBe(true);
    expect(isKeyUrl("url", "https://hooks.slack.com/services/T0/B0/xyz")).toBe(true);
    expect(isKeyUrl("webhookUrl", "https://ntfy.example/abcdefghijklmnopqrstuvwxyz12")).toBe(true);
    expect(isKeyUrl("host", "http://10.0.0.5:8080")).toBe(false);
    expect(isKeyUrl("webhookUrl", "http://10.0.0.5:8080/hook")).toBe(false);
  });

  it("a connection's webhook field is hidden, its other fields are not", () => {
    const hook = fieldShape({
      name: "webHookUrl",
      label: "Webhook URL",
      type: "url",
      value: "https://discord.com/api/webhooks/1547/n56dUsU2fENy0baDsb6IHq02",
    });
    expect(hook).toMatchObject({ secret: true, set: true });
    expect(JSON.stringify(hook)).not.toContain("discord.com");
    expect(fieldShape({ name: "author", type: "textbox", value: "Sonarr" })).toMatchObject({
      secret: false,
      value: "Sonarr",
    });
  });
});

describe("saving past a warning (12-08)", () => {
  it("only when every failure is a warning", async () => {
    const { onlyWarnings } = await import("./arr-resource-operations");
    expect(onlyWarnings([{ errorMessage: "Unable to send test message", isWarning: true }])).toBe(
      true,
    );
    expect(onlyWarnings([{ errorMessage: "Webhook URL is required", isWarning: false }])).toBe(
      false,
    );
    expect(onlyWarnings([{ isWarning: true }, { isWarning: false }])).toBe(false);
    expect(onlyWarnings({ message: "Bad request" })).toBe(false);
    expect(onlyWarnings([])).toBe(false);
  });
});
