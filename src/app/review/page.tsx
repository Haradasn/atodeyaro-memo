import { ReviewShell } from "@/review/ReviewShell";

// No DB read here: the shell fetches /api/review on the client.
export default function Review() {
  return <ReviewShell />;
}
