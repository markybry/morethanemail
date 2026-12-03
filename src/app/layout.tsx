import type { Metadata, Viewport } from "next";
import { Cormorant_Garamond, EB_Garamond, Fraunces, Inter, JetBrains_Mono, Nunito, Press_Start_2P, VT323 } from "next/font/google";
import { cookies } from "next/headers";
import { getCurrentUser } from "@/lib/session";
import { isThemeId } from "@/lib/themes";
import "./globals.css";

// Fonts for every theme; each theme picks its pair in globals.css.
const nunito = Nunito({ variable: "--font-nunito", subsets: ["latin"] });
const fraunces = Fraunces({ variable: "--font-fraunces", subsets: ["latin"] });
const garamond = EB_Garamond({ variable: "--font-garamond", subsets: ["latin"] });
const cormorant = Cormorant_Garamond({ variable: "--font-cormorant", subsets: ["latin"], weight: ["500", "600", "700"] });
const vt323 = VT323({ variable: "--font-vt323", subsets: ["latin"], weight: "400" });
const pressStart = Press_Start_2P({ variable: "--font-press", subsets: ["latin"], weight: "400" });
const inter = Inter({ variable: "--font-inter", subsets: ["latin"] });
const jetbrains = JetBrains_Mono({ variable: "--font-jetbrains", subsets: ["latin"] });

export const metadata: Metadata = {
  title: "More Than Email",
  description: "One workflow for your Gmail: cards hold the emails, notes and next actions for each piece of work.",
  // Google Search Console ownership of morethanemail.vercel.app (for OAuth brand verification).
  verification: { google: "ivqpAhjS2Sg1EBs_XvqX5hZ2bQiBjEq4--5x0lNikUE" },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
};

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  // The saved theme goes on <html> so the first paint is already themed.
  const user = await getCurrentUser().catch(() => null);
  // Signed out (sign-in and error pages): the theme last used in this browser.
  const remembered = (await cookies()).get("mte.theme")?.value;
  const theme = isThemeId(user?.theme) ? user.theme : isThemeId(remembered) ? remembered : "woodland";
  // Animation is on unless turned down in Settings (see globals.css).
  const motionCookie = (await cookies()).get("mte.motion")?.value;
  const motion = motionCookie === "system" || motionCookie === "off" ? motionCookie : "on";
  // UI size (Settings > Appearance); Auto grows on wide high-res screens.
  const scaleCookie = (await cookies()).get("mte.scale")?.value;
  const scale = scaleCookie === "small" || scaleCookie === "default" || scaleCookie === "large" || scaleCookie === "xl" ? scaleCookie : "auto";
  const fonts = [nunito, fraunces, garamond, cormorant, vt323, pressStart, inter, jetbrains].map((f) => f.variable).join(" ");
  return (
    // Font variables sit on <html> too, so each theme's --theme-sans/--theme-display can use them.
    <html lang="en" className={`${fonts} h-full`} data-theme={theme} data-motion={motion} data-scale={scale}>
      <body className="h-full antialiased">{children}</body>
    </html>
  );
}
