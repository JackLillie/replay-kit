import {
  SESSION_REPLAY_LIMITS,
  chunkMetaSchema,
  heatmapBatchSchema,
  heatmapQuerySchema,
  isSyntheticClickBatch,
  replayListQuerySchema,
  replaySessionIdSchema,
} from "../core";
import type { HeaderBag } from "./auth";
import {
  decodeChunkMeta,
  extractCountryCode,
  extractInAppBrowser,
  isAllowedReplayOrigin,
  matchesReplayPlatform,
  isBotOrPrefetchHeaders,
  validateGzippedRrwebChunk,
} from "./guards";
import type { ReplayService } from "./service";

const MAX_HEATMAP_BODY_BYTES = 128 * 1024;
const MAX_CHUNK_BODY_BYTES = SESSION_REPLAY_LIMITS.maxChunkCompressedBytes;

const INTERNAL_HEADERS: Record<string, string> = {
  "X-Robots-Tag": "noindex, nofollow",
  "Cache-Control": "private, no-store",
  "X-Content-Type-Options": "nosniff",
};

function jsonResponse(
  body: unknown,
  status = 200,
  extraHeaders?: Record<string, string>
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      ...extraHeaders,
    },
  });
}

function searchParamsToObject(
  params: URLSearchParams
): Record<string, string> {
  const out = Object.create(null) as Record<string, string>;
  for (const [k, v] of params.entries()) {
    if (v !== "") out[k] = v;
  }
  return out;
}

/**
 * Stream a Web Request body with a strict byte ceiling to prevent OOM DoS
 * before full buffering occurs. Returns `null` when the payload exceeds `maxBytes`.
 */
async function readBoundedBody(
  request: Request,
  maxBytes: number
): Promise<Buffer | null> {
  const clHeader = request.headers.get("content-length");
  if (clHeader !== null) {
    const declared = Number(clHeader);
    if (Number.isFinite(declared) && declared > maxBytes) {
      return null;
    }
  }
  const stream = request.body;
  if (!stream) {
    const ab = await request.arrayBuffer();
    if (ab.byteLength > maxBytes) return null;
    return Buffer.from(ab);
  }
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel().catch(() => {});
          return null;
        }
        chunks.push(value);
      }
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, total);
}

function safeParseUrl(rawUrl: string): URL | null {
  try {
    return new URL(rawUrl);
  } catch {
    return null;
  }
}

export interface NextReplayAdapterOptions {
  /**
   * Optional admin authorization predicate for `/api/internal/replays` and
   * `/api/internal/heatmaps` (e.g. session cookie admin check). If omitted or
   * returning false, falls back to static `INTERNAL_REPLAYS_MCP_KEY`.
   */
  authorizeAdmin?: (request: Request) => Promise<boolean> | boolean;
  /** Optional rate limiter hook returning false when request should be rejected with 429. */
  checkRateLimit?: (
    request: Request,
    bucket: "heatmap" | "chunk" | "internal"
  ) => Promise<boolean> | boolean;
  onError?: (context: string, error: unknown) => void;
}

export function createNextReplayHandlers(
  service: ReplayService,
  options: NextReplayAdapterOptions = {}
) {
  const checkAdminOrKey = async (request: Request): Promise<Response | null> => {
    const keyRes = service.verifyMcpKey(request.headers);
    if (keyRes.ok) return null;
    if (options.authorizeAdmin) {
      try {
        const ok = await options.authorizeAdmin(request);
        if (ok) return null;
      } catch (err) {
        options.onError?.("internal/auth", err);
        return jsonResponse(
          { error: "Authorization check failed." },
          401,
          INTERNAL_HEADERS
        );
      }
    }
    return jsonResponse(
      { error: "Admin sign-in or internal API key required." },
      keyRes.status === 503 && !options.authorizeAdmin ? 503 : 401,
      INTERNAL_HEADERS
    );
  };

  const runRateLimit = async (
    request: Request,
    bucket: "heatmap" | "chunk" | "internal"
  ): Promise<boolean> => {
    if (!options.checkRateLimit) return true;
    try {
      return Boolean(await options.checkRateLimit(request, bucket));
    } catch (err) {
      options.onError?.(`ratelimit/${bucket}`, err);
      return true;
    }
  };

  return {
    async handleHeatmapPost(request: Request): Promise<Response> {
      if (!service.isEnabled()) return new Response(null, { status: 204 });
      if (!(await runRateLimit(request, "heatmap"))) {
        return jsonResponse({ error: "rate_limited" }, 429);
      }
      if (
        !isAllowedReplayOrigin(request.headers, {
          allowedOrigins: service.allowedOrigins,
          allowNativeClients: service.allowNativeClients,
          mobileClientKey: service.mobileClientKey,
        }) ||
        isBotOrPrefetchHeaders(request.headers)
      ) {
        return new Response(null, { status: 204 });
      }

      const bodyBuf = await readBoundedBody(request, MAX_HEATMAP_BODY_BYTES);
      if (!bodyBuf) {
        return jsonResponse({ error: "payload_too_large" }, 413);
      }

      let rawObj: unknown;
      try {
        rawObj = JSON.parse(bodyBuf.toString("utf8"));
      } catch {
        return jsonResponse({ error: "invalid_json" }, 400);
      }

      const parsed = heatmapBatchSchema.safeParse(rawObj);
      if (!parsed.success) {
        return jsonResponse(
          { error: "invalid_payload", issues: parsed.error.issues.slice(0, 5) },
          400
        );
      }
      if (!matchesReplayPlatform(request.headers, parsed.data.platform) || !service.isAllowedPath(parsed.data.path)) {
        return new Response(null, { status: 204 });
      }
      if (isSyntheticClickBatch(parsed.data.events)) {
        return new Response(null, { status: 204 });
      }

      try {
        const result = await service.ingestHeatmapBatch(parsed.data, {
          country: extractCountryCode(request.headers),
          inAppBrowser: extractInAppBrowser(request.headers),
        });
        return jsonResponse(
          { ok: true, acceptedEvents: result.acceptedEvents },
          202
        );
      } catch (err) {
        options.onError?.("replays/heatmap", err);
        return jsonResponse({ error: "ingest_failed" }, 500);
      }
    },

    async handleChunkPost(request: Request): Promise<Response> {
      if (!service.isEnabled()) return new Response(null, { status: 204 });
      if (!(await runRateLimit(request, "chunk"))) {
        return jsonResponse({ error: "rate_limited" }, 429);
      }
      if (
        !isAllowedReplayOrigin(request.headers, {
          allowedOrigins: service.allowedOrigins,
          allowNativeClients: service.allowNativeClients,
          mobileClientKey: service.mobileClientKey,
        }) ||
        isBotOrPrefetchHeaders(request.headers)
      ) {
        return new Response(null, { status: 204 });
      }

      const url = safeParseUrl(request.url);
      if (!url) {
        return jsonResponse({ error: "invalid_url" }, 400);
      }
      const metaRaw = decodeChunkMeta(request.headers, url.searchParams.get("m"));
      const metaParsed = chunkMetaSchema.safeParse(metaRaw);
      if (!metaParsed.success) {
        return jsonResponse({ error: "invalid_chunk_meta" }, 400);
      }
      if (
        metaParsed.data.platform !== "web" ||
        !matchesReplayPlatform(request.headers, "web") ||
        !service.isAllowedPath(metaParsed.data.path)
      ) {
        return new Response(null, { status: 204 });
      }

      const bodyBuf = await readBoundedBody(request, MAX_CHUNK_BODY_BYTES);
      if (!bodyBuf) {
        return jsonResponse({ error: "compressed_too_large" }, 413);
      }
      const valid = validateGzippedRrwebChunk(bodyBuf);
      if (!valid.ok) {
        return jsonResponse({ error: valid.reason }, 400);
      }

      try {
        const result = await service.ingestReplayChunk(metaParsed.data, bodyBuf, {
          country: extractCountryCode(request.headers),
          inAppBrowser: extractInAppBrowser(request.headers),
        });
        if (!result.accepted) {
          return jsonResponse({ ok: false, reason: result.reason }, 202);
        }
        return jsonResponse(
          {
            ok: true,
            chunkCount: result.chunkCount,
            totalBytes: result.totalBytes,
          },
          202
        );
      } catch (err) {
        options.onError?.("replays/chunk", err);
        return jsonResponse({ error: "chunk_ingest_failed" }, 500);
      }
    },

    async handleListReplaysGet(request: Request): Promise<Response> {
      const denied = await checkAdminOrKey(request);
      if (denied) return denied;
      if (!(await runRateLimit(request, "internal"))) {
        return jsonResponse({ error: "rate_limited" }, 429, INTERNAL_HEADERS);
      }
      const url = safeParseUrl(request.url);
      if (!url) {
        return jsonResponse({ error: "invalid_url" }, 400, INTERNAL_HEADERS);
      }
      const parsed = replayListQuerySchema.safeParse(
        searchParamsToObject(url.searchParams)
      );
      if (!parsed.success) {
        return jsonResponse(
          { error: "invalid_query", issues: parsed.error.issues.slice(0, 5) },
          400,
          INTERNAL_HEADERS
        );
      }
      try {
        const data = await service.listReplays(parsed.data);
        return jsonResponse(data, 200, INTERNAL_HEADERS);
      } catch (err) {
        options.onError?.("internal/replays", err);
        return jsonResponse({ error: "list_failed" }, 500, INTERNAL_HEADERS);
      }
    },

    async handleReplayDetailGet(
      request: Request,
      sessionId: string
    ): Promise<Response> {
      const denied = await checkAdminOrKey(request);
      if (denied) return denied;
      if (!(await runRateLimit(request, "internal"))) {
        return jsonResponse({ error: "rate_limited" }, 429, INTERNAL_HEADERS);
      }
      const parsedId = replaySessionIdSchema.safeParse(sessionId);
      if (!parsedId.success) {
        return jsonResponse(
          { error: "invalid_session_id" },
          400,
          INTERNAL_HEADERS
        );
      }
      try {
        const detail = await service.getReplayDetail(parsedId.data);
        if (!detail) {
          return jsonResponse({ error: "not_found" }, 404, INTERNAL_HEADERS);
        }
        return jsonResponse(detail, 200, INTERNAL_HEADERS);
      } catch (err) {
        options.onError?.("internal/replays/:id", err);
        return jsonResponse({ error: "get_failed" }, 500, INTERNAL_HEADERS);
      }
    },

    async handleReplayDelete(
      request: Request,
      sessionId: string
    ): Promise<Response> {
      const denied = await checkAdminOrKey(request);
      if (denied) return denied;
      if (!(await runRateLimit(request, "internal"))) {
        return jsonResponse({ error: "rate_limited" }, 429, INTERNAL_HEADERS);
      }
      const parsedId = replaySessionIdSchema.safeParse(sessionId);
      if (!parsedId.success) {
        return jsonResponse(
          { error: "invalid_session_id" },
          400,
          INTERNAL_HEADERS
        );
      }
      try {
        const deleted = await service.deleteReplay(parsedId.data);
        if (!deleted) {
          return jsonResponse({ error: "not_found" }, 404, INTERNAL_HEADERS);
        }
        return jsonResponse(
          { ok: true, deleted: parsedId.data },
          200,
          INTERNAL_HEADERS
        );
      } catch (err) {
        options.onError?.("internal/replays/:id:delete", err);
        return jsonResponse({ error: "delete_failed" }, 500, INTERNAL_HEADERS);
      }
    },

    async handleHeatmapSummaryGet(request: Request): Promise<Response> {
      const denied = await checkAdminOrKey(request);
      if (denied) return denied;
      if (!(await runRateLimit(request, "internal"))) {
        return jsonResponse({ error: "rate_limited" }, 429, INTERNAL_HEADERS);
      }
      const url = safeParseUrl(request.url);
      if (!url) {
        return jsonResponse({ error: "invalid_url" }, 400, INTERNAL_HEADERS);
      }
      const parsed = heatmapQuerySchema.safeParse(
        searchParamsToObject(url.searchParams)
      );
      if (!parsed.success) {
        return jsonResponse(
          { error: "invalid_query", issues: parsed.error.issues.slice(0, 5) },
          400,
          INTERNAL_HEADERS
        );
      }
      try {
        const summary = await service.getHeatmapSummary(parsed.data);
        return jsonResponse(summary, 200, INTERNAL_HEADERS);
      } catch (err) {
        options.onError?.("internal/heatmaps", err);
        return jsonResponse({ error: "heatmap_failed" }, 500, INTERNAL_HEADERS);
      }
    },
  };
}

export interface ExpressLikeRequest {
  headers: HeaderBag;
  query?: Record<string, unknown>;
  params?: Record<string, string>;
  body?: unknown;
}

export interface ExpressLikeResponse {
  status(code: number): ExpressLikeResponse;
  setHeader?(name: string, value: string): unknown;
  json(body: unknown): unknown;
  end(): unknown;
}

export interface ExpressReplayAdapterOptions {
  authorizeAdmin?: (req: ExpressLikeRequest) => Promise<boolean> | boolean;
  checkRateLimit?: (
    req: ExpressLikeRequest,
    bucket: "heatmap" | "chunk" | "internal"
  ) => Promise<boolean> | boolean;
  onError?: (context: string, error: unknown) => void;
}

function setInternalHeaders(res: ExpressLikeResponse) {
  res.setHeader?.("X-Robots-Tag", "noindex, nofollow");
  res.setHeader?.("Cache-Control", "private, no-store");
  res.setHeader?.("X-Content-Type-Options", "nosniff");
}

export function createExpressReplayHandlers(
  service: ReplayService,
  options: ExpressReplayAdapterOptions = {}
) {
  const checkAdminOrKey = async (
    req: ExpressLikeRequest,
    res: ExpressLikeResponse
  ): Promise<boolean> => {
    setInternalHeaders(res);
    const keyRes = service.verifyMcpKey(req.headers);
    if (keyRes.ok) return true;
    if (options.authorizeAdmin) {
      try {
        const ok = await options.authorizeAdmin(req);
        if (ok) return true;
      } catch (err) {
        options.onError?.("internal/auth", err);
        res.status(401).json({ error: "Authorization check failed." });
        return false;
      }
    }
    res
      .status(keyRes.status === 503 && !options.authorizeAdmin ? 503 : 401)
      .json({ error: "Admin sign-in or internal API key required." });
    return false;
  };

  const runRateLimit = async (
    req: ExpressLikeRequest,
    bucket: "heatmap" | "chunk" | "internal"
  ): Promise<boolean> => {
    if (!options.checkRateLimit) return true;
    try {
      return Boolean(await options.checkRateLimit(req, bucket));
    } catch (err) {
      options.onError?.(`ratelimit/${bucket}`, err);
      return true;
    }
  };

  return {
    async heatmapPost(
      req: ExpressLikeRequest,
      res: ExpressLikeResponse
    ): Promise<void> {
      if (!service.isEnabled()) {
        res.status(204).end();
        return;
      }
      if (!(await runRateLimit(req, "heatmap"))) {
        res.status(429).json({ error: "rate_limited" });
        return;
      }
      if (
        !isAllowedReplayOrigin(req.headers, {
          allowedOrigins: service.allowedOrigins,
          allowNativeClients: service.allowNativeClients,
          mobileClientKey: service.mobileClientKey,
        }) ||
        isBotOrPrefetchHeaders(req.headers)
      ) {
        res.status(204).end();
        return;
      }

      let rawObj: unknown = req.body;
      if (Buffer.isBuffer(rawObj) || rawObj instanceof Uint8Array) {
        if (rawObj.byteLength > MAX_HEATMAP_BODY_BYTES) {
          res.status(413).json({ error: "payload_too_large" });
          return;
        }
        try {
          rawObj = JSON.parse(Buffer.from(rawObj).toString("utf8"));
        } catch {
          res.status(400).json({ error: "invalid_json" });
          return;
        }
      } else if (typeof rawObj === "string") {
        if (Buffer.byteLength(rawObj, "utf8") > MAX_HEATMAP_BODY_BYTES) {
          res.status(413).json({ error: "payload_too_large" });
          return;
        }
        try {
          rawObj = JSON.parse(rawObj);
        } catch {
          res.status(400).json({ error: "invalid_json" });
          return;
        }
      }
      const parsed = heatmapBatchSchema.safeParse(rawObj);
      if (!parsed.success) {
        res.status(400).json({
          error: "invalid_payload",
          issues: parsed.error.issues.slice(0, 5),
        });
        return;
      }
      if (
        !matchesReplayPlatform(req.headers, parsed.data.platform) ||
        !service.isAllowedPath(parsed.data.path) ||
        isSyntheticClickBatch(parsed.data.events)
      ) {
        res.status(204).end();
        return;
      }
      try {
        const result = await service.ingestHeatmapBatch(parsed.data, {
          country: extractCountryCode(req.headers),
          inAppBrowser: extractInAppBrowser(req.headers),
        });
        res.status(202).json({ ok: true, acceptedEvents: result.acceptedEvents });
      } catch (err) {
        options.onError?.("replays/heatmap", err);
        res.status(500).json({ error: "ingest_failed" });
      }
    },

    async chunkPost(
      req: ExpressLikeRequest,
      res: ExpressLikeResponse
    ): Promise<void> {
      if (!service.isEnabled()) {
        res.status(204).end();
        return;
      }
      if (!(await runRateLimit(req, "chunk"))) {
        res.status(429).json({ error: "rate_limited" });
        return;
      }
      if (
        !isAllowedReplayOrigin(req.headers, {
          allowedOrigins: service.allowedOrigins,
          allowNativeClients: service.allowNativeClients,
          mobileClientKey: service.mobileClientKey,
        }) ||
        isBotOrPrefetchHeaders(req.headers)
      ) {
        res.status(204).end();
        return;
      }
      const qm = typeof req.query?.m === "string" ? req.query.m : null;
      const metaRaw = decodeChunkMeta(req.headers, qm);
      const metaParsed = chunkMetaSchema.safeParse(metaRaw);
      if (!metaParsed.success) {
        res.status(400).json({ error: "invalid_chunk_meta" });
        return;
      }
      if (
        metaParsed.data.platform !== "web" ||
        !matchesReplayPlatform(req.headers, "web") ||
        !service.isAllowedPath(metaParsed.data.path)
      ) {
        res.status(204).end();
        return;
      }
      const bodyBuf = Buffer.isBuffer(req.body)
        ? req.body
        : req.body instanceof Uint8Array
          ? Buffer.from(req.body)
          : Buffer.alloc(0);
      if (bodyBuf.length > MAX_CHUNK_BODY_BYTES) {
        res.status(413).json({ error: "compressed_too_large" });
        return;
      }
      const valid = validateGzippedRrwebChunk(bodyBuf);
      if (!valid.ok) {
        res.status(400).json({ error: valid.reason });
        return;
      }
      try {
        const result = await service.ingestReplayChunk(metaParsed.data, bodyBuf, {
          country: extractCountryCode(req.headers),
          inAppBrowser: extractInAppBrowser(req.headers),
        });
        if (!result.accepted) {
          res.status(202).json({ ok: false, reason: result.reason });
          return;
        }
        res.status(202).json({
          ok: true,
          chunkCount: result.chunkCount,
          totalBytes: result.totalBytes,
        });
      } catch (err) {
        options.onError?.("replays/chunk", err);
        res.status(500).json({ error: "chunk_ingest_failed" });
      }
    },

    async listReplaysGet(
      req: ExpressLikeRequest,
      res: ExpressLikeResponse
    ): Promise<void> {
      if (!(await checkAdminOrKey(req, res))) return;
      if (!(await runRateLimit(req, "internal"))) {
        res.status(429).json({ error: "rate_limited" });
        return;
      }
      const parsed = replayListQuerySchema.safeParse(req.query ?? {});
      if (!parsed.success) {
        res
          .status(400)
          .json({ error: "invalid_query", issues: parsed.error.issues.slice(0, 5) });
        return;
      }
      try {
        res.status(200).json(await service.listReplays(parsed.data));
      } catch (err) {
        options.onError?.("internal/replays", err);
        res.status(500).json({ error: "list_failed" });
      }
    },

    async replayDetailGet(
      req: ExpressLikeRequest,
      res: ExpressLikeResponse
    ): Promise<void> {
      if (!(await checkAdminOrKey(req, res))) return;
      if (!(await runRateLimit(req, "internal"))) {
        res.status(429).json({ error: "rate_limited" });
        return;
      }
      const parsedId = replaySessionIdSchema.safeParse(req.params?.sessionId);
      if (!parsedId.success) {
        res.status(400).json({ error: "invalid_session_id" });
        return;
      }
      try {
        const detail = await service.getReplayDetail(parsedId.data);
        if (!detail) {
          res.status(404).json({ error: "not_found" });
          return;
        }
        res.status(200).json(detail);
      } catch (err) {
        options.onError?.("internal/replays/:id", err);
        res.status(500).json({ error: "get_failed" });
      }
    },

    async replayDelete(
      req: ExpressLikeRequest,
      res: ExpressLikeResponse
    ): Promise<void> {
      if (!(await checkAdminOrKey(req, res))) return;
      if (!(await runRateLimit(req, "internal"))) {
        res.status(429).json({ error: "rate_limited" });
        return;
      }
      const parsedId = replaySessionIdSchema.safeParse(req.params?.sessionId);
      if (!parsedId.success) {
        res.status(400).json({ error: "invalid_session_id" });
        return;
      }
      try {
        const deleted = await service.deleteReplay(parsedId.data);
        if (!deleted) {
          res.status(404).json({ error: "not_found" });
          return;
        }
        res.status(200).json({ ok: true, deleted: parsedId.data });
      } catch (err) {
        options.onError?.("internal/replays/:id:delete", err);
        res.status(500).json({ error: "delete_failed" });
      }
    },

    async heatmapSummaryGet(
      req: ExpressLikeRequest,
      res: ExpressLikeResponse
    ): Promise<void> {
      if (!(await checkAdminOrKey(req, res))) return;
      if (!(await runRateLimit(req, "internal"))) {
        res.status(429).json({ error: "rate_limited" });
        return;
      }
      const parsed = heatmapQuerySchema.safeParse(req.query ?? {});
      if (!parsed.success) {
        res
          .status(400)
          .json({ error: "invalid_query", issues: parsed.error.issues.slice(0, 5) });
        return;
      }
      try {
        res.status(200).json(await service.getHeatmapSummary(parsed.data));
      } catch (err) {
        options.onError?.("internal/heatmaps", err);
        res.status(500).json({ error: "heatmap_failed" });
      }
    },
  };
}
