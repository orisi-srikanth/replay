import { afterEach, describe, expect, it, vi } from "vitest";

import { greetingFor, startDashboardGreeting } from "./greeting";

afterEach(() => {
  vi.useRealTimers();
  document.body.replaceChildren();
});

describe("dashboard greeting", () => {
  it.each([
    { hour: 4, minute: 59, expected: "Good night" },
    { hour: 5, minute: 0, expected: "Good morning" },
    { hour: 11, minute: 59, expected: "Good morning" },
    { hour: 12, minute: 0, expected: "Good afternoon" },
    { hour: 16, minute: 59, expected: "Good afternoon" },
    { hour: 17, minute: 0, expected: "Good evening" },
    { hour: 20, minute: 59, expected: "Good evening" },
    { hour: 21, minute: 0, expected: "Good night" },
    { hour: 0, minute: 0, expected: "Good night" },
  ])("returns $expected at local time $hour:$minute", ({ hour, minute, expected }) => {
    expect(greetingFor(new Date(2026, 0, 15, hour, minute))).toBe(expected);
  });

  it("updates the existing greeting at each local-time boundary using the supplied profile name", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 0, 15, 11, 59, 59));
    const heading = document.createElement("h1");
    document.body.append(heading);

    const stop = startDashboardGreeting("Taylor Morgan", heading);
    expect(heading.textContent).toBe("Good morning, Taylor ✦");

    vi.advanceTimersByTime(1_000);
    expect(heading.textContent).toBe("Good afternoon, Taylor ✦");
    vi.advanceTimersByTime(5 * 60 * 60 * 1_000);
    expect(heading.textContent).toBe("Good evening, Taylor ✦");
    vi.advanceTimersByTime(4 * 60 * 60 * 1_000);
    expect(heading.textContent).toBe("Good night, Taylor ✦");
    vi.advanceTimersByTime(8 * 60 * 60 * 1_000);
    expect(heading.textContent).toBe("Good morning, Taylor ✦");

    stop();
  });
});
