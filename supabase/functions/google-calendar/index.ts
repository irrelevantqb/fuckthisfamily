// Google Calendar: connect (OAuth), import a person's events (shown to others as "Busy"),
// and write their Homebase tasks into a separate "Homebase" calendar in their Google account.
// Called by signed-in users (start, calendars, sync, disconnect), by Google (the OAuth redirect),
// and by the database cron with a shared secret (sync).
import { createClient, type SupabaseClient } from "npm:@supabase/supabase-js@2";
import { eventHash, FUTURE_DAYS, PAST_DAYS, planExport, toGoogleEvent, toImportRow, type ExportRow, type GoogleEvent } from "../_shared/gcal.ts";

const env = (k: string, d = "") => Deno.env.get(k) ?? d;
const AUTH_URL = env("GOOGLE_AUTH_URL", "https://accounts.google.com/o/oauth2/v2/auth");
const TOKEN_URL = env("GOOGLE_TOKEN_URL", "https://oauth2.googleapis.com/token");
const REVOKE_URL = env("GOOGLE_REVOKE_URL", "https://oauth2.googleapis.com/revoke");
const API = env("GOOGLE_API_BASE", "https://www.googleapis.com/calendar/v3");
const APP_URL = env("APP_URL", "https://homebase-liard-eta.vercel.app");
const SCOPES = ["openid", "email", "https://www.googleapis.com/auth/calendar.readonly", "https://www.googleapis.com/auth/calendar.app.created"];

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, content-type, apikey, x-client-info",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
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
const configured = () => !!env("GOOGLE_CLIENT_ID") && !!env("GOOGLE_CLIENT_SECRET");
const redirectUri = () => env("GOOGLE_REDIRECT_URI", `${env("SUPABASE_URL")}/functions/v1/google-calendar`);

function same(a: string, b: string) {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}
async function sha256(s: string) {
  const h = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return Array.from(new Uint8Array(h), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** The signed-in member for a household, from the caller's access token. */
async function member(sb: SupabaseClient, req: Request, household: unknown) {
  const token = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!token || typeof household !== "string") return null;
  const { data: u } = await sb.auth.getUser(token);
  if (!u?.user) return null;
  const { data } = await sb.from("household_members").select("id, household_id").eq("household_id", household).eq("user_id", u.user.id).maybeSingle();
  return data as { id: string; household_id: string } | null;
}

class GoogleError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

async function google(token: string, path: string, init: RequestInit = {}) {
  const r = await fetch(path.startsWith("http") ? path : API + path, {
    ...init, headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", ...(init.headers ?? {}) },
  });
  if (r.status === 204) return null;
  const body = await r.json().catch(() => ({}));
  if (!r.ok) throw new GoogleError(r.status, body?.error?.message ?? `Google returned ${r.status}`);
  return body;
}

async function accessToken(refresh: string) {
  const r = await fetch(TOKEN_URL, {
    method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: env("GOOGLE_CLIENT_ID"), client_secret: env("GOOGLE_CLIENT_SECRET"), refresh_token: refresh, grant_type: "refresh_token" }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.access_token) {
    throw new GoogleError(401, j.error === "invalid_grant" ? "Google access was removed. Disconnect and connect again." : "Couldn’t reach Google. Will retry.");
  }
  return j.access_token as string;
}

type Conn = {
  member_id: string; household_id: string; refresh_token: string; calendar_ids: string[]; export_tasks: boolean;
  homebase_calendar_id: string | null;
};

async function householdTz(sb: SupabaseClient, household: string) {
  const { data } = await sb.from("households").select("timezone").eq("id", household).single();
  return (data?.timezone as string) ?? "UTC";
}

/** Pull this person's Google events into Homebase. */
async function importEvents(sb: SupabaseClient, c: Conn, token: string, tz: string) {
  const from = new Date(Date.now() - PAST_DAYS * 86400000).toISOString();
  const to = new Date(Date.now() + FUTURE_DAYS * 86400000).toISOString();
  const gone: string[] = [];
  for (const cal of c.calendar_ids) {
    if (cal === c.homebase_calendar_id) continue; // never import our own task calendar
    const rows = [];
    let page: string | undefined;
    try {
      do {
        const q = new URLSearchParams({ singleEvents: "true", orderBy: "startTime", timeMin: from, timeMax: to, maxResults: "2500", ...(page ? { pageToken: page } : {}) });
        const res = await google(token, `/calendars/${encodeURIComponent(cal)}/events?${q}`);
        for (const e of (res?.items ?? []) as GoogleEvent[]) {
          const row = toImportRow(e, tz);
          if (row) rows.push(row);
        }
        page = res?.nextPageToken;
      } while (page);
    } catch (e) {
      // a calendar that was deleted or unshared in Google: stop importing it
      if (e instanceof GoogleError && [403, 404, 410].includes(e.status) && cal !== "primary") { gone.push(cal); continue; }
      throw e;
    }
    const { error } = await sb.rpc("calendar_import_events", { p_member: c.member_id, p_calendar: cal, p_from: from, p_to: to, p_events: rows });
    if (error) throw new Error(error.message);
  }
  if (gone.length) {
    const keep = c.calendar_ids.filter((x) => !gone.includes(x));
    await sb.from("calendar_connections").update({ calendar_ids: keep.length ? keep : ["primary"] }).eq("member_id", c.member_id);
    await sb.from("calendar_events").delete().eq("owner_member_id", c.member_id).eq("source", "google")
      .in("external_calendar_id", gone.map((x) => `${c.member_id}:${x}`));
  }
}

/** Mirror this person's tasks into their "Homebase" calendar. */
async function exportTasks(sb: SupabaseClient, c: Conn, token: string, tz: string) {
  const { data: existing } = await sb.from("google_task_events").select("task_id, google_event_id, hash").eq("member_id", c.member_id);
  if (!c.export_tasks) {
    if (c.homebase_calendar_id) {
      await google(token, `/calendars/${encodeURIComponent(c.homebase_calendar_id)}`, { method: "DELETE" }).catch(() => null);
      const keep = c.calendar_ids.filter((x) => x !== c.homebase_calendar_id);
      await sb.from("calendar_connections").update({ homebase_calendar_id: null, calendar_ids: keep.length ? keep : ["primary"] }).eq("member_id", c.member_id);
    }
    if (existing?.length) await sb.from("google_task_events").delete().eq("member_id", c.member_id);
    return;
  }
  let cal = c.homebase_calendar_id;
  if (!cal) {
    const made = await google(token, "/calendars", {
      method: "POST", body: JSON.stringify({ summary: "Homebase", description: "Your Homebase tasks. Managed by Homebase — changes made here are overwritten.", timeZone: tz }),
    });
    cal = made.id as string;
    await sb.from("calendar_connections").update({ homebase_calendar_id: cal }).eq("member_id", c.member_id);
    await sb.from("google_task_events").delete().eq("member_id", c.member_id);
    existing?.splice(0);
  }
  const { data: rows, error } = await sb.rpc("calendar_export_rows", { p_member: c.member_id });
  if (error) throw new Error(error.message);
  const bodies = new Map<string, ReturnType<typeof toGoogleEvent>>();
  const desired = ((rows ?? []) as ExportRow[]).map((r) => {
    const body = toGoogleEvent(r, APP_URL);
    bodies.set(r.task_id, body);
    return { task_id: r.task_id, hash: eventHash(body) };
  });
  const hashOf = new Map(desired.map((d) => [d.task_id, d.hash]));
  const have = new Map((existing ?? []).map((e) => [e.task_id as string, e as { task_id: string; google_event_id: string; hash: string }]));
  const plan = planExport(desired, [...have.values()]);
  const base = `/calendars/${encodeURIComponent(cal)}/events`;
  try {
    for (const id of plan.create) {
      const ev = await google(token, base, { method: "POST", body: JSON.stringify(bodies.get(id)) });
      await sb.from("google_task_events").upsert({ member_id: c.member_id, task_id: id, google_event_id: ev.id, hash: hashOf.get(id) });
    }
    for (const id of plan.update) {
      const old = have.get(id)!;
      let ev;
      try {
        ev = await google(token, `${base}/${encodeURIComponent(old.google_event_id)}`, { method: "PUT", body: JSON.stringify(bodies.get(id)) });
      } catch (e) {
        if (!(e instanceof GoogleError) || ![404, 410].includes(e.status)) throw e;
        ev = await google(token, base, { method: "POST", body: JSON.stringify(bodies.get(id)) }); // deleted in Google: put it back
      }
      await sb.from("google_task_events").update({ google_event_id: ev.id, hash: hashOf.get(id) }).eq("member_id", c.member_id).eq("task_id", id);
    }
    for (const old of plan.remove) {
      await google(token, `${base}/${encodeURIComponent(old.google_event_id)}`, { method: "DELETE" })
        .catch((e) => { if (!(e instanceof GoogleError) || ![404, 410].includes(e.status)) throw e; });
      await sb.from("google_task_events").delete().eq("member_id", c.member_id).eq("task_id", old.task_id);
    }
  } catch (e) {
    if (e instanceof GoogleError && [404, 410].includes(e.status) && String(e.message).toLowerCase().includes("not found")) {
      // they deleted the Homebase calendar in Google: respect that and turn task sync off
      await sb.from("calendar_connections").update({ export_tasks: false, homebase_calendar_id: null }).eq("member_id", c.member_id);
      await sb.from("google_task_events").delete().eq("member_id", c.member_id);
      throw new Error("The Homebase calendar was removed in Google, so task sync is off. Turn it back on in Settings.");
    }
    throw e;
  }
}

async function syncOne(sb: SupabaseClient, c: Conn, withImport: boolean) {
  await sb.from("calendar_connections").update({ dirty: false }).eq("member_id", c.member_id);
  try {
    const token = await accessToken(c.refresh_token);
    const tz = await householdTz(sb, c.household_id);
    if (withImport) await importEvents(sb, c, token, tz);
    await exportTasks(sb, c, token, tz);
    await sb.from("calendar_connections").update({ last_synced_at: new Date().toISOString(), last_error: null }).eq("member_id", c.member_id);
    return { member: c.member_id, ok: true };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    await sb.from("calendar_connections").update({ last_error: msg.slice(0, 300) }).eq("member_id", c.member_id);
    return { member: c.member_id, ok: false, error: msg };
  }
}

const CONN_COLS = "member_id, household_id, refresh_token, calendar_ids, export_tasks, homebase_calendar_id";

async function callback(url: URL) {
  const back = (q: string) => Response.redirect(`${APP_URL}/settings/calendar?${q}`, 302);
  const state = url.searchParams.get("state") ?? "";
  const code = url.searchParams.get("code");
  if (url.searchParams.get("error") || !code || !state) return back("error=cancelled");
  const sb = db();
  const { data: who } = await sb.rpc("calendar_oauth_finish", { p_state_hash: await sha256(state) });
  const m = (who as { member_id: string; household_id: string }[] | null)?.[0];
  if (!m) return back("error=expired");
  const r = await fetch(TOKEN_URL, {
    method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ code, client_id: env("GOOGLE_CLIENT_ID"), client_secret: env("GOOGLE_CLIENT_SECRET"), redirect_uri: redirectUri(), grant_type: "authorization_code" }),
  });
  const t = await r.json().catch(() => ({}));
  if (!r.ok || !t.refresh_token) return back("error=google");
  const scopes = String(t.scope ?? "");
  if (!scopes.includes("calendar.readonly")) return back("error=scopes");
  let email: string | null = null;
  try { email = JSON.parse(atob(String(t.id_token).split(".")[1].replace(/-/g, "+").replace(/_/g, "/"))).email ?? null; } catch { /* optional */ }
  const { data: old } = await sb.from("calendar_connections").select("homebase_calendar_id, calendar_ids, export_tasks").eq("member_id", m.member_id).maybeSingle();
  await sb.from("calendar_connections").upsert({
    member_id: m.member_id, household_id: m.household_id, refresh_token: t.refresh_token, google_email: email,
    calendar_ids: old?.calendar_ids ?? ["primary"], export_tasks: old?.export_tasks ?? scopes.includes("calendar.app.created"),
    homebase_calendar_id: old?.homebase_calendar_id ?? null, dirty: false, last_error: null,
  });
  const { data: c } = await sb.from("calendar_connections").select(CONN_COLS).eq("member_id", m.member_id).single();
  const res = await syncOne(sb, c as Conn, true);
  return back(res.ok ? "connected=1" : "connected=1&sync=failed");
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  const url = new URL(req.url);
  try {
    if (req.method === "GET") {
      if (!configured()) return Response.redirect(`${APP_URL}/settings/calendar?error=setup`, 302);
      return await callback(url);
    }
    const body = await req.json().catch(() => ({}));
    const action = body.action as string;
    if (action === "config") return json({ configured: configured() });
    if (!configured()) return json({ error: "Google Calendar isn’t set up yet." }, 503);
    const sb = db();

    // database cron: sync people whose tasks changed (and everyone every 15 minutes)
    const cron = req.headers.get("x-cron-secret");
    if (cron !== null) {
      if (!same(cron, env("CRON_SECRET"))) return json({ error: "forbidden" }, 401);
      let q = sb.from("calendar_connections").select(CONN_COLS);
      if (!body.full) q = q.eq("dirty", true);
      const { data } = await q;
      const results = [];
      for (const c of (data ?? []) as Conn[]) results.push(await syncOne(sb, c, !!body.full));
      return json({ synced: results.length, results });
    }

    const me = await member(sb, req, body.household);
    if (!me) return json({ error: "Please sign in again." }, 401);

    if (action === "start") {
      const state = crypto.randomUUID() + crypto.randomUUID();
      await sb.rpc("calendar_oauth_begin", { p_member: me.id, p_state_hash: await sha256(state) });
      const q = new URLSearchParams({
        client_id: env("GOOGLE_CLIENT_ID"), redirect_uri: redirectUri(), response_type: "code", scope: SCOPES.join(" "),
        access_type: "offline", prompt: "consent", include_granted_scopes: "true", state,
      });
      return json({ url: `${AUTH_URL}?${q}` });
    }

    const { data: conn } = await sb.from("calendar_connections").select(CONN_COLS).eq("member_id", me.id).maybeSingle();
    if (!conn) return json({ error: "Google Calendar isn’t connected." }, 404);
    const c = conn as Conn;

    if (action === "calendars") {
      const token = await accessToken(c.refresh_token);
      const res = await google(token, "/users/me/calendarList?minAccessRole=freeBusyReader");
      const items = ((res?.items ?? []) as { id: string; summary: string; primary?: boolean; summaryOverride?: string }[])
        .filter((x) => x.id !== c.homebase_calendar_id)
        .map((x) => ({ id: x.primary ? "primary" : x.id, name: x.summaryOverride ?? x.summary, primary: !!x.primary }));
      return json({ calendars: items });
    }
    if (action === "sync") return json(await syncOne(sb, c, true));
    if (action === "disconnect") {
      try {
        const token = await accessToken(c.refresh_token);
        if (c.homebase_calendar_id) await google(token, `/calendars/${encodeURIComponent(c.homebase_calendar_id)}`, { method: "DELETE" }).catch(() => null);
        await fetch(`${REVOKE_URL}?token=${encodeURIComponent(c.refresh_token)}`, { method: "POST" }).catch(() => null);
      } catch { /* access already gone: still clean up here */ }
      await sb.from("calendar_events").delete().eq("owner_member_id", me.id).eq("source", "google");
      await sb.from("google_task_events").delete().eq("member_id", me.id);
      await sb.from("calendar_connections").delete().eq("member_id", me.id);
      return json({ ok: true });
    }
    return json({ error: "unknown action" }, 400);
  } catch (e) {
    console.error("google-calendar", e instanceof Error ? e.message : e);
    return json({ error: e instanceof GoogleError ? e.message : "Something went wrong talking to Google." }, 500);
  }
});
