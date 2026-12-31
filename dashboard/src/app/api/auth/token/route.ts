import { NextResponse } from "next/server";
import { auth, mintApiJwt } from "@/auth";
import { getServerBootId } from "@/lib/boot-id";

export async function GET() {
  const session = await auth();
  const user = session?.user as { email?: string | null; ssoSubject?: string; bootId?: string } | undefined;
  const email = user?.email?.trim().toLowerCase();
  const ssoSubject = user?.ssoSubject;
  const currentBootId = getServerBootId();
  if (!email || !ssoSubject || user?.bootId !== currentBootId) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  const token = mintApiJwt(ssoSubject, email);
  return NextResponse.json(
    { token, expires_in: 900, bootId: currentBootId },
    { headers: { "Cache-Control": "no-store" } },
  );
}