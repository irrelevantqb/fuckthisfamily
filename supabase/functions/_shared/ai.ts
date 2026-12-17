// Pure helpers for Ask AI: the instructions, the answer format, and checking what the model proposes.
import { zonedTime } from "./gcal.ts";

export type Member = { id: string; display_name: string; kind: string; has_login: boolean };
export type Who = "me" | "open" | "everyone" | "available" | string;
/** An existing task or calendar event the AI may suggest moving, by its short code ([T1], [E2]). */
export type Ref = { type: "task" | "event"; id: string; title: string; starts_at: string; all_day?: boolean };
export type Proposal = {
  kind: "task" | "event" | "busy" | "change";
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
  /** busy only: my own busy time (from a photo/text of my plan, or a suggested focus block) */
  end_time?: string;
  repeat_days?: number[] | null; // weekly on these days (0 = Sunday); null = one day
  from?: string | null;          // weekly: first day
  until?: string | null;         // weekly: last day (inclusive)
  /** change only: the existing item to move, and where it was */
  target?: { type: "task" | "event"; id: string; old_starts_at: string; old_title: string; all_day: boolean };
};
export type AiMode = "ask" | "import" | "plan";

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
          kind: { type: "STRING", enum: ["task", "event", "busy", "change"] },
          ref: { type: "STRING", description: "change only: the code of the existing item, like T3 or E2" },
          title: { type: "STRING" },
          date: { type: "STRING", description: "YYYY-MM-DD" },
          time: { type: "STRING", description: "HH:MM 24-hour, or empty for all day / any time" },
          duration_min: { type: "INTEGER" },
          who: { type: "STRING", description: "me, open, everyone, free, or a family member's name" },
          location: { type: "STRING" },
          notes: { type: "STRING" },
          end_time: { type: "STRING", description: "busy only: HH:MM 24-hour end" },
          repeat_days: { type: "ARRAY", items: { type: "INTEGER" }, description: "busy only, weekly: days 0=Sun..6=Sat" },
          from: { type: "STRING", description: "busy weekly only: first day YYYY-MM-DD" },
          until: { type: "STRING", description: "busy weekly only: last day YYYY-MM-DD" },
        },
        required: ["kind", "title", "date"],
      },
    },
  },
  required: ["answer"],
};

export function systemPrompt(o: { now: string; tz: string; meName: string; members: Member[]; context: string; mode?: AiMode; forDate?: string }) {
  const mode = o.mode ?? "ask";
  return [
    "You are the helper inside Homebase, a family coordination app. Be brief, warm and practical.",
    `Right now it is ${o.now} (${o.tz}). The person asking is ${o.meName}.`,
    `Family: ${o.members.map((m) => `${m.display_name} (${m.kind}${m.has_login ? "" : ", no login"})`).join("; ")}.`,
    "What is coming up (\"Busy\" means private; never guess what it is):",
    o.context || "(nothing in the next 7 days)",
    "",
    "Rules:",
    "- Answer questions only from the information above. If you don't know, say so.",
    "- When the person wants something done, added, moved or remembered, put it in proposals. NEVER say you added, saved, assigned, moved or changed anything: nothing happens until the person taps Accept. Say what you suggest instead, e.g. \"Here's Viet Club on Mondays and Wednesdays from Jan 4 — is this correct?\"",
    "- This is a conversation. If the person corrects or adds to something you suggested earlier (\"only Mondays and Wednesdays\", \"make it 3pm\"), return the whole corrected proposal again.",
    "- kind 'change' = move an EXISTING task or event (codes like [T3] or [E2] above) to a new date/time, e.g. \"the vet appointment got moved to Friday\". Set ref to its code, title to its title, date and time to the NEW date and time (keep the old time if only the day changes). Never use 'change' for something not in the list; never invent codes.",
    "- kind 'task' = something someone must do (pickups, errands, chores, forms). kind 'event' = something happening on the calendar (school events, appointments, games, holidays).",
    "- For a photo of a flyer or schedule, propose one item per date. For a voice note, follow what was said.",
    "- who: 'me' if they will do it, a family member's name if they asked that person, 'everyone' to ask everyone, 'free' to ask whoever is free, 'open' if not said. Events: 'me' for their own, 'open' for family-wide.",
    "- Use dates relative to now (\"tomorrow\", \"Friday\"). Dates YYYY-MM-DD, times HH:MM 24-hour. Leave time empty for all-day or any time.",
    "- kind 'busy' = a time when the person asking is busy (class, work, club, study). Use it for their own schedule: title, date, time (start), end_time. For something weekly (\"Mondays and Wednesdays after Jan 4\") add repeat_days (0=Sun..6=Sat), from (first day) and until (last day, if said); date = from.",
    "- Reply in the same language the person used (English or Vietnamese). Keep answer under 80 words.",
    ...(mode === "import" ? [
      "",
      `TASK: The person is adding THEIR OWN schedule${o.forDate ? ` for ${o.forDate}` : ""}, from a photo of a handwritten or printed plan, or typed text.`,
      "- Return one kind 'busy' proposal per line or block. Read times carefully (\"2:45-4:30\" = 14:45 to 16:30 unless clearly morning; school/club times are daytime).",
      `- Items with no date are for ${o.forDate ?? "the day they mention"}. Weekly items get repeat_days/from/until.`,
      "- Skip crossed-out lines. Don't invent items. If a line has no end time, assume 1 hour. answer: one short sentence.",
    ] : []),
    ...(mode === "plan" ? [
      "",
      `TASK: Plan ${o.meName}'s day${o.forDate ? ` for ${o.forDate}` : ""}. Keep every existing commitment and task where it is.`,
      "- In the open gaps (between 7:00 and 22:00), suggest 1 to 4 focus blocks as kind 'busy' with titles like 'Focus: study' (45 to 120 minutes each, with breaks between), and kind 'task' items only for things they clearly need to fit in.",
      "- answer: a short timeline of the day, one line per item, like '9:00–10:30 Focus: study'. Under 120 words.",
    ] : []),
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
export function cleanProposals(raw: unknown, o: { members: Member[]; meId: string; tz: string; now: Date; forDate?: string; refs?: Record<string, Ref> }): Proposal[] {
  if (!Array.isArray(raw)) return [];
  const out: Proposal[] = [];
  for (const p of raw.slice(0, 20)) {
    if (!p || typeof p !== "object") continue;
    const r = p as Record<string, unknown>;
    const kind = r.kind === "event" ? "event" : r.kind === "task" ? "task" : r.kind === "busy" ? "busy" : r.kind === "change" ? "change" : null;
    const title = typeof r.title === "string" ? r.title.trim().slice(0, 200) : "";
    const isDay = (v: unknown): v is string => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v);
    const date = isDay(r.date) ? r.date : kind === "busy" ? (isDay(r.from) ? r.from : o.forDate ?? null) : null;
    if (!kind || !title || !date) continue;
    const t = typeof r.time === "string" ? r.time.trim() : "";
    const time = HHMM.test(t) ? t.padStart(5, "0") : null;
    if (kind === "change") {
      const code = typeof r.ref === "string" ? r.ref.replace(/[^A-Za-z0-9]/g, "").toUpperCase() : "";
      const ref = o.refs?.[code];
      if (!ref) continue;
      const allDay = !!ref.all_day;
      // only the day changed: keep the old time of day
      const keep = new Intl.DateTimeFormat("en-GB", { timeZone: o.tz, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(ref.starts_at));
      const newTime = allDay ? null : time ?? keep;
      const starts = zonedTime(date, newTime ?? "00:00", o.tz);
      const ms = +new Date(starts);
      if (isNaN(ms) || ms < +o.now - 2 * 86400000 || ms > +o.now + 400 * 86400000 || ms === +new Date(ref.starts_at)) continue;
      if (out.some((x) => x.target?.id === ref.id)) continue;
      out.push({
        kind, title: ref.title, date, time: newTime, duration_min: 0, starts_at: starts, all_day: allDay,
        who: "me", who_label: ref.type === "task" ? "Move task" : "Move event", location: null, notes: null,
        target: { type: ref.type, id: ref.id, old_starts_at: ref.starts_at, old_title: ref.title, all_day: allDay },
      });
      continue;
    }
    if (kind === "busy") {
      const e = typeof r.end_time === "string" ? r.end_time.trim() : "";
      if (!time) continue;
      const end_time = HHMM.test(e) && e.padStart(5, "0") !== time ? e.padStart(5, "0") : addMinutes(time, 60);
      const days = Array.isArray(r.repeat_days)
        ? [...new Set(r.repeat_days.map(Number).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6))].sort() : [];
      const weekly = days.length > 0;
      const until = weekly && isDay(r.until) && r.until >= date ? r.until : null;
      const starts = zonedTime(date, time, o.tz);
      if (!weekly && (+new Date(starts) < +o.now - 2 * 86400000 || +new Date(starts) > +o.now + 400 * 86400000)) continue;
      out.push({
        kind, title, date, time, end_time, duration_min: minutesBetween(time, end_time), starts_at: starts, all_day: false,
        who: "me", who_label: weekly ? "Your weekly schedule" : "Your schedule", location: null, notes: null,
        repeat_days: weekly ? days : null, from: weekly ? date : null, until,
      });
      continue;
    }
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

const HHMM = /^([01]?\d|2[0-3]):[0-5]\d$/;
const toMin = (t: string) => { const [h, m] = t.split(":").map(Number); return h * 60 + m; };
const fromMin = (n: number) => `${String(Math.floor((n % 1440) / 60)).padStart(2, "0")}:${String(n % 60).padStart(2, "0")}`;
export const addMinutes = (t: string, n: number) => fromMin((toMin(t) + n) % 1440);
/** Minutes from start to end; an end at or before the start is the next day. */
export const minutesBetween = (a: string, b: string) => { const d = toMin(b) - toMin(a); return d > 0 ? d : d + 1440; };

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
