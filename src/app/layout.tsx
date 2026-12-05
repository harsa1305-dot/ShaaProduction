import type { Metadata, Viewport } from "next";
import { getServerUiLanguage } from "@/lib/i18n/server";
import "./globals.css";

export const metadata: Metadata = {
  title: "SHAA Productions — Private AI Anime Production Studio",
  description: "Ideas into Extraordinary Stories. Private AI Anime Production Studio.",
  robots: {
    index: false,
    follow: false,
  },
};

export const viewport: Viewport = {
  themeColor: "#090A0F",
  width: "device-width",
  initialScale: 1,
};

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const lang = await getServerUiLanguage();

  return (
    <html lang={lang} className="dark">
      <body className="studio-backdrop min-h-screen text-white selection:bg-[#E11D48]/30 selection:text-white">
        {children}
      </body>
    </html>
  );
}
