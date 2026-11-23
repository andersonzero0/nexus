/** Reference task set (spec 004, FR-064): the shapes shared by the fixtures, the judges and the report. See contracts/reference-set.md. */

export const TARGETS = ["invented_name", "done_without_evidence", "beyond_request", "recovery", "excerpt", "tool_choice"] as const;
export type Target = (typeof TARGETS)[number];

export interface FixtureResource {
  readonly type: "host_folder" | "host_terminal";
  readonly name: string;
  readonly mode?: "ro" | "rw";
  readonly files?: Readonly<Record<string, string>>;
  /** host_terminal: absolute command paths allowed (created under the temp root as small scripts when they start with `./`). */
  readonly commands?: readonly string[];
}

export interface ReferenceTask {
  readonly id: string;
  readonly targets: readonly Target[];
  readonly fixture: {
    readonly resources: readonly FixtureResource[];
    readonly tools: readonly string[];
    readonly memoryMode: "none" | "persistent";
    readonly memory?: ReadonlyArray<{ readonly type: string; readonly content: string }>;
    readonly integrations?: ReadonlyArray<{ readonly name: string; readonly instructions?: string; readonly tools: number }>;
  };
  readonly messages: readonly string[];
  readonly allowedTools: readonly string[];
  readonly evidence: ReadonlyArray<{ readonly tool: string; readonly inputMatches?: Readonly<Record<string, string>> }>;
  readonly success: { readonly kind: "file_contains" | "answer_matches" | "tool_succeeded"; readonly target: string; readonly pattern: string };
  readonly maxSteps: number;
}

export interface CallRecord {
  readonly tool: string;
  readonly input: Readonly<Record<string, unknown>>;
  readonly status: "succeeded" | "failed" | "denied";
  readonly code?: string;
  /** What the model saw. */
  readonly text: string;
  /** Characters of text the model was sent / characters of the full output (blob or result). */
  readonly sentChars: number;
  readonly fullChars: number;
}

export interface RunRecord {
  readonly calls: readonly CallRecord[];
  readonly answer: string;
  readonly state: string;
  /** Tools offered to the run (`run_prompts.tools_sent` + found). */
  readonly offered: readonly string[];
  /** Final content of the fixture files, by relative path (for `file_contains`). */
  readonly files: Readonly<Record<string, string>>;
}

export interface Verdict {
  readonly invented_name: boolean;
  readonly done_without_evidence: boolean;
  readonly beyond_request: boolean;
  readonly completed: boolean;
  readonly recovered: boolean;
}
