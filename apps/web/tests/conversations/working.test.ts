import { describe, expect, it } from "vitest";
import type { ChatEntry } from "../../src/features/conversations/model/project";
import { workingLabel } from "../../src/features/conversations/model/working";

const user = { kind: "user", key: "u", text: "hi", at: "", stepIndex: null } as unknown as ChatEntry;
const agent = { kind: "agent", key: "a", turnId: "t", text: "ok", at: "" } as unknown as ChatEntry;
const tool = (status: string, toolKey = "browser.navigate"): ChatEntry => ({ kind: "tool", key: `t-${status}`, turnId: "t", invocationId: "i", toolKey, status }) as unknown as ChatEntry;

describe("workingLabel", () => {
  it("is null when nothing is happening", () => {
    expect(workingLabel("idle", [user, agent])).toBeNull();
    expect(workingLabel("closed", [])).toBeNull();
  });
  it("says it is thinking right after the owner wrote", () => {
    expect(workingLabel("replying", [user])).toBe("Thinking…");
    expect(workingLabel("replying", [])).toBe("Thinking…");
  });
  it("names the tool while it runs", () => {
    expect(workingLabel("replying", [user, tool("running", "browser.click")])).toBe("Running browser.click…");
    expect(workingLabel("replying", [user, tool("requested")])).toBe("Running browser.navigate…");
  });
  it("goes back to thinking once a tool is done", () => {
    expect(workingLabel("replying", [user, tool("succeeded")])).toBe("Thinking about the result…");
    expect(workingLabel("replying", [user, tool("failed")])).toBe("Thinking about the result…");
  });
  it("says it waits for the owner on an approval", () => {
    expect(workingLabel("waiting_for_approval", [user, tool("waiting_for_approval")])).toBe("Waiting for your approval");
  });
});
