import { lookup as dnsLookup } from "node:dns";
import * as http from "node:http";
import * as https from "node:https";
import { Readable } from "node:stream";
import { createBrotliDecompress, createUnzip } from "node:zlib";
import { isBlockedAddress as defaultBlockedCheck } from "./address-policy.js";

export const FETCH_TIMEOUT_MS = 30_000;
export const MAX_REDIRECTS = 5;
export const MAX_BODY_BYTES = 5 * 1024 * 1024;
export const ACCEPT_HEADER = "text/markdown, text/html;q=0.9, */*;q=0.1";
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

/** Receives a hostname or a resolved IP literal; returns true when it must not be fetched. */
export type BlockedAddressCheck = (hostOrAddress: string) => boolean;

export interface SafeFetchOptions {
  isBlockedAddress?: BlockedAddressCheck;
  timeoutMs?: number;
  /**
   * Post-decompression byte cap. A function picks the cap from the response
   * Content-Type header (known before the body is read), so routes with
   * different caps (text vs PDF) stream under their own limit.
   */
  maxBytes?: number | ((contentType: string | undefined) => number);
  signal?: AbortSignal;
}

export interface SafeFetchResult {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: Buffer;
  finalUrl: string;
}

/** A non-2xx response. Carries headers so callers can classify (e.g. Cloudflare). */
export class HttpStatusError extends Error {
  readonly status: number;
  readonly headers: http.IncomingHttpHeaders;
  constructor(status: number, headers: http.IncomingHttpHeaders) {
    super(`HTTP ${status}`);
    this.name = "HttpStatusError";
    this.status = status;
    this.headers = headers;
  }
}

/** Validate one URL (initial or redirect target): http(s) only, no embedded credentials, not blocked. */
export function validateUrl(raw: string, check: BlockedAddressCheck): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`Invalid URL: ${raw}`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error(`Unsupported URL scheme (only http and https are allowed): ${url.protocol}`);
  }
  if (url.username !== "" || url.password !== "") {
    throw new Error("URLs with embedded credentials are rejected");
  }
  const host = url.hostname.replace(/^\[(.*)\]$/, "$1");
  if (check(host)) {
    throw new Error(`Blocked address: ${host} is not a public address`);
  }
  return url;
}

type LookupOption = NonNullable<http.RequestOptions["lookup"]>;

/** DNS lookup that rejects any resolved address the check blocks (connection-time SSRF guard). */
function checkedLookup(check: BlockedAddressCheck): LookupOption {
  const lookup = ((hostname: string, options: unknown, callback: (...args: unknown[]) => void) => {
    const opts = typeof options === "object" && options !== null ? options : {};
    const cb = typeof options === "function" ? (options as (...a: unknown[]) => void) : callback;
    dnsLookup(
      hostname,
      opts as never,
      ((err: unknown, address: unknown, family: unknown) => {
        if (err) {
          cb(err);
          return;
        }
        const blockedAddr = (addr: string) =>
          new Error(
            `Blocked address: ${hostname} resolves to ${addr}, which is not a public address`,
          );
        if (Array.isArray(address)) {
          const bad = address.find((entry) => check(entry.address));
          if (bad) {
            cb(blockedAddr(bad.address));
            return;
          }
          cb(null, address);
          return;
        }
        if (typeof address === "string" && check(address)) {
          cb(blockedAddr(address));
          return;
        }
        cb(null, address, family);
      }) as never,
    );
  }) as unknown as LookupOption;
  return lookup;
}

function decoderFor(encoding: string | undefined): ((source: Readable) => Readable) | null {
  switch ((encoding ?? "").trim().toLowerCase()) {
    case "":
    case "identity":
      return null;
    case "gzip":
    case "x-gzip":
    case "deflate":
      return (source) => source.pipe(createUnzip());
    case "br":
      return (source) => source.pipe(createBrotliDecompress());
    default:
      return null;
  }
}

/** Read a response body under a byte cap counted after decompression. Over the cap is an error. */
async function readBody(response: http.IncomingMessage, maxBytes: number): Promise<Buffer> {
  const decode = decoderFor(response.headers["content-encoding"]);
  const stream: Readable = decode ? decode(response) : response;
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of stream) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
    size += buf.length;
    if (size > maxBytes) {
      stream.destroy();
      response.destroy();
      throw new Error(
        `Response body exceeds the ${Math.round(maxBytes / (1024 * 1024))} MB cap (counted after decompression)`,
      );
    }
    chunks.push(buf);
  }
  return Buffer.concat(chunks);
}

/**
 * GET `input` through Node's http/https client with the full safety pipeline:
 * URL validation, a connect-time address check on every hop, manual redirects
 * (at most 5), one wall-clock deadline covering connect + redirects + body,
 * user-cancel support, and a post-decompression byte cap.
 */
export async function safeFetch(
  input: string,
  options: SafeFetchOptions = {},
): Promise<SafeFetchResult> {
  const check = options.isBlockedAddress ?? defaultBlockedCheck;
  const timeoutMs = options.timeoutMs ?? FETCH_TIMEOUT_MS;
  const maxBytes = options.maxBytes ?? MAX_BODY_BYTES;

  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  const onUserAbort = () => controller.abort();
  if (options.signal) {
    if (options.signal.aborted) {
      clearTimeout(timer);
      throw new Error("Fetch cancelled");
    }
    options.signal.addEventListener("abort", onUserAbort, { once: true });
  }
  const failure = (error: unknown): Error => {
    if (timedOut) return new Error(`Fetch timed out after ${timeoutMs} ms`);
    if (options.signal?.aborted) return new Error("Fetch cancelled");
    if (error instanceof Error && /blocked address/i.test(error.message)) return error;
    if (error instanceof Error && /exceeds the/.test(error.message)) return error;
    const message = error instanceof Error ? error.message : String(error);
    return new Error(`Request failed: ${message}`);
  };

  try {
    let current = validateUrl(input, check);
    const lookup = checkedLookup(check);
    for (let redirects = 0; ; redirects += 1) {
      const isHttps = current.protocol === "https:";
      const response = await new Promise<http.IncomingMessage>((resolve, reject) => {
        const request = (isHttps ? https : http).request(
          current,
          {
            method: "GET",
            headers: { Accept: ACCEPT_HEADER, "Accept-Encoding": "gzip, deflate, br" },
            lookup,
            signal: controller.signal,
          },
          resolve,
        );
        request.on("error", reject);
        request.end();
      }).catch((error: unknown) => {
        throw failure(error);
      });
      const status = response.statusCode ?? 0;

      if (REDIRECT_STATUSES.has(status) && response.headers.location) {
        response.destroy();
        if (redirects >= MAX_REDIRECTS) {
          throw new Error(`Too many redirects (maximum ${MAX_REDIRECTS})`);
        }
        current = validateUrl(new URL(response.headers.location, current).href, check);
        continue;
      }
      if (status < 200 || status > 299) {
        const headers = response.headers;
        response.destroy();
        throw new HttpStatusError(status, headers);
      }
      let body: Buffer;
      try {
        const rawType = response.headers["content-type"];
        const cap =
          typeof maxBytes === "function"
            ? maxBytes(Array.isArray(rawType) ? rawType[0] : rawType)
            : maxBytes;
        body = await readBody(response, cap);
      } catch (error) {
        throw failure(error);
      }
      return { status, headers: response.headers, body, finalUrl: current.href };
    }
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener("abort", onUserAbort);
  }
}
