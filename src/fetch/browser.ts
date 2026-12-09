import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isBlockedAddress as defaultBlockedCheck } from "./address-policy.js";
import { validateUrl, type BlockedAddressCheck } from "./http-client.js";

/** Spec #60 browser strategy: one 45-second wall clock per call. */
export const BROWSER_TIMEOUT_MS = 45_000;
/** Minimum agent-browser version (the tested release in the research doc). */
export const MIN_AGENT_BROWSER_VERSION = "0.45.0";
export const BROWSER_IDLE_TIMEOUT = "1m";
const BROWSER_IDLE_TIMEOUT_MS = 60_000;
const BROWSER_MAX_SESSIONS = 2;
const CLOSE_TIMEOUT_MS = 5_000;

export interface BrowserFetchOptions {
  signal?: AbortSignal;
  /** Wall-clock budget in ms; defaults to {@link BROWSER_TIMEOUT_MS}. */
  timeoutMs?: number;
  /** Injectable blocked-address check, shared with the HTTP pipeline. */
  isBlockedAddress?: BlockedAddressCheck;
}

export interface BrowserFetchResult {
  text: string;
  title: string;
  finalUrl: string;
  contentType: string;
}

const INSTALL_STEPS =
  "Install it with `npm install -g agent-browser` then `agent-browser install`, " +
  `and make sure the version is ${MIN_AGENT_BROWSER_VERSION} or newer (\`agent-browser --version\`).`;

function unavailable(reason: string): Error {
  return new Error(`agent-browser unavailable: ${reason}. ${INSTALL_STEPS}`);
}

function cancelledError(): Error {
  return new Error("Browser fetch cancelled");
}

function parseVersion(text: string): [number, number, number] | null {
  const m = /^agent-browser (\d+)\.(\d+)\.(\d+)/m.exec(text);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

function belowMinimum(v: [number, number, number]): boolean {
  const min = MIN_AGENT_BROWSER_VERSION.split(".").map(Number) as [number, number, number];
  for (let i = 0; i < 3; i += 1) {
    if (v[i] < min[i]) return true;
    if (v[i] > min[i]) return false;
  }
  return false;
}

interface RunOutcome {
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  aborted: boolean;
}

function runProcess(
  bin: string,
  args: string[],
  opts: { cwd: string; env: NodeJS.ProcessEnv; timeoutMs: number; signal?: AbortSignal },
): Promise<RunOutcome> {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, {
      cwd: opts.cwd,
      env: opts.env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let timedOut = false;
    let aborted = false;
    let settled = false;

    const kill = () => {
      child.kill("SIGTERM");
      setTimeout(() => child.kill("SIGKILL"), 2_000).unref();
    };
    const timer = setTimeout(
      () => {
        timedOut = true;
        kill();
      },
      Math.max(0, opts.timeoutMs),
    );
    const onAbort = () => {
      aborted = true;
      kill();
    };
    if (opts.signal) {
      if (opts.signal.aborted) {
        aborted = true;
        kill();
      } else {
        opts.signal.addEventListener("abort", onAbort, { once: true });
      }
    }

    child.stdout.on("data", (chunk: Buffer) => stdoutChunks.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => stderrChunks.push(chunk));
    child.on("error", (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      opts.signal?.removeEventListener("abort", onAbort);
      reject(error);
    });
    child.on("close", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      opts.signal?.removeEventListener("abort", onAbort);
      resolve({
        code,
        stdout: Buffer.concat(stdoutChunks).toString("utf8"),
        stderr: Buffer.concat(stderrChunks).toString("utf8"),
        timedOut,
        aborted,
      });
    });
  });
}

let fixedRunDir: string | null = null;

/**
 * A fixed working directory and fixed config under the OS temp dir, so a
 * project's own `./agent-browser.json` can never configure our runs
 * (research: agent-browser-strategy.md, "Project config").
 */
function browserRunLocation(): { cwd: string; configPath: string } {
  if (fixedRunDir === null) {
    fixedRunDir = join(tmpdir(), "pi-research-agent-browser");
    mkdirSync(fixedRunDir, { recursive: true });
    writeFileSync(
      join(fixedRunDir, "agent-browser.json"),
      `${JSON.stringify({ idleTimeout: BROWSER_IDLE_TIMEOUT, maxSessions: BROWSER_MAX_SESSIONS })}\n`,
    );
  }
  return { cwd: fixedRunDir, configPath: join(fixedRunDir, "agent-browser.json") };
}

function browserEnv(configPath: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    AGENT_BROWSER_NO_VERSION_CHECK: "1",
    AGENT_BROWSER_MAX_SESSIONS: String(BROWSER_MAX_SESSIONS),
    AGENT_BROWSER_IDLE_TIMEOUT_MS: String(BROWSER_IDLE_TIMEOUT_MS),
    AGENT_BROWSER_CONFIG: configPath,
  };
  // Isolation: never inherit a setting that would attach to the user's
  // Chrome/profile/state (spec #60: --auto-connect/--profile/--state unsupported).
  delete env.AGENT_BROWSER_AUTO_CONNECT;
  delete env.AGENT_BROWSER_PROFILE;
  delete env.AGENT_BROWSER_STATE;
  delete env.AGENT_BROWSER_CDP;
  delete env.AGENT_BROWSER_SESSION;
  return env;
}

/** Successful `--version` probes, cached per binary path for the process. */
const versionCache = new Map<string, string>();

async function checkVersion(
  bin: string,
  run: { cwd: string; env: NodeJS.ProcessEnv },
  budget: { timeoutMs: number; signal?: AbortSignal },
): Promise<void> {
  const cached = versionCache.get(bin);
  if (cached !== undefined) return;
  let outcome: RunOutcome;
  try {
    outcome = await runProcess(bin, ["--version"], { ...run, ...budget });
  } catch {
    throw unavailable(`could not run '${bin}' (not found on PATH?)`);
  }
  if (outcome.aborted) throw cancelledError();
  if (outcome.timedOut) throw unavailable(`'${bin} --version' timed out`);
  const version = parseVersion(outcome.stdout);
  if (outcome.code !== 0 || version === null) {
    throw unavailable(`could not determine the version of '${bin}'`);
  }
  if (belowMinimum(version)) {
    throw unavailable(
      `'${bin}' is version ${version.join(".")}, older than the required ${MIN_AGENT_BROWSER_VERSION}`,
    );
  }
  versionCache.set(bin, version.join("."));
}

type BatchEntry = {
  command?: unknown;
  success?: unknown;
  error?: unknown;
  result?: Record<string, unknown> | null;
  data?: Record<string, unknown> | null;
};

function entryResult(entry: BatchEntry | undefined): Record<string, unknown> {
  return entry?.result ?? entry?.data ?? {};
}

function entryFor(entries: BatchEntry[], name: string): BatchEntry | undefined {
  return entries.find((e) => Array.isArray(e?.command) && (e.command as unknown[])[0] === name);
}

/**
 * Render one URL through agent-browser's own isolated headless Chrome:
 * one `batch --json` call running `open`, a `networkidle` wait, then `read`
 * steps (no `--bail`, so a failed wait is tolerated and `read` still runs;
 * only a failed `open` is fatal). A unique session is always closed,
 * including on error and cancel. URL validation (scheme, credentials,
 * blocked host) reuses the HTTP pipeline's check before launch.
 */
export async function fetchViaBrowser(
  input: string,
  options: BrowserFetchOptions = {},
): Promise<BrowserFetchResult> {
  const check = options.isBlockedAddress ?? defaultBlockedCheck;
  const url = validateUrl(input, check);
  if (options.signal?.aborted) throw cancelledError();

  const timeoutMs = options.timeoutMs ?? BROWSER_TIMEOUT_MS;
  const deadline = Date.now() + timeoutMs;
  const remaining = () => Math.max(0, deadline - Date.now());

  const { cwd, configPath } = browserRunLocation();
  const env = browserEnv(configPath);
  const bin = process.env.FETCH_PAGE_BROWSER_BIN || "agent-browser";

  await checkVersion(bin, { cwd, env }, { timeoutMs: remaining(), signal: options.signal });

  const session = `pi-research-${randomUUID()}`;
  const globalArgs = ["--session", session, "--idle-timeout", BROWSER_IDLE_TIMEOUT];

  try {
    let batch: RunOutcome;
    try {
      batch = await runProcess(
        bin,
        [...globalArgs, "batch", "--json", `open ${url.href}`, "wait --load networkidle", "read"],
        { cwd, env, timeoutMs: remaining(), signal: options.signal },
      );
    } catch {
      throw unavailable(`could not run '${bin}' (not found on PATH?)`);
    }
    if (batch.aborted) throw cancelledError();
    if (batch.timedOut) throw new Error(`Browser fetch timed out after ${timeoutMs} ms`);

    let entries: BatchEntry[];
    try {
      const parsed: unknown = JSON.parse(batch.stdout);
      if (!Array.isArray(parsed)) throw new Error("batch output is not an array");
      entries = parsed as BatchEntry[];
    } catch {
      const detail = batch.stderr.trim() || batch.stdout.trim().slice(0, 200);
      throw new Error(`agent-browser batch failed (exit ${batch.code}): ${detail}`);
    }

    const open = entryFor(entries, "open");
    if (!open || open.success !== true) {
      throw new Error(
        `Navigation failed: ${typeof open?.error === "string" ? open.error : "open failed"}`,
      );
    }
    // A failed networkidle wait is tolerated: `read` still ran (no --bail).

    const read = entryFor(entries, "read");
    if (!read || read.success !== true) {
      throw new Error(
        `agent-browser read failed: ${typeof read?.error === "string" ? read.error : "no read result"}`,
      );
    }
    const readResult = entryResult(read);
    const openResult = entryResult(open);
    const text = typeof readResult.content === "string" ? readResult.content : "";
    const finalUrl =
      typeof readResult.finalUrl === "string"
        ? readResult.finalUrl
        : typeof openResult.url === "string"
          ? openResult.url
          : url.href;
    const title =
      typeof openResult.title === "string"
        ? openResult.title
        : typeof readResult.title === "string"
          ? readResult.title
          : "";
    const contentType =
      typeof readResult.contentType === "string" ? readResult.contentType : "text/html";
    return { text, title, finalUrl, contentType };
  } finally {
    // Always closed, including on error/cancel; best-effort with a short grace.
    try {
      await runProcess(bin, [...globalArgs, "close"], {
        cwd,
        env,
        timeoutMs: CLOSE_TIMEOUT_MS,
      });
    } catch {
      // Session launched nothing closable (e.g. binary vanished); nothing to do.
    }
  }
}
