// What the leak guard says about the processes it had to end.

/** The helper's answer to `end`: pid:parentPid:base64(command line), separated by commas. */
export function readEnded(answer) {
  const ended = answer
    .split(",")
    .filter(Boolean)
    .map((entry) => {
      const [pid, parentPid, command] = entry.split(":");
      return {
        pid: Number(pid),
        parentPid: Number(parentPid),
        command: Buffer.from(command, "base64").toString("utf8").trim(),
      };
    });
  // A console host belongs to one of the others. On its own it's what was left: a terminal's.
  const others = ended.filter((p) => !/\bconhost\.exe\b/i.test(p.command));
  return others.length > 0 ? others : ended;
}

/**
 * @param {string} what "<file> left", say
 * @param {{ pid: number, parentPid?: number, command: string }[]} ended
 * @param {{ pid?: number, command: string, test?: string }[]} started the file's direct children
 */
export function report(what, ended, started = []) {
  const lines = ended.map((p) => {
    const own = started.find((s) => s.pid === p.pid);
    const through = own ? undefined : started.find((s) => s.pid === p.parentPid);
    const test = (own ?? through)?.test;
    return [
      `  ${p.command} (pid ${p.pid})`,
      ...(test ? [`    started by the test "${test}"`] : []),
      ...(through ? [`    through ${through.command}`] : []),
    ].join("\n");
  });
  const n = ended.length === 1 ? "a process" : `${ended.length} processes`;
  return `${what} ${n} running. A test ends what it starts; the leak guard ended:\n${lines.join("\n")}`;
}
