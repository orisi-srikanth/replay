import type { Metadata } from "next";
import { Suspense } from "react";
import { QueryProvider } from "@/components/query-provider";
import "./globals.css";

export const metadata: Metadata = {
  title: "brightcone.ai | Replay",
  description: "Replay user sessions, discover friction points, and understand every interaction.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className="h-full antialiased">
      <body className="min-h-full">
        <QueryProvider>
          <Suspense fallback={<div style={{ padding: "32px", fontSize: "14px", opacity: 0.7 }}>Loading…</div>}>
            {children}
          </Suspense>
        </QueryProvider>
      </body>
    </html>
  );
}
