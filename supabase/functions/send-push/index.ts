// Sends Web Push for queued in-app notifications. Called by the database cron job
// (internal.kick_push_sender) with a shared secret — never by browsers.
// No AI involved: this is plain delivery.
import webpush from "npm:web-push@3.6.7";
import { createClient } from "npm:@supabase/supabase-js@2";
import { viNotify } from "../_shared/vi_notify.ts";

type Row = {
  notification_id: number;
  member_id: string;
  title: string;
  body: string | null;
  url: string | null;
  kind: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  subscription_id: string;
  action_token: string | null;
};

// What the phone shows. Check-ins get "I'm done" / "Need help" buttons (Android and computers;
// iPhone web apps don't show buttons, so a tap opens the one-tap screen instead).
function payload(s: Row, id: number, vi = false) {
  const base = vi
    ? { title: viNotify(s.title), body: viNotify(s.body), url: s.url ?? "/", id, kind: s.kind }
    : { title: s.title, body: s.body ?? "", url: s.url ?? "/", id, kind: s.kind };
  if (s.kind === "chat_message") {
    // one notification per chat: newer messages replace older ones
    return { ...base, tag: `chat-${s.url ?? ""}`, renotify: true };
  }
  if (s.kind === "task_checkin" && s.action_token) {
    return {
      ...base,
      tag: `${s.kind}-${id}`,
      token: s.action_token,
      actions: vi
        ? [{ action: "done", title: "Xong rồi" }, { action: "help", title: "Cần giúp" }]
        : [{ action: "done", title: "I'm done" }, { action: "help", title: "Need help" }],
    };
  }
  return { ...base, tag: `${s.kind}-${id}` };
}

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

function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

Deno.serve(async (req) => {
  const secret = Deno.env.get("CRON_SECRET");
  const given = req.headers.get("x-cron-secret") ?? "";
  if (!secret || !timingSafeEqual(given, secret)) {
    return new Response(JSON.stringify({ error: "forbidden" }), { status: 403 });
  }
  const publicKey = Deno.env.get("VAPID_PUBLIC_KEY");
  const privateKey = Deno.env.get("VAPID_PRIVATE_KEY");
  if (!publicKey || !privateKey) {
    return new Response(JSON.stringify({ error: "VAPID keys are not configured" }), { status: 500 });
  }
  webpush.setVapidDetails(Deno.env.get("VAPID_SUBJECT") ?? "mailto:homebase@example.com", publicKey, privateKey);

  const supabase = createClient(Deno.env.get("SUPABASE_URL")!, serviceKey(), {
    auth: { persistSession: false },
  });

  const { data, error } = await supabase.rpc("claim_push_batch", { p_limit: 100 });
  if (error) {
    console.error("claim_push_batch failed", error);
    return new Response(JSON.stringify({ error: error.message }), { status: 500 });
  }
  const rows = (data ?? []) as Row[];
  const byNotification = new Map<number, Row[]>();
  for (const r of rows) {
    const list = byNotification.get(r.notification_id) ?? [];
    list.push(r);
    byNotification.set(r.notification_id, list);
  }

  // people who chose Vietnamese get their notifications in Vietnamese
  const vi = new Set<string>();
  const ids = [...new Set(rows.map((r) => r.member_id))];
  if (ids.length) {
    const { data: langs, error: langError } = await supabase.from("household_members").select("id, language").in("id", ids).eq("language", "vi");
    if (langError) console.warn("language lookup failed", langError.message);
    for (const m of langs ?? []) vi.add(m.id as string);
  }

  let sent = 0, failed = 0;
  for (const [id, subs] of byNotification) {
    let delivered = false;
    for (const s of subs) {
      try {
        await webpush.sendNotification(
          { endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } },
          JSON.stringify(payload(s, id, vi.has(s.member_id))),
          { TTL: 60 * 60, urgency: s.kind === "escalation" || s.kind === "task_checkin" || s.kind.startsWith("potty") ? "high" : "normal" },
        );
        delivered = true;
        await supabase.from("push_subscriptions")
          .update({ last_success_at: new Date().toISOString(), failed_count: 0 })
          .eq("id", s.subscription_id);
      } catch (e) {
        const status = (e as { statusCode?: number }).statusCode;
        console.warn("push failed", status, (e as Error).message);
        if (status === 404 || status === 410) {
          // the browser dropped this subscription; forget it
          await supabase.from("push_subscriptions").delete().eq("id", s.subscription_id);
        }
      }
    }
    const { error: finishError } = await supabase.rpc("finish_push", {
      p_notification: id,
      p_status: delivered ? "sent" : "failed",
    });
    if (finishError) console.error("finish_push failed", finishError);
    delivered ? sent++ : failed++;
  }
  return new Response(JSON.stringify({ sent, failed }), { headers: { "Content-Type": "application/json" } });
});
