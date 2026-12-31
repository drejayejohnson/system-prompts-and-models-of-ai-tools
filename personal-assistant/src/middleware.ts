import { NextResponse } from "next/server";
import { auth } from "@/lib/auth";

// Every page and API route requires a signed-in, allowlisted Google account.
export default auth((req) => {
  const signedIn = !!req.auth?.user && !req.auth.error;
  if (signedIn) return NextResponse.next();

  if (req.nextUrl.pathname.startsWith("/api/")) {
    return NextResponse.json({ error: "Not authenticated" }, { status: 401 });
  }
  const url = req.nextUrl.clone();
  url.pathname = "/login";
  url.search = "";
  return NextResponse.redirect(url);
});

export const config = {
  matcher: [
    "/((?!api/auth|login|_next/static|_next/image|favicon.ico|manifest.json|icons/).*)",
  ],
};
