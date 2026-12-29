/**
 * Notification channels you can set up, and the settings each needs.
 * Shared so the server validates and the web app builds its forms from
 * one definition. Fields marked secret go into the vault, never into
 * settings, the workspace, or logs.
 */

export type ChannelKind =
  | "app"
  | "email"
  | "discord"
  | "discord-bot"
  | "hearth-bot"
  | "ntfy"
  | "push"
  | "telegram"
  | "webhook";

export interface ChannelField {
  key: string;
  label: string;
  type: "text" | "number" | "password" | "select";
  required?: boolean;
  secret?: boolean;
  placeholder?: string;
  hint?: string;
  options?: { value: string; label: string }[];
  defaultValue?: string;
}

export const CHANNEL_FIELDS: Record<ChannelKind, ChannelField[]> = {
  // The Hearth app is turned on from each phone (Notifications, This phone), not with a form.
  app: [],
  email: [
    { key: "to", label: "Send to", type: "text", required: true, placeholder: "you@example.com" },
    {
      key: "from",
      label: "Send from",
      type: "text",
      required: true,
      placeholder: "dragon-control@example.com",
    },
    {
      key: "host",
      label: "Mail server",
      type: "text",
      required: true,
      placeholder: "smtp.example.com",
    },
    { key: "port", label: "Port", type: "number", required: true, defaultValue: "587" },
    {
      key: "security",
      label: "Connection",
      type: "select",
      defaultValue: "starttls",
      options: [
        { value: "starttls", label: "STARTTLS (usually port 587)" },
        { value: "tls", label: "TLS (usually port 465)" },
        { value: "none", label: "Unencrypted (local relays only)" },
      ],
    },
    {
      key: "certificate",
      label: "Certificate",
      type: "select",
      defaultValue: "verify",
      options: [
        { value: "verify", label: "Verify it (recommended)" },
        { value: "self-signed", label: "Allow self-signed (e.g. Proton Bridge on this machine)" },
      ],
    },
    { key: "username", label: "Username", type: "text", placeholder: "Often your email address" },
    { key: "password", label: "Password", type: "password", secret: true },
  ],
  discord: [
    {
      key: "webhookUrl",
      label: "Webhook address",
      type: "password",
      required: true,
      secret: true,
      placeholder: "https://discord.com/api/webhooks/...",
      hint: "In Discord: channel settings, Integrations, Webhooks, Copy Webhook URL.",
    },
  ],
  // Your own Discord bot posting in one channel: its messages can carry buttons (movie night
  // RSVPs), which a webhook's cannot.
  "discord-bot": [
    {
      key: "token",
      label: "Bot token",
      type: "password",
      required: true,
      secret: true,
      hint: "In the Discord Developer Portal: your app, Bot, Reset Token, then Copy. Paste it here; it goes into Hearth's vault.",
    },
    {
      key: "channel",
      label: "Channel",
      type: "text",
      required: true,
      placeholder: "https://discord.com/channels/...",
      hint: "In Discord, right-click the channel and choose Copy Link. The bot must be in that server.",
    },
  ],
  // The official Hearth bot: added to a server with one click (no token), set up in its own steps.
  "hearth-bot": [
    {
      key: "channel",
      label: "Channel",
      type: "text",
      required: true,
      hint: "Picked from the servers you added Hearth to.",
    },
  ],
  ntfy: [
    {
      key: "server",
      label: "Server",
      type: "text",
      required: true,
      defaultValue: "https://ntfy.sh",
    },
    {
      key: "topic",
      label: "Topic",
      type: "text",
      required: true,
      hint: "Anyone who knows a topic on ntfy.sh can read it; pick something hard to guess.",
    },
    {
      key: "token",
      label: "Access token",
      type: "password",
      secret: true,
      hint: "Only for protected topics.",
    },
  ],
  // Browser push is turned on from each device (Notifications, Browser push), not with a form.
  push: [],
  telegram: [
    {
      key: "token",
      label: "Bot token",
      type: "password",
      required: true,
      secret: true,
      placeholder: "123456789:AA...",
      hint: "In Telegram, message @BotFather, send /newbot, pick a name, and copy the token it gives you. Then open your new bot and press Start (or add it to a group and say hello): Hearth finds the chat itself.",
    },
  ],
  webhook: [
    {
      key: "url",
      label: "Address",
      type: "password",
      required: true,
      secret: true,
      placeholder: "https://...",
      hint: "Receives a JSON POST: title, message, severity, link. Works with Home Assistant, n8n, and similar.",
    },
  ],
};

export function isChannelKind(id: string): id is ChannelKind {
  return id in CHANNEL_FIELDS;
}

/**
 * The Hearth app on a phone (owner 12-28: "You should have a bunch of options for notifications
 * that you can toggle on or off"). Each kind of message is its own category there: a switch on
 * Hearth's Notifications page for that phone, and a notification category of its own in Android's
 * settings, under the plain name here. `route` is where Hearth decides who gets it (What goes
 * where); a category without one rides another route and is switched per phone. `on`: switched on
 * when a phone first turns notifications on; the rest start off.
 */
export interface AppNoticeCategory {
  id: string;
  name: string;
  description: string;
  /** How loudly Android shows it until the owner changes that category there. */
  importance: "high" | "default" | "low";
  route?: string;
  on?: boolean;
}

/** Requests waiting for the owner: the category the phone app has had since the Request line. */
export const APP_REQUESTS_CATEGORY = "requests-waiting";
/** Anything with no category of its own (a brief, a watch, a test). */
export const APP_OTHER_CATEGORY = "other";

export const APP_NOTICE_CATEGORIES: readonly AppNoticeCategory[] = [
  {
    id: "critical",
    name: "Systems down",
    description: "A machine offline, storage failing, or data at risk. Comes through at any hour.",
    importance: "high",
    route: "critical",
    on: true,
  },
  {
    id: "needs-you",
    name: "Needs your attention",
    description: "Something Hearth cannot sort out on its own, and when it is sorted.",
    importance: "high",
    route: "needs-you",
    on: true,
  },
  {
    id: "auto-repaired",
    name: "Fixed automatically",
    description: "What went wrong and what Hearth did about it.",
    importance: "default",
    route: "auto-repaired",
  },
  {
    id: "repair-failed",
    name: "Repair didn't hold",
    description: "Hearth tried a fix and it did not work.",
    importance: "high",
    route: "repair-failed",
  },
  {
    id: "titles-grabbed",
    name: "Titles grabbed",
    description: "A movie or show someone asked for has started downloading.",
    importance: "default",
    route: "titles-grabbed",
  },
  {
    id: "media-arrivals",
    name: "New in your library",
    description: "A movie or show is ready to watch.",
    importance: "default",
    route: "media-arrivals",
  },
  {
    id: APP_REQUESTS_CATEGORY,
    name: "Requests waiting for you",
    description: "A movie or show someone asked for by text, waiting for your yes or no.",
    importance: "high",
    on: true,
  },
  {
    id: "hearth-updates",
    name: "Hearth updates",
    description: "A new version of Hearth is out.",
    importance: "low",
    route: "hearth-updates",
  },
  {
    id: "long-work",
    name: "Long work",
    description: "A long job stalled, failed, ran late, or finished.",
    importance: "default",
    route: "long-work",
  },
  {
    id: "weekly",
    name: "Weekly summary",
    description: "One quiet note each Sunday morning.",
    importance: "low",
    route: "weekly",
  },
  {
    id: "ember-done",
    name: "Ember finished a task",
    description: "Sent when you asked Ember to tell you once a task is done.",
    importance: "high",
    route: "ember-done",
    on: true,
  },
  {
    id: "releases",
    name: "Movie releases",
    description: "Release dates for movies you asked for: announced, moved, or out today.",
    importance: "default",
    route: "releases",
  },
  {
    id: "check-in",
    name: "A word from Hearth",
    description: "What changed, a real win, or one idea. At most once a day.",
    importance: "low",
    route: "check-in",
  },
  {
    id: "agent-replies",
    name: "Answers from Ember",
    description: "An answer that took more than a moment is ready.",
    importance: "default",
    route: "agent-replies",
  },
  {
    id: APP_OTHER_CATEGORY,
    name: "Other messages",
    description: "Briefs, watches and test messages.",
    importance: "default",
  },
];

/** The category a message shows under on the phone: its own, or "Other messages". */
export function appNoticeCategory(id: string | undefined): AppNoticeCategory {
  return (
    APP_NOTICE_CATEGORIES.find((c) => c.id === id) ??
    APP_NOTICE_CATEGORIES.find((c) => c.id === APP_OTHER_CATEGORY)!
  );
}

/** How to turn the Hearth app's notifications on, in one line (Ember says it when they are off). */
export const APP_NOTICES_HOW =
  "To get a notification, turn notifications on in the Hearth app on your phone: open Notifications, then This phone.";

const TELLS_ME =
  /\b(notify|ping|alert|buzz|message|text)\s+me\b|\blet\s+me\s+know\b|\btell\s+me\b|\bsend\s+me\s+a\s+(notification|message|note|text)\b|\bgive\s+me\s+a\s+(shout|heads[- ]up)\b/;
const DONE_WORD = "(done|finished|finishes|complete|completed|completes|ready|through)";
/** "when this is done", "once you're finished", "when the update completes", "when done". */
const WHEN_DONE = new RegExp(
  `\\b(when|once|as soon as|after)\\s+(${DONE_WORD}\\b|(this|that|it|you|we|everything|all of (this|that|it)|the\\s+\\w+)('s|'re|'ve)?\\s+(\\w+\\s+){0,3}${DONE_WORD}\\b)`,
);

/**
 * Whether the owner asked, in their own words, to be told when the task is done ("notify me when
 * this is done", "let me know once it's finished", "ping me when you're done"). It takes a word
 * for telling and "when this (it, you, the update...) is done". A question about notifications
 * in general ("can you notify me when a download finishes?") is not that.
 */
export function asksToBeNotified(words: string): boolean {
  const w = words.toLowerCase().replace(/[‘’]/g, "'");
  return TELLS_ME.test(w) && WHEN_DONE.test(w);
}

/**
 * Why a destination can't be reached any more, in plain words, from the error of its last
 * delivery; undefined when the failure may pass on its own (a timeout, a busy server, a rate
 * limit). 11-13: a Discord webhook deleted in Discord answers 404 "Unknown Webhook".
 */
/** The Hearth bot isn't in the channel's server: the fix is "Add Hearth to that server". */
export const HEARTH_NOT_IN_SERVER =
  "Hearth isn't in that channel's server, so it can't post there. Add Hearth to that server, then send a test.";

export function brokenReason(error: string | null | undefined, kind?: string): string | undefined {
  if (!error) return undefined;
  // Three different fixes (the owner, 11-14), so three different messages.
  if (/not in a server you added Hearth/i.test(error)) return HEARTH_NOT_IN_SERVER;
  if (/Missing Access|Missing Permissions|\b5000[13]\b/i.test(error))
    return "That channel is private, so Hearth can't post in it. In Discord, open the channel's settings, then Permissions, and let Hearth view the channel and send messages. Or pick another channel.";
  if (/Unknown Channel|\b10003\b/i.test(error))
    return "That channel no longer exists in Discord. Pick another channel.";
  if (/Unknown Webhook|\b404\b/i.test(error))
    return kind === "discord"
      ? "This webhook was deleted in Discord, so nothing reaches it."
      : "The address it sends to no longer exists.";
  if (/Invalid Webhook Token|\b401\b|\b403\b|unauthori[sz]ed|forbidden/i.test(error))
    return "It was turned away: the key or token it uses no longer works.";
  return undefined;
}
