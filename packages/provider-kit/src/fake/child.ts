// The fake provider process. Started by the fake adapter as `node child.ts`; speaks JSON lines on
// stdio like a real provider.
import { play } from "./player.ts";

play({
  stdin: process.stdin,
  stdout: process.stdout,
  stderr: process.stderr,
  exit: (code) => process.exit(code),
});
