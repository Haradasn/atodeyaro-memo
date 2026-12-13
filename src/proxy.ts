import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { SESSION_COOKIE, verifySession } from "@/lib/auth";

export function proxy(request: NextRequest) {
  if (verifySession(request.cookies.get(SESSION_COOKIE)?.value, new Date())) return NextResponse.next();
  return NextResponse.redirect(new URL("/login", request.url));
}

// /api/* is excluded: route handlers decide with isAuthorized (Bearer or cookie).
export const config = {
  matcher: ["/((?!login(?:/|$)|api(?:/|$)|_next/static|_next/image|manifest\\.webmanifest|sw\\.js|icons/|favicon\\.ico).*)"],
};
