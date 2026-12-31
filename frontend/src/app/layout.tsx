import type { Metadata, Viewport } from "next";
import { GeistSans } from "geist/font/sans";
import { Toaster } from "react-hot-toast";
import "./globals.css";
import { BackupHost } from "@/components/BackupHost";
import AuthGuard from "@/components/layout/AuthGuard";
import { MenuHost } from "@/components/MenuHost";
import Providers from "@/components/Providers";
import { BOOT_SCRIPT } from "@/lib/boot-script";

export const metadata: Metadata = {
  title: "FloSalon",
  description: "Point of Sale for salons",
};

export const viewport: Viewport = {
  themeColor: "#2B7550",
  width: "device-width",
  initialScale: 1,
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className={GeistSans.variable} suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: BOOT_SCRIPT }} />
      </head>
      <body className="antialiased">
        <Providers>
          <AuthGuard>{children}</AuthGuard>
          <BackupHost />
          <MenuHost />
        </Providers>
        <Toaster
          position="top-center"
          toastOptions={{ style: { background: "var(--card)", color: "var(--card-foreground)", border: "1px solid var(--border)", borderRadius: "0.875rem", fontSize: "0.875rem" } }}
        />
      </body>
    </html>
  );
}
