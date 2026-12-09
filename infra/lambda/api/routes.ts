// Pure request routing for the read API, independent of API Gateway's event shape.
//   GET /v1/line/{key}?days=N     line history (default 30, max 365 days)
//   GET /v1/events/{key}?limit=N  newest line events first (default 50, max 200)
//   GET /v1/health                age of the latest snapshot per constellation; 503 when stale
import { LINE_KEYS, isLineKey, type LineReader } from "../shared/types.ts";

export interface ApiResponse { status: number; body: unknown; cacheSeconds: number }

/** Ingest runs every 6 h; two missed runs in a row is stale. */
export const STALE_AFTER_MINUTES = 12 * 60;

const notFound = (msg: string): ApiResponse => ({ status: 404, body: { error: msg }, cacheSeconds: 60 });
const badRequest = (msg: string): ApiResponse => ({ status: 400, body: { error: msg }, cacheSeconds: 60 });

/** Integer query param in [1, max]; null when present but not a valid integer. */
export function intParam(raw: string | undefined, def: number, max: number): number | null {
  if (raw === undefined || raw === "") return def;
  if (!/^\d+$/.test(raw)) return null;
  const n = Number(raw);
  return n < 1 ? null : Math.min(n, max);
}

export async function route(
  method: string, path: string, query: Record<string, string | undefined>, reader: LineReader, now = new Date(),
): Promise<ApiResponse> {
  if (method !== "GET") return { status: 405, body: { error: "GET only" }, cacheSeconds: 0 };
  const parts = path.split("/").filter(Boolean);
  if (parts[0] !== "v1") return notFound("unknown route");

  if (parts[1] === "health" && parts.length === 2) {
    const lines = await Promise.all(LINE_KEYS.map(async (key) => {
      const latest = await reader.latestSnapshot(key);
      const ageMinutes = latest ? Math.round((now.getTime() - Date.parse(latest.at)) / 60000) : null;
      return { key, latestAt: latest?.at ?? null, ageMinutes, stale: ageMinutes === null || ageMinutes > STALE_AFTER_MINUTES };
    }));
    const ok = lines.every((l) => !l.stale);
    return { status: ok ? 200 : 503, body: { ok, lines }, cacheSeconds: 0 };
  }

  if ((parts[1] === "line" || parts[1] === "events") && parts.length === 3) {
    const key = parts[2];
    if (!isLineKey(key)) return notFound(`unknown constellation "${key}"; use ${LINE_KEYS.join(" or ")}`);
    if (parts[1] === "line") {
      const days = intParam(query.days, 30, 365);
      if (days === null) return badRequest("days must be a positive integer");
      const since = new Date(now.getTime() - days * 86400000).toISOString();
      const points = await reader.snapshotsSince(key, since);
      return { status: 200, body: { key, days, points }, cacheSeconds: 300 };
    }
    const limit = intParam(query.limit, 50, 200);
    if (limit === null) return badRequest("limit must be a positive integer");
    const events = await reader.recentEvents(key, limit);
    return { status: 200, body: { key, events }, cacheSeconds: 300 };
  }
  return notFound("unknown route");
}
