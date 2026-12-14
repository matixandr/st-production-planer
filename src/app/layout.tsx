import type { Metadata, Viewport } from "next";
import localFont from "next/font/local";
import "./globals.css";

// Monocraft, an open-licensed (SIL OFL) pixel typeface. See ./fonts/Monocraft-LICENSE.txt.
const monocraft = localFont({
  src: "./fonts/Monocraft.ttf",
  variable: "--font-monocraft",
  display: "swap",
});

export const metadata: Metadata = {
  title: "Star Technology Planner",
  description:
    "Production planner for the Star Technology modpack: pick an item and a rate, get the machines, power and raw materials.",
};

export const viewport: Viewport = {
  themeColor: "#14121c",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className={`${monocraft.variable} h-full`}>
      <body className="h-full">{children}</body>
    </html>
  );
}
