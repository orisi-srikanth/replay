import crypto from "node:crypto";
import NextAuth from "next-auth";
import Google from "next-auth/providers/google";
import MicrosoftEntraID from "next-auth/providers/microsoft-entra-id";
import { getServerBootId } from "@/lib/boot-id";

const API_TOKEN_TTL_SECONDS = 15 * 60; // 15 min

function mustServerEnv(name: string): string {
  const val = process.env[name]?.trim();
  if (!val) throw new Error(`Missing required server env var: ${name}`);
  return val;
}

export function mintApiJwt(ssoSubject: string, email: string): string {
  const header = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url");
  const payload = Buffer.from(
    JSON.stringify({
      sub: ssoSubject,
      sso_subject: ssoSubject,
      email: email.toLowerCase(),
      exp: Math.floor(Date.now() / 1000) + API_TOKEN_TTL_SECONDS,
    }),
  ).toString("base64url");
  const sig = crypto
    .createHmac("sha256", mustServerEnv("API_JWT_SECRET"))
    .update(`${header}.${payload}`)
    .digest("base64url");
  return `${header}.${payload}.${sig}`;
}

export const { handlers, auth, signIn, signOut } = NextAuth({
  trustHost: true,
  session: { strategy: "jwt" },
  pages: {
    signIn: "/signin",
    error: "/signin",
  },
  providers: [
    Google,
    ...(process.env.AUTH_MICROSOFT_ENTRA_ID_ID ? [MicrosoftEntraID] : []),
  ],
  callbacks: {
    async jwt({ token, account, profile }) {
      if (account && profile?.email) {
        token.email = profile.email.toLowerCase();
        token.ssoSubject = `${account.provider}:${account.providerAccountId}`;
        token.bootId = getServerBootId();
        return token;
      }
      if (token.bootId !== getServerBootId()) {
        return null;
      }
      return token;
    },
    async session({ session, token }) {
      if (session.user && typeof token.ssoSubject === "string") {
        (session.user as { ssoSubject?: string }).ssoSubject = token.ssoSubject;
      }
      if (session.user && typeof token.bootId === "string") {
        (session.user as { bootId?: string }).bootId = token.bootId;
      }
      return session;
    },
  },
});