import type { Metadata } from "next";
import { Inter, Geist_Mono } from "next/font/google";
import "./globals.css";

const inter = Inter({
  variable: "--font-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: "Nymbus TestGen — Synthetic Test Data Generator",
  description:
    "Describe a bank's configuration in plain English, get a realistic synthetic test dataset. Built for implementation consultants.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className={`${inter.variable} ${geistMono.variable}`}>
      <body className="min-h-screen bg-slate-25 font-sans text-slate-900 antialiased">
        {children}
      </body>
    </html>
  );
}
