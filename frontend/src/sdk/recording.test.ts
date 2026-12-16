import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("rrweb", () => ({ record: vi.fn() }));

import { record } from "rrweb";
import { startRecording } from "./recording";

describe("rrweb recording setup", () => {
  beforeEach(() => {
    vi.mocked(record).mockReset();
  });

  it("masks input values and returns rrweb's cleanup handler", () => {
    const stop = vi.fn();
    vi.mocked(record).mockReturnValue(stop);
    const onError = vi.fn();

    const cleanup = startRecording(vi.fn(), {}, onError);
    const options = vi.mocked(record).mock.calls[0][0];

    expect(options?.maskAllInputs).toBe(true);
    expect(options?.blockSelector).toContain('input[type="password"]');
    expect(options?.maskTextSelector).toBe("[data-brightcone-mask]");
    cleanup();
    expect(stop).toHaveBeenCalledOnce();
    expect(onError).not.toHaveBeenCalled();
  });
});
