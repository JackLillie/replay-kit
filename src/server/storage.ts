import { gunzipSync } from "node:zlib";
import { SESSION_REPLAY_LIMITS } from "../core";
import type { ReplayTableNames } from "./ddl";

export type ReplayStorageBackend = "r2" | "postgres";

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

  const forbidden = new Set<string>(
    [
      ...(r2?.publicBucketNames ?? []),
      env.R2_BUCKET_NAME ?? "",
      env.R2_PUBLIC_BUCKET_NAME ?? "",
      env.PUBLIC_BUCKET_NAME ?? "",
    ]
      .map((s) => s.trim())
      .filter(Boolean)
  );

  if (forbidden.has(replayBucket)) {
    throw new Error(
      `Refusing to write session replays to public bucket "${replayBucket}". Configure a dedicated private R2_REPLAY_BUCKET_NAME or leave it unset to use private Postgres BYTEA storage.`
    );
  }
  return replayBucket;
}

function r2ChunkKey(
  datePrefix: string,
  sessionId: string,
  seq: number
): string {
  return `replays/${datePrefix}/${sessionId}/${String(seq).padStart(4, "0")}.json.gz`;
}

export class ReplayStorage {
  private readonly db: Queryable;
  private readonly tables: ReplayTableNames;
  private readonly r2?: ReplayR2Config;
  private readonly env: NodeJS.ProcessEnv;
  private cachedS3: S3LikeClient | null = null;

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

  private async loadS3Sdk() {
    return import("@aws-sdk/client-s3");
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
    const bucket = this.getPrivateBucket();
    if (bucket) {
      const client = await this.getS3Client();
      const { PutObjectCommand } = await this.loadS3Sdk();
      await client.send(
        new PutObjectCommand({
          Bucket: bucket,
          Key: r2ChunkKey(params.datePrefix, params.sessionId, params.seq),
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
      const client = await this.getS3Client();
      const { ListObjectsV2Command, GetObjectCommand } = await this.loadS3Sdk();
      const prefix = `replays/${params.datePrefix}/${params.sessionId}/`;
      const listed = await client.send(
        new ListObjectsV2Command({ Bucket: bucket, Prefix: prefix, MaxKeys: 200 })
      );
      const keys: string[] = (listed.Contents ?? [])
        .map((o: { Key?: string }) => o.Key)
        .filter((k: string | undefined): k is string => Boolean(k))
        .sort();
      for (const key of keys) {
        const obj = await client.send(
          new GetObjectCommand({ Bucket: bucket, Key: key })
        );
        if (!obj.Body) continue;
        const bytes = await obj.Body.transformToByteArray();
        chunks.push(Buffer.from(bytes));
      }
    } else {
      const { rows } = await this.db.query<{ payload: unknown }>(
        `SELECT payload FROM ${this.tables.qualifiedChunk}
         WHERE session_id = $1
         ORDER BY seq ASC`,
        [params.sessionId]
      );
      for (const row of rows) {
        if (Buffer.isBuffer(row.payload)) {
          chunks.push(row.payload);
        } else if (row.payload instanceof Uint8Array) {
          chunks.push(Buffer.from(row.payload));
        }
      }
    }

    const events: unknown[] = [];
    for (const gz of chunks) {
      try {
        const raw = gunzipSync(gz, {
          maxOutputLength: SESSION_REPLAY_LIMITS.maxChunkDecompressedBytes,
        });
        const parsed: unknown = JSON.parse(raw.toString("utf8"));
        if (Array.isArray(parsed)) {
          for (const ev of parsed) events.push(ev);
        }
      } catch {
        // Skip corrupt chunk without breaking rest of replay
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
    const client = await this.getS3Client();
    const { ListObjectsV2Command, DeleteObjectsCommand } =
      await this.loadS3Sdk();
    const prefix = `replays/${params.datePrefix}/${params.sessionId}/`;
    const listed = await client.send(
      new ListObjectsV2Command({ Bucket: bucket, Prefix: prefix, MaxKeys: 200 })
    );
    const objects = (listed.Contents ?? [])
      .map((o: { Key?: string }) => o.Key)
      .filter((k: string | undefined): k is string => Boolean(k))
      .map((Key: string) => ({ Key }));
    if (objects.length > 0) {
      await client.send(
        new DeleteObjectsCommand({
          Bucket: bucket,
          Delete: { Objects: objects },
        })
      );
    }
  }
}
