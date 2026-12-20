// Codex's command strings as the user would type them. Codex reports a command as one string quoted
// for a POSIX shell, whatever the platform. On Windows the program path comes in double quotes with
// every backslash escaped and the script in single quotes, so a card showed doubled backslashes:
//   "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -Command 'New-Item hello.txt'
// What the agent asked to run is the script inside that shell wrapper, which is also what the
// user would type at that shell.
// quirk: CODEX-057

const SHELLS = new Set(["powershell", "pwsh", "bash", "sh", "zsh", "cmd"]);
const SCRIPT_FLAGS = new Set(["-command", "-c", "-lc", "/c"]);
/** Inside double quotes a backslash escapes only these (POSIX). */
const DOUBLE_ESCAPES = '\\"$`\n';

/** The words of a POSIX-quoted command line; null when its quotes don't close. */
export function shellWords(s: string): string[] | null {
  const words: string[] = [];
  let word = "";
  let inWord = false;
  let i = 0;
  while (i < s.length) {
    const c = s.charAt(i);
    if (c === "'") {
      const end = s.indexOf("'", i + 1);
      if (end < 0) return null;
      word += s.slice(i + 1, end);
      i = end + 1;
      inWord = true;
    } else if (c === '"') {
      i++;
      for (;;) {
        if (i >= s.length) return null;
        const d = s.charAt(i);
        if (d === '"') break;
        const escaped = d === "\\" && i + 1 < s.length && DOUBLE_ESCAPES.includes(s.charAt(i + 1));
        word += escaped ? s.charAt(i + 1) : d;
        i += escaped ? 2 : 1;
      }
      i++;
      inWord = true;
    } else if (c === " " || c === "\t" || c === "\n") {
      if (inWord) words.push(word);
      word = "";
      inWord = false;
      i++;
    } else {
      // Codex's quoting never leaves a backslash unquoted, so one here is a Windows path's: literal.
      word += c;
      i++;
      inWord = true;
    }
  }
  if (inWord) words.push(word);
  return words;
}

/** One word as a person would type it: bare when it can be, else quoted. */
function typedWord(w: string): string {
  if (w !== "" && !/[\s"'`$;&|<>()]/.test(w)) return w;
  return w.includes('"') && !w.includes("'") ? `'${w}'` : `"${w}"`;
}

/** An argument list as typed: the script of a shell wrapper, else the words, quoted only as needed. */
export function typedArgv(argv: readonly string[]): string {
  const program =
    (argv[0] ?? "")
      .split(/[\\/]/)
      .pop()
      ?.toLowerCase()
      .replace(/\.exe$/, "") ?? "";
  const flag = argv.at(-2)?.toLowerCase() ?? "";
  if (argv.length >= 3 && SHELLS.has(program) && SCRIPT_FLAGS.has(flag)) return argv.at(-1) ?? "";
  return argv.map(typedWord).join(" ");
}

/** Codex's `command` string as typed; unchanged when its quoting doesn't parse. */
export function typedCommand(raw: string): string {
  const argv = shellWords(raw);
  return argv && argv.length > 0 ? typedArgv(argv) : raw;
}
