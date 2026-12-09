/** Thin entrypoint: drive the pure CLI core and hand its result to the process. */
import { runCli } from "./cli.js";

// `mcp` is dispatched before the CLI parser (it must not be swallowed by
// --help/version handling) and loads the server module lazily, only here.
if (process.argv[2] === "mcp") {
  const { runMcpStdio } = await import("./mcp/server.js");
  await runMcpStdio();
} else {
  const { stdout, stderr, exitCode } = await runCli(process.argv.slice(2));

  if (stdout) process.stdout.write(stdout);
  if (stderr) process.stderr.write(stderr);
  process.exitCode = exitCode;
}
