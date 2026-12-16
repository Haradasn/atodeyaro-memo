import { getDb } from "@/db/client";
import { hasSession } from "@/lib/auth";
import { deletePasskey } from "@/settings/repo";

/** Removes one passkey (its id is base64url, so it is safe in the path). It can no longer sign in. */
export async function DELETE(req: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!hasSession(req)) return Response.json({ error: "unauthorized" }, { status: 401 });
  const { id } = await params;
  if (!(await deletePasskey(await getDb(), id))) return Response.json({ error: "not_found" }, { status: 404 });
  return Response.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
}
