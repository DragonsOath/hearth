/* eslint-disable @typescript-eslint/no-require-imports */
// Tests only: a stand-in for the `claude` and `codex` programs that answers the way the real ones
// do (shapes copied from Claude Code 2.1.330 and Codex 0.177.3, 12-23), so the Council's and the
// War Room's real runners, switches and stream handling are what the tests exercise.
//
//   node fake-cli.cjs claude -p --output-format stream-json ...   (prompt on standard input)
//   node fake-cli.cjs codex exec [fork|resume] --json ... [id] -  (prompt on standard input)
//   node fake-cli.cjs claude auth status --json
//   node fake-cli.cjs codex login status
//
// FAKE_CLI_HOME      a folder holding .claude and .codex, shaped like the real stores
// FAKE_CLI_LOG       a file that gets one JSON line per run: {cli, args, prompt, cwd}
// FAKE_CLI_SIGNED_OUT "claude", "codex" or "claude,codex": that program says it is signed out
const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");

const [cli, ...args] = process.argv.slice(2);
const home = process.env.FAKE_CLI_HOME || path.join(require("node:os").tmpdir(), "fake-cli-home");
const signedOut = (process.env.FAKE_CLI_SIGNED_OUT || "").split(",").includes(cli);
const has = (flag) => args.includes(flag);
const after = (flag) => (has(flag) ? args[args.indexOf(flag) + 1] : undefined);
const out = (o) => process.stdout.write(JSON.stringify(o) + "\n");

function walk(dir, found = []) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return found;
  }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, found);
    else found.push(p);
  }
  return found;
}

/** The first thing the owner said in a stored chat (what a copy "remembers"). */
function firstWords(file) {
  // What the programs wrap around a turn (caveats, environment blocks) is not the owner's words.
  const own = (t) => t.replace(/<([a-z][\w-]*)(\s[^>]*)?>[\s\S]*?<\/\1>/gi, " ").trim();
  for (const line of fs.readFileSync(file, "utf8").split("\n")) {
    let said = "";
    try {
      const j = JSON.parse(line);
      if (j.type === "user") {
        const c = j.message && j.message.content;
        said = typeof c === "string" ? c : c.map((b) => b.text || "").join(" ");
      } else if (j.type === "response_item" && j.payload && j.payload.role === "user")
        said = j.payload.content.map((b) => b.text || "").join(" ");
    } catch {
      /* not a line of JSON */
    }
    if (own(said)) return own(said);
  }
  return "";
}

// A long answer, for the tests of how the room shows one (its first lines on a card, the whole of
// it in the reader). Asked for by a task that says "Answer in detail."; made-up, like all of this.
function detail(who) {
  return [
    `Why ${who} would do it this way: the people who come decide whether it worked, so everything starts from them and works backwards to what has to be ready on the day.`,
    "First, the ground. Walk the street at the hour it will happen. Count where tables can stand, where a queue would form, and where a pram or a wheelchair gets stuck. Write it down the same evening while it is fresh.",
    "Second, the helpers. Six names are better than twenty maybes. Each one gets a single job with a start time and an end time, and a second person who knows that job in case the first is ill.",
    "Third, the money. Decide what is free, what is sold and who holds the float. A paper sheet at each table is enough: what came in, what went out, initialled at the end.",
    "Fourth, the weather. Have the wet plan written before the invitations go out, not after: which stalls move under cover, which are dropped, and who makes that call at eight in the morning.",
    "Fifth, the day after. Thank everyone by name, count what was left over, and write three lines on what to change. That page is the first thing next year's plan needs.",
    `What ${who} is least sure of: whether the neighbours at the far end have been asked. That is worth one knock on each door before anything else is decided.`,
  ].join("\n\n");
}

function reply(who, prompt, remembered, canWrite) {
  const turn = (/YOUR TURN: ([^\n]+)/.exec(prompt) || [])[1] || "";
  const memory = remembered ? ` I remember our earlier chat: "${remembered}".` : "";
  const long = prompt.includes("Answer in detail.") ? `\n\n${detail(who)}` : "";
  // The seat that knows the owner (a made-up sample person, like everything here).
  if (/^TELL THE COUNCIL ABOUT THE OWNER/.test(turn))
    return `${who}, on the owner:${memory} they ran a small bakery for six years, hold a food safety certificate, and like short written plans.`;
  if (/^ROUND 1/.test(turn))
    return `${who}'s own plan:${memory}\n1. Decide what matters most.\n2. Make a short list.\n3. Check it with someone.\nBiggest risk: starting too late.
Two questions for you. How many people are coming? Is there a budget?${long}`;
  if (/^ROUND/.test(turn))
    return prompt.includes("DEVIL'S ADVOCATE: this round that is you")
      ? `${who}, arguing the other side: the list is too long and nobody owns it. I would cut it in half.${long}\nVERDICT: KEEP DEBATING`
      : `${who}: the plans mostly agree. I would merge them and keep the short list.${long}\nVERDICT: AGREE`;
  if (/^DRAFT THE PLAN/.test(turn)) {
    // The prompt says who can own a step ("Owner is one of: Claude Code, Codex, Claude, ChatGPT,
    // You."): the first two of this Council's own seats get one each.
    const listed = (/Owner is one of: ([^\n]*?), You\./.exec(prompt) || [])[1];
    const owners = (listed || "Claude Code, Codex").split(", ").filter(Boolean);
    return `1. [${owners[0]}] Write the plan to plan.md\n2. [${owners[1] || owners[0]}] Check the list in plan.md\n\nWhy this plan: it is the shortest path that everyone agreed on.`;
  }
  if (/^OBJECT/.test(turn)) return "NO OBJECTION";
  const step = /^DO STEP (\d+)/.exec(turn);
  if (step) {
    if (canWrite)
      fs.appendFileSync(path.join(process.cwd(), "plan.md"), `Step ${step[1]} by ${who}.\n`);
    return `Done with step ${step[1]}. Open plan.md to see it.`;
  }
  if (/^REVIEW STEP/.test(turn)) return "LOOKS GOOD";
  if (/^ANSWER THE OWNER/.test(turn)) return `${who} here: yes, that works.${memory}`;
  if (/^APPROVED OUTSIDE ACTION/.test(turn)) return "Done as approved. Confirmation: fake-123.";
  // The War Room: the owner's message comes last (after any handover).
  const asked = prompt.split("The owner's new message:\n\n").pop().trim().split("\n").pop();
  return `Heard you: ${asked}.${memory}`;
}

// The name a seat was given comes right after "You are" ("You are Ash, a Codex agent and ...").
// ("You are taking part" and "You are joining a Council" open other lines and are not names.)
const whoIn = (prompt, fallback) =>
  (/You are (?!taking |joining )([^,.\n]{1,40}?)[,.]/.exec(prompt) || [])[1] || fallback;

function readStdin(then) {
  let text = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (c) => (text += c));
  process.stdin.on("end", () => then(text));
}

function log(prompt) {
  if (process.env.FAKE_CLI_LOG)
    fs.appendFileSync(
      process.env.FAKE_CLI_LOG,
      JSON.stringify({ cli, args, prompt, cwd: process.cwd() }) + "\n",
    );
}

/* ---------- claude ---------- */

function claude() {
  if (args[0] === "auth" && args[1] === "status") {
    // `claude auth status --json`
    out(
      signedOut
        ? { loggedIn: false, authMethod: "none", apiProvider: "firstParty" }
        : {
            loggedIn: true,
            authMethod: "claude.ai",
            apiProvider: "firstParty",
            email: "owner@example.test",
            subscriptionType: "max",
          },
    );
    process.exitCode = signedOut ? 1 : 0;
    return;
  }
  readStdin((prompt) => {
    log(prompt);
    const resume = after("--resume");
    const store = path.join(home, ".claude", "projects");
    const source = resume
      ? walk(store).find((f) => path.basename(f) === `${resume}.jsonl`)
      : undefined;
    if (signedOut) {
      const sid = randomUUID();
      out({ type: "system", subtype: "init", session_id: sid, tools: [], mcp_servers: [] });
      out({
        type: "result",
        subtype: "success",
        is_error: true,
        result: "Not logged in · Please run /login",
        session_id: sid,
        num_turns: 0,
        duration_ms: 3,
        total_cost_usd: 0,
      });
      process.exitCode = 1;
      return;
    }
    if (resume && !source) {
      // What the real program prints for an id it does not have.
      out({
        type: "result",
        subtype: "error_during_execution",
        duration_ms: 0,
        duration_api_ms: 0,
        is_error: true,
        num_turns: 0,
        stop_reason: null,
        session_id: randomUUID(),
        total_cost_usd: 0,
        usage: {},
        modelUsage: {},
        permission_denials: [],
        errors: [`No conversation found with session ID: ${resume}`],
      });
      process.stderr.write(`No conversation found with session ID: ${resume}\n`);
      process.exitCode = 1;
      return;
    }
    // A copy gets its own id; continuing a chat keeps it.
    const sid = resume && !has("--fork-session") ? resume : randomUUID();
    const tools = has("--tools")
      ? after("--tools").split(",").filter(Boolean)
      : ["Bash", "Read", "Edit", "Write", "Glob", "Grep", "WebFetch", "WebSearch"];
    const who = whoIn(`${after("--system-prompt") || ""}\n${prompt}`, "Claude Code");
    const text = reply(who, prompt, source ? firstWords(source) : "", tools.includes("Write"));
    out({
      type: "system",
      subtype: "init",
      cwd: process.cwd(),
      session_id: sid,
      tools,
      mcp_servers: [],
      model: "claude-fake-1",
      permissionMode: after("--permission-mode") || "default",
      slash_commands: [],
      apiKeySource: "none",
    });
    out({
      type: "assistant",
      message: {
        id: "msg_fake",
        type: "message",
        role: "assistant",
        model: "claude-fake-1",
        content: [{ type: "text", text }],
        stop_reason: "end_turn",
      },
      parent_tool_use_id: null,
      session_id: sid,
    });
    out({
      type: "result",
      subtype: "success",
      is_error: false,
      duration_ms: 12,
      duration_api_ms: 10,
      num_turns: 1,
      result: text,
      stop_reason: "end_turn",
      session_id: sid,
      total_cost_usd: 0,
      usage: { input_tokens: 10, output_tokens: 10 },
      permission_denials: [],
    });
    if (!has("--no-session-persistence")) {
      const dir = path.join(store, process.cwd().replace(/[^A-Za-z0-9]/g, "-"));
      fs.mkdirSync(dir, { recursive: true });
      const line = (o) => JSON.stringify(o) + "\n";
      const at = new Date().toISOString();
      fs.appendFileSync(
        path.join(dir, `${sid}.jsonl`),
        (source && sid !== resume ? fs.readFileSync(source, "utf8") : "") +
          line({
            parentUuid: null,
            isSidechain: false,
            type: "user",
            message: { role: "user", content: prompt },
            uuid: randomUUID(),
            timestamp: at,
            cwd: process.cwd(),
            sessionId: sid,
            version: "2.1.330",
          }) +
          line({
            type: "assistant",
            message: { role: "assistant", content: [{ type: "text", text }] },
            uuid: randomUUID(),
            timestamp: at,
            cwd: process.cwd(),
            sessionId: sid,
          }),
      );
    }
    process.exitCode = 0;
    return;
  });
}

/* ---------- codex ---------- */

function codex() {
  if (args[0] === "login" && args[1] === "status") {
    process.stdout.write(signedOut ? "Not logged in\n" : "Logged in using ChatGPT\n");
    process.exitCode = signedOut ? 1 : 0;
    return;
  }
  if (args[0] !== "exec") {
    process.stderr.write(`error: unrecognized subcommand '${args[0]}'\n`);
    process.exitCode = 2;
    return;
  }
  const mode = args[1] === "fork" || args[1] === "resume" ? args[1] : "new";
  // `codex exec fork|resume [OPTIONS] <SESSION_ID> -`: the id is the argument before the "-".
  const given = mode === "new" ? undefined : args[args.length - 2];
  readStdin((prompt) => {
    log(prompt);
    const store = path.join(home, ".codex", "sessions");
    const source = given ? walk(store).find((f) => f.endsWith(`${given}.jsonl`)) : undefined;
    if (signedOut) {
      process.stderr.write("Error: Not logged in. Run `codex login` to sign in.\n");
      process.exitCode = 1;
      return;
    }
    if (given && !source) {
      // What the real program prints for an id it does not have (nothing on standard output).
      process.stderr.write(
        `Error: thread/read: thread/read failed: thread not loaded: ${given} (code -32600)\n`,
      );
      process.exitCode = 1;
      return;
    }
    const id = mode === "resume" ? given : randomUUID();
    const sandbox =
      after("-s") || (/sandbox_mode="([a-z-]+)"/.exec(args.join(" ")) || [])[1] || "read-only";
    const who = whoIn(prompt, "Codex");
    const text = reply(who, prompt, source ? firstWords(source) : "", sandbox !== "read-only");
    out({ type: "thread.started", thread_id: id });
    out({ type: "turn.started" });
    out({ type: "item.completed", item: { id: "item_0", type: "agent_message", text } });
    out({
      type: "turn.completed",
      usage: {
        input_tokens: 10,
        cached_input_tokens: 0,
        cache_write_input_tokens: 0,
        output_tokens: 10,
        reasoning_output_tokens: 0,
      },
    });
    if (!has("--ephemeral")) {
      const dir = path.join(store, "2026", "12", "23");
      fs.mkdirSync(dir, { recursive: true });
      const line = (o) => JSON.stringify(o) + "\n";
      const at = new Date().toISOString();
      const file =
        mode === "resume" ? source : path.join(dir, `rollout-2026-12-23T00-00-00-${id}.jsonl`);
      fs.appendFileSync(
        file,
        (mode === "resume"
          ? ""
          : line({
              timestamp: at,
              ordinal: 0,
              type: "session_meta",
              payload: {
                id,
                session_id: id,
                timestamp: at,
                cwd: process.cwd(),
                originator: "codex_exec",
                cli_version: "0.177.3",
                source: "exec",
                thread_source: "user",
              },
            })) +
          // A copy carries the first words of the chat it was made from, as the real one does.
          (mode === "fork"
            ? line({
                timestamp: at,
                type: "response_item",
                payload: {
                  type: "message",
                  role: "user",
                  content: [{ type: "input_text", text: firstWords(source) }],
                },
              })
            : "") +
          line({
            timestamp: at,
            type: "response_item",
            payload: {
              type: "message",
              role: "user",
              content: [{ type: "input_text", text: prompt }],
            },
          }),
      );
    }
    process.exitCode = 0;
    return;
  });
}

if (cli === "claude") claude();
else if (cli === "codex") codex();
else {
  process.stderr.write("fake-cli: say claude or codex first\n");
  process.exitCode = 2;
}
