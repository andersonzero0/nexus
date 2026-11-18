import { describe, expect, it } from "vitest";
import { agentsLabel, buildFolderBody, buildTerminalBody, describeCommand, folderServerErrors, parseCommands, terminalServerErrors } from "../src/features/host-access/model";

const folderErrors = (r: ReturnType<typeof buildFolderBody>): Record<string, string | undefined> => ("errors" in r ? r.errors : {});
const terminalErrors = (r: ReturnType<typeof buildTerminalBody>): Record<string, string | undefined> => ("errors" in r ? r.errors : {});
const commandError = (r: ReturnType<typeof parseCommands>): string => ("error" in r ? r.error : "");

describe("host access form model", () => {
  it("builds a folder request, trimming the text and keeping the mode", () => {
    expect(buildFolderBody({ name: "  Notes ", path: " ~/notes ", mode: "ro" })).toEqual({ body: { name: "Notes", path: "~/notes", mode: "ro" } });
    expect(buildFolderBody({ name: "W", path: "/srv/work", mode: "rw" })).toEqual({ body: { name: "W", path: "/srv/work", mode: "rw" } });
  });

  it("explains what is wrong with a folder form, never sharing the whole computer", () => {
    expect(folderErrors(buildFolderBody({ name: "", path: "", mode: "ro" }))).toEqual({ name: "Name is required.", path: "Enter the full path of the folder." });
    expect(folderErrors(buildFolderBody({ name: "x", path: "notes", mode: "ro" }))["path"]).toContain("full path");
    expect(folderErrors(buildFolderBody({ name: "x", path: "/", mode: "rw" }))["path"]).toContain("whole computer");
    expect(folderErrors(buildFolderBody({ name: "x".repeat(81), path: "/a", mode: "ro" }))["name"]).toContain("80");
  });

  it("parses one command per line, with an optional arguments pattern after '::'", () => {
    expect(parseCommands("/usr/bin/ls\n  /usr/bin/git :: status|log \n\n")).toEqual({ commands: [{ path: "/usr/bin/ls" }, { path: "/usr/bin/git", argsPattern: "status|log" }] });
    expect(parseCommands("")).toEqual({ commands: [] });
  });

  it("rejects relative programs, empty patterns and invalid regular expressions", () => {
    expect(commandError(parseCommands("ls"))).toContain("full path");
    expect(commandError(parseCommands("/usr/bin/git :: "))).toContain("empty");
    expect(commandError(parseCommands("/usr/bin/git ::"))).toContain("empty");
    expect(commandError(parseCommands("/usr/bin/git :: ("))).toContain("regular expression");
  });

  it("builds a terminal request", () => {
    expect(buildTerminalBody({ name: "List", commands: "/usr/bin/ls", cwds: "~/project\n/srv/x", timeoutS: "20" })).toEqual({
      body: { name: "List", allowedCommands: [{ path: "/usr/bin/ls" }], allowedCwds: ["~/project", "/srv/x"], timeoutS: 20 },
    });
  });

  it("validates every terminal field and reports all problems at once", () => {
    const all = terminalErrors(buildTerminalBody({ name: "", commands: "", cwds: "", timeoutS: "0" }));
    expect(Object.keys(all).sort()).toEqual(["commands", "cwds", "name", "timeoutS"]);
    expect(all["timeoutS"]).toContain("1 to 300");
    expect(terminalErrors(buildTerminalBody({ name: "x", commands: "/bin/ls", cwds: "/", timeoutS: "10" }))["cwds"]).toContain("whole computer");
    expect(terminalErrors(buildTerminalBody({ name: "x", commands: "/bin/ls", cwds: "relative", timeoutS: "10" }))["cwds"]).toContain("full path");
    expect(terminalErrors(buildTerminalBody({ name: "x", commands: "/bin/ls", cwds: "/a", timeoutS: "1.5" }))["timeoutS"]).toBeDefined();
    expect(terminalErrors(buildTerminalBody({ name: "x", commands: "/bin/ls", cwds: "/a", timeoutS: "301" }))["timeoutS"]).toBeDefined();
  });

  it("round-trips a command through its text form and words the agent count", () => {
    expect(describeCommand({ path: "/usr/bin/git", argsPattern: "status" })).toBe("/usr/bin/git :: status");
    expect(describeCommand({ path: "/usr/bin/ls" })).toBe("/usr/bin/ls");
    expect(agentsLabel(0)).toBe("No agent has access yet");
    expect(agentsLabel(1)).toBe("1 agent has access");
    expect(agentsLabel(3)).toBe("3 agents have access");
  });

  it("puts the server's refusals next to the field they are about", () => {
    expect(folderServerErrors([{ path: ["path"], message: "this folder does not exist on this machine" }, { path: ["path"], message: "second" }])).toEqual({ path: "This folder does not exist on this machine" });
    expect(terminalServerErrors([{ path: ["allowedCommands", 0, "path"], message: "bash can run any other program" }, { path: ["allowedCwds", 1], message: "this is not a folder" }, { path: ["other"], message: "ignored" }])).toEqual({
      commands: "Bash can run any other program",
      cwds: "This is not a folder",
    });
    expect(folderServerErrors([])).toEqual({});
  });
});
