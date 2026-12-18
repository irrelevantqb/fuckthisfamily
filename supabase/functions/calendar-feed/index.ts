// A person's private Homebase calendar as an .ics file, for Apple Calendar (or any calendar app) to subscribe to.
// GET /calendar-feed?t=<token>. The token is the only key; making a new link in the app stops the old one.
import { createClient } from "npm:@supabase/supabase-js@2";
import { buildFeed, type Feed } from "../_shared/ics.ts";

const env = (k: string, d = "") => Deno.env.get(k) ?? d;
const APP_URL = env("APP_URL", "https://homebase-liard-eta.vercel.app");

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

Deno.serve(async (req) => {
  if (req.method !== "GET" && req.method !== "HEAD") return new Response("Method not allowed", { status: 405 });
  const url = new URL(req.url);
  const token = (url.searchParams.get("t") ?? url.pathname.split("/").pop() ?? "").replace(/\.ics$/, "");
  if (!/^[0-9a-f]{48}$/.test(token)) return new Response("Not found", { status: 404 });
  const sb = createClient(env("SUPABASE_URL"), serviceKey(), { auth: { persistSession: false } });
  const { data, error } = await sb.rpc("calendar_feed", { p_token: token });
  if (error) {
    console.error("calendar_feed", error.message);
    return new Response("Try again later", { status: 503, headers: { "Retry-After": "300" } });
  }
  if (!data) return new Response("This calendar link was turned off or replaced.", { status: 404 });
  const body = buildFeed(data as Feed, APP_URL);
  return new Response(req.method === "HEAD" ? null : body, {
    headers: {
      "Content-Type": "text/calendar; charset=utf-8",
      "Content-Disposition": 'inline; filename="homebase.ics"',
      "Cache-Control": "private, max-age=300",
      "X-Robots-Tag": "noindex",
    },
  });
});
