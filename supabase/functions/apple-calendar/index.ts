// Apple Calendar → Homebase: read each person's iCloud "Public Calendar" links and store the events.
// Called by the database cron with a shared secret (every link due for a sync), and by a signed-in
// person (their own links, right away: "Sync now").
import { createClient, type SupabaseClient } from "npm:@supabase/supabase-js@2";
import ICAL from "npm:ical.js@2.2.1";
import { appleUrl, parseIcs } from "../_shared/ics.ts";

const env = (k: string, d = "") => Deno.env.get(k) ?? d;
const MAX_BYTES = 5_000_000;
const PAST_DAYS = 1;

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, content-type, apikey, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });

function serviceKey(): string {
  const legacy = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (legacy) return legacy;
  const keys = Deno.env.get("SUPABASE_SECRET_KEYS");
  if (keys) {
    const parsed = JSON.parse(keys) as Record<string, string>;
    return parsed.default ?? Object.values(parsed)[0];
  }
  throw new Error("No service key available to the function");
}
const db = () => createClient(env("SUPABASE_URL"), serviceKey(), { auth: { persistSession: false } });

function same(a: string, b: string) {
  if (!b || a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

class SyncError extends Error {}

/** Fetch an iCloud calendar: https only, iCloud hosts only (also after redirects), size- and time-limited. */
async function fetchIcs(raw: string): Promise<string> {
  let url = appleUrl(raw);
  for (let hop = 0; hop < 4; hop++) {
    if (!url) throw new SyncError("That link isn’t an iCloud calendar link.");
    let r: Response;
    try {
      r = await fetch(url, { redirect: "manual", headers: { Accept: "text/calendar", "User-Agent": "Homebase-Calendar/1.0" }, signal: AbortSignal.timeout(15000) });
    } catch {
      throw new SyncError("Couldn’t reach iCloud. Will retry.");
    }
    if (r.status >= 300 && r.status < 400) {
      const loc = r.headers.get("location");
      await r.body?.cancel();
      url = loc ? appleUrl(new URL(loc, url).toString()) : null;
      continue;
    }
    if (r.status === 404 || r.status === 403 || r.status === 410) {
      await r.body?.cancel();
      throw new SyncError("Apple says this calendar isn’t public anymore. In Apple Calendar, turn Public Calendar back on, or remove it here.");
    }
    if (!r.ok) { await r.body?.cancel(); throw new SyncError(`iCloud returned ${r.status}. Will retry.`); }
    const reader = r.body!.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > MAX_BYTES) { await reader.cancel(); throw new SyncError("This calendar is too big to read (over 5 MB)."); }
      chunks.push(value);
    }
    const all = new Uint8Array(size);
    let o = 0;
    for (const c of chunks) { all.set(c, o); o += c.length; }
    return new TextDecoder().decode(all);
  }
  throw new SyncError("Too many redirects from iCloud.");
}

type Link = { id: string; member_id: string; url: string; days_ahead: number; include_all_day: boolean; include_location: boolean };

async function householdTz(sb: SupabaseClient, member: string): Promise<string> {
  const { data } = await sb.from("household_members").select("households(timezone)").eq("id", member).maybeSingle();
  // deno-lint-ignore no-explicit-any
  return ((data as any)?.households?.timezone as string) || "UTC";
}

async function syncOne(sb: SupabaseClient, l: Link, tzCache: Map<string, string>) {
  const from = new Date(Date.now() - PAST_DAYS * 86400000);
  const to = new Date(Date.now() + l.days_ahead * 86400000);
  try {
    const text = await fetchIcs(l.url);
    if (!tzCache.has(l.member_id)) tzCache.set(l.member_id, await householdTz(sb, l.member_id));
    let rows;
    try {
      rows = parseIcs(ICAL, text, from, to, tzCache.get(l.member_id)!);
    } catch {
      throw new SyncError("That link didn’t return a calendar. Copy the Public Calendar link from Apple Calendar again.");
    }
    const { data, error } = await sb.rpc("apple_import_events", { p_link: l.id, p_from: from.toISOString(), p_to: to.toISOString(), p_events: rows });
    if (error) throw new Error(error.message);
    return { id: l.id, ok: true, events: data as number };
  } catch (e) {
    const msg = e instanceof SyncError ? e.message : "Something went wrong. Will retry.";
    if (!(e instanceof SyncError)) console.error("apple sync", l.id, e);
    await sb.rpc("apple_sync_failed", { p_link: l.id, p_error: msg });
    return { id: l.id, ok: false, error: msg };
  }
}

async function syncAll(sb: SupabaseClient, links: Link[]) {
  const tz = new Map<string, string>();
  const results = [];
  for (let i = 0; i < links.length; i += 4) results.push(...await Promise.all(links.slice(i, i + 4).map((l) => syncOne(sb, l, tz))));
  return results;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "method not allowed" }, 405);
  try {
    const body = await req.json().catch(() => ({}));
    if (body.action !== "sync") return json({ error: "unknown action" }, 400);
    const sb = db();

    const cron = req.headers.get("x-cron-secret");
    if (cron !== null) {
      if (!same(cron, env("CRON_SECRET"))) return json({ error: "forbidden" }, 401);
      const { data, error } = await sb.rpc("apple_links_due", {});
      if (error) throw new Error(error.message);
      const results = await syncAll(sb, (data ?? []) as Link[]);
      return json({ synced: results.length, results });
    }

    // a signed-in person: their own calendars now
    const token = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
    if (!token || typeof body.household !== "string") return json({ error: "sign in first" }, 401);
    const { data: u } = await sb.auth.getUser(token);
    if (!u?.user) return json({ error: "sign in first" }, 401);
    const { data: m } = await sb.from("household_members").select("id").eq("household_id", body.household).eq("user_id", u.user.id).maybeSingle();
    if (!m) return json({ error: "not a member of this household" }, 403);
    const { data, error } = await sb.rpc("apple_links_due", { p_member: m.id, p_link: typeof body.link === "string" ? body.link : null });
    if (error) throw new Error(error.message);
    const results = await syncAll(sb, (data ?? []) as Link[]);
    return json({ synced: results.length, results });
  } catch (e) {
    console.error(e);
    return json({ error: "Something went wrong" }, 500);
  }
});
