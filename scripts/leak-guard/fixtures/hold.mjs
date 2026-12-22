// Runs until the test it is connected to goes away.
import { connect } from "node:net";

connect(Number(process.argv[2]), "127.0.0.1", () => console.log("up"))
  .on("error", () => {})
  .on("close", () => process.exit())
  .resume();
