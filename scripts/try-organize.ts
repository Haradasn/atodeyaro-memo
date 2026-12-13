/**
 * 本物のAIで見本メモを整理して表に出す（手動実行・APIの料金がかかる）。
 *   npx tsx scripts/try-organize.ts            ... ANTHROPIC_API_KEY が必要
 *   npx tsx scripts/try-organize.ts --dry-run  ... APIを呼ばず、AIに渡す指示文だけ出す
 */
import { readFileSync } from "node:fs";
import { anthropicOrganizer, DEFAULT_CATEGORIES } from "../src/ai/organize";
import { buildUserPrompt, SYSTEM_PROMPT } from "../src/ai/prompts/ja";

type Sample = { rawText: string; place: string | null };
const samples: Sample[] = JSON.parse(readFileSync(new URL("./organize-samples.json", import.meta.url), "utf8"));
const now = new Date();
const dryRun = process.argv.includes("--dry-run");

async function main() {
  if (dryRun) {
    console.log(SYSTEM_PROMPT, "\n");
    for (const s of samples) console.log("-----\n" + buildUserPrompt({ ...s, createdAt: now, now, categories: DEFAULT_CATEGORIES }));
    return;
  }
  const organizer = anthropicOrganizer();
  if (!organizer) {
    console.error("ANTHROPIC_API_KEY が未設定です（--dry-run なら指示文だけ確認できます）");
    process.exit(1);
  }
  const rows: Record<string, unknown>[] = [];
  for (const s of samples) {
    try {
      const o = await organizer({ ...s, createdAt: now, now, categories: DEFAULT_CATEGORIES });
      rows.push({ 原文: s.rawText, タイトル: o.title, 分類: o.category, 締め切り: o.deadline, 分: o.effortMinutes, あいまい語: o.ambiguousTerms.join("/"), 質問: o.clarifyQuestion });
    } catch (e) {
      rows.push({ 原文: s.rawText, タイトル: `失敗: ${e instanceof Error ? e.message : String(e)}` });
    }
  }
  console.table(rows);
}

void main();
