import { lookup } from "node:dns/promises";
import { request as httpsRequest } from "node:https";
import { isIP } from "node:net";
import { brotliDecompressSync, gunzipSync, inflateSync } from "node:zlib";

export const SEC_ALLOWED_HOSTS = new Set(["data.sec.gov", "www.sec.gov"]);
type AddressLookup = (hostname: string, options: { all: true }) => Promise<readonly { address: string; family: 4 | 6 }[]>;
type ApprovedTarget = { url: URL; address: string; family: 4 | 6 };
const DEFAULT_TIMEOUT_MS = 20_000, MAX_RESPONSE_BYTES = 5 * 1024 * 1024;

function decodeResponseBody(body: Buffer, contentEncoding: string | undefined): Buffer {
  const encoding = contentEncoding?.trim().toLowerCase();
  if (!encoding || encoding === "identity") return body;
  // Bound allocation inside the decompressor, not only after decoding.
  const options = { maxOutputLength: MAX_RESPONSE_BYTES };
  try {
    if (encoding === "gzip") return gunzipSync(body, options);
    if (encoding === "deflate") return inflateSync(body, options);
    if (encoding === "br") return brotliDecompressSync(body, options);
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === "ERR_BUFFER_TOO_LARGE") {
      throw new Error("NEWS_SOURCE_RESPONSE_TOO_LARGE");
    }
    throw error;
  }
  throw new Error("NEWS_SOURCE_CONTENT_ENCODING_UNSUPPORTED");
}

function ipv4Value(address: string): number | null {
  const parts = address.split(".").map(Number);
  if (parts.length !== 4 || parts.some(item => !Number.isInteger(item) || item < 0 || item > 255)) return null;
  return parts.reduce((value, item) => value * 256 + item, 0);
}

function ipv4NonGlobal(address: string): boolean {
  const value = ipv4Value(address); if (value === null) return true;
  const first = value >>> 24, second = (value >>> 16) & 255;
  return first === 0 || first === 10 || first === 127 || first >= 224 ||
    (first === 100 && second >= 64 && second <= 127) ||
    (first === 169 && second === 254) || (first === 172 && second >= 16 && second <= 31) ||
    (first === 192 && (second === 0 || second === 168)) || (first === 192 && second === 2) ||
    (first === 192 && second === 88) || (first === 198 && (second === 18 || second === 19 || second === 51)) ||
    (first === 203 && second === 0);
}

function ipv6Value(address: string): bigint | null {
  const normalized = address.toLowerCase().split("%", 1)[0];
  if (isIP(normalized) !== 6) return null;
  const halves = normalized.split("::");
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(":").filter(Boolean) : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(":").filter(Boolean) : [];
  const groups = [...left, ...(halves.length === 2 ? Array(8 - left.length - right.length).fill("0") : []), ...right];
  if (groups.length !== 8 || groups.some(group => !/^[0-9a-f]{1,4}$/.test(group))) return null;
  return groups.reduce((value, group) => (value << 16n) | BigInt(parseInt(group, 16)), 0n);
}

function ipv6In(value: bigint, prefix: bigint, bits: number): boolean {
  const mask = ((1n << BigInt(bits)) - 1n) << BigInt(128 - bits);
  return (value & mask) === prefix;
}

function privateAddress(address: string): boolean {
  if (isIP(address) === 4) return ipv4NonGlobal(address);
  const value = ipv6Value(address); if (value === null) return true;
  const mapped = ipv6In(value, 0xffffn << 32n, 96);
  if (mapped) {
    const mappedValue = Number(value & 0xffffffffn);
    return ipv4NonGlobal([mappedValue >>> 24, (mappedValue >>> 16) & 255, (mappedValue >>> 8) & 255, mappedValue & 255].join("."));
  }
  return value === 0n || value === 1n || ipv6In(value, 0xfc00n << 112n, 7) || ipv6In(value, 0xfe80n << 112n, 10) ||
    ipv6In(value, 0xff00n << 112n, 8) || ipv6In(value, 0x20010db8n << 96n, 32) ||
    ipv6In(value, 0x20010000n << 96n, 32) || ipv6In(value, 0x20010002n << 80n, 48) ||
    ipv6In(value, 0x3fffn << 108n, 20) || ipv6In(value, 0x64ff9bn << 80n, 48);
}

export async function assertSafeExternalUrl(raw: string, allowedHosts: ReadonlySet<string> = SEC_ALLOWED_HOSTS, lookupImpl: AddressLookup = lookup as AddressLookup): Promise<URL> {
  return (await resolveSafeExternalUrl(raw, allowedHosts, lookupImpl)).url;
}

async function resolveSafeExternalUrl(raw: string, allowedHosts: ReadonlySet<string>, lookupImpl: AddressLookup): Promise<ApprovedTarget> {
  let url: URL;
  try { url = new URL(raw); } catch { throw new Error("NEWS_SOURCE_URL_INVALID"); }
  if (url.protocol !== "https:" || url.username || url.password || url.port || !allowedHosts.has(url.hostname.toLowerCase())) throw new Error("NEWS_SOURCE_URL_NOT_ALLOWED");
  const addresses = await lookupImpl(url.hostname, { all: true });
  if (!addresses.length || addresses.some(item => privateAddress(item.address))) throw new Error("NEWS_SOURCE_PRIVATE_ADDRESS");
  const [selected] = [...addresses].sort((left, right) => `${left.family}:${left.address}`.localeCompare(`${right.family}:${right.address}`));
  return { url, address: selected.address, family: selected.family };
}

function fetchPinnedHttps(target: ApprovedTarget, init: RequestInit | undefined, timeoutMs: number, ca?: string): Promise<Response> {
  if (init?.body !== undefined && init.body !== null) return Promise.reject(new Error("NEWS_SOURCE_METHOD_UNSUPPORTED"));
  return new Promise((resolve, reject) => {
    const headers = new Headers(init?.headers);
    let settled = false;
    const absoluteTimer = setTimeout(() => req.destroy(new Error("NEWS_SOURCE_TIMEOUT")), timeoutMs);
    const finish = (callback: () => void) => { if (settled) return; settled = true; clearTimeout(absoluteTimer); callback(); };
    const req = httpsRequest({
      hostname: target.url.hostname,
      port: target.url.port ? Number(target.url.port) : 443,
      path: `${target.url.pathname}${target.url.search}`,
      method: init?.method ?? "GET",
      headers: Object.fromEntries(headers.entries()),
      servername: target.url.hostname,
      rejectUnauthorized: true,
      ...(ca ? { ca } : {}),
      agent: false,
      timeout: timeoutMs,
      signal: init?.signal,
      lookup: (_hostname, options, callback) => options.all
        ? callback(null, [{ address: target.address, family: target.family }])
        : callback(null, target.address, target.family),
    }, response => {
      const responseHeaders = response.headers as Record<string, string>;
      if ([204, 205, 304].includes(response.statusCode ?? 0)) {
        response.resume();
        response.once("end", () => finish(() => resolve(new Response(null, { status: response.statusCode ?? 0, headers: responseHeaders }))));
        return;
      }
      const chunks: Buffer[] = []; let total = 0;
      response.on("data", chunk => {
        const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        total += buffer.length;
        if (total > MAX_RESPONSE_BYTES) { req.destroy(new Error("NEWS_SOURCE_RESPONSE_TOO_LARGE")); return; }
        chunks.push(buffer);
      });
      response.on("end", () => finish(() => {
        try {
          const body = decodeResponseBody(Buffer.concat(chunks), responseHeaders["content-encoding"]);
          if (body.length > MAX_RESPONSE_BYTES) throw new Error("NEWS_SOURCE_RESPONSE_TOO_LARGE");
          const headers = new Headers(responseHeaders);
          headers.delete("content-encoding");
          headers.delete("content-length");
          resolve(new Response(new Uint8Array(body), { status: response.statusCode ?? 0, headers }));
        } catch (error) {
          reject(error);
        }
      }));
      response.on("error", error => finish(() => reject(error)));
    });
    req.once("timeout", () => req.destroy(new Error("NEWS_SOURCE_TIMEOUT")));
    req.once("error", error => finish(() => reject(error)));
    req.end();
  });
}

/** Test-only harness for a real local TLS socket; production always uses fetchSafeExternal. */
export function fetchPinnedHttpsForControlledTest(raw: string, address: string, family: 4 | 6, port: number, ca: string, init?: RequestInit, timeoutMs = DEFAULT_TIMEOUT_MS): Promise<Response> {
  const url = new URL(raw);
  return fetchPinnedHttps({ url: new URL(`${url.protocol}//${url.hostname}:${port}${url.pathname}${url.search}`), address, family }, init, timeoutMs, ca);
}

export async function fetchSafeExternal(input: string, init?: RequestInit, fetchImpl: typeof fetch = fetch, lookupImpl: AddressLookup = lookup as AddressLookup): Promise<Response> {
  const controller = new AbortController();
  const deadline = Date.now() + DEFAULT_TIMEOUT_MS;
  const externalSignal = init?.signal;
  const forwardAbort = () => controller.abort(externalSignal?.reason ?? new DOMException("The operation was aborted", "AbortError"));
  if (externalSignal?.aborted) forwardAbort(); else externalSignal?.addEventListener("abort", forwardAbort, { once: true });
  const deadlineTimer = setTimeout(() => controller.abort(new Error("NEWS_SOURCE_TIMEOUT")), DEFAULT_TIMEOUT_MS);
  const aborted = new Promise<never>((_, reject) => controller.signal.addEventListener("abort", () => reject(controller.signal.reason ?? new Error("NEWS_SOURCE_ABORTED")), { once: true }));
  const requestInit = { ...init, signal: controller.signal };
  const withinDeadline = <T>(operation: () => Promise<T>): Promise<T> => controller.signal.aborted
    ? Promise.reject(controller.signal.reason ?? new Error("NEWS_SOURCE_ABORTED"))
    : Promise.race([operation(), aborted]);
  try {
    const initial = await withinDeadline(() => resolveSafeExternalUrl(input, SEC_ALLOWED_HOSTS, lookupImpl));
    const remaining = Math.max(1, deadline - Date.now());
    const response = fetchImpl === fetch
      ? await withinDeadline(() => fetchPinnedHttps(initial, requestInit, remaining))
      : await withinDeadline(() => fetchImpl(initial.url, { ...requestInit, redirect: "manual" }));
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location");
      if (!location) throw new Error("NEWS_SOURCE_REDIRECT_INVALID");
      await withinDeadline(() => resolveSafeExternalUrl(new URL(location, initial.url).toString(), SEC_ALLOWED_HOSTS, lookupImpl));
      throw new Error("NEWS_SOURCE_REDIRECT_REQUIRES_REVALIDATION");
    }
    return response;
  } finally {
    clearTimeout(deadlineTimer);
    externalSignal?.removeEventListener("abort", forwardAbort);
  }
}

/** Fetches a registered official document with the same SSRF, DNS pinning,
 * TLS, redirect and response-size protections as SEC, but against an
 * explicitly supplied allowlist owned by the caller. */
export async function fetchSafeExternalFromAllowedHosts(input: string, allowedHosts: ReadonlySet<string>, init?: RequestInit, lookupImpl: AddressLookup = lookup as AddressLookup): Promise<Response> {
  const controller = new AbortController();
  const deadline = Date.now() + DEFAULT_TIMEOUT_MS;
  const externalSignal = init?.signal;
  const forwardAbort = () => controller.abort(externalSignal?.reason ?? new DOMException("The operation was aborted", "AbortError"));
  if (externalSignal?.aborted) forwardAbort(); else externalSignal?.addEventListener("abort", forwardAbort, { once: true });
  const deadlineTimer = setTimeout(() => controller.abort(new Error("NEWS_SOURCE_TIMEOUT")), DEFAULT_TIMEOUT_MS);
  const aborted = new Promise<never>((_, reject) => controller.signal.addEventListener("abort", () => reject(controller.signal.reason ?? new Error("NEWS_SOURCE_ABORTED")), { once: true }));
  try {
    const initial = await Promise.race([resolveSafeExternalUrl(input, allowedHosts, lookupImpl), aborted]);
    const response = await Promise.race([fetchPinnedHttps(initial, { ...init, signal: controller.signal, redirect: "manual" }, Math.max(1, deadline - Date.now())), aborted]);
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location");
      if (!location) throw new Error("NEWS_SOURCE_REDIRECT_INVALID");
      await Promise.race([resolveSafeExternalUrl(new URL(location, initial.url).toString(), allowedHosts, lookupImpl), aborted]);
      throw new Error("NEWS_SOURCE_REDIRECT_REQUIRES_REVALIDATION");
    }
    return response;
  } finally {
    clearTimeout(deadlineTimer);
    externalSignal?.removeEventListener("abort", forwardAbort);
  }
}

/**
 * Fetch a JSON news feed from an explicitly registered HTTPS source.
 * Uses the same pinned-IP TLS transport as SEC ingestion. Redirects are not
 * followed; the entire source must remain on an approved hostname.
 * This deliberately does not fetch full article text.
 */
export async function fetchSafeRegisteredNewsFeed(
  feedUrl: string,
  approvedHost: string,
  init?: RequestInit,
  lookupImpl: AddressLookup = lookup as AddressLookup,
): Promise<Response> {
  const parsed = new URL(feedUrl);
  if (parsed.hostname !== approvedHost || !/^[a-z0-9.-]+$/.test(approvedHost)) {
    throw new Error("NEWS_FEED_SOURCE_HOST_MISMATCH");
  }
  const allowedHosts = new Set([approvedHost]);
  let current = await resolveSafeExternalUrl(feedUrl, allowedHosts, lookupImpl);
  for (let redirects = 0; redirects <= 5; redirects += 1) {
    const response = await fetchPinnedHttps(current, { ...init, redirect: "manual" }, DEFAULT_TIMEOUT_MS);
    if (response.status < 300 || response.status >= 400) return response;
    const location = response.headers.get("location");
    await response.body?.cancel();
    if (!location || redirects === 5) throw new Error("NEWS_FEED_REDIRECT_NOT_ALLOWED");
    const next = new URL(location, current.url);
    if (next.hostname !== approvedHost) throw new Error("NEWS_FEED_REDIRECT_NOT_ALLOWED");
    current = await resolveSafeExternalUrl(next.toString(), allowedHosts, lookupImpl);
  }
  throw new Error("NEWS_FEED_REDIRECT_NOT_ALLOWED");
}
