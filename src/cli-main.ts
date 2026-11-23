/** Thin entrypoint: drive the pure CLI core and hand its result to the process. */
import { runCli } from "./cli.js";

const { stdout, stderr, exitCode } = await runCli(process.argv.slice(2));

if (stdout) process.stdout.write(stdout);
if (stderr) process.stderr.write(stderr);
process.exitCode = exitCode;
