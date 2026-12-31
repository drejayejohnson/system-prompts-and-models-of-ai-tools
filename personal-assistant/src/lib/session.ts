import { NextResponse } from "next/server";
import { auth } from "@/lib/auth";

/** The signed-in session, or a 401 response to return from a route handler. */
export async function requireSession() {
  const session = await auth();
  if (!session?.user || session.error) {
    return { session: null, denied: NextResponse.json({ error: "Not authenticated" }, { status: 401 }) };
  }
  return { session, denied: null };
}
