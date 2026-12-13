import { getDb } from "@/db/client";
import { isAuthorized } from "@/lib/auth";
import { setPlace } from "@/memos/repo";
import { isUuid, placeSchema } from "@/memos/validate";

export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!isAuthorized(req)) return Response.json({ error: "unauthorized" }, { status: 401 });
  const { id } = await params;
  if (!isUuid(id)) return Response.json({ error: "not_found" }, { status: 404 });
  const parsed = placeSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "invalid" }, { status: 400 });
  const memo = await setPlace(await getDb(), id, parsed.data.place);
  return memo ? Response.json({ memo }) : Response.json({ error: "not_found" }, { status: 404 });
}
