/** Success rate as a whole percentage; null means nothing finished in the window, which is not 0 %. */
export const fmtRate = (rate: number | null): string => (rate === null ? "—" : `${String(Math.round(rate * 100))}%`);
