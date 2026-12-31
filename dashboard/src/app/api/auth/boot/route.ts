import { connection, NextResponse } from "next/server";
import { getServerBootId } from "@/lib/boot-id";

export async function GET() {
  await connection();
  return NextResponse.json(
    { bootId: getServerBootId() },
    { headers: { "Cache-Control": "no-store" } },
  );
}
