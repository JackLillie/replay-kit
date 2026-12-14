const PREFIX_RE = /^(?:[a-z][a-z0-9_]{0,24})?$/;
const IDENT_RE = /^[a-z_][a-z0-9_]{0,62}$/;
const UNSAFE_RLS_EXPR_RE = /[;\x00]|--|\/\*|\*\//;

export function validateTablePrefix(tablePrefix: string): string {
  const prefix = (tablePrefix ?? "").trim();
  if (!PREFIX_RE.test(prefix)) {
    throw new Error(
      `Invalid tablePrefix "${tablePrefix}". Use empty string or lowercase letters, digits, and underscores (starting with a letter).`
    );
  }
  return prefix;
}

function validateIdentifier(name: string, label: string): string {
  const clean = name.trim();
  if (!IDENT_RE.test(clean)) {
    throw new Error(`Invalid SQL identifier for ${label}: "${name}"`);
  }
  return clean;
}

export interface ReplayTableNames {
  prefix: string;
  schema: string | null;
  replay: string;
  chunk: string;
  heatmap: string;
  qualifiedReplay: string;
  qualifiedChunk: string;
  qualifiedHeatmap: string;
}

export function resolveTableNames(
  tablePrefix = "",
  schema?: string | null
): ReplayTableNames {
  const prefix = validateTablePrefix(tablePrefix);
  const cleanSchema = schema?.trim() ? validateIdentifier(schema, "schema") : null;
  const replay = `${prefix}session_replay`;
  const chunk = `${prefix}session_replay_chunk`;
  const heatmap = `${prefix}heatmap_event`;
  const qualify = (t: string) => (cleanSchema ? `${cleanSchema}.${t}` : t);
  return {
    prefix,
    schema: cleanSchema,
    replay,
    chunk,
    heatmap,
    qualifiedReplay: qualify(replay),
    qualifiedChunk: qualify(chunk),
    qualifiedHeatmap: qualify(heatmap),
  };
}

export interface PostgresMigrationOptions {
  /** Prefix prepended to all 3 table and index names (e.g. "app_"). */
  tablePrefix?: string;
  /** Optional schema qualifier (e.g. "public"). Omit to use bare table names. */
  schema?: string | null;
  /** Roles granted SELECT, INSERT, UPDATE, DELETE on all 3 tables. */
  grantWriteRoles?: readonly string[];
  /** Roles granted SELECT on all 3 tables. */
  grantReadonlyRoles?: readonly string[];
  /** Enable row-level security with a single policy expression. */
  enableRls?: boolean;
  /** Policy USING / WITH CHECK expression when enableRls is true. */
  rlsPolicyExpression?: string;
  /** Wrap DDL in BEGIN / COMMIT. Defaults to true. */
  wrapTransaction?: boolean;
}

/**
 * Generate an idempotent PostgreSQL migration creating the 3 anonymous
 * replay/heatmap tables and their indexes.
 */
export function generatePostgresMigrationSql(
  options: PostgresMigrationOptions = {}
): string {
  const tables = resolveTableNames(options.tablePrefix ?? "", options.schema);
  const wrapTx = options.wrapTransaction !== false;
  const lines: string[] = [
    "-- First-party anonymous session replays & click/scroll/tap heatmaps.",
    "-- Additive and safe to run multiple times.",
    "",
  ];
  if (wrapTx) lines.push("BEGIN;", "");

  lines.push(
    `CREATE TABLE IF NOT EXISTS ${tables.qualifiedReplay} (`,
    "  id                text PRIMARY KEY,",
    "  session_id        text NOT NULL UNIQUE,",
    "  path              text NOT NULL,",
    "  platform          text NOT NULL DEFAULT 'web',",
    "  locale            text,",
    "  build_id          text NOT NULL,",
    "  variant           text,",
    "  utm_source        text,",
    "  utm_medium        text,",
    "  utm_campaign      text,",
    "  utm_content       text,",
    "  utm_term          text,",
    "  device_type       text NOT NULL,",
    "  in_app_browser    text,",
    "  viewport_w        integer NOT NULL,",
    "  viewport_h        integer NOT NULL,",
    "  country           text,",
    "  duration_ms       integer NOT NULL DEFAULT 0,",
    "  max_scroll_pct    integer NOT NULL DEFAULT 0,",
    "  click_count       integer NOT NULL DEFAULT 0,",
    "  rage_click_count  integer NOT NULL DEFAULT 0,",
    "  dead_click_count  integer NOT NULL DEFAULT 0,",
    "  cta_clicked       boolean NOT NULL DEFAULT false,",
    "  cta_label         text,",
    "  furthest_stage    text NOT NULL DEFAULT 'entry',",
    "  last_path         text,",
    "  has_replay        boolean NOT NULL DEFAULT false,",
    "  chunk_count       integer NOT NULL DEFAULT 0,",
    "  total_bytes       integer NOT NULL DEFAULT 0,",
    "  storage_backend   text NOT NULL DEFAULT 'postgres',",
    "  r2_date_prefix    text NOT NULL,",
    "  started_at        timestamptz NOT NULL DEFAULT now(),",
    "  last_seen_at      timestamptz NOT NULL DEFAULT now(),",
    "  expires_at        timestamptz NOT NULL",
    ");",
    "",
    `CREATE INDEX IF NOT EXISTS ${tables.replay}_started_idx`,
    `  ON ${tables.qualifiedReplay} (started_at DESC);`,
    `CREATE INDEX IF NOT EXISTS ${tables.replay}_path_started_idx`,
    `  ON ${tables.qualifiedReplay} (path, started_at DESC);`,
    `CREATE INDEX IF NOT EXISTS ${tables.replay}_path_device_started_idx`,
    `  ON ${tables.qualifiedReplay} (path, device_type, started_at DESC);`,
    `CREATE INDEX IF NOT EXISTS ${tables.replay}_stage_started_idx`,
    `  ON ${tables.qualifiedReplay} (furthest_stage, started_at DESC);`,
    `CREATE INDEX IF NOT EXISTS ${tables.replay}_campaign_started_idx`,
    `  ON ${tables.qualifiedReplay} (utm_campaign, started_at DESC)`,
    `  WHERE utm_campaign IS NOT NULL;`,
    `CREATE INDEX IF NOT EXISTS ${tables.replay}_platform_started_idx`,
    `  ON ${tables.qualifiedReplay} (platform, started_at DESC);`,
    `CREATE INDEX IF NOT EXISTS ${tables.replay}_has_replay_started_idx`,
    `  ON ${tables.qualifiedReplay} (started_at DESC)`,
    `  WHERE has_replay = true;`,
    `CREATE INDEX IF NOT EXISTS ${tables.replay}_rage_started_idx`,
    `  ON ${tables.qualifiedReplay} (started_at DESC)`,
    `  WHERE rage_click_count > 0;`,
    `CREATE INDEX IF NOT EXISTS ${tables.replay}_expires_idx`,
    `  ON ${tables.qualifiedReplay} (expires_at);`,
    "",
    `CREATE TABLE IF NOT EXISTS ${tables.qualifiedChunk} (`,
    `  session_id        text NOT NULL REFERENCES ${tables.qualifiedReplay} (session_id) ON DELETE CASCADE,`,
    "  seq               integer NOT NULL,",
    "  payload           bytea NOT NULL,",
    "  byte_size         integer NOT NULL,",
    "  created_at        timestamptz NOT NULL DEFAULT now(),",
    "  PRIMARY KEY (session_id, seq)",
    ");",
    "",
    `CREATE TABLE IF NOT EXISTS ${tables.qualifiedHeatmap} (`,
    "  id                text PRIMARY KEY,",
    "  session_id        text NOT NULL,",
    "  path              text NOT NULL,",
    "  platform          text NOT NULL DEFAULT 'web',",
    "  build_id          text NOT NULL,",
    "  viewport_bucket   text NOT NULL,",
    "  utm_campaign      text,",
    "  utm_content       text,",
    "  kind              text NOT NULL,",
    "  target_key        text,",
    "  section_key       text,",
    "  rel_x             double precision,",
    "  rel_y             double precision,",
    "  page_x_ratio      double precision,",
    "  page_y            integer,",
    "  scroll_pct        integer,",
    "  dwell_ms          integer,",
    "  created_at        timestamptz NOT NULL DEFAULT now(),",
    "  expires_at        timestamptz NOT NULL",
    ");",
    "",
    `CREATE INDEX IF NOT EXISTS ${tables.heatmap}_path_kind_created_idx`,
    `  ON ${tables.qualifiedHeatmap} (path, kind, created_at DESC);`,
    `CREATE INDEX IF NOT EXISTS ${tables.heatmap}_path_vp_kind_created_idx`,
    `  ON ${tables.qualifiedHeatmap} (path, viewport_bucket, kind, created_at DESC);`,
    `CREATE INDEX IF NOT EXISTS ${tables.heatmap}_section_view_idx`,
    `  ON ${tables.qualifiedHeatmap} (path, created_at DESC)`,
    `  WHERE kind = 'section_view' AND section_key IS NOT NULL;`,
    `CREATE INDEX IF NOT EXISTS ${tables.heatmap}_path_build_vp_kind_idx`,
    `  ON ${tables.qualifiedHeatmap} (path, build_id, viewport_bucket, kind);`,
    `CREATE INDEX IF NOT EXISTS ${tables.heatmap}_session_idx`,
    `  ON ${tables.qualifiedHeatmap} (session_id, created_at ASC);`,
    `CREATE INDEX IF NOT EXISTS ${tables.heatmap}_expires_idx`,
    `  ON ${tables.qualifiedHeatmap} (expires_at);`,
    ""
  );

  for (const role of options.grantWriteRoles ?? []) {
    const r = validateIdentifier(role, "grantWriteRole");
    lines.push(
      `GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE ${tables.qualifiedReplay} TO ${r};`,
      `GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE ${tables.qualifiedChunk} TO ${r};`,
      `GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE ${tables.qualifiedHeatmap} TO ${r};`
    );
  }

  for (const role of options.grantReadonlyRoles ?? []) {
    const r = validateIdentifier(role, "grantReadonlyRole");
    lines.push(
      `GRANT SELECT ON TABLE ${tables.qualifiedReplay} TO ${r};`,
      `GRANT SELECT ON TABLE ${tables.qualifiedChunk} TO ${r};`,
      `GRANT SELECT ON TABLE ${tables.qualifiedHeatmap} TO ${r};`
    );
  }

  if (options.enableRls) {
    const expr = (
      options.rlsPolicyExpression || "auth.role() = 'service_role'"
    ).trim();
    if (!expr || UNSAFE_RLS_EXPR_RE.test(expr)) {
      throw new Error(
        `Invalid rlsPolicyExpression "${options.rlsPolicyExpression}". Must be a single SQL boolean expression without statement terminators or comments.`
      );
    }
    for (const tbl of [
      tables.qualifiedReplay,
      tables.qualifiedChunk,
      tables.qualifiedHeatmap,
    ]) {
      const policyName = `service_role_${tbl.replace(/\./g, "_")}`;
      lines.push(
        "",
        `ALTER TABLE ${tbl} ENABLE ROW LEVEL SECURITY;`,
        `DROP POLICY IF EXISTS "${policyName}" ON ${tbl};`,
        `CREATE POLICY "${policyName}" ON ${tbl}`,
        `  FOR ALL USING (${expr}) WITH CHECK (${expr});`
      );
    }
  }

  if (wrapTx) lines.push("", "COMMIT;");
  lines.push("");
  return lines.join("\n");
}
