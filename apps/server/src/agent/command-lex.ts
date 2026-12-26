/**
 * Reads a shell command the way the shell would split it, far enough to judge each part
 * (agent/command-check.ts): words with their quotes and escapes undone, the files it writes and
 * reads through redirection, and where one command ends and the next begins. One pass, left to
 * right, linear time whatever the input.
 *
 * It never guesses. Anything it can't follow with confidence (a command inside a command, bracket
 * groups, quotes that don't close, a here-document) is reported as `unreadable`, and the caller
 * counts the whole command as a change.
 */

export interface Word {
  /** The word as the program receives it: quotes and escapes removed. */
  text: string;
  /** Part of it was in quotes or escaped. */
  quoted: boolean;
  /** It has an unquoted variable, wildcard, tilde or brace: its real value is only known when it runs. */
  dynamic: boolean;
}

export interface Part {
  /** The program and its arguments. */
  words: Word[];
  /** Files its output goes to (`>` and `>>`). */
  writes: { target: Word; append: boolean }[];
  /** Files it reads with `<`. */
  reads: Word[];
  /** Its input is the output of the part before it (`|`). */
  piped: boolean;
}

export interface Lexed {
  parts: Part[];
  /** Comment lines before the first command: the AI's plain words when its tool has no other field. */
  comment: string;
  /** Why Hearth can't read it with confidence, in plain words. Never a read. */
  unreadable?: string;
}

export const UNREADABLE = {
  inside: "it runs another command inside itself",
  grouped: "it groups commands in brackets",
  broken: "its quotes or redirections don't close",
  heredoc: "it feeds text into a program with <<",
  oddQuotes: "it uses a kind of quoting Hearth doesn't read",
} as const;

const isDigit = (c: string | undefined) => c !== undefined && c >= "0" && c <= "9";

export function lex(command: string): Lexed {
  const s = command;
  const n = s.length;
  const parts: Part[] = [];
  const comments: string[] = [];
  let unreadable: string | undefined;
  const cant = (why: string) => {
    unreadable ??= why;
  };
  const fresh = (piped: boolean): Part => ({ words: [], writes: [], reads: [], piped });
  let part = fresh(false);
  let word: Word | null = null;
  // A redirection waiting for the file name that follows it.
  let pending: "write" | "append" | "read" | null = null;
  let seenCode = false;
  const open = () => (word ??= { text: "", quoted: false, dynamic: false });
  const endWord = () => {
    if (!word) return;
    seenCode = true;
    if (pending === "read") part.reads.push(word);
    else if (pending) part.writes.push({ target: word, append: pending === "append" });
    else part.words.push(word);
    pending = null;
    word = null;
  };
  const endPart = (piped: boolean) => {
    endWord();
    if (pending) cant(UNREADABLE.broken);
    pending = null;
    if (part.words.length || part.writes.length || part.reads.length) parts.push(part);
    part = fresh(piped);
  };
  /** A number touching a redirection is the output it redirects ("2>"), not a word. */
  const dropFd = () => {
    if (word && !word.quoted && /^\d+$/.test(word.text)) word = null;
    else endWord();
  };

  for (let i = 0; i < n; i++) {
    const c = s[i]!;
    const next = s[i + 1];
    if (c === "\\") {
      if (next === undefined) {
        cant(UNREADABLE.broken);
        break;
      }
      // A backslash before a line end joins the lines; before anything else, that character is literal.
      if (next !== "\n") {
        const w = open();
        w.text += next;
        w.quoted = true;
      }
      i++;
      continue;
    }
    if (c === "'") {
      const end = s.indexOf("'", i + 1);
      const w = open();
      w.quoted = true;
      w.text += s.slice(i + 1, end < 0 ? n : end);
      if (end < 0) {
        cant(UNREADABLE.broken);
        break;
      }
      i = end;
      continue;
    }
    if (c === '"') {
      const w = open();
      w.quoted = true;
      let j = i + 1;
      for (; j < n && s[j] !== '"'; j++) {
        const d = s[j]!;
        if (d === "\\" && j + 1 < n && '"\\$`\n'.includes(s[j + 1]!)) {
          j++;
          if (s[j] !== "\n") w.text += s[j];
          continue;
        }
        // Double quotes still run $(...) and backticks, and still fill in variables.
        if (d === "`" || (d === "$" && s[j + 1] === "(")) cant(UNREADABLE.inside);
        if (d === "$") w.dynamic = true;
        w.text += d;
      }
      if (j >= n) {
        cant(UNREADABLE.broken);
        break;
      }
      i = j;
      continue;
    }
    if (c === "`") {
      cant(UNREADABLE.inside);
      open().text += c;
      continue;
    }
    if (c === "$") {
      if (next === "(") cant(UNREADABLE.inside);
      // $'...' and $"..." have escape rules of their own.
      else if (next === "'" || next === '"') cant(UNREADABLE.oddQuotes);
      const w = open();
      w.text += c;
      w.dynamic = true;
      continue;
    }
    if ((c === "<" || c === ">") && next === "(") {
      cant(UNREADABLE.inside);
      i++;
      continue;
    }
    if (c === "(" || c === ")") {
      cant(UNREADABLE.grouped);
      endWord();
      continue;
    }
    // "#" starting a word begins a comment that runs to the end of the line (quotes inside it
    // mean nothing: a comment with an apostrophe must not swallow the lines after it).
    if (c === "#" && !word) {
      let end = s.indexOf("\n", i);
      if (end < 0) end = n;
      if (!seenCode && !part.words.length) comments.push(s.slice(i + 1, end).trim());
      i = end - 1;
      continue;
    }
    if (c === " " || c === "\t" || c === "\r") {
      endWord();
      continue;
    }
    if (c === "\n" || c === ";") {
      endPart(false);
      continue;
    }
    if (c === "|") {
      if (next === "|") {
        i++;
        endPart(false);
      } else {
        if (next === "&") i++;
        endPart(true);
      }
      continue;
    }
    if (c === "&") {
      if (next === "&") {
        i++;
        endPart(false);
        continue;
      }
      // "&> file" and "&>> file": both outputs into a file.
      if (next === ">") {
        endWord();
        i++;
        if (s[i + 1] === ">") {
          i++;
          pending = "append";
        } else pending = "write";
        continue;
      }
      // Run in the background: the next command starts at once.
      endPart(false);
      continue;
    }
    if (c === ">") {
      dropFd();
      let j = i + 1;
      let mode: "write" | "append" = "write";
      if (s[j] === ">") {
        mode = "append";
        j++;
      }
      if (s[j] === "|") j++;
      if (s[j] === "&") {
        j++;
        let k = j;
        while (k < n && (isDigit(s[k]) || s[k] === "-")) k++;
        // ">&1", ">&2", ">&-": into another output, not a file.
        if (k > j) {
          i = k - 1;
          continue;
        }
      }
      pending = mode;
      i = j - 1;
      continue;
    }
    if (c === "<") {
      dropFd();
      if (next === "<") {
        cant(UNREADABLE.heredoc);
        while (s[i + 1] === "<") i++;
        continue;
      }
      if (next === "&") {
        let k = i + 2;
        while (k < n && (isDigit(s[k]) || s[k] === "-")) k++;
        i = k - 1;
        continue;
      }
      // "<> file" opens it for reading and writing.
      if (next === ">") {
        pending = "write";
        i++;
        continue;
      }
      pending = "read";
      continue;
    }
    const w = open();
    w.text += c;
    if (c === "*" || c === "?" || c === "~" || c === "{" || c === "[") w.dynamic = true;
  }
  endPart(false);
  return { parts, comment: comments.join(" ").trim(), ...(unreadable ? { unreadable } : {}) };
}
