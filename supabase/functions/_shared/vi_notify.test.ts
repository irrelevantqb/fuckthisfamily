import { describe, expect, it } from "vitest";
import { viNotify } from "./vi_notify.ts";

it("titles keep names and task titles", () => {
  expect(viNotify("Mom asked you to cover: Pick up Khang")).toBe("Mom nhờ bạn làm thay: Pick up Khang");
  expect(viNotify("Overdue: Walk dog")).toBe("Quá hạn: Walk dog");
  expect(viNotify("Did you finish Buy gift?")).toBe("Bạn đã xong Buy gift chưa?");
  expect(viNotify("In 5 min: Walk dog")).toBe("Còn 5 phút: Walk dog");
  expect(viNotify("Dad · Family")).toBe("Dad · Cả nhà");
  expect(viNotify("Good morning, Hue — today at a glance")).toBe("Chào buổi sáng, Hue — hôm nay có gì");
});

it("bodies, two sentences, dates and times", () => {
  expect(viNotify("Dad finished this.")).toBe("Dad đã làm xong.");
  expect(viNotify("You're free then. First to accept takes it.")).toBe("Lúc đó bạn rảnh. Ai nhận trước thì làm.");
  expect(viNotify("Winter break · Dec 20 – Dec 22")).toBe("Winter break · 20/12 – 22/12");
  expect(viNotify("Your week ahead · Dec 21–27")).toBe("Tuần tới của bạn · 21/12–27");
  expect(viNotify("It was due at 3:30 PM")).toBe("Hạn lúc 3:30 chiều");
  expect(viNotify("It was due at 7 PM")).toBe("Hạn lúc 7 tối");
});

it("week ahead lines", () => {
  const body = "🌴 Winter break (Dec 21 – Jan 1): Nhat-Minh off\n✅ You have 4 tasks and routine days\n📅 Busiest day: Monday (5h)\n🙋 2 routine days have no one yet";
  expect(viNotify(body)).toBe("🌴 Winter break (21/12 – 1/1): Nhat-Minh nghỉ\n✅ Bạn có 4 việc và ngày việc lặp lại\n📅 Ngày bận nhất: Thứ Hai (5h)\n🙋 2 ngày việc lặp lại chưa có ai");
});

it("unknown text stays as written", () => {
  expect(viNotify("Pho tonight?")).toBe("Pho tonight?");
  expect(viNotify(null)).toBe("");
});

it("lunar reminders and focus", () => {
  expect(viNotify("Giỗ ông nội in 3 days")).toBe("Giỗ ông nội · còn 3 ngày");
  expect(viNotify("Today: Giỗ ông nội")).toBe("Hôm nay: Giỗ ông nội");
  expect(viNotify("Friday, Dec 25 · 10/3 âm lịch")).toBe("Thứ Sáu, 25/12 · 10/3 âm lịch");
  expect(viNotify("Time’s up · Bio study (25 min)")).toBe("Hết giờ · Bio study (25 phút)");
  expect(viNotify("Focus done · 50 min")).toBe("Xong giờ tập trung · 50 phút");
  expect(viNotify("While you focused: 2 messages, 1 reminder.")).toBe("Trong lúc bạn tập trung: 2 tin nhắn, 1 nhắc nhở.");
});
