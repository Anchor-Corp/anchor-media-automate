import type { Metadata } from "next";
import { AppShell } from "../components/app-shell";
import { LoginGate } from "../components/login-gate";
import { WorkspaceProvider } from "../components/workspace-context";
import "./globals.css";

export const metadata: Metadata = {
  title: "Anchor Media | Instagram求人メディア自動化",
  description: "Instagram求人メディアの企画・投稿・分析を自動化するダッシュボード"
};

export default function RootLayout({
  children
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="ja">
      <body>
        <LoginGate>
          <WorkspaceProvider>
            <AppShell>{children}</AppShell>
          </WorkspaceProvider>
        </LoginGate>
      </body>
    </html>
  );
}
