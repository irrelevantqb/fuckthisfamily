// Pure helpers for Ask AI: the instructions, the answer format, and checking what the model proposes.
import { zonedTime } from "./gcal.ts";

export type Member = { id: string; display_name: string; kind: string; has_login: boolean };
export type Who = "me" | "open" | "everyone" | "available" | string;
export type Proposal = {
  kind: "task" | "event";
  title: string;
  date: string;
  time: string | null;
  duration_min: number;
  starts_at: string;
  all_day: boolean;
  who: Who;
  who_label: string;
  location: string | null;
  notes: string | null;
};

// Gemini "responseSchema" (OpenAPI subset)
export const RESPONSE_SCHEMA = {
  type: "OBJECT",
  properties: {
    answer: { type: "STRING", description: "Short reply to the person, in the language they used." },
    proposals: {
      type: "ARRAY",
      items: {
        type: "OBJECT",
        properties: {
          kind: { type: "STRING", enum: ["task", "event"] },
          title: { type: "STRING" },
          date: { type: "STRING", description: "YYYY-MM-DD" },
          time: { type: "STRING", description: "HH:MM 24-hour, or empty for all day / any time" },
          duration_min: { type: "INTEGER" },
          who: { type: "STRING", description: "me, open, everyone, free, or a family member's name" },
          location: { type: "STRING" },
          notes: { type: "STRING" },
        },
        required: ["kind", "title", "date"],
      },
    },
  },
  required: ["answer"],
};

export function systemPrompt(o: { now: string; tz: string; meName: string; members: Member[]; context: string }) {
  return [
    "You are the helper inside Homebase, a family coordination app. Be brief, warm and practical.",
    `Right now it is ${o.now} (${o.tz}). The person asking is ${o.meName}.`,
    `Family: ${o.members.map((m) => `${m.display_name} (${m.kind}${m.has_login ? "" : ", no login"})`).join("; ")}.`,
    "What is coming up (\"Busy\" means private; never guess what it is):",
    o.context || "(nothing in the next 7 days)",
    "",
    "Rules:",
    "- Answer questions only from the information above. If you don't know, say so.",
    "- When the person wants something done, added or remembered, put it in proposals. Never claim you added, assigned or changed anything: the person approves proposals first.",
    "- kind 'task' = something someone must do (pickups, errands, chores, forms). kind 'event' = something happening on the calendar (school events, appointments, games, holidays).",
    "- For a photo of a flyer or schedule, propose one item per date. For a voice note, follow what was said.",
    "- who: 'me' if they will do it, a family member's name if they asked that person, 'everyone' to ask everyone, 'free' to ask whoever is free, 'open' if not said. Events: 'me' for their own, 'open' for family-wide.",
    "- Use dates relative to now (\"tomorrow\", \"Friday\"). Dates YYYY-MM-DD, times HH:MM 24-hour. Leave time empty for all-day or any time.",
    "- Reply in the same language the person used (English or Vietnamese). Keep answer under 80 words.",
  ].join("\n");
}

const strip = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/đ/gi, "d").toLowerCase().trim();

export function matchWho(raw: string | undefined, members: Member[], meId: string): { who: Who; label: string } {
  const v = strip(raw ?? "");
  if (!v || ["open", "anyone", "nobody", "none", "ai cung duoc"].includes(v)) return { who: "open", label: "Anyone can take it" };
  if (["me", "i", "myself", "toi", "minh"].includes(v)) return { who: "me", label: "You" };
  if (["everyone", "all", "family", "moi nguoi", "ca nha"].includes(v)) return { who: "everyone", label: "Ask everyone" };
  if (["free", "available", "whoever is free", "whoever's free", "ai ranh"].includes(v)) return { who: "available", label: "Ask whoever’s free" };
  const people = members.filter((m) => m.has_login);
  const hit = people.find((m) => strip(m.display_name) === v)
    ?? people.find((m) => strip(m.display_name).startsWith(v) || v.startsWith(strip(m.display_name)))
    ?? people.find((m) => strip(m.display_name).includes(v) || v.includes(strip(m.display_name)));
  if (!hit) return { who: "open", label: "Anyone can take it" };
  if (hit.id === meId) return { who: "me", label: "You" };
  return { who: hit.id, label: `Ask ${hit.display_name}` };
}

/** Keep only well-formed proposals inside a sensible window; fill defaults. */
export function cleanProposals(raw: unknown, o: { members: Member[]; meId: string; tz: string; now: Date }): Proposal[] {
  if (!Array.isArray(raw)) return [];
  const out: Proposal[] = [];
  for (const p of raw.slice(0, 20)) {
    if (!p || typeof p !== "object") continue;
    const r = p as Record<string, unknown>;
    const kind = r.kind === "event" ? "event" : r.kind === "task" ? "task" : null;
    const title = typeof r.title === "string" ? r.title.trim().slice(0, 200) : "";
    const date = typeof r.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(r.date) ? r.date : null;
    if (!kind || !title || !date) continue;
    const t = typeof r.time === "string" ? r.time.trim() : "";
    const time = /^([01]?\d|2[0-3]):[0-5]\d$/.test(t) ? t.padStart(5, "0") : null;
    const starts = zonedTime(date, time ?? "00:00", o.tz);
    const ms = +new Date(starts);
    if (isNaN(ms) || ms < +o.now - 2 * 86400000 || ms > +o.now + 400 * 86400000) continue;
    const dur = Number(r.duration_min);
    const duration_min = Number.isFinite(dur) && dur >= 5 && dur <= 720 ? Math.round(dur) : kind === "event" ? 60 : 30;
    const w = matchWho(typeof r.who === "string" ? r.who : undefined, o.members, o.meId);
    out.push({
      kind, title, date, time, duration_min, starts_at: starts, all_day: !time,
      who: kind === "event" && w.who !== "me" ? "open" : w.who,
      who_label: kind === "event" ? (w.who === "me" ? "Your calendar" : "Family calendar") : w.label,
      location: typeof r.location === "string" && r.location.trim() ? r.location.trim().slice(0, 300) : null,
      notes: typeof r.notes === "string" && r.notes.trim() ? r.notes.trim().slice(0, 1000) : null,
    });
  }
  return out;
}

/** Parse the model's JSON text; tolerate code fences. */
export function parseModelJson(text: string): { answer: string; proposals: unknown } {
  const t = text.trim().replace(/^```(?:json)?\s*/i, "").replace(/```$/, "").trim();
  try {
    const j = JSON.parse(t);
    return { answer: typeof j.answer === "string" ? j.answer : "", proposals: j.proposals ?? [] };
  } catch {
    return { answer: t.slice(0, 600), proposals: [] };
  }
}
