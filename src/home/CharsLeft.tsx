import { copy } from "@/copy/ja";

/** How many characters still fit (or how many are too many). Counts like the server: without the outer spaces. */
export function CharsLeft({ text, max }: { text: string; max: number }) {
  const left = max - text.trim().length;
  return left < 0 ? (
    <span className="chars-left chars-over" role="status">
      {copy.charsOver(-left)}
    </span>
  ) : (
    <span className="chars-left">{copy.charsLeft(left)}</span>
  );
}
