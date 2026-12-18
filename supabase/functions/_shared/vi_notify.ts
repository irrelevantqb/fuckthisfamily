// Vietnamese for notification titles and bodies. The database writes notifications in
// English; send-push (and the app's notification list) turn them into Vietnamese for people
// who chose it. Anything not matched stays as written, so a new message is never lost.
// Shared by the send-push edge function and the web app, so keep it plain TypeScript.

/** Whole sentences. */
const SENTENCES: Record<string, string> = {
  "All set.": "Xong rồi.",
  "You are no longer responsible.": "Bạn không còn phụ trách việc này nữa.",
  "You are still responsible.": "Bạn vẫn phụ trách việc này.",
  "Tap to accept or decline.": "Bấm để nhận hoặc từ chối.",
  "Just this once. Tap to accept or decline.": "Chỉ lần này thôi. Bấm để nhận hoặc từ chối.",
  "Tap if you can cover it.": "Bấm nếu bạn làm thay được.",
  "Tap for details.": "Bấm để xem chi tiết.",
  "Nobody took this task.": "Chưa ai nhận việc này.",
  "Nobody took this task. Mark it done or let the family know.": "Chưa ai nhận việc này. Đánh dấu xong hoặc báo cho cả nhà.",
  "Mark it done or let the family know.": "Đánh dấu xong hoặc báo cho cả nhà.",
  "Ask someone else or make it an open task.": "Nhờ người khác hoặc để ai rảnh thì nhận.",
  "Ask someone else from the routine page.": "Nhờ người khác trong trang việc lặp lại.",
  "It's still yours. Ask someone else or ask everyone.": "Việc vẫn là của bạn. Nhờ người khác hoặc hỏi cả nhà.",
  "First to accept takes it.": "Ai nhận trước thì làm.",
  "Tap to answer: done, not yet, or get help.": "Bấm để trả lời: xong rồi, chưa xong, hoặc nhờ giúp.",
  "You said not yet. Done now?": "Lúc nãy bạn nói chưa xong. Giờ xong chưa?",
  "You don't need to do this anymore.": "Bạn không cần làm việc này nữa.",
  "You are responsible at the time you suggested.": "Bạn phụ trách vào giờ bạn đã đề nghị.",
  "You no longer do those days. The rest stay yours.": "Bạn không làm những ngày đó nữa. Những ngày còn lại vẫn là của bạn.",
  "Those days are yours again.": "Những ngày đó lại là của bạn.",
  "Just this once. You don't need to do this day.": "Chỉ lần này thôi. Bạn không cần làm ngày này.",
  "Notifications are working on this device.": "Thông báo đã hoạt động trên máy này.",
  "Homebase test notification": "Thông báo thử của Homebase",
  "Nice work. Nothing came in while you focused.": "Giỏi lắm. Không có gì mới trong lúc bạn tập trung.",
  "Recurring: you did the last one. Can you take this one too?": "Việc lặp lại: lần trước bạn làm. Lần này bạn làm tiếp được không?",
  "Can you grab these on the way home?": "Trên đường về mua giúp mấy thứ này được không?",
  "A quiet week — nothing special planned.": "Một tuần yên ả — không có gì đặc biệt.",
  "Heads up for tomorrow": "Lưu ý cho ngày mai",
  "No one has this tomorrow": "Ngày mai chưa ai nhận việc này",
  "New family member": "Thành viên mới",
  "No successful break logged yet.": "Chưa ghi lần đi vệ sinh nào.",
  "You're free then.": "Lúc đó bạn rảnh.",
  "There’s nobody else with a login to ask.": "Không còn ai có tài khoản để nhờ.",
};

/** Patterns, tried in order. Groups keep names and task titles as they are. */
const PATTERNS: [RegExp, string][] = [
  // titles: "Prefix: task"
  [/^Overdue: (.+)$/, "Quá hạn: $1"],
  [/^Open task: (.+)$/, "Việc cần người nhận: $1"],
  [/^Done: (.+)$/, "Xong: $1"],
  [/^Asked: (.+)$/, "Được nhờ: $1"],
  [/^Did you finish (.+)\?$/, "Bạn đã xong $1 chưa?"],
  [/^In (\d+) min: (.+)$/, "Còn $1 phút: $2"],
  [/^Today: (.+)$/, "Hôm nay: $1"],
  [/^(.+) in (\d+) days?$/, "$1 · còn $2 ngày"],
  [/^Tomorrow: (.+)$/, "Ngày mai: $1"],
  [/^Time changed: (.+)$/, "Đổi giờ: $1"],
  [/^New time confirmed: (.+)$/, "Đã chốt giờ mới: $1"],
  [/^Still needs someone: (.+)$/, "Vẫn cần người: $1"],
  [/^New routine needs someone: (.+)$/, "Việc lặp lại mới cần người: $1"],
  [/^Deleted: (.+)$/, "Đã xoá: $1"],
  [/^Checked off: (.+)$/, "Đã đánh dấu xong: $1"],
  [/^Cancelled: (.+)$/, "Đã huỷ: $1"],
  [/^Pickups: (.+)$/, "Đưa đón: $1"],
  [/^Try again: take (.+)$/, "Thử lại: làm $1"],
  [/^Take (.+)$/, "Làm $1"],
  [/^Your week ahead · (.+)$/, "Tuần tới của bạn · $1"],
  [/^Homebase · (.+)$/, "Homebase · $1"],
  [/^Good morning, (.+) — today at a glance$/, "Chào buổi sáng, $1 — hôm nay có gì"],
  [/^Good morning, (.+)$/, "Chào buổi sáng, $1"],
  [/^Focus done · (\d+) min$/, "Xong giờ tập trung · $1 phút"],
  [/^Time’s up( · .+)? \((\d+) min\)$/, "Hết giờ$1 ($2 phút)"],
  [/^While you focused: (.+)$/, "Trong lúc bạn tập trung: $1"],
  [/^(.+) · Family$/, "$1 · Cả nhà"],
  [/^(.+) — today at a glance$/, "$1 — hôm nay có gì"],
  // "Name did something: task"
  [/^(.+) asked you to cover: (.+)$/, "$1 nhờ bạn làm thay: $2"],
  [/^(.+) asked you to take over: (.+)$/, "$1 nhờ bạn nhận luôn: $2"],
  [/^(.+) asked you to be responsible for: (.+?)(\. Accept once and every day is yours\.)?$/, "$1 nhờ bạn phụ trách: $2"],
  [/^(.+) asked you to take (.+) for: (.+)$/, "$1 nhờ bạn làm $2: $3"],
  [/^(.+) asked you to take (.+)$/, "$1 nhờ bạn làm $2"],
  [/^(.+) asked you: (.+)$/, "$1 nhờ bạn: $2"],
  [/^(.+) asked: (.+)$/, "$1 hỏi: $2"],
  [/^(.+) accepted: (.+)$/, "$1 đã nhận: $2"],
  [/^(.+) took over: (.+)$/, "$1 đã nhận luôn: $2"],
  [/^(.+) can't do: (.+)$/, "$1 không làm được: $2"],
  [/^(.+) can't take on: (.+)$/, "$1 không nhận được: $2"],
  [/^(.+) is covering: (.+)$/, "$1 làm thay: $2"],
  [/^(.+) is taking care of: (.+)$/, "$1 lo việc: $2"],
  [/^(.+) is now responsible for: (.+)$/, "$1 giờ phụ trách: $2"],
  [/^(.+) is taking (.+) for: (.+)$/, "$1 nhận làm $2: $3"],
  [/^(.+) gave (.+) back: (.+)$/, "$1 trả lại $2: $3"],
  [/^(.+) has a question about: (.+)$/, "$1 có câu hỏi về: $2"],
  [/^(.+) suggested another time for: (.+)$/, "$1 đề nghị giờ khác cho: $2"],
  [/^(.+) needs help: (.+)$/, "$1 cần giúp: $2"],
  [/^(.+) will do (.+)$/, "$1 sẽ làm $2"],
  [/^(.+) is doing (.+)$/, "$1 làm $2"],
  [/^(.+) needs a potty break$/, "$1 cần đi vệ sinh"],
  // bodies
  [/^(.+) finished this\.$/, "$1 đã làm xong."],
  [/^(.+) marked this done for you\.$/, "$1 đã đánh dấu xong giúp bạn."],
  [/^(.+) deleted this\. You don't need to do it\.$/, "$1 đã xoá việc này. Bạn không cần làm."],
  [/^(.+) moved this task\.$/, "$1 đã dời việc này."],
  [/^(.+) joined Homebase\.$/, "$1 đã vào Homebase."],
  [/^(.+) needs someone to take this\.$/, "$1 cần người nhận việc này."],
  [/^(.+) — you're off the hook for this one\.$/, "$1 — lần này bạn không phải làm."],
  [/^(\d+) of your routines are off on those days\.$/, "$1 việc lặp lại của bạn được nghỉ những ngày đó."],
  [/^(\d+) of your weekly times are off on those days\.$/, "$1 lịch hằng tuần của bạn được nghỉ những ngày đó."],
  [/^(.+) is off on those days\.$/, "$1 được nghỉ những ngày đó."],
  [/^No (.+) on those days\.$/, "Không có $1 những ngày đó."],
  [/^It was due at (.+)$/, "Hạn lúc $1"],
  [/^Last successful break at (.+)$/, "Lần đi vệ sinh gần nhất lúc $1"],
  [/^(\d+) routines tomorrow have no one yet$/, "$1 việc lặp lại ngày mai chưa có ai"],
  [/^(.+) is focusing until (.+?) and will see this after\.$/, "$1 đang tập trung đến $2, xong sẽ xem."],
  [/^(.+) is focusing and will see this after\.$/, "$1 đang tập trung, xong sẽ xem."],
  [/^(.+)\. Accept once and every day is yours\.$/, "$1. Nhận một lần là mọi ngày đều là của bạn."],
  [/^(.+)\. Accept once and those days are yours\.$/, "$1. Nhận một lần là những ngày đó là của bạn."],
  [/^(.+)\. Tap to take it or ask someone\.$/, "$1. Bấm để nhận hoặc nhờ người khác."],
  [/^(.+)\. Log it when done\.$/, "$1. Làm xong thì ghi lại."],
  // week ahead lines
  [/^✅ You have (\d+) tasks? and routine days$/, "✅ Bạn có $1 việc và ngày việc lặp lại"],
  [/^📅 Busiest day: (.+)$/, "📅 Ngày bận nhất: $1"],
  [/^⚠️ (\d+) of your routine days clash with something else$/, "⚠️ $1 ngày việc lặp lại của bạn bị trùng lịch"],
  [/^🙋 (\d+) routine days? (has|have) no one yet$/, "🙋 $1 ngày việc lặp lại chưa có ai"],
  [/^🌴 (.+): (.+) off$/, "🌴 $1: $2 nghỉ"],
  [/^(.+) \((.+)\) overlaps your (.+) \((.+)\)\. Ask someone to cover\?$/, "$1 ($2) trùng với $3 ($4). Nhờ ai làm thay nhé?"],
];

/** Small words inside longer summaries (week ahead, briefings). */
const WORDS: [RegExp, string][] = [
  [/\btask\(s\) today; /g, "việc hôm nay; "],
  [/\btask\(s\) done today\. /g, "việc đã xong hôm nay. "],
  [/\btask\(s\) still need someone\./g, "việc còn cần người."],
  [/\bupcoming task\(s\) need someone\./g, "việc sắp tới cần người."],
  [/\btask\(s\)\./g, "việc."],
  [/\bevent\(s\), /g, "sự kiện, "],
  [/✅ You have /g, "✅ Bạn có "],
  [/📅 Busiest day: /g, "📅 Ngày bận nhất: "],
  [/ still open\./g, " còn mở."],
  [/ routine days?\b/g, " ngày việc lặp lại"],
  [/ messages?\b/g, " tin nhắn"],
  [/ chats?\b/g, " tin nhắn"],
  [/ updates?\b/g, " cập nhật"],
  [/ âm lịch/g, " âm lịch"],
  [/ reminders?\b/g, " nhắc nhở"],
  [/ no one yet/g, " chưa có ai"],
];

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const DAYS: Record<string, string> = {
  Monday: "Thứ Hai", Tuesday: "Thứ Ba", Wednesday: "Thứ Tư", Thursday: "Thứ Năm", Friday: "Thứ Sáu", Saturday: "Thứ Bảy", Sunday: "Chủ Nhật",
  Mon: "T2", Tue: "T3", Wed: "T4", Thu: "T5", Fri: "T6", Sat: "T7", Sun: "CN",
};

/** "Dec 21" → "21/12", "Monday" → "Thứ Hai", "Mon Dec 21" → "T2 21/12". */
function dates(s: string): string {
  return s
    .replace(new RegExp(`\\b(${MONTHS.join("|")}) (\\d{1,2})\\b`, "g"), (_m, mo: string, d: string) => `${d}/${MONTHS.indexOf(mo) + 1}`)
    .replace(/\b(Mon|Tue|Wed|Thu|Fri|Sat|Sun)(?=,? \d{1,2}\/)/g, (d) => DAYS[d])
    .replace(/\b(Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday)\b/g, (d) => DAYS[d])
    .replace(/\b(\d{1,2}(?::\d{2})?) ?(AM|PM)\b/g, (_m, t: string, ap: string) => {
      const h = parseInt(t, 10) % 12;
      return `${t} ${ap === "AM" ? "sáng" : h >= 6 ? "tối" : h === 0 ? "trưa" : "chiều"}`;
    });
}

function one(s: string): string {
  const exact = SENTENCES[s.trim()];
  if (exact) return exact;
  let out = s;
  for (const [re, to] of PATTERNS) if (re.test(s)) { out = s.replace(re, to); break; }
  for (const [re, to] of WORDS) out = out.replace(re, to);
  return out;
}

function line(text: string): string {
  const whole = one(text);
  if (whole !== text) return whole;
  // "You're free then. First to accept takes it." → each sentence on its own
  const parts = text.split(/(?<=[.!?])\s+(?=[A-Z])/);
  return parts.length > 1 ? parts.map(one).join(" ") : text;
}

/** Translate a notification title or body to Vietnamese, line by line. */
export function viNotify(text: string | null | undefined): string {
  if (!text) return text ?? "";
  return dates(text.split("\n").map(line).join("\n"));
}
