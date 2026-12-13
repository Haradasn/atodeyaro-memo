/**
 * A row title as it may read while the fake organizer (ORGANIZER=fake) works on the memo:
 * the raw text in 「」 while pending, or the text plus 「（整理済み）」 once organized.
 */
export const titleOf = (raw: string) => new RegExp(`^「?${raw.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}」?(（整理済み）)?$`);
