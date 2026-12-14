import "server-only";
import fs from "node:fs";
import { BigQuery } from "@google-cloud/bigquery";
import { SOURCE } from "./config";

let client: BigQuery | null = null;

/**
 * Credentials:
 *  - Vercel: GCP_SA_KEY_JSON = the key JSON (raw or base64)
 *  - Local:  GCP_SA_KEY_FILE = absolute path to the key file (kept outside the repo)
 */
function loadCredentials(): { project_id: string; client_email: string; private_key: string } {
  const inline = process.env.GCP_SA_KEY_JSON?.trim();
  if (inline) {
    const text = inline.startsWith("{") ? inline : Buffer.from(inline, "base64").toString("utf8");
    return JSON.parse(text);
  }
  const file = process.env.GCP_SA_KEY_FILE;
  if (file) return JSON.parse(fs.readFileSync(file, "utf8"));
  throw new Error("No BigQuery credentials: set GCP_SA_KEY_JSON or GCP_SA_KEY_FILE");
}

export function bq(): BigQuery {
  if (!client) {
    const c = loadCredentials();
    client = new BigQuery({
      projectId: c.project_id,
      credentials: { client_email: c.client_email, private_key: c.private_key },
      location: SOURCE.location,
    });
  }
  return client;
}

/** Runs a parameterized SELECT. This app never issues DML/DDL. */
export async function select<T>(
  query: string,
  params: Record<string, unknown> = {},
  types?: Record<string, unknown>, // explicit param types, e.g. for arrays of structs with nulls
): Promise<T[]> {
  if (!/^\s*(WITH|SELECT)\b/i.test(query)) throw new Error("Only SELECT queries are allowed");
  const [rows] = await bq().query({
    query,
    params: Object.keys(params).length ? params : undefined,
    ...(types ? { types: types as never } : {}),
    location: SOURCE.location,
    useQueryCache: true,
  });
  return rows as T[];
}
