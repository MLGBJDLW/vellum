/**
 * Web Fetch Tool
 *
 * Performs HTTP requests using the native fetch API.
 * Supports GET, POST, PUT, DELETE methods with custom headers and timeout.
 *
 * @module builtin/web-fetch
 */

import { fetchWithPool } from "@vellum/shared";
import { z } from "zod";
import { CONFIG_DEFAULTS } from "../config/defaults.js";
import { CloudMetadataError, PrivateIPError, UnsafeRedirectError } from "../errors/web.js";
import { defineTool, fail, ok } from "../types/index.js";
import type { ToolContext, ToolResult } from "../types/tool.js";
import { ResponseCache } from "./cache/response-cache.js";
import { isCloudMetadata, validateUrlWithDNS } from "./security/url-validator.js";
import { readBoundedBody } from "./web/http.js";

/** Default timeout for HTTP requests (30 seconds) */
const DEFAULT_TIMEOUT = CONFIG_DEFAULTS.timeouts.webFetch;

/** Maximum response body size to capture (5MB) */
const MAX_RESPONSE_SIZE = 5 * 1024 * 1024;

/** Response cache for GET requests */
const responseCache = new ResponseCache<{ body: string; contentType: string }>({
  maxEntries: 1000,
  defaultTtlMs: 300_000, // 5 minutes
});

/**
 * Schema for web_fetch tool parameters
 */
export const webFetchParamsSchema = z.object({
  /** URL to fetch (must be a valid URL) */
  url: z.string().url().describe("The URL to fetch"),
  /** HTTP method (default: GET) */
  method: z
    .enum(["GET", "POST", "PUT", "DELETE"])
    .optional()
    .default("GET")
    .describe("HTTP method (default: GET)"),
  /** Custom headers to include in the request */
  headers: z
    .record(z.string(), z.string())
    .optional()
    .describe("Custom headers as key-value pairs"),
  /** Request body for POST/PUT requests */
  body: z.string().optional().describe("Request body for POST/PUT requests"),
  /** Timeout in milliseconds (default: 30000) */
  timeout: z
    .number()
    .int()
    .positive()
    .optional()
    .default(DEFAULT_TIMEOUT)
    .describe("Timeout in milliseconds (default: 30000)"),
});

/** Inferred type for web_fetch parameters */
export type WebFetchParams = z.infer<typeof webFetchParamsSchema>;

/** Output type for web_fetch tool */
export interface WebFetchOutput {
  /** HTTP status code */
  status: number;
  /** HTTP status text */
  statusText: string;
  /** Response headers as key-value pairs */
  headers: Record<string, string>;
  /** Response body as string */
  body: string;
  /** Request timing information */
  timing: {
    /** Time to first byte in milliseconds */
    startTime: number;
    /** Total duration in milliseconds */
    duration: number;
  };
}

async function fetchWithValidatedRedirects(
  input: WebFetchParams,
  ctx: ToolContext,
  signal: AbortSignal,
  resolvedIPs: string[]
) {
  let url = input.url;
  let method = input.method ?? "GET";
  let body = input.body;
  let headers = input.headers;
  for (let hop = 0; ; hop++) {
    signal.throwIfAborted();
    const response = await fetchWithPool(url, {
      method,
      headers,
      body,
      signal,
      redirect: "manual",
      resolvedIPs,
    });
    const location = response.headers.get("location");
    if (![301, 302, 303, 307, 308].includes(response.status) || !location) return response;
    void response.body?.cancel().catch(() => {});
    if (hop >= 10) throw new Error("Too many HTTP redirects");
    const next = new URL(location, url);
    const validated = await validateUrlWithDNS(next.href);
    if (
      !["https:", "http:"].includes(next.protocol) ||
      next.username ||
      next.password ||
      isCloudMetadata(next.href).isMetadata ||
      !validated.valid
    ) {
      throw new UnsafeRedirectError(url, next.href, "destination is unavailable");
    }
    if (
      response.status === 303 ||
      ((response.status === 301 || response.status === 302) && method === "POST")
    ) {
      method = "GET";
      body = undefined;
      headers =
        headers &&
        Object.fromEntries(
          Object.entries(headers).filter(
            ([key]) =>
              !["content-type", "content-length", "content-encoding", "transfer-encoding"].includes(
                key.toLowerCase()
              )
          )
        );
    }
    if (new URL(url).origin !== next.origin) {
      if (body !== undefined)
        throw new UnsafeRedirectError(url, next.href, "cross-origin body forwarding");
      headers = undefined;
    }
    if (
      !(await ctx.checkPermission(method === "GET" ? "network:read" : "network:write", next.href))
    )
      throw new Error("Permission denied for redirect destination");
    url = next.href;
    resolvedIPs = validated.resolvedIPs;
  }
}

/**
 * Determine tool kind based on HTTP method
 * GET is 'read', others are 'write'
 */
function getToolKind(method: string): "read" | "write" {
  return method === "GET" ? "read" : "write";
}

/**
 * Check if the method should not have a body
 */
function methodShouldNotHaveBody(method: string): boolean {
  return method === "GET" || method === "DELETE";
}

/**
 * Extract headers from response to plain object
 */
function extractResponseHeaders(response: Response): Record<string, string> {
  const headers: Record<string, string> = {};
  response.headers.forEach((value, key) => {
    headers[key] = value;
  });
  return headers;
}

/**
 * Check if response size exceeds limit
 */
function checkContentLength(response: Response): ToolResult<WebFetchOutput> | null {
  const contentLength = response.headers.get("content-length");
  if (contentLength && Number.parseInt(contentLength, 10) > MAX_RESPONSE_SIZE) {
    return fail(
      `Response body too large (${contentLength} bytes exceeds ${MAX_RESPONSE_SIZE} byte limit)`
    );
  }
  return null;
}

/**
 * Categorize and handle fetch errors
 */
function handleFetchError(
  error: Error,
  url: string,
  timeout: number,
  wasCancelled: boolean
): ToolResult<WebFetchOutput> {
  if (error.name === "AbortError") {
    return wasCancelled
      ? fail("Operation was cancelled")
      : fail(`Request timed out after ${timeout}ms`);
  }

  if (error.message.includes("fetch failed") || error.message.includes("ENOTFOUND")) {
    return fail(`Network error: Unable to connect to ${url}`);
  }

  if (error.message.includes("Invalid URL")) {
    return fail(`Invalid URL: ${url}`);
  }

  return fail(`HTTP request failed: ${error.message}`);
}

/**
 * Web fetch tool implementation
 *
 * Performs HTTP requests using native fetch API.
 * Includes timeout handling, response capture, and timing information.
 *
 * @example
 * ```typescript
 * // Simple GET request
 * const result = await webFetchTool.execute(
 *   { url: "https://api.example.com/data" },
 *   ctx
 * );
 *
 * // POST with JSON body
 * const result = await webFetchTool.execute(
 *   {
 *     url: "https://api.example.com/submit",
 *     method: "POST",
 *     headers: { "Content-Type": "application/json" },
 *     body: JSON.stringify({ key: "value" })
 *   },
 *   ctx
 * );
 * ```
 */
export const webFetchTool = defineTool({
  name: "web_fetch",
  description:
    "Fetch data from a URL using HTTP. Supports GET, POST, PUT, DELETE methods with custom headers and timeout.",
  parameters: webFetchParamsSchema,
  kind: "read", // Default kind, actual behavior depends on method
  category: "network",

  async execute(input, ctx) {
    // Check for cancellation
    if (ctx.abortSignal.aborted) {
      return fail("Operation was cancelled");
    }

    const method = input.method ?? "GET";
    const timeout = input.timeout ?? DEFAULT_TIMEOUT;

    // Check permission for network access
    const action = getToolKind(method) === "read" ? "network:read" : "network:write";
    const hasPermission = await ctx.checkPermission(action, input.url);
    if (!hasPermission) {
      return fail(`Permission denied: cannot perform ${method} request to ${input.url}`);
    }

    // Body should not be present for GET/DELETE
    if (methodShouldNotHaveBody(method) && input.body) {
      return fail(`${method} requests should not include a body`);
    }

    // Security validation before fetch (SSRF protection)
    const cloudCheck = isCloudMetadata(input.url);
    if (cloudCheck.isMetadata) {
      throw new CloudMetadataError(input.url, cloudCheck.provider);
    }

    const validationResult = await validateUrlWithDNS(input.url);
    if (!validationResult.valid) {
      throw new PrivateIPError(validationResult.resolvedIPs[0] ?? "unknown", input.url);
    }

    // Check cache for GET requests
    const cacheKey =
      method === "GET" && !Object.keys(input.headers ?? {}).length
        ? JSON.stringify([ctx.sessionId, input.url])
        : undefined;
    if (cacheKey) {
      const cached = responseCache.get(cacheKey);
      if (cached) {
        return ok({
          status: 200,
          statusText: "OK (Cached)",
          headers: { "content-type": cached.contentType, "x-cache": "HIT" },
          body: cached.body,
          timing: {
            startTime: Date.now(),
            duration: 0,
          },
        });
      }
    }

    // Create abort controller for timeout
    const timeoutController = new AbortController();
    const timeoutId = setTimeout(() => timeoutController.abort(), timeout);

    // Combine abort signals
    const abortHandler = () => timeoutController.abort();
    ctx.abortSignal.addEventListener("abort", abortHandler);

    const startTime = Date.now();

    try {
      const response = await fetchWithValidatedRedirects(
        input,
        ctx,
        timeoutController.signal,
        validationResult.resolvedIPs
      );

      // Check content length before reading body
      const sizeError = checkContentLength(response);
      if (sizeError) {
        void response.body?.cancel().catch(() => {});
        return sizeError;
      }

      // Read response body as text
      const body = response.body
        ? await readBoundedBody(response, MAX_RESPONSE_SIZE, timeoutController.signal)
        : await response.text();

      // Check actual body size
      if (Buffer.byteLength(body) > MAX_RESPONSE_SIZE) {
        return fail(
          `Response body too large (${body.length} bytes exceeds ${MAX_RESPONSE_SIZE} byte limit)`
        );
      }

      const endTime = Date.now();
      const responseHeaders = extractResponseHeaders(response);

      // Cache successful GET responses
      if (cacheKey && response.ok && response.status === 200) {
        const cacheControl = response.headers.get("cache-control")?.toLowerCase() ?? "";
        if (!cacheControl.includes("no-store") && !cacheControl.includes("private")) {
          const contentType = response.headers.get("content-type") ?? "text/plain";
          responseCache.set(cacheKey, {
            body,
            contentType,
          });
        }
      }

      return ok({
        status: response.status,
        statusText: response.statusText,
        headers: responseHeaders,
        body,
        timing: {
          startTime,
          duration: endTime - startTime,
        },
      });
    } catch (error) {
      if (error instanceof Error) {
        return handleFetchError(error, input.url, timeout, ctx.abortSignal.aborted);
      }

      return fail("Unknown error occurred during HTTP request");
    } finally {
      clearTimeout(timeoutId);
      ctx.abortSignal.removeEventListener("abort", abortHandler);
    }
  },

  shouldConfirm(input, _ctx) {
    // Write operations should require confirmation
    const method = input.method ?? "GET";
    return method !== "GET";
  },
});
