import {
  REPLAY_PLATFORMS,
  VIEWPORT_BUCKETS,
  funnelOverviewQuerySchema,
  heatmapQuerySchema,
  replayListQuerySchema,
  replaySessionIdSchema,
} from "../core";
import type {
  ExpressLikeRequest,
  ExpressLikeResponse,
  ReplayService,
} from "../server";

const PROTOCOL_VERSION = "2025-03-26";
const SUPPORTED_PROTOCOL_VERSIONS = new Set([
  "2025-03-26",
  "2024-11-05",
  "2025-06-18",
]);
const MAX_MCP_REQUEST_BYTES = 256 * 1024;
const MAX_JSONRPC_BATCH_SIZE = 20;
const DEFAULT_MAX_RESPONSE_BYTES = 64 * 1024;

const MCP_HEADERS: Record<string, string> = {
  "X-Robots-Tag": "noindex, nofollow",
  "Cache-Control": "private, no-store",
  "X-Content-Type-Options": "nosniff",
  "MCP-Protocol-Version": PROTOCOL_VERSION,
};

const STRICT_FUNNEL_SCHEMA = funnelOverviewQuerySchema.strict();
const STRICT_HEATMAP_SCHEMA = heatmapQuerySchema.strict();
const STRICT_REPLAY_LIST_SCHEMA = replayListQuerySchema.strict();

export interface McpHandlerOptions {
  serverName?: string;
  serverVersion?: string;
  instructions?: string;
  /** Maximum byte size of a single tool response payload (default 64KB). */
  maxResponseBytes?: number;
  onError?: (error: unknown) => void;
}

interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

function isPlainObject(val: unknown): val is Record<string, unknown> {
  return Boolean(val) && typeof val === "object" && !Array.isArray(val);
}

function sanitizeLabel(raw: string, maxLen = 64): string {
  return raw.replace(/[\x00-\x1f\x7f]/g, "").slice(0, maxLen);
}

function formatSafeIssues(
  issues: ReadonlyArray<{ path?: PropertyKey[]; message?: string }>
): Array<{ path: string; message: string }> {
  return issues.slice(0, 5).map((iss) => ({
    path: Array.isArray(iss.path) ? iss.path.map(String).join(".") : "",
    message: typeof iss.message === "string" ? iss.message.slice(0, 160) : "Invalid value",
  }));
}

function safeOnError(options: McpHandlerOptions, err: unknown): void {
  try {
    options.onError?.(err);
  } catch {
    // Never let an error logger break JSON-RPC error responses
  }
}

async function readBoundedMcpBody(
  request: Request,
  maxBytes: number
): Promise<Buffer | null> {
  const cl = request.headers.get("content-length");
  if (cl !== null) {
    const declared = Number(cl);
    if (Number.isFinite(declared) && declared > maxBytes) return null;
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

function buildToolDefinitions(service: ReplayService) {
  const pathHint =
    service.trackedPaths.length > 0
      ? ` Tracked paths: ${service.trackedPaths.join(", ")}.`
      : "";
  const stageHint = ` Funnel stages: ${service.funnelStages.join(" -> ")}.`;
  const dropExamples = service.funnelStages
    .slice(0, -1)
    .map((s, i) => (i === 0 ? "dropped_after_entry" : `dropped_at_${s}`))
    .join(", ");

  const readOnlyAnnotations = {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  };

  return [
    {
      name: "funnel_overview",
      title: "Funnel Overview",
      description: `Get funnel conversion and engagement overview across tracked pages/screens:${pathHint}${stageHint} Returns total sessions, bounce rate, CTA rate, rage/dead click rates, and stage-by-stage drop-off.`,
      inputSchema: {
        type: "object",
        properties: {
          path: { type: "string", description: "Optional entry path or screen filter." },
          days: {
            type: "integer",
            minimum: 1,
            maximum: 30,
            default: 7,
            description: "Lookback window in days (1-30).",
          },
          deviceType: {
            type: "string",
            enum: [...VIEWPORT_BUCKETS],
            description: "Optional viewport bucket filter.",
          },
          platform: {
            type: "string",
            enum: [...REPLAY_PLATFORMS],
            description: `Optional platform filter (${REPLAY_PLATFORMS.join(", ")}).`,
          },
          utmCampaign: { type: "string", description: "Optional UTM campaign filter." },
          inAppOnly: {
            type: "boolean",
            description: "Restrict to social in-app browser sessions.",
          },
        },
        additionalProperties: false,
      },
      annotations: readOnlyAnnotations,
    },
    {
      name: "heatmap_summary",
      title: "Heatmap Summary",
      description: `Get click/tap hotspots, rage clicks/taps, dead clicks, scroll-depth drop-off curve, and section reach/dwell for a tracked page or screen.${pathHint}`,
      inputSchema: {
        type: "object",
        properties: {
          path: {
            type: "string",
            default: "/",
            description: "Canonical path or mobile screen identifier.",
          },
          viewportBucket: {
            type: "string",
            enum: [...VIEWPORT_BUCKETS],
            description: "Optional viewport bucket filter.",
          },
          platform: {
            type: "string",
            enum: [...REPLAY_PLATFORMS],
            description: `Optional platform filter (${REPLAY_PLATFORMS.join(", ")}).`,
          },
          utmCampaign: { type: "string", description: "Optional UTM campaign filter." },
          days: {
            type: "integer",
            minimum: 1,
            maximum: 30,
            default: 7,
            description: "Lookback window in days (1-30).",
          },
        },
        additionalProperties: false,
      },
      annotations: readOnlyAnnotations,
    },
    {
      name: "list_replays",
      title: "List Session Replays",
      description: `List anonymous visitor sessions with filters for path, deviceType, platform, utmCampaign, stage (all, any funnel stage, or ${dropExamples}), rageOnly, hasReplayOnly, inAppOnly, sort, and days.`,
      inputSchema: {
        type: "object",
        properties: {
          path: { type: "string", description: "Optional entry path or screen filter." },
          deviceType: { type: "string", enum: [...VIEWPORT_BUCKETS] },
          platform: { type: "string", enum: [...REPLAY_PLATFORMS] },
          utmCampaign: { type: "string" },
          stage: {
            type: "string",
            default: "all",
            description: `Stage filter: "all", a stage name (${service.funnelStages.join(", ")}), or drop-off filter (${dropExamples}).`,
          },
          rageOnly: { type: "boolean" },
          hasReplayOnly: { type: "boolean" },
          inAppOnly: { type: "boolean" },
          days: { type: "integer", minimum: 1, maximum: 30, default: 7 },
          sort: {
            type: "string",
            enum: [
              "newest",
              "longest",
              "most_clicks",
              "most_rage",
              "deepest_scroll",
            ],
            default: "newest",
          },
          limit: { type: "integer", minimum: 1, maximum: 100, default: 30 },
          offset: { type: "integer", minimum: 0, maximum: 5000, default: 0 },
        },
        additionalProperties: false,
      },
      annotations: readOnlyAnnotations,
    },
    {
      name: "inspect_replay",
      title: "Inspect Session Replay",
      description:
        "Inspect one recorded session replay: plain-English narrative summary, chronological timeline of routes/screens, clicks/taps, rage/dead clicks, sections, milestones, and idle gaps, plus clickable replayUrl and heatmapUrl.",
      inputSchema: {
        type: "object",
        properties: {
          sessionId: {
            type: "string",
            description: "Anonymous session identifier from list_replays.",
          },
        },
        required: ["sessionId"],
        additionalProperties: false,
      },
      annotations: readOnlyAnnotations,
    },
  ];
}

function buildDefaultInstructions(service: ReplayService): string {
  const paths =
    service.trackedPaths.length > 0
      ? `Tracked paths: ${service.trackedPaths.join(", ")}. `
      : "";
  const stages = `Funnel stages: ${service.funnelStages.join(" -> ")}. `;
  return (
    `Internal first-party session replays and heatmaps connector (read-only, anonymous, PII-redacted). ` +
    `${paths}${stages}` +
    `Start broad funnel or drop-off questions with funnel_overview, drill into clicks/taps/rage/dead clicks and scroll depth with heatmap_summary, filter real visits with list_replays, and inspect 2-5 representative sessions with inspect_replay. Always cite concrete numbers and include clickable replayUrl / heatmapUrl links.`
  );
}

function jsonToolText(
  payload: unknown,
  isError = false,
  maxResponseBytes = DEFAULT_MAX_RESPONSE_BYTES
) {
  const limit = Math.max(1024, Math.min(512 * 1024, maxResponseBytes));
  let text = JSON.stringify(payload, null, 2);
  if (Buffer.byteLength(text, "utf8") > limit) {
    text = JSON.stringify(payload);
  }
  if (Buffer.byteLength(text, "utf8") > limit) {
    let previewLen = Math.max(64, Math.floor((limit - 220) / 2));
    let truncatedWrapper = "";
    while (previewLen >= 0) {
      truncatedWrapper = JSON.stringify({
        truncated: true,
        maxBytes: limit,
        note: "Response exceeded maximum MCP tool output size. Narrow filters (days, path, limit) to see full results.",
        preview: text.slice(0, previewLen),
      });
      if (Buffer.byteLength(truncatedWrapper, "utf8") <= limit || previewLen === 0) {
        break;
      }
      previewLen = Math.floor(previewLen / 2);
    }
    text = truncatedWrapper;
  }
  return {
    content: [{ type: "text", text }],
    ...(isError ? { isError: true } : {}),
  };
}

/**
 * Pure JSON-RPC 2.0 MCP message dispatcher for a single request object.
 * Returns `null` for notifications (messages without an `id`).
 */
export async function handleMcpJsonRpcMessage(
  service: ReplayService,
  raw: unknown,
  options: McpHandlerOptions = {}
): Promise<Record<string, unknown> | null> {
  if (!isPlainObject(raw)) {
    return {
      jsonrpc: "2.0",
      id: null,
      error: { code: -32600, message: "Invalid JSON-RPC request object." },
    };
  }

  const msg = raw as JsonRpcRequest;
  const hasId =
    Object.prototype.hasOwnProperty.call(msg, "id") && msg.id !== undefined;
  if (
    hasId &&
    msg.id !== null &&
    typeof msg.id !== "string" &&
    !(typeof msg.id === "number" && Number.isFinite(msg.id))
  ) {
    return {
      jsonrpc: "2.0",
      id: null,
      error: {
        code: -32600,
        message: "Invalid Request: id must be a string, number, or null.",
      },
    };
  }
  const id = hasId ? (msg.id ?? null) : null;
  const method = typeof msg.method === "string" ? msg.method : "";

  if (msg.jsonrpc !== "2.0" || !method) {
    return {
      jsonrpc: "2.0",
      id,
      error: {
        code: -32600,
        message: "Invalid Request: expected jsonrpc 2.0 and method.",
      },
    };
  }

  // Notifications require no response body
  if (!hasId || method.startsWith("notifications/")) {
    return null;
  }

  if (msg.params !== undefined && !isPlainObject(msg.params)) {
    return {
      jsonrpc: "2.0",
      id,
      error: { code: -32602, message: "Invalid params: expected an object." },
    };
  }
  const params = msg.params ?? {};
  const maxBytes = options.maxResponseBytes ?? DEFAULT_MAX_RESPONSE_BYTES;

  switch (method) {
    case "initialize": {
      const requestedVersion =
        typeof params.protocolVersion === "string"
          ? params.protocolVersion
          : PROTOCOL_VERSION;
      const negotiated = SUPPORTED_PROTOCOL_VERSIONS.has(requestedVersion)
        ? requestedVersion
        : PROTOCOL_VERSION;
      return {
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: negotiated,
          capabilities: {
            tools: { listChanged: false },
          },
          serverInfo: {
            name: options.serverName ?? "replay-kit-mcp",
            version: options.serverVersion ?? "0.2.0",
          },
          instructions:
            options.instructions ?? buildDefaultInstructions(service),
        },
      };
    }

    case "ping":
      return { jsonrpc: "2.0", id, result: {} };

    case "tools/list":
      return {
        jsonrpc: "2.0",
        id,
        result: {
          tools: buildToolDefinitions(service),
        },
      };

    case "prompts/list":
      return { jsonrpc: "2.0", id, result: { prompts: [] } };

    case "resources/list":
      return { jsonrpc: "2.0", id, result: { resources: [] } };

    case "tools/call": {
      const toolName = typeof params.name === "string" ? params.name : "";
      if (!toolName) {
        return {
          jsonrpc: "2.0",
          id,
          error: { code: -32602, message: "Invalid params: missing tool name." },
        };
      }
      if (params.arguments !== undefined && !isPlainObject(params.arguments)) {
        return {
          jsonrpc: "2.0",
          id,
          error: {
            code: -32602,
            message: "Invalid params: tool arguments must be an object.",
          },
        };
      }
      const args = (params.arguments as Record<string, unknown> | undefined) ?? {};

      try {
        if (toolName === "funnel_overview") {
          const parsed = STRICT_FUNNEL_SCHEMA.safeParse(args);
          if (!parsed.success) {
            return {
              jsonrpc: "2.0",
              id,
              result: jsonToolText(
                {
                  error: "Invalid arguments",
                  issues: formatSafeIssues(parsed.error.issues),
                },
                true,
                maxBytes
              ),
            };
          }
          const data = await service.getFunnelOverview(parsed.data);
          return { jsonrpc: "2.0", id, result: jsonToolText(data, false, maxBytes) };
        }

        if (toolName === "heatmap_summary") {
          const parsed = STRICT_HEATMAP_SCHEMA.safeParse(args);
          if (!parsed.success) {
            return {
              jsonrpc: "2.0",
              id,
              result: jsonToolText(
                {
                  error: "Invalid arguments",
                  issues: formatSafeIssues(parsed.error.issues),
                },
                true,
                maxBytes
              ),
            };
          }
          const data = await service.getMcpHeatmapSummary(parsed.data);
          return { jsonrpc: "2.0", id, result: jsonToolText(data, false, maxBytes) };
        }

        if (toolName === "list_replays") {
          const parsed = STRICT_REPLAY_LIST_SCHEMA.safeParse(args);
          if (!parsed.success) {
            return {
              jsonrpc: "2.0",
              id,
              result: jsonToolText(
                {
                  error: "Invalid arguments",
                  issues: formatSafeIssues(parsed.error.issues),
                },
                true,
                maxBytes
              ),
            };
          }
          const data = await service.listMcpReplays(parsed.data);
          return { jsonrpc: "2.0", id, result: jsonToolText(data, false, maxBytes) };
        }

        if (toolName === "inspect_replay") {
          const unknownKeys = Object.keys(args).filter((k) => k !== "sessionId");
          const parsedId = replaySessionIdSchema.safeParse(args.sessionId);
          if (!parsedId.success || unknownKeys.length > 0) {
            return {
              jsonrpc: "2.0",
              id,
              result: jsonToolText(
                {
                  error: "Invalid sessionId or unexpected arguments",
                  issues: [
                    ...(parsedId.success
                      ? []
                      : formatSafeIssues(parsedId.error.issues)),
                    ...unknownKeys.slice(0, 5).map((k) => ({
                      path: sanitizeLabel(k),
                      message: "Unrecognized key",
                    })),
                  ],
                },
                true,
                maxBytes
              ),
            };
          }
          const data = await service.inspectMcpReplay(parsedId.data);
          if (!data) {
            return {
              jsonrpc: "2.0",
              id,
              result: jsonToolText(
                {
                  error: "Session replay not found or expired.",
                  sessionId: parsedId.data,
                },
                true,
                maxBytes
              ),
            };
          }
          return { jsonrpc: "2.0", id, result: jsonToolText(data, false, maxBytes) };
        }

        return {
          jsonrpc: "2.0",
          id,
          error: {
            code: -32601,
            message: `Unknown tool: ${sanitizeLabel(toolName)}`,
          },
        };
      } catch (err) {
        safeOnError(options, err);
        return {
          jsonrpc: "2.0",
          id,
          error: { code: -32603, message: "Internal tool execution error." },
        };
      }
    }

    default:
      return {
        jsonrpc: "2.0",
        id,
        error: {
          code: -32601,
          message: `Method not found: ${sanitizeLabel(method)}`,
        },
      };
  }
}

async function dispatchPayload(
  service: ReplayService,
  body: unknown,
  options: McpHandlerOptions
): Promise<{ status: number; body: unknown | null }> {
  if (Array.isArray(body)) {
    if (body.length === 0) {
      return {
        status: 400,
        body: {
          jsonrpc: "2.0",
          id: null,
          error: { code: -32600, message: "Empty batch request." },
        },
      };
    }
    if (body.length > MAX_JSONRPC_BATCH_SIZE) {
      return {
        status: 400,
        body: {
          jsonrpc: "2.0",
          id: null,
          error: {
            code: -32600,
            message: `Batch request exceeds maximum size of ${MAX_JSONRPC_BATCH_SIZE}.`,
          },
        },
      };
    }
    const results: Array<Record<string, unknown>> = [];
    for (const item of body) {
      const out = await handleMcpJsonRpcMessage(service, item, options);
      if (out !== null) results.push(out);
    }
    if (results.length === 0) return { status: 202, body: null };
    return { status: 200, body: results };
  }

  const out = await handleMcpJsonRpcMessage(service, body, options);
  if (out === null) return { status: 202, body: null };
  return { status: 200, body: out };
}

/**
 * Stateless Streamable HTTP MCP handler for Next.js App Router (`Request` -> `Response`).
 * Authenticates strictly via static API key (`Authorization: Bearer <key>` or `x-api-key`),
 * failing closed with 503 when unset and 401 when missing/invalid. No OAuth.
 */
export function createNextMcpHandler(
  service: ReplayService,
  options: McpHandlerOptions = {}
) {
  return {
    async POST(request: Request): Promise<Response> {
      try {
        const authCheck = service.verifyMcpKey(request.headers);
        if (!authCheck.ok) {
          return new Response(
            JSON.stringify({
              jsonrpc: "2.0",
              error: { code: -32001, message: authCheck.reason },
              id: null,
            }),
            {
              status: authCheck.status,
              headers: {
                "Content-Type": "application/json; charset=utf-8",
                ...MCP_HEADERS,
              },
            }
          );
        }

        const rawBuf = await readBoundedMcpBody(request, MAX_MCP_REQUEST_BYTES);
        if (!rawBuf) {
          return new Response(
            JSON.stringify({
              jsonrpc: "2.0",
              error: { code: -32600, message: "Request body exceeds size limit." },
              id: null,
            }),
            {
              status: 413,
              headers: {
                "Content-Type": "application/json; charset=utf-8",
                ...MCP_HEADERS,
              },
            }
          );
        }

        let body: unknown;
        try {
          body = JSON.parse(rawBuf.toString("utf8"));
        } catch {
          return new Response(
            JSON.stringify({
              jsonrpc: "2.0",
              error: { code: -32700, message: "Parse error: invalid JSON." },
              id: null,
            }),
            {
              status: 400,
              headers: {
                "Content-Type": "application/json; charset=utf-8",
                ...MCP_HEADERS,
              },
            }
          );
        }

        const result = await dispatchPayload(service, body, options);
        if (result.body === null) {
          return new Response(null, {
            status: result.status,
            headers: MCP_HEADERS,
          });
        }
        return new Response(JSON.stringify(result.body), {
          status: result.status,
          headers: {
            "Content-Type": "application/json; charset=utf-8",
            ...MCP_HEADERS,
          },
        });
      } catch (err) {
        safeOnError(options, err);
        return new Response(
          JSON.stringify({
            jsonrpc: "2.0",
            error: { code: -32603, message: "Internal server error." },
            id: null,
          }),
          {
            status: 500,
            headers: {
              "Content-Type": "application/json; charset=utf-8",
              ...MCP_HEADERS,
            },
          }
        );
      }
    },

    async GET(request: Request): Promise<Response> {
      const authCheck = service.verifyMcpKey(request.headers);
      if (!authCheck.ok) {
        return new Response(
          JSON.stringify({
            jsonrpc: "2.0",
            error: { code: -32001, message: authCheck.reason },
            id: null,
          }),
          {
            status: authCheck.status,
            headers: {
              "Content-Type": "application/json; charset=utf-8",
              ...MCP_HEADERS,
            },
          }
        );
      }
      return new Response(
        JSON.stringify({
          jsonrpc: "2.0",
          error: {
            code: -32000,
            message:
              "Stateless Streamable HTTP MCP endpoint. Send POST JSON-RPC with x-api-key or Authorization: Bearer <key>.",
          },
          id: null,
        }),
        {
          status: 405,
          headers: {
            "Content-Type": "application/json; charset=utf-8",
            Allow: "POST",
            ...MCP_HEADERS,
          },
        }
      );
    },
  };
}

/**
 * Stateless Streamable HTTP MCP handler for Express (`req`, `res`).
 */
export function createExpressMcpHandler(
  service: ReplayService,
  options: McpHandlerOptions = {}
) {
  const applyHeaders = (res: ExpressLikeResponse) => {
    for (const [k, v] of Object.entries(MCP_HEADERS)) {
      res.setHeader?.(k, v);
    }
  };

  return {
    async post(
      req: ExpressLikeRequest,
      res: ExpressLikeResponse
    ): Promise<void> {
      try {
        applyHeaders(res);
        const authCheck = service.verifyMcpKey(req.headers);
        if (!authCheck.ok) {
          res.status(authCheck.status).json({
            jsonrpc: "2.0",
            error: { code: -32001, message: authCheck.reason },
            id: null,
          });
          return;
        }

        let body: unknown = req.body;
        if (Buffer.isBuffer(body) || body instanceof Uint8Array) {
          if (body.byteLength > MAX_MCP_REQUEST_BYTES) {
            res.status(413).json({
              jsonrpc: "2.0",
              error: { code: -32600, message: "Request body exceeds size limit." },
              id: null,
            });
            return;
          }
          try {
            body = JSON.parse(Buffer.from(body).toString("utf8"));
          } catch {
            res.status(400).json({
              jsonrpc: "2.0",
              error: { code: -32700, message: "Parse error: invalid JSON." },
              id: null,
            });
            return;
          }
        } else if (typeof body === "string") {
          if (Buffer.byteLength(body, "utf8") > MAX_MCP_REQUEST_BYTES) {
            res.status(413).json({
              jsonrpc: "2.0",
              error: { code: -32600, message: "Request body exceeds size limit." },
              id: null,
            });
            return;
          }
          try {
            body = JSON.parse(body);
          } catch {
            res.status(400).json({
              jsonrpc: "2.0",
              error: { code: -32700, message: "Parse error: invalid JSON." },
              id: null,
            });
            return;
          }
        }

        const result = await dispatchPayload(service, body, options);
        if (result.body === null) {
          res.status(result.status).end();
          return;
        }
        res.status(result.status).json(result.body);
      } catch (err) {
        safeOnError(options, err);
        res.status(500).json({
          jsonrpc: "2.0",
          error: { code: -32603, message: "Internal server error." },
          id: null,
        });
      }
    },

    get(req: ExpressLikeRequest, res: ExpressLikeResponse): void {
      applyHeaders(res);
      const authCheck = service.verifyMcpKey(req.headers);
      if (!authCheck.ok) {
        res.status(authCheck.status).json({
          jsonrpc: "2.0",
          error: { code: -32001, message: authCheck.reason },
          id: null,
        });
        return;
      }
      res.setHeader?.("Allow", "POST");
      res.status(405).json({
        jsonrpc: "2.0",
        error: {
          code: -32000,
          message:
            "Stateless Streamable HTTP MCP endpoint. Send POST JSON-RPC with x-api-key or Authorization: Bearer <key>.",
        },
        id: null,
      });
    },
  };
}
