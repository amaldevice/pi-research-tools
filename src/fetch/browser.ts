import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { lookup as dnsLookup } from "node:dns";
import { mkdirSync, writeFileSync } from "node:fs";
import { isIP } from "node:net";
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

/** Resolves a hostname to IP addresses; injectable so tests stay offline. */
export type HostResolver = (hostname: string) => Promise<string[]>;

export interface BrowserFetchOptions {
  signal?: AbortSignal;
  /** Wall-clock budget in ms; defaults to {@link BROWSER_TIMEOUT_MS}. */
  timeoutMs?: number;
  /** Injectable blocked-address check, shared with the HTTP pipeline. */
  isBlockedAddress?: BlockedAddressCheck;
  /** Injectable host resolver for the resolves-to-public check; defaults to DNS. */
  resolveHost?: HostResolver;
}

/**
 * Browser failure kinds (#75). agent-browser exits 1 for every failure, so
 * the kind is classified from the failure message text (research table in
 * docs/research/agent-browser-strategy.md, "Exit codes and failures") and
 * carried as an `agent-browser <kind>:` prefix on the error message.
 */
export type BrowserFailureKind = "unavailable" | "navigation" | "timeout" | "blocked";

/**
 * Classify one agent-browser failure message:
 * unavailable — our own prefix, or a binary that cannot be run/found;
 * timeout — "operation timed out", the outcome_unknown navigation stall
 *   ("Resource temporarily unavailable (os error 35)"), timeouts generally;
 * blocked — domain not in the allowed list, ERR_BLOCKED_BY_RESPONSE,
 *   ERR_UNSAFE_PORT (browser-blocked port), Cloudflare/403 challenges;
 * navigation — everything else the research recorded (net::ERR_NAME_NOT_RESOLVED,
 *   ERR_CONNECTION_REFUSED, DNS errors, HTTP-status read failures).
 */
export function classifyBrowserFailure(message: string): BrowserFailureKind {
  if (message.startsWith("agent-browser unavailable:") || /not found on PATH/.test(message)) {
    return "unavailable";
  }
  if (/timed out|timeout|resource temporarily unavailable|outcome_unknown/i.test(message)) {
    return "timeout";
  }
  if (
    /not in the allowed domains|allowed domains list|err_blocked|err_unsafe_port|cloudflare|access denied|forbidden|\b403\b/i.test(
      message,
    )
  ) {
    return "blocked";
  }
  return "navigation";
}

function browserError(kind: BrowserFailureKind, detail: string): Error {
  return new Error(`agent-browser ${kind}: ${detail}`);
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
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

type VersionVerdict = { ok: true } | { ok: false; reason: string };

/**
 * `--version` verdicts (success and failure), cached per binary path for
 * the process, with concurrent probes de-duplicated. A cancelled probe is
 * not cached. The same cache backs both {@link fetchViaBrowser} and the
 * cheap {@link isBrowserAvailable} probe, so availability checks never
 * re-spawn the binary and never launch Chrome.
 */
const versionCache = new Map<string, VersionVerdict>();
const versionInFlight = new Map<string, Promise<VersionVerdict>>();

async function probeVersion(
  bin: string,
  run: { cwd: string; env: NodeJS.ProcessEnv },
  budget: { timeoutMs: number; signal?: AbortSignal },
): Promise<VersionVerdict> {
  const cached = versionCache.get(bin);
  if (cached !== undefined) return cached;
  const inFlight = versionInFlight.get(bin);
  if (inFlight !== undefined) return inFlight;
  const promise = (async (): Promise<VersionVerdict> => {
    let outcome: RunOutcome;
    try {
      outcome = await runProcess(bin, ["--version"], { ...run, ...budget });
    } catch {
      return { ok: false, reason: `could not run '${bin}' (not found on PATH?)` };
    }
    if (outcome.aborted) throw cancelledError();
    if (outcome.timedOut) return { ok: false, reason: `'${bin} --version' timed out` };
    const version = parseVersion(outcome.stdout);
    if (outcome.code !== 0 || version === null) {
      return { ok: false, reason: `could not determine the version of '${bin}'` };
    }
    if (belowMinimum(version)) {
      return {
        ok: false,
        reason: `'${bin}' is version ${version.join(".")}, older than the required ${MIN_AGENT_BROWSER_VERSION}`,
      };
    }
    return { ok: true };
  })();
  versionInFlight.set(bin, promise);
  try {
    const verdict = await promise;
    versionCache.set(bin, verdict);
    return verdict;
  } finally {
    versionInFlight.delete(bin);
  }
}

async function ensureVersion(
  bin: string,
  run: { cwd: string; env: NodeJS.ProcessEnv },
  budget: { timeoutMs: number; signal?: AbortSignal },
): Promise<void> {
  const verdict = await probeVersion(bin, run, budget);
  if (!verdict.ok) throw unavailable(verdict.reason);
}

/**
 * Whether the browser strategy is available (binary present and version
 * >= {@link MIN_AGENT_BROWSER_VERSION}) for the usual hint gating. Cheap
 * and cached per binary path (one `--version` spawn per process); it never
 * launches Chrome and never throws.
 */
export async function isBrowserAvailable(
  options: { signal?: AbortSignal; timeoutMs?: number } = {},
): Promise<boolean> {
  if (options.signal?.aborted) return false;
  const { cwd, configPath } = browserRunLocation();
  const bin = process.env.FETCH_PAGE_BROWSER_BIN || "agent-browser";
  try {
    const verdict = await probeVersion(
      bin,
      { cwd, env: browserEnv(configPath) },
      { timeoutMs: options.timeoutMs ?? 5_000, signal: options.signal },
    );
    return verdict.ok;
  } catch {
    return false;
  }
}

async function defaultResolveHost(hostname: string): Promise<string[]> {
  return new Promise<string[]>((resolve, reject) => {
    dnsLookup(hostname, { all: true }, ((err: unknown, address: unknown) => {
      if (err) {
        reject(err instanceof Error ? err : new Error(String(err)));
        return;
      }
      const records = address as { address: string }[];
      resolve(records.map((record) => record.address));
    }) as never);
  });
}

/**
 * The HTTP pipeline's resolves-to-public check, for the browser strategy:
 * resolve the host (IP literals were already judged by validateUrl) and
 * reject when any resolved address is blocked. Before launch a DNS failure
 * is a navigation failure; for the final URL an unverifiable host is blocked.
 */
async function assertHostResolvesPublic(
  url: URL,
  check: BlockedAddressCheck,
  resolveHost: HostResolver,
  phase: "before launch" | "final URL",
): Promise<void> {
  const host = url.hostname.replace(/^\[(.*)\]$/, "$1");
  if (isIP(host) !== 0) return;
  const unverifiable = (detail: string): Error =>
    phase === "before launch"
      ? browserError("navigation", `DNS lookup failed for ${host} before launch: ${detail}`)
      : browserError(
          "blocked",
          `final URL host ${host} could not be resolved to a public address: ${detail}`,
        );
  let addresses: string[];
  try {
    addresses = await resolveHost(host);
  } catch (error) {
    throw unverifiable(messageOf(error));
  }
  if (addresses.length === 0) throw unverifiable("no addresses returned");
  const bad = addresses.find((address) => check(address));
  if (bad !== undefined) {
    throw browserError(
      "blocked",
      phase === "before launch"
        ? `${host} resolves to ${bad}, which is not a public address`
        : `final URL host ${host} resolves to ${bad}, which is not a public address`,
    );
  }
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
  const resolveHost = options.resolveHost ?? defaultResolveHost;
  let url: URL;
  try {
    url = validateUrl(input, check);
  } catch (error) {
    throw browserError("blocked", messageOf(error));
  }
  if (options.signal?.aborted) throw cancelledError();
  // Pipeline checks before launch — including that the host resolves to a
  // public address — and before the binary is invoked at all.
  await assertHostResolvesPublic(url, check, resolveHost, "before launch");
  if (options.signal?.aborted) throw cancelledError();

  const timeoutMs = options.timeoutMs ?? BROWSER_TIMEOUT_MS;
  const deadline = Date.now() + timeoutMs;
  const remaining = () => Math.max(0, deadline - Date.now());

  const { cwd, configPath } = browserRunLocation();
  const env = browserEnv(configPath);
  const bin = process.env.FETCH_PAGE_BROWSER_BIN || "agent-browser";

  await ensureVersion(bin, { cwd, env }, { timeoutMs: remaining(), signal: options.signal });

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
    if (batch.timedOut) {
      throw browserError("timeout", `Browser fetch timed out after ${timeoutMs} ms`);
    }

    let entries: BatchEntry[];
    try {
      const parsed: unknown = JSON.parse(batch.stdout);
      if (!Array.isArray(parsed)) throw new Error("batch output is not an array");
      entries = parsed as BatchEntry[];
    } catch {
      const detail = batch.stderr.trim() || batch.stdout.trim().slice(0, 200) || "no output";
      throw browserError(
        classifyBrowserFailure(detail),
        `agent-browser batch failed (exit ${batch.code}): ${detail}`,
      );
    }

    const open = entryFor(entries, "open");
    if (!open || open.success !== true) {
      const detail = typeof open?.error === "string" ? open.error : "open failed";
      throw browserError(classifyBrowserFailure(detail), detail);
    }
    // A failed networkidle wait is tolerated: `read` still ran (no --bail).

    const read = entryFor(entries, "read");
    if (!read || read.success !== true) {
      const detail = typeof read?.error === "string" ? read.error : "no read result";
      throw browserError(classifyBrowserFailure(detail), `read failed: ${detail}`);
    }
    const readResult = entryResult(read);
    const openResult = entryResult(open);
    const text = typeof readResult.content === "string" ? readResult.content : "";
    // Final URL per the research shape: the batch `read` result carries
    // `finalUrl` (after redirects); fall back to the `open` result's `url`.
    const finalUrlRaw =
      typeof readResult.finalUrl === "string"
        ? readResult.finalUrl
        : typeof openResult.url === "string"
          ? openResult.url
          : typeof readResult.url === "string"
            ? readResult.url
            : url.href;
    // Re-check the final URL after navigation; a blocked landing discards
    // the content (`blocked` error, nothing returned to the caller).
    let finalUrl: string;
    try {
      finalUrl = validateUrl(finalUrlRaw, check).href;
    } catch (error) {
      throw browserError("blocked", `final URL ${finalUrlRaw} is blocked: ${messageOf(error)}`);
    }
    await assertHostResolvesPublic(new URL(finalUrl), check, resolveHost, "final URL");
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
