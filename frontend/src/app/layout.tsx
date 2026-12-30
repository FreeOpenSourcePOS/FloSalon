import type { Metadata, Viewport } from "next";
import { Toaster } from "react-hot-toast";
import "./globals.css";
import AuthGuard from "@/components/layout/AuthGuard";
import Providers from "@/components/Providers";
import { BOOT_SCRIPT } from "@/lib/boot-script";

export const metadata: Metadata = {
  title: "FloSalon",
  description: "Point of Sale for salons",
};

export const viewport: Viewport = {
  themeColor: "#B4325F",
  width: "device-width",
  initialScale: 1,
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: BOOT_SCRIPT }} />
      </head>
      <body className="antialiased">
        <Providers>
          <AuthGuard>{children}</AuthGuard>
        </Providers>
        <Toaster
          position="top-center"
          toastOptions={{ style: { background: "var(--card)", color: "var(--card-foreground)", border: "1px solid var(--border)" } }}
        />
      </body>
    </html>
  );
}
