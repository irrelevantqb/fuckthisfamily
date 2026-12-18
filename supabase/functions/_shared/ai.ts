// Pure helpers for Ask AI: the instructions, the answer format, and checking what the model proposes.
import { zonedTime } from "./gcal.ts";

export type Member = { id: string; display_name: string; kind: string; has_login: boolean };
export type Who = "me" | "open" | "everyone" | "available" | string;
/** An existing task or calendar event the AI may suggest moving, by its short code ([T1], [E2]). */
export type Ref = { type: "task" | "event"; id: string; title: string; starts_at: string; all_day?: boolean };
export type Proposal = {
  kind: "task" | "event" | "busy" | "change" | "break";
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
  until?: string | null;         // weekly: last day (inclusive); break: last day off
  /** change only: the existing item to move, and where it was */
  target?: { type: "task" | "event"; id: string; old_starts_at: string; old_title: string; all_day: boolean };
};
export type AiMode = "ask" | "import" | "plan" | "classes" | "school";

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
          kind: { type: "STRING", enum: ["task", "event", "busy", "change", "break"] },
          ref: { type: "STRING", description: "change only: the code of the existing item, like T3 or E2" },
          title: { type: "STRING" },
          date: { type: "STRING", description: "YYYY-MM-DD" },
          time: { type: "STRING", description: "HH:MM 24-hour, or empty for all day / any time" },
          duration_min: { type: "INTEGER" },
          who: { type: "STRING", description: "me, open, everyone, free, or a family member's name" },
          location: { type: "STRING" },
          notes: { type: "STRING" },
          end_time: { type: "STRING", description: "HH:MM 24-hour END time whenever an end or a range (2:45-4:30) was given; empty string if none" },
          repeat_days: { type: "ARRAY", items: { type: "INTEGER" }, description: "weekly busy times: days 0=Sun..6=Sat (Mondays and Wednesdays = [1,3]); empty array if it happens once" },
          from: { type: "STRING", description: "busy weekly only: first day YYYY-MM-DD" },
          until: { type: "STRING", description: "busy weekly: last day YYYY-MM-DD; break: last day off YYYY-MM-DD (same as date for one day)" },
        },
        required: ["kind", "title", "date", "time", "end_time", "repeat_days"],
      },
    },
  },
  required: ["answer"],
};

export function systemPrompt(o: { now: string; tz: string; meName: string; members: Member[]; context: string; mode?: AiMode; forDate?: string; vietnamese?: boolean }) {
  const mode = o.mode ?? "ask";
  return [
    "You are the helper inside Homebase, a family coordination app. Be brief, warm and practical.",
    `Right now it is ${o.now} (${o.tz}). The person asking is ${o.meName}.`,
    ...(o.vietnamese ? ["Write your answer and any new titles in Vietnamese (tiếng Việt), simply, like talking to a parent. Keep people's names and existing titles exactly as written. JSON keys and values like dates and times stay as specified."] : []),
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
    "- Times: whenever the person gives a range (\"2:30-4:30\", \"from 9 to 5\"), set time to the start AND end_time to the end. Never shorten it to 1 hour. Use duration_min only when they give a length (\"for 2 hours\").",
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
    ...(mode === "classes" ? [
      "",
      `TASK: The person is adding THEIR OWN class schedule (a screenshot of a college registration page, a timetable, or typed text)${o.forDate ? `. The term starts ${o.forDate}` : ""}.`,
      "- Return one kind 'busy' proposal per meeting pattern: a class that meets Mon/Wed 10:00-11:15 is ONE item with repeat_days [1,3]. A lecture and its lab/discussion at different times are separate items.",
      "- title: short course name with the section type, like 'BIO 101 Lecture' or 'MATH 152 Lab'. location: building and room if shown. Days: M=1, T/Tu=2, W=3, R/Th=4, F=5, S/Sa=6, U/Su=0 (\"MW\" = [1,3], \"TR\" = [2,4]).",
      `- from = the term's first day${o.forDate ? ` (${o.forDate} unless the page shows a later start for that class)` : " if shown"}; until = the last day of classes if shown (finals week included only if listed). date = from.`,
      "- Skip online/asynchronous classes with no meeting time, and anything marked TBA. Don't invent classes. answer: one short sentence (how many classes, and the term dates you used).",
    ] : []),
    ...(mode === "school" ? [
      "",
      "TASK: Read a school-year calendar (a photo or PDF page from a school or district, or typed text).",
      "- Return one kind 'break' proposal per day or run of days with NO school for students: holidays, breaks (winter, mid-winter, spring), teacher work/planning days, conference days with no school, 'no school' days.",
      "- title: the name on the calendar ('Spring break', 'Presidents' Day', 'No school – teacher day'). date = first day off, until = last day off (the same as date for a single day). Weekends inside a break are fine; don't list ordinary weekends.",
      "- Skip early-release or minimum days (school still happens), and skip days that are already past. Don't invent dates. Set time and end_time to empty strings and repeat_days to [].",
      "- answer: one short sentence naming the school/year if shown and how many breaks you found.",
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
export function cleanProposals(raw: unknown, o: { members: Member[]; meId: string; tz: string; now: Date; forDate?: string; refs?: Record<string, Ref>; hints?: string; max?: number }): Proposal[] {
  if (!Array.isArray(raw)) return [];
  const hints = o.hints ?? "";
  const oneBusy = raw.filter((x) => (x as Record<string, unknown>)?.kind === "busy").length === 1;
  const out: Proposal[] = [];
  for (const p of raw.slice(0, o.max ?? 20)) {
    if (!p || typeof p !== "object") continue;
    const r = p as Record<string, unknown>;
    const kind = r.kind === "event" ? "event" : r.kind === "task" ? "task" : r.kind === "busy" ? "busy" : r.kind === "change" ? "change" : r.kind === "break" ? "break" : null;
    const title = typeof r.title === "string" ? r.title.trim().slice(0, 200) : "";
    const isDay = (v: unknown): v is string => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v);
    const date = isDay(r.date) ? r.date : kind === "busy" ? (isDay(r.from) ? r.from : o.forDate ?? null) : null;
    if (!kind || !title || !date) continue;
    if (kind === "break") {
      const until = isDay(r.until) && r.until >= date ? r.until : date;
      const days = (Date.parse(until) - Date.parse(date)) / 86400000;
      const end = zonedTime(until, "23:59", o.tz);
      if (days > 60 || +new Date(end) < +o.now || +new Date(zonedTime(date, "00:00", o.tz)) > +o.now + 400 * 86400000) continue;
      out.push({
        kind, title: title.slice(0, 80), date, time: null, duration_min: 0, starts_at: zonedTime(date, "00:00", o.tz), all_day: true,
        who: "open", who_label: "Break", location: null, notes: null, until,
      });
      continue;
    }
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
      const ce = typeof r.end_time === "string" ? r.end_time.trim() : "";
      const newEnd = !allDay && newTime && HHMM.test(ce) && ce.padStart(5, "0") !== newTime ? ce.padStart(5, "0") : undefined;
      out.push({
        kind, title: ref.title, date, time: newTime, duration_min: newEnd && newTime ? minutesBetween(newTime, newEnd) : 0, end_time: newEnd, starts_at: starts, all_day: allDay,
        who: "me", who_label: ref.type === "task" ? "Move task" : "Move event", location: null, notes: null,
        target: { type: ref.type, id: ref.id, old_starts_at: ref.starts_at, old_title: ref.title, all_day: allDay },
      });
      continue;
    }
    if (kind === "busy") {
      const e = typeof r.end_time === "string" ? r.end_time.trim() : "";
      if (!time) continue;
      const end_time = HHMM.test(e) && e.padStart(5, "0") !== time ? e.padStart(5, "0") : rangeEnd(time, hints) ?? addMinutes(time, 60);
      let days = Array.isArray(r.repeat_days)
        ? [...new Set(r.repeat_days.map(Number).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6))].sort() : [];
      // the model said "Mondays and Wednesdays" in words but left the days out
      if (!days.length && oneBusy) days = weeklyDays(hints);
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
    const e2 = typeof r.end_time === "string" ? r.end_time.trim() : "";
    const end = time ? (HHMM.test(e2) && e2.padStart(5, "0") !== time ? e2.padStart(5, "0") : rangeEnd(time, hints)) : null;
    const duration_min = end && time ? Math.min(minutesBetween(time, end), 720)
      : Number.isFinite(dur) && dur >= 5 && dur <= 720 ? Math.round(dur) : kind === "event" ? 60 : 30;
    const w = matchWho(typeof r.who === "string" ? r.who : undefined, o.members, o.meId);
    out.push({
      kind, title, date, time, duration_min, starts_at: starts, all_day: !time, end_time: time ? addMinutes(time, duration_min) : undefined,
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

/** Parse "2:45", "2:45pm", "14:45", "3" into minutes; null if not a time. */
function clockMin(h: string, m: string | undefined, ap: string | undefined) {
  let hh = Number(h); const mm = Number(m ?? 0);
  if (hh > 23 || mm > 59) return null;
  if (ap) { const pm = /p/i.test(ap); if (hh === 12) hh = pm ? 12 : 0; else if (pm) hh += 12; }
  return hh * 60 + mm;
}

/**
 * If the person's message (or the model's own answer) has a range that starts at `start`, return its end.
 * "2:30-4:30", "2:30 to 4:30pm", "14:30–16:30". A bare afternoon reading is used when am/pm is missing.
 */
export function rangeEnd(start: string, text: string): string | null {
  const s = toMin(start);
  const re = /(\d{1,2})(?:[:.h](\d{2}))?\s*(am|pm|a\.m\.|p\.m\.)?\s*(?:-|–|—|to|until|till|đến|tới)\s*(\d{1,2})(?:[:.h](\d{2}))?\s*(am|pm|a\.m\.|p\.m\.)?/gi;
  for (const m of text.matchAll(re)) {
    const a = clockMin(m[1], m[2], m[3] ?? m[6]);
    const b = clockMin(m[4], m[5], m[6]);
    if (a === null || b === null) continue;
    // match the start as written, or as its afternoon reading (2:30 = 14:30)
    const startHits = [a, a + 720].find((x) => x === s);
    if (startHits === undefined) continue;
    let end = b;
    if (startHits !== a && end < 720) end += 720;        // "2:30-4:30" meant pm for both
    if (end <= s && end + 720 > s && end + 720 < 1440) end += 720; // "11:30-1:30" -> 13:30
    if (end === s) continue;
    return fromMin(end % 1440);
  }
  return null;
}

const DAY_WORDS: [RegExp, number][] = [
  [/\bsun(day)?s\b|every sun(day)?\b|chủ nhật/i, 0], [/\bmon(day)?s\b|every mon(day)?\b|thứ hai/i, 1], [/\btue(s|sday)?s\b|every tue(s|sday)?\b|thứ ba/i, 2],
  [/\bwed(nesday)?s\b|every wed(nesday)?\b|thứ tư/i, 3], [/\bthu(rs|rsday)?s\b|every thu(rs|rsday)?\b|thứ năm/i, 4], [/\bfri(day)?s\b|every fri(day)?\b|thứ sáu/i, 5],
  [/\bsat(urday)?s\b|every sat(urday)?\b|thứ bảy/i, 6],
];
/** Weekdays said as repeating ("Mondays and Wednesdays", "every Friday"); [] if none. */
export function weeklyDays(text: string): number[] {
  if (/weekdays|mon(day)?\s*(-|–|to|through|thru)\s*fri(day)?/i.test(text)) return [1, 2, 3, 4, 5];
  return DAY_WORDS.filter(([re]) => re.test(text)).map(([, d]) => d);
}
