// Ask AI: answers questions from the family's real schedule and turns text, flyer photos and voice notes
// into proposed tasks and events. It never changes anything; the app shows proposals for approval.
// Uses Google Gemini's free tier (key in the GEMINI_API_KEY function secret).
import { createClient } from "npm:@supabase/supabase-js@2";
import { cleanProposals, parseModelJson, RESPONSE_SCHEMA, systemPrompt, type AiMode, type Member, type Ref } from "../_shared/ai.ts";

const env = (k: string, d = "") => Deno.env.get(k) ?? d;
const GEMINI = env("GEMINI_API_BASE", "https://generativelanguage.googleapis.com");
const MODEL = env("GEMINI_MODEL", "gemini-flash-lite-latest");
const MAX_MEDIA = 6 * 1024 * 1024; // base64 characters

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, content-type, apikey, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });

const fmt = (iso: string, tz: string, allDay = false) =>
  new Intl.DateTimeFormat("en-US", allDay ? { timeZone: tz, weekday: "short", month: "short", day: "numeric" }
    : { timeZone: tz, weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(new Date(iso));

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  try {
    const body = await req.json().catch(() => ({}));
    if (body.action === "config") return json({ configured: !!env("GEMINI_API_KEY") });
    if (!env("GEMINI_API_KEY")) return json({ error: "Ask AI isn’t set up yet." }, 503);

    // act as the signed-in person: they only see what they're allowed to see
    const auth = req.headers.get("authorization") ?? "";
    const sb = createClient(env("SUPABASE_URL"), env("SUPABASE_ANON_KEY") || env("SUPABASE_PUBLISHABLE_KEY"), {
      global: { headers: { Authorization: auth } }, auth: { persistSession: false },
    });
    const { data: u } = await sb.auth.getUser(auth.replace(/^Bearer\s+/i, ""));
    const hid = body.household as string;
    if (!u?.user || typeof hid !== "string") return json({ error: "Please sign in again." }, 401);

    const text = typeof body.text === "string" ? body.text.slice(0, 2000) : "";
    const mode: AiMode = ["import", "plan", "classes", "school"].includes(body.mode) ? body.mode : "ask";
    const forDate = typeof body.for_date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(body.for_date) ? body.for_date : undefined;
    const media = body.media as { mime?: string; data?: string } | undefined;
    if (!text.trim() && !media?.data && mode !== "plan") return json({ error: "Type a question, or add a photo or voice note." }, 400);
    if (media?.data && (media.data.length > MAX_MEDIA || !/^(image\/(jpeg|png|webp|heic)|application\/pdf|audio\/(mp4|m4a|aac|webm|ogg|mpeg|wav|x-m4a))/.test(media.mime ?? ""))) {
      return json({ error: "That file is too big or not a photo or voice note." }, 400);
    }

    const { data: hh } = await sb.from("households").select("timezone").eq("id", hid).single();
    const { data: mem } = await sb.from("household_members").select("id, display_name, kind, user_id, language").eq("household_id", hid);
    if (!hh || !mem?.length) return json({ error: "Please sign in again." }, 401);
    const tz = hh.timezone as string;
    const members: Member[] = mem.map((m) => ({ id: m.id, display_name: m.display_name, kind: m.kind, has_login: !!m.user_id }));
    const me = mem.find((m) => m.user_id === u.user.id);
    if (!me) return json({ error: "Please sign in again." }, 401);

    // daily limit (free tier), checked before calling Google
    const quota = await sb.rpc("ai_consume", { p_household: hid });
    if (quota.error) return json({ error: quota.error.message }, 429);

    // what's coming up: tasks (with who / open) and everyone's commitments ("Busy" for private things)
    const now = new Date();
    const to = new Date(+now + 7 * 86400000).toISOString();
    const to2 = new Date(+now + 21 * 86400000).toISOString(); // tasks and events: 3 weeks, so they can be moved
    const refs: Record<string, Ref> = {};
    const from = new Date(+now - 12 * 3600000).toISOString();
    const name = (id: string | null) => members.find((m) => m.id === id)?.display_name ?? "someone";
    const [{ data: tasks }, { data: busy }] = await Promise.all([
      sb.from("tasks").select("id, title, due_at, duration_min, status, assignee_member_id, help_wanted")
        .eq("household_id", hid).gte("due_at", from).lte("due_at", to2).not("status", "in", "(completed,cancelled)").order("due_at").limit(150),
      sb.rpc("household_busy", { p_household: hid, p_from: from, p_to: to }),
    ]);
    const lines: string[] = [];
    for (const t of tasks ?? []) {
      const code = `T${Object.keys(refs).length + 1}`;
      refs[code] = { type: "task", id: t.id, title: t.title, starts_at: t.due_at };
      lines.push(`- [${code}] Task: ${t.title}, ${fmt(t.due_at, tz)}, ${t.assignee_member_id ? `${name(t.assignee_member_id)} is doing it` : "nobody yet"}${t.status === "requested" ? " (asked, waiting)" : ""}${t.help_wanted ? " (needs help)" : ""}`);
    }
    for (const b of (busy ?? []) as { member_id: string; source: string; title: string; starts_at: string; ends_at: string }[]) {
      if (b.source === "task") continue; // already listed above
      lines.push(`- ${name(b.member_id)}: ${b.title || "Busy"}, ${fmt(b.starts_at, tz)} to ${fmt(b.ends_at, tz)}`);
    }
    const nowText = new Intl.DateTimeFormat("en-US", { timeZone: tz, dateStyle: "full", timeStyle: "short" }).format(now);
    const { data: ev } = await sb.from("calendar_events").select("id, title, starts_at, all_day, owner_member_id, source")
      .eq("household_id", hid).or(`owner_member_id.is.null,owner_member_id.eq.${me.id}`).gte("starts_at", from).lte("starts_at", to2).limit(80);
    for (const e of ev ?? []) {
      // Google-synced events are changed in Google Calendar, not here
      if (e.source === "google" || e.source === "apple") { lines.push(`- ${e.owner_member_id ? "Your" : "Family"} event: ${e.title}, ${fmt(e.starts_at, tz, e.all_day)} (from ${e.source === "apple" ? "Apple" : "Google"} Calendar)`); continue; }
      const code = `E${Object.keys(refs).filter((k) => k.startsWith("E")).length + 1}`;
      refs[code] = { type: "event", id: e.id, title: e.title, starts_at: e.starts_at, all_day: e.all_day };
      lines.push(`- [${code}] ${e.owner_member_id ? "Your" : "Family"} event: ${e.title}, ${fmt(e.starts_at, tz, e.all_day)}`);
    }

    const parts: Record<string, unknown>[] = [];
    if (text.trim()) parts.push({ text: text.trim() });
    if (mode === "plan" && !text.trim()) parts.push({ text: `Plan my day for ${forDate ?? "today"}.` });
    if (media?.data) {
      parts.push({ inline_data: { mime_type: media.mime, data: media.data } });
      if (!text.trim()) parts.push({ text: media.mime!.startsWith("audio") ? "Here is my voice note." : media.mime === "application/pdf" ? "Here is a PDF. Find the dates and what's happening." : "Here is a photo. Find the dates and what's happening." });
    }
    // earlier questions in this chat (text only, last 4), so follow-ups make sense
    const past: Record<string, unknown>[] = [];
    if (Array.isArray(body.history)) {
      for (const h of (body.history as { you?: unknown; answer?: unknown; proposed?: unknown }[]).slice(-6)) {
        if (typeof h?.you !== "string" || typeof h?.answer !== "string" || !h.you.trim() || !h.answer.trim()) continue;
        const proposed = typeof h.proposed === "string" && h.proposed.trim() ? `\n(I suggested: ${h.proposed.slice(0, 600)})` : "";
        past.push({ role: "user", parts: [{ text: h.you.slice(0, 500) }] });
        past.push({ role: "model", parts: [{ text: JSON.stringify({ answer: h.answer.slice(0, 800) + proposed, proposals: [] }) }] });
      }
    }
    const redo = body.redo === true;
    const r = await fetch(`${GEMINI}/v1beta/models/${MODEL}:generateContent`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": env("GEMINI_API_KEY") },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: systemPrompt({ now: nowText, tz, meName: me.display_name, members, context: lines.join("\n"), mode, forDate, vietnamese: me.language === "vi" }) }] },
        contents: [...past, { role: "user", parts }],
        generationConfig: { responseMimeType: "application/json", responseSchema: RESPONSE_SCHEMA, temperature: redo ? 0.7 : 0.2, maxOutputTokens: mode === "school" || mode === "classes" ? 4096 : 2048 },
      }),
    });
    const g = await r.json().catch(() => ({}));
    if (!r.ok) {
      console.error("gemini", r.status, g?.error?.message);
      return json({ error: r.status === 429 ? "Google’s free AI limit is used up for now. Try again later." : "The AI couldn’t answer right now. Try again." }, 502);
    }
    const out = (g?.candidates?.[0]?.content?.parts ?? []).map((p: { text?: string }) => p.text ?? "").join("");
    const parsed = parseModelJson(out);
    // what was said, to double-check end times and weekly days the model left out
    const hints = [text, parsed.answer].join("\n");
    const proposals = cleanProposals(parsed.proposals, { members, meId: me.id, tz, now, forDate, refs, hints, max: mode === "school" ? 40 : mode === "classes" ? 30 : 20 })
      .filter((p) => mode === "school" ? p.kind === "break" : mode === "import" || mode === "classes" ? p.kind === "busy" : p.kind !== "break");
    return json({ answer: parsed.answer || (proposals.length ? "Here’s what I found. Check and approve:" : "I’m not sure."), proposals, left: quota.data });
  } catch (e) {
    console.error("ai", e instanceof Error ? e.message : e);
    return json({ error: "Something went wrong. Try again." }, 500);
  }
});
