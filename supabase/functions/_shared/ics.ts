// Pure helpers for Apple Calendar (iCalendar / .ics), unit tested with vitest.
//   buildFeed: Homebase items → an .ics a phone can subscribe to.
//   parseIcs:  an iCloud public calendar → events in a window (repeats expanded).
// The ical.js library is passed in, so this file has no Deno- or Node-only imports.
import { zonedTime } from "./gcal.ts";

// ---------------------------------------------------------------- out: the subscription feed
export type FeedItem = {
  uid: string; title: string; starts_at: string; ends_at: string; all_day: boolean;
  location: string | null; kind: string; alert: boolean;
};
export type Feed = { name: string; timezone: string; alert_minutes: number | null; items: FeedItem[] };

/** Escape a TEXT value (RFC 5545 §3.3.11). */
export function icsText(s: string): string {
  return s.replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");
}

/** Fold a content line at 75 octets, never splitting a UTF-8 character. */
export function fold(line: string): string {
  const enc = new TextEncoder();
  if (enc.encode(line).length <= 75) return line;
  const out: string[] = [];
  let cur = "", size = 0, limit = 75;
  for (const ch of line) {
    const n = enc.encode(ch).length;
    if (size + n > limit) { out.push(cur); cur = ""; size = 0; limit = 74; }
    cur += ch; size += n;
  }
  out.push(cur);
  return out.join("\r\n ");
}

const utcStamp = (iso: string) => new Date(iso).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");

/** The local calendar date (YYYYMMDD) of an instant in a time zone. */
function localDate(iso: string, tz: string): string {
  const p = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(iso));
  return p.replace(/-/g, "");
}

const KIND_LABEL: Record<string, string> = {
  task: "Task", routine: "Routine", asked: "Asked of you", event: "Event", family: "Family event",
  other: "Family member", schedule: "Weekly schedule", busy: "Busy time",
};

export function buildFeed(feed: Feed, appUrl: string, now = new Date()): string {
  const tz = feed.timezone || "UTC";
  const L = [
    "BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Homebase//Family calendar//EN", "CALSCALE:GREGORIAN", "METHOD:PUBLISH",
    `X-WR-CALNAME:${icsText(feed.name)}`, `X-WR-TIMEZONE:${tz}`,
    "REFRESH-INTERVAL;VALUE=DURATION:PT15M", "X-PUBLISHED-TTL:PT15M",
  ];
  const stamp = utcStamp(now.toISOString());
  for (const i of feed.items) {
    if (!i.uid || !i.starts_at || isNaN(+new Date(i.starts_at))) continue;
    const ends = i.ends_at && +new Date(i.ends_at) > +new Date(i.starts_at) ? i.ends_at : i.starts_at;
    L.push("BEGIN:VEVENT", `UID:${i.uid}@homebase`, `DTSTAMP:${stamp}`);
    if (i.all_day) {
      const s = localDate(i.starts_at, tz);
      let e = localDate(new Date(+new Date(ends) - 1000).toISOString(), tz);
      if (e < s) e = s;
      const next = new Date(Date.UTC(+e.slice(0, 4), +e.slice(4, 6) - 1, +e.slice(6, 8) + 1)).toISOString().slice(0, 10).replace(/-/g, "");
      L.push(`DTSTART;VALUE=DATE:${s}`, `DTEND;VALUE=DATE:${next}`, "TRANSP:TRANSPARENT");
    } else {
      L.push(`DTSTART:${utcStamp(i.starts_at)}`, `DTEND:${utcStamp(ends)}`);
    }
    L.push(`SUMMARY:${icsText(i.title || "Busy")}`);
    if (i.location) L.push(`LOCATION:${icsText(i.location)}`);
    if (KIND_LABEL[i.kind]) L.push(`CATEGORIES:${icsText(KIND_LABEL[i.kind])}`);
    if (i.uid.startsWith("task-") || i.uid.startsWith("ask-")) L.push(`URL:${appUrl}/tasks/${i.uid.replace(/^(task|ask)-/, "")}`);
    if (i.alert && feed.alert_minutes !== null && feed.alert_minutes !== undefined && !i.all_day) {
      L.push("BEGIN:VALARM", "ACTION:DISPLAY", `DESCRIPTION:${icsText(i.title || "Reminder")}`,
        `TRIGGER:-PT${Math.max(0, Math.round(feed.alert_minutes))}M`, "END:VALARM");
    }
    L.push("END:VEVENT");
  }
  L.push("END:VCALENDAR");
  return L.map(fold).join("\r\n") + "\r\n";
}

// ---------------------------------------------------------------- in: an iCloud public calendar
export type AppleRow = { id: string; title: string; starts_at: string; ends_at: string; all_day: boolean; location: string | null };

/** Only Apple's own iCloud hosts, over https (webcal:// becomes https://). Null when not allowed. */
export function appleUrl(raw: string): string | null {
  const s = raw.trim().replace(/^webcals?:\/\//i, "https://");
  let u: URL;
  try { u = new URL(s); } catch { return null; }
  if (u.protocol !== "https:" || u.username || u.password || (u.port && u.port !== "443")) return null;
  const host = u.hostname.toLowerCase();
  if (host !== "icloud.com" && !host.endsWith(".icloud.com")) return null;
  return u.toString();
}

// deno-lint-ignore no-explicit-any
type ICALLib = any;
// deno-lint-ignore no-explicit-any
type ICALTime = any;

const pad = (n: number) => String(n).padStart(2, "0");

/** An ical.js time → UTC ISO. Known zones and UTC directly; an unknown TZID through Intl; floating in `tz`. */
function toIso(ICAL: ICALLib, t: ICALTime, tz: string): string {
  const date = `${t.year}-${pad(t.month)}-${pad(t.day)}`;
  if (t.isDate) return zonedTime(date, "00:00", tz);
  const zone = t.zone;
  if (zone && (zone === ICAL.Timezone.utcTimezone || zone.tzid === "UTC")) return t.toJSDate().toISOString();
  if (zone && zone.tzid && zone.tzid !== "floating" && zone.component) return new Date(t.toUnixTime() * 1000).toISOString();
  const tzid = t.timezone || (zone && zone.tzid !== "floating" ? zone.tzid : null);
  let use = tz;
  if (tzid) { try { new Intl.DateTimeFormat("en-US", { timeZone: tzid }); use = tzid; } catch { /* unknown zone: household's */ } }
  return zonedTime(date, `${pad(t.hour)}:${pad(t.minute)}`, use);
}

export function parseIcs(ICAL: ICALLib, text: string, from: Date, to: Date, tz: string, maxEvents = 2000): AppleRow[] {
  const root = new ICAL.Component(ICAL.parse(text));
  const cal = root.name === "vcalendar" ? root : root.getFirstSubcomponent("vcalendar");
  if (!cal) throw new Error("not a calendar");
  for (const vtz of cal.getAllSubcomponents("vtimezone")) {
    try {
      const z = new ICAL.Timezone(vtz);
      if (z.tzid && !ICAL.TimezoneService.has(z.tzid)) ICAL.TimezoneService.register(z.tzid, z);
    } catch { /* ignore a broken zone */ }
  }
  const vevents = cal.getAllSubcomponents("vevent");
  const exceptions = new Map<string, ICALLib[]>();
  const masters: ICALLib[] = [];
  for (const v of vevents) {
    if (v.hasProperty("recurrence-id")) {
      const uid = v.getFirstPropertyValue("uid");
      exceptions.set(uid, [...(exceptions.get(uid) ?? []), v]);
    } else masters.push(v);
  }
  const fromMs = +from, toMs = +to;
  const out: AppleRow[] = [];
  const push = (id: string, ev: ICALLib, s: ICALTime, e: ICALTime | null) => {
    const comp = ev.component;
    const status = String(comp.getFirstPropertyValue("status") ?? "").toUpperCase();
    const transp = String(comp.getFirstPropertyValue("transp") ?? "").toUpperCase();
    if (status === "CANCELLED") return;
    const allDay = !!s.isDate;
    if (transp === "TRANSPARENT" && !allDay) return; // "Show as: Free"
    const startIso = toIso(ICAL, s, tz);
    let endIso = e ? toIso(ICAL, e, tz) : (allDay ? new Date(+new Date(startIso) + 86400000).toISOString() : startIso);
    if (+new Date(endIso) < +new Date(startIso)) endIso = startIso;
    if (+new Date(endIso) < fromMs || +new Date(startIso) > toMs) return;
    out.push({
      id: id.slice(0, 300), title: String(ev.summary ?? "").trim().slice(0, 200) || "Busy",
      starts_at: startIso, ends_at: endIso, all_day: allDay,
      location: String(ev.location ?? "").trim().slice(0, 300) || null,
    });
  };
  for (const v of masters) {
    if (out.length >= maxEvents) break;
    let ev: ICALLib;
    try { ev = new ICAL.Event(v, { exceptions: exceptions.get(v.getFirstPropertyValue("uid")) ?? [] }); } catch { continue; }
    const uid = String(ev.uid ?? "");
    if (!uid || !ev.startDate) continue;
    if (!ev.isRecurring()) { push(uid, ev, ev.startDate, ev.endDate); continue; }
    const it = ev.iterator();
    let next: ICALTime, guard = 0;
    while ((next = it.next()) && guard++ < 5000 && out.length < maxEvents) {
      const d = ev.getOccurrenceDetails(next);
      if (+new Date(toIso(ICAL, d.startDate, tz)) > toMs) break;
      push(`${uid}/${toIso(ICAL, d.recurrenceId, tz)}`, d.item, d.startDate, d.endDate);
    }
  }
  return out;
}
