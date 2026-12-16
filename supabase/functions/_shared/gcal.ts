// Pure helpers for Google Calendar sync (no Deno or network APIs, so they can be unit tested).

export const PAST_DAYS = 1;
export const FUTURE_DAYS = 60;

export type GoogleEvent = {
  id: string;
  status?: string;
  summary?: string;
  location?: string;
  transparency?: string;
  eventType?: string;
  start?: { dateTime?: string; date?: string };
  end?: { dateTime?: string; date?: string };
};

export type ImportRow = { id: string; title: string; starts_at: string; ends_at: string; all_day: boolean; location: string | null };

/** UTC instant of a local date and time (YYYY-MM-DD, HH:MM) in time zone `tz`. */
export function zonedTime(date: string, time: string, tz: string): string {
  const [y, m, d] = date.split("-").map(Number);
  const [hh, mm] = (time || "00:00").split(":").map(Number);
  const wanted = Date.UTC(y, m - 1, d, hh, mm);
  const offsetAt = (utc: number) => {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
    }).formatToParts(new Date(utc));
    const get = (t: string) => Number(parts.find((p) => p.type === t)?.value);
    return Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute")) - utc;
  };
  // two passes settle the offset, including on days when the clocks change
  let utc = wanted - offsetAt(wanted);
  utc = wanted - offsetAt(utc);
  return new Date(utc).toISOString();
}

export const zonedMidnight = (date: string, tz: string) => zonedTime(date, "00:00", tz);

/** Google event → row for calendar_events, or null when it shouldn't count (cancelled, "free", working location…). */
export function toImportRow(e: GoogleEvent, tz: string): ImportRow | null {
  if (!e.id || e.status === "cancelled") return null;
  if (e.transparency === "transparent") return null;
  if (e.eventType === "workingLocation" || e.eventType === "birthday") return null;
  const allDay = !!e.start?.date && !e.start?.dateTime;
  let starts: string | undefined, ends: string | undefined;
  if (allDay) {
    starts = zonedMidnight(e.start!.date!, tz);
    ends = e.end?.date ? zonedMidnight(e.end.date, tz) : new Date(+new Date(starts) + 86400000).toISOString();
  } else if (e.start?.dateTime) {
    starts = new Date(e.start.dateTime).toISOString();
    ends = e.end?.dateTime ? new Date(e.end.dateTime).toISOString() : starts;
  }
  if (!starts || !ends || isNaN(+new Date(starts)) || isNaN(+new Date(ends))) return null;
  return { id: e.id, title: (e.summary ?? "").slice(0, 200) || "Busy", starts_at: starts, ends_at: ends, all_day: allDay, location: e.location?.slice(0, 300) ?? null };
}

export type ExportRow = { task_id: string; title: string; starts_at: string; duration_min: number; location: string | null; asked: boolean };

/** Homebase task → Google event body for the person's "Homebase" calendar. */
export function toGoogleEvent(r: ExportRow, appUrl: string) {
  const start = new Date(r.starts_at);
  const end = new Date(+start + Math.max(5, r.duration_min || 30) * 60000);
  const link = `${appUrl.replace(/\/$/, "")}/tasks/${r.task_id}`;
  return {
    summary: r.title,
    location: r.location ?? undefined,
    description: `${r.asked ? "You were asked to do this. Open Homebase to accept or decline." : "From Homebase."}\n${link}`,
    start: { dateTime: start.toISOString() },
    end: { dateTime: end.toISOString() },
    // Homebase already sends reminders; don't double up
    reminders: { useDefault: false },
    source: { title: "Homebase", url: link },
    extendedProperties: { private: { homebaseTask: r.task_id } },
    transparency: r.asked ? "transparent" : "opaque",
  };
}

/** Stable fingerprint of what was sent, to skip unchanged events. */
export function eventHash(body: unknown): string {
  const s = JSON.stringify(body);
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36) + ":" + s.length;
}

/** Plan the writes: create / update / delete, given what should exist and what was written before. */
export function planExport(desired: { task_id: string; hash: string }[], existing: { task_id: string; hash: string; google_event_id: string }[]) {
  const have = new Map(existing.map((e) => [e.task_id, e]));
  const want = new Set(desired.map((d) => d.task_id));
  return {
    create: desired.filter((d) => !have.has(d.task_id)).map((d) => d.task_id),
    update: desired.filter((d) => have.has(d.task_id) && have.get(d.task_id)!.hash !== d.hash).map((d) => d.task_id),
    remove: existing.filter((e) => !want.has(e.task_id)),
  };
}
