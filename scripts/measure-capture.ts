// Measures the latency of POST /api/memos (the capture endpoint the Shortcut calls).
// Usage: BASE_URL=https://example.vercel.app API_TOKEN=... npx tsx scripts/measure-capture.ts
// Sends 20 memos with fresh idempotency keys, prints p50/p95 in ms, then sets each
// created memo to "dropped" so the list is left clean.

const BASE_URL = (process.env.BASE_URL ?? "").replace(/\/$/, "");
const API_TOKEN = process.env.API_TOKEN ?? "";
const COUNT = 20;

if (!BASE_URL || !API_TOKEN) {
  console.error("BASE_URL and API_TOKEN must be set.");
  process.exit(1);
}

const headers = {
  Authorization: `Bearer ${API_TOKEN}`,
  "Content-Type": "application/json",
};

function percentile(sorted: number[], p: number): number {
  const index = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[Math.max(0, index)];
}

async function main() {
  const runId = `measure-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const timings: number[] = [];
  const createdIds: string[] = [];

  for (let i = 0; i < COUNT; i++) {
    const body = JSON.stringify({
      text: `計測用メモ ${i + 1}`,
      source: "shortcut",
      idempotencyKey: `${runId}-${i}`,
    });
    const started = performance.now();
    const res = await fetch(`${BASE_URL}/api/memos`, { method: "POST", headers, body });
    const elapsed = performance.now() - started;
    if (res.status !== 201) {
      console.error(`request ${i + 1} failed: HTTP ${res.status}`);
      process.exitCode = 1;
      continue;
    }
    const json = (await res.json()) as { memo: { id: string } };
    createdIds.push(json.memo.id);
    timings.push(elapsed);
  }

  for (const id of createdIds) {
    const res = await fetch(`${BASE_URL}/api/memos/${id}`, {
      method: "PATCH",
      headers,
      body: JSON.stringify({ status: "dropped" }),
    });
    if (!res.ok) console.error(`cleanup failed for ${id}: HTTP ${res.status}`);
  }

  if (timings.length === 0) {
    console.error("no successful requests; nothing to report.");
    process.exit(1);
  }

  const sorted = [...timings].sort((a, b) => a - b);
  console.log(`samples: ${sorted.length}/${COUNT}`);
  console.log(`p50: ${percentile(sorted, 50).toFixed(0)} ms`);
  console.log(`p95: ${percentile(sorted, 95).toFixed(0)} ms (target: 500 ms or less)`);
  console.log(`max: ${sorted[sorted.length - 1].toFixed(0)} ms`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
