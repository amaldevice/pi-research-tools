/** Thin entrypoint: drive the pure CLI core and hand its result to the process. */
import { runCli } from "./cli.js";
import { parseMcpToolsFlag, resolveToolNames } from "./mcp/tool-selection.js";

// `mcp` is dispatched before the CLI parser (it must not be swallowed by
// --help/version handling) and loads the server module lazily, only here.
// The --tools flag is parsed/validated cheaply first (pure module, no tool
// imports); an unknown value is a startup error on stderr, exit 2, before
// any protocol byte is written.
if (process.argv[2] === "mcp") {
  try {
    const toolNames = resolveToolNames(parseMcpToolsFlag(process.argv.slice(3)));
    const { runMcpStdio, createMcpProtocol } = await import("./mcp/server.js");
    await runMcpStdio(process.stdin, process.stdout, createMcpProtocol(toolNames));
  } catch (error) {
    process.stderr.write(
      `Error: ${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exitCode = 2;
  }
} else {
  const { stdout, stderr, exitCode } = await runCli(process.argv.slice(2));

  if (stdout) process.stdout.write(stdout);
  if (stderr) process.stderr.write(stderr);
  process.exitCode = exitCode;
}
