import { describe, expect, it } from "vitest";
import { greeting } from "../../src/features/home/greeting";

describe("greeting", () => {
  it.each([
    [5, "Good morning"], [11, "Good morning"], [12, "Good afternoon"], [17, "Good afternoon"], [18, "Good evening"], [23, "Good evening"], [0, "Good evening"], [4, "Good evening"],
  ])("at %i o'clock the title is %s", (hour, title) => {
    expect(greeting({ hour, working: 0, waiting: 0 }).title).toBe(title);
  });

  it.each([
    [{ working: 0, waiting: 0 }, "Nothing is running."],
    [{ working: 1, waiting: 0 }, "1 agent is working."],
    [{ working: 2, waiting: 0 }, "2 agents are working."],
    [{ working: 0, waiting: 1 }, "1 needs you."],
    [{ working: 0, waiting: 3 }, "3 need you."],
    [{ working: 2, waiting: 1 }, "2 agents are working, 1 needs you."],
    [{ working: 1, waiting: 2 }, "1 agent is working, 2 need you."],
  ])("says what the agents are doing for %j", (counts, line) => {
    expect(greeting({ hour: 9, ...counts }).line).toBe(line);
  });
});
