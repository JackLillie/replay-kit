import { gunzipSync } from "node:zlib";
import { SESSION_REPLAY_LIMITS } from "../core";
import type { ReplayTableNames } from "./ddl";

export type ReplayStorageBackend = "r2" | "postgres";

const SAFE_DATE_PREFIX_RE = /^\d{4}-\d{2}-\d{2}$/;
const SAFE_SESSION_ID_RE = /^[a-zA-Z0-9_-]{8,80}$/;
const SAFE_BUCKET_NAME_RE = /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/;
const MAX_TOTAL_DECOMPRESSED_BYTES = 16 * 1024 * 1024;
const MAX_TOTAL_SESSION_EVENTS = 50_000;
const R2_READ_CONCURRENCY = 6;
const MAX_DELETE_PAGES = 5;

export interface QueryResultLike<T = Record<string, any>> {
  rows: T[];
  rowCount?: number | null;
}

export interface Queryable {
  query<T = Record<string, any>>(
    text: string,
    params?: unknown[]
  ): Promise<QueryResultLike<T>>;
}

export interface S3LikeClient {
  send(command: unknown): Promise<any>;
}

export interface ReplayR2Config {
  /** Dedicated private bucket for replay chunks. NEVER set to a public bucket. */
  replayBucketName?: string | null;
  /** Public bucket names that must strictly be refused. */
  publicBucketNames?: readonly string[];
  endpoint?: string | null;
  accessKeyId?: string | null;
  secretAccessKey?: string | null;
  /** Optional pre-configured S3Client instance. */
  s3Client?: S3LikeClient | null;
}

/**
 * Security invariant: strictly refuse writing replay chunks to any public bucket.
 */
export function resolvePrivateReplayBucket(
  r2?: ReplayR2Config,
  env: NodeJS.ProcessEnv = process.env
): string | null {
  const replayBucket = (
    r2?.replayBucketName ??
    env.R2_REPLAY_BUCKET_NAME ??
    ""
  ).trim();
  if (!replayBucket) return null;

  const normalizedBucket = replayBucket.toLowerCase();
  if (!SAFE_BUCKET_NAME_RE.test(normalizedBucket)) {
    throw new Error(
      `Invalid R2 replay bucket name "${replayBucket}". Bucket names must match S3/R2 DNS naming rules.`
    );
  }

  const forbidden = new Set<string>(
    [
      ...(r2?.publicBucketNames ?? []),
      env.R2_BUCKET_NAME ?? "",
      env.R2_PUBLIC_BUCKET_NAME ?? "",
      env.PUBLIC_BUCKET_NAME ?? "",
    ]
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean)
  );

  if (forbidden.has(normalizedBucket)) {
    throw new Error(
      `Refusing to write session replays to public bucket "${replayBucket}". Configure a dedicated private R2_REPLAY_BUCKET_NAME or leave it unset to use private Postgres BYTEA storage.`
    );
  }
  return replayBucket;
}

/**
 * Validate and construct a traversal-proof S3/R2 prefix for a session's chunks.
 */
export function buildSafeR2Prefix(
  datePrefix: string,
  sessionId: string
): string {
  const cleanDate = typeof datePrefix === "string" ? datePrefix.trim() : "";
  const cleanSession = typeof sessionId === "string" ? sessionId.trim() : "";
  if (!SAFE_DATE_PREFIX_RE.test(cleanDate)) {
    throw new Error(`Invalid replay R2 datePrefix: "${datePrefix}"`);
  }
  if (!SAFE_SESSION_ID_RE.test(cleanSession)) {
    throw new Error(`Invalid replay R2 sessionId: "${sessionId}"`);
  }
  return `replays/${cleanDate}/${cleanSession}/`;
}

/**
 * Validate and construct a traversal-proof S3/R2 object key for one replay chunk.
 */
export function buildSafeR2ChunkKey(
  datePrefix: string,
  sessionId: string,
  seq: number
): string {
  if (
    typeof seq !== "number" ||
    !Number.isInteger(seq) ||
    seq < 0 ||
    seq >= SESSION_REPLAY_LIMITS.maxChunksPerSession
  ) {
    throw new Error(`Invalid replay chunk sequence number: ${String(seq)}`);
  }
  return `${buildSafeR2Prefix(datePrefix, sessionId)}${String(seq).padStart(4, "0")}.json.gz`;
}

function isSafeChunkKeyForPrefix(key: string, prefix: string): boolean {
  if (!key.startsWith(prefix) || !key.endsWith(".json.gz")) return false;
  const rel = key.slice(prefix.length);
  return /^[0-9]{1,6}\.json\.gz$/.test(rel);
}

async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  worker: (item: T) => Promise<R>
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let nextIdx = 0;
  const runners = Array.from(
    { length: Math.min(limit, items.length) },
    async () => {
      while (nextIdx < items.length) {
        const idx = nextIdx++;
        results[idx] = await worker(items[idx]);
      }
    }
  );
  await Promise.all(runners);
  return results;
}

export class ReplayStorage {
  private readonly db: Queryable;
  private readonly tables: ReplayTableNames;
  private readonly r2?: ReplayR2Config;
  private readonly env: NodeJS.ProcessEnv;
  private cachedS3: S3LikeClient | null = null;
  private s3SdkPromise: Promise<typeof import("@aws-sdk/client-s3")> | null =
    null;

  constructor(params: {
    db: Queryable;
    tables: ReplayTableNames;
    r2?: ReplayR2Config;
    env?: NodeJS.ProcessEnv;
  }) {
    this.db = params.db;
    this.tables = params.tables;
    this.r2 = params.r2;
    this.env = params.env ?? process.env;
    if (params.r2?.s3Client) {
      this.cachedS3 = params.r2.s3Client;
    }
  }

  getPrivateBucket(): string | null {
    return resolvePrivateReplayBucket(this.r2, this.env);
  }

  activeBackend(): ReplayStorageBackend {
    return this.getPrivateBucket() ? "r2" : "postgres";
  }

  private loadS3Sdk() {
    if (!this.s3SdkPromise) {
      this.s3SdkPromise = import("@aws-sdk/client-s3");
    }
    return this.s3SdkPromise;
  }

  private async getS3Client(): Promise<S3LikeClient> {
    if (this.cachedS3) return this.cachedS3;
    const endpoint =
      this.r2?.endpoint ?? this.env.R2_REPLAY_ENDPOINT ?? this.env.R2_ENDPOINT;
    const accessKeyId =
      this.r2?.accessKeyId ??
      this.env.R2_REPLAY_ACCESS_KEY_ID ??
      this.env.R2_ACCESS_KEY_ID;
    const secretAccessKey =
      this.r2?.secretAccessKey ??
      this.env.R2_REPLAY_SECRET_ACCESS_KEY ??
      this.env.R2_SECRET_ACCESS_KEY;
    if (!endpoint || !accessKeyId || !secretAccessKey) {
      throw new Error(
        "R2_REPLAY_BUCKET_NAME is set but R2 replay credentials are missing."
      );
    }
    const { S3Client } = await this.loadS3Sdk();
    const client = new S3Client({
      region: "auto",
      endpoint,
      credentials: { accessKeyId, secretAccessKey },
    }) as S3LikeClient;
    this.cachedS3 = client;
    return client;
  }

  async putChunk(params: {
    sessionId: string;
    datePrefix: string;
    seq: number;
    compressed: Buffer;
  }): Promise<ReplayStorageBackend> {
    if (params.compressed.length > SESSION_REPLAY_LIMITS.maxChunkCompressedBytes) {
      throw new Error("Compressed replay chunk exceeds maximum allowed size.");
    }
    const bucket = this.getPrivateBucket();
    if (bucket) {
      const key = buildSafeR2ChunkKey(
        params.datePrefix,
        params.sessionId,
        params.seq
      );
      const client = await this.getS3Client();
      const { PutObjectCommand } = await this.loadS3Sdk();
      await client.send(
        new PutObjectCommand({
          Bucket: bucket,
          Key: key,
          Body: params.compressed,
          ContentType: "application/gzip",
          CacheControl: "private, no-store",
        })
      );
      return "r2";
    }

    await this.db.query(
      `INSERT INTO ${this.tables.qualifiedChunk} (session_id, seq, payload, byte_size)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (session_id, seq) DO UPDATE
         SET payload = EXCLUDED.payload,
             byte_size = EXCLUDED.byte_size`,
      [params.sessionId, params.seq, params.compressed, params.compressed.length]
    );
    return "postgres";
  }

  async readEvents(params: {
    sessionId: string;
    datePrefix: string;
    storageBackend: string;
  }): Promise<unknown[]> {
    const chunks: Buffer[] = [];

    if (params.storageBackend === "r2") {
      const bucket = this.getPrivateBucket();
      if (!bucket) return [];
      const prefix = buildSafeR2Prefix(params.datePrefix, params.sessionId);
      const client = await this.getS3Client();
      const { ListObjectsV2Command, GetObjectCommand } = await this.loadS3Sdk();
      const listed = await client.send(
        new ListObjectsV2Command({
          Bucket: bucket,
          Prefix: prefix,
          MaxKeys: SESSION_REPLAY_LIMITS.maxChunksPerSession,
        })
      );
      const keys: string[] = (listed.Contents ?? [])
        .map((o: { Key?: string }) => o.Key)
        .filter(
          (k: string | undefined): k is string =>
            typeof k === "string" && isSafeChunkKeyForPrefix(k, prefix)
        )
        .sort()
        .slice(0, SESSION_REPLAY_LIMITS.maxChunksPerSession);

      const downloaded = await mapWithConcurrency(
        keys,
        R2_READ_CONCURRENCY,
        async (key): Promise<Buffer | null> => {
          try {
            const obj = await client.send(
              new GetObjectCommand({ Bucket: bucket, Key: key })
            );
            if (!obj?.Body) return null;
            const bytes = await obj.Body.transformToByteArray();
            if (bytes.byteLength > SESSION_REPLAY_LIMITS.maxChunkCompressedBytes) {
              return null;
            }
            return Buffer.from(bytes);
          } catch {
            return null;
          }
        }
      );
      for (const buf of downloaded) {
        if (buf) chunks.push(buf);
      }
    } else {
      const { rows } = await this.db.query<{ payload: unknown }>(
        `SELECT payload FROM ${this.tables.qualifiedChunk}
         WHERE session_id = $1
         ORDER BY seq ASC
         LIMIT $2`,
        [params.sessionId, SESSION_REPLAY_LIMITS.maxChunksPerSession]
      );
      for (const row of rows) {
        if (Buffer.isBuffer(row.payload)) {
          if (row.payload.length <= SESSION_REPLAY_LIMITS.maxChunkCompressedBytes) {
            chunks.push(row.payload);
          }
        } else if (row.payload instanceof Uint8Array) {
          if (row.payload.byteLength <= SESSION_REPLAY_LIMITS.maxChunkCompressedBytes) {
            chunks.push(Buffer.from(row.payload));
          }
        }
      }
    }

    const events: unknown[] = [];
    let totalDecompressedBytes = 0;
    for (const gz of chunks) {
      const remainingBytes =
        MAX_TOTAL_DECOMPRESSED_BYTES - totalDecompressedBytes;
      if (remainingBytes <= 0 || events.length >= MAX_TOTAL_SESSION_EVENTS) {
        break;
      }
      try {
        const raw = gunzipSync(gz, {
          maxOutputLength: Math.min(
            SESSION_REPLAY_LIMITS.maxChunkDecompressedBytes,
            remainingBytes
          ),
        });
        totalDecompressedBytes += raw.length;
        const parsed: unknown = JSON.parse(raw.toString("utf8"));
        if (Array.isArray(parsed)) {
          for (const ev of parsed) {
            if (events.length >= MAX_TOTAL_SESSION_EVENTS) break;
            events.push(ev);
          }
        }
      } catch {
        // Skip corrupt or oversized chunk without breaking rest of replay
      }
    }

    events.sort((a, b) => {
      const ta =
        typeof (a as { timestamp?: unknown })?.timestamp === "number"
          ? (a as { timestamp: number }).timestamp
          : 0;
      const tb =
        typeof (b as { timestamp?: unknown })?.timestamp === "number"
          ? (b as { timestamp: number }).timestamp
          : 0;
      return ta - tb;
    });

    return events;
  }

  async deleteR2Chunks(params: {
    sessionId: string;
    datePrefix: string;
  }): Promise<void> {
    const bucket = this.getPrivateBucket();
    if (!bucket) return;
    const prefix = buildSafeR2Prefix(params.datePrefix, params.sessionId);
    const client = await this.getS3Client();
    const { ListObjectsV2Command, DeleteObjectsCommand } =
      await this.loadS3Sdk();

    let continuationToken: string | undefined;
    for (let page = 0; page < MAX_DELETE_PAGES; page++) {
      const listed = await client.send(
        new ListObjectsV2Command({
          Bucket: bucket,
          Prefix: prefix,
          MaxKeys: 200,
          ...(continuationToken ? { ContinuationToken: continuationToken } : {}),
        })
      );
      const objects = (listed.Contents ?? [])
        .map((o: { Key?: string }) => o.Key)
        .filter(
          (k: string | undefined): k is string =>
            typeof k === "string" && isSafeChunkKeyForPrefix(k, prefix)
        )
        .map((Key: string) => ({ Key }));
      if (objects.length > 0) {
        await client.send(
          new DeleteObjectsCommand({
            Bucket: bucket,
            Delete: { Objects: objects },
          })
        );
      }
      if (!listed.IsTruncated || !listed.NextContinuationToken) break;
      continuationToken = listed.NextContinuationToken;
    }
  }
}
