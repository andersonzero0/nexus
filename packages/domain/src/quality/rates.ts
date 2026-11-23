/** Spec 004, FR-061: counts and rates of the quality view. */
export interface Rate {
  readonly count: number;
  /** `count / runs`; `null` when no run ended. */
  readonly rate: number | null;
}

export interface QualityCounters {
  readonly runs: number;
  readonly runsNameRejection: number;
  readonly runsEndedAfterFailure: number;
  readonly runsRecovered: number;
  readonly runsPermissionDenied: number;
  readonly labelInvented: number;
  readonly labelDoneWithoutDoing: number;
  readonly labelBeyondRequest: number;
  readonly labelOther: number;
}

export interface QualityRowView {
  readonly runs: number;
  readonly nameRejection: Rate;
  readonly endedAfterFailure: Rate;
  readonly recovered: Rate;
  readonly permissionDenied: Rate;
  readonly labels: { readonly invented: Rate; readonly doneWithoutDoing: Rate; readonly beyondRequest: Rate; readonly other: Rate };
}

export const rate = (count: number, runs: number): Rate => ({ count, rate: runs === 0 ? null : count / runs });

export const ZERO_COUNTERS: QualityCounters = { runs: 0, runsNameRejection: 0, runsEndedAfterFailure: 0, runsRecovered: 0, runsPermissionDenied: 0, labelInvented: 0, labelDoneWithoutDoing: 0, labelBeyondRequest: 0, labelOther: 0 };

export function addCounters(a: QualityCounters, b: QualityCounters): QualityCounters {
  return {
    runs: a.runs + b.runs,
    runsNameRejection: a.runsNameRejection + b.runsNameRejection,
    runsEndedAfterFailure: a.runsEndedAfterFailure + b.runsEndedAfterFailure,
    runsRecovered: a.runsRecovered + b.runsRecovered,
    runsPermissionDenied: a.runsPermissionDenied + b.runsPermissionDenied,
    labelInvented: a.labelInvented + b.labelInvented,
    labelDoneWithoutDoing: a.labelDoneWithoutDoing + b.labelDoneWithoutDoing,
    labelBeyondRequest: a.labelBeyondRequest + b.labelBeyondRequest,
    labelOther: a.labelOther + b.labelOther,
  };
}

export function rowOf(c: QualityCounters): QualityRowView {
  return {
    runs: c.runs,
    nameRejection: rate(c.runsNameRejection, c.runs),
    endedAfterFailure: rate(c.runsEndedAfterFailure, c.runs),
    recovered: rate(c.runsRecovered, c.runs),
    permissionDenied: rate(c.runsPermissionDenied, c.runs),
    labels: { invented: rate(c.labelInvented, c.runs), doneWithoutDoing: rate(c.labelDoneWithoutDoing, c.runs), beyondRequest: rate(c.labelBeyondRequest, c.runs), other: rate(c.labelOther, c.runs) },
  };
}

export interface VersionedCounters extends QualityCounters {
  readonly baseMode: string;
  readonly baseVersion: number;
}

/**
 * The comparison of FR-061: the default/custom version in use now against the previous version that has runs in the period
 * (mode-wise: only rows of the same base mode, highest version below the current one).
 */
export function compareVersions(rows: readonly VersionedCounters[], current: { baseMode: string; baseVersion: number } | null): { current: QualityCounters; previous: QualityCounters | null; previousVersion: number | null } | null {
  if (!current) return null;
  const same = rows.filter((r) => r.baseMode === current.baseMode);
  const sum = (rs: readonly VersionedCounters[]): QualityCounters => rs.reduce<QualityCounters>((acc, r) => addCounters(acc, r), ZERO_COUNTERS);
  const cur = sum(same.filter((r) => r.baseVersion === current.baseVersion));
  const earlier = same.filter((r) => r.baseVersion < current.baseVersion && r.runs > 0);
  if (earlier.length === 0) return { current: cur, previous: null, previousVersion: null };
  const previousVersion = Math.max(...earlier.map((r) => r.baseVersion));
  return { current: cur, previous: sum(earlier.filter((r) => r.baseVersion === previousVersion)), previousVersion };
}
