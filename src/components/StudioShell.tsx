"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useState, type ReactNode } from "react";
import {
  CheckCircle2,
  Clapperboard,
  Coins,
  Cpu,
  Film,
  FolderOpen,
  Layers,
  LayoutDashboard,
  Library,
  LogOut,
  Menu,
  Mic,
  PlaySquare,
  Settings,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  X,
  type LucideIcon,
} from "lucide-react";
import type { RuntimeEnvironmentKind } from "@/lib/env";
import type { StudioDictionary } from "@/lib/i18n/dictionaries";
import type { UiLanguage } from "@/lib/i18n/types";
import { signOutOwnerAction } from "@/app/login/actions";

interface StudioShellProps {
  children: ReactNode;
  ownerEmail: string;
  ownerDisplayName: string;
  lang: UiLanguage;
  runtimeEnvironment?: RuntimeEnvironmentKind;
  brand: Pick<StudioDictionary["brand"], "name" | "videoMark" | "tagline">;
  nav: StudioDictionary["nav"];
}

function getEnvPillMeta(env?: RuntimeEnvironmentKind): {
  label: string;
  className: string;
} {
  if (env === "vercel_production") {
    return {
      label: "PROD",
      className: "bg-emerald-500/15 text-emerald-300 border-emerald-500/35",
    };
  }
  if (env === "vercel_preview") {
    return {
      label: "PREVIEW",
      className: "bg-[#F59E0B]/15 text-[#FBBF24] border-[#F59E0B]/40",
    };
  }
  return {
    label: "LOCAL",
    className: "bg-sky-500/15 text-sky-300 border-sky-500/35",
  };
}

export function StudioShell({
  children,
  ownerEmail,
  ownerDisplayName,
  lang,
  runtimeEnvironment,
  brand,
  nav,
}: StudioShellProps) {
  const pathname = usePathname();
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const envPill = getEnvPillMeta(runtimeEnvironment);

  const isId = lang === "id";

  // Unified Studio navigation (13 items). `primary` items keep the original 6 routes and
  // drive the compact mobile bottom bar; query/hash variants never claim the active state.
  const navItems: Array<{
    href: string;
    label: string;
    icon: LucideIcon;
    primary?: boolean;
    exactOnly?: boolean;
  }> = [
    { href: "/", label: nav.dashboard, icon: LayoutDashboard, primary: true },
    { href: "/library", label: "Video Library", icon: PlaySquare },
    { href: "/projects", label: isId ? "Proyek" : "Projects", icon: FolderOpen },
    {
      href: "/library?tab=series",
      label: isId ? "Pustaka Series" : "Series Library",
      icon: Library,
      exactOnly: true,
    },
    { href: "/create", label: nav.create, icon: Sparkles, primary: true },
    { href: "/production", label: nav.production, icon: Film, primary: true },
    {
      href: "/projects?view=completed",
      label: isId ? "Proyek Selesai" : "Completed Projects",
      icon: CheckCircle2,
      exactOnly: true,
    },
    { href: "/providers", label: "Provider Center", icon: Cpu },
    {
      href: "/providers?tab=catalog",
      label: isId ? "Katalog Model" : "Model Catalog",
      icon: Layers,
      exactOnly: true,
    },
    {
      href: "/providers?tab=selection",
      label: isId ? "Pemilihan Provider" : "Provider Selection",
      icon: SlidersHorizontal,
      exactOnly: true,
    },
    { href: "/review", label: nav.review, icon: Clapperboard, primary: true },
    {
      href: "/review#custom-voice-library",
      label: isId ? "Pustaka Suara Kustom" : "Custom Voice Library",
      icon: Mic,
      exactOnly: true,
    },
    { href: "/usage", label: nav.usage, icon: Coins, primary: true },
    { href: "/settings", label: nav.settings, icon: Settings, primary: true },
  ];
  const primaryNavItems = navItems.filter((item) => item.primary);

  const isActive = (item: { href: string; exactOnly?: boolean }) => {
    if (item.exactOnly) return false;
    const href = item.href;
    return href === "/"
      ? pathname === "/"
      : pathname === href || pathname.startsWith(`${href}/`);
  };

  return (
    <div className="min-h-screen flex flex-col lg:flex-row">
      {/* Desktop Sidebar — solid surface (no GPU backdrop-blur compositing on scroll) */}
      <aside className="hidden lg:flex lg:flex-col lg:w-72 lg:shrink-0 border-r border-white/8 bg-[#0D0E15] sticky top-0 h-screen">
        <div className="px-6 py-6 border-b border-white/8">
          <Link href="/" prefetch={false} className="block group">
            <div className="flex items-center gap-3">
              <div className="h-10 w-10 rounded-xl bg-gradient-to-br from-[#E11D48] to-[#9F1239] flex items-center justify-center ring-1 ring-white/15">
                <span className="text-sm font-black tracking-tight text-white">SH</span>
              </div>
              <div>
                <p className="text-base font-bold tracking-wide text-white group-hover:text-[#F59E0B] transition-colors">
                  {brand.name}
                </p>
                <p className="text-[11px] uppercase tracking-[0.18em] text-[#F59E0B]/90">
                  {brand.videoMark}
                </p>
              </div>
            </div>
            <p className="mt-3 text-xs text-gray-400 leading-relaxed">
              {brand.tagline}
            </p>
          </Link>
        </div>

        <nav className="flex-1 px-4 py-5 space-y-1.5 overflow-y-auto" aria-label="Studio Navigation">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = isActive(item);
            return (
              <Link
                key={item.href}
                href={item.href}
                prefetch={false}
                className={`flex items-center gap-3.5 px-4 py-2.5 rounded-xl text-sm font-medium transition-colors ${
                  active
                    ? "bg-[#E11D48]/15 text-white border border-[#E11D48]/45 shadow-sm shadow-[#E11D48]/15"
                    : "text-gray-400 hover:text-white hover:bg-white/[0.04] border border-transparent"
                }`}
              >
                <Icon
                  className={`h-4 w-4 shrink-0 ${
                    active ? "text-[#E11D48]" : "text-gray-400"
                  }`}
                />
                <span>{item.label}</span>
              </Link>
            );
          })}
        </nav>

        <div className="p-4 border-t border-white/8 space-y-3">
          <div className="rounded-xl bg-[#17181F] border border-white/8 p-3.5">
            <div className="flex items-center gap-2 text-[11px] font-medium text-[#F59E0B]">
              <ShieldCheck className="h-3.5 w-3.5 shrink-0" />
              <span>{nav.studioPrivateBadge}</span>
            </div>
            <p className="mt-1.5 text-xs font-semibold text-white truncate">
              {ownerDisplayName}
            </p>
            <p className="text-[11px] text-gray-400 truncate">{ownerEmail}</p>
            <div className="mt-2 flex items-center justify-between text-[11px] text-gray-400">
              <span>UI: {lang.toUpperCase()}</span>
              <span
                className={`px-1.5 py-0.5 rounded font-mono text-[10px] font-semibold border ${envPill.className}`}
                title={`Runtime: ${runtimeEnvironment ?? "local"}`}
              >
                {envPill.label}
              </span>
              <span className="text-emerald-400">RLS Active</span>
            </div>
          </div>

          <form action={signOutOwnerAction}>
            <button
              type="submit"
              className="w-full flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl text-xs font-semibold text-gray-300 hover:text-white bg-white/[0.03] hover:bg-[#E11D48]/20 border border-white/10 hover:border-[#E11D48]/40 transition-colors cursor-pointer"
            >
              <LogOut className="h-3.5 w-3.5" />
              <span>{nav.logout}</span>
            </button>
          </form>
        </div>
      </aside>

      {/* Mobile Header */}
      <header className="lg:hidden sticky top-0 z-40 border-b border-white/8 bg-[#090A0F] px-4 py-3 flex items-center justify-between">
        <Link href="/" prefetch={false} className="flex items-center gap-2.5">
          <div className="h-8 w-8 rounded-lg bg-gradient-to-br from-[#E11D48] to-[#9F1239] flex items-center justify-center">
            <span className="text-xs font-black text-white">SH</span>
          </div>
          <div>
            <p className="text-sm font-bold text-white leading-tight">{brand.name}</p>
            <p className="text-[10px] tracking-[0.14em] uppercase text-[#F59E0B]">
              {brand.videoMark}
            </p>
          </div>
        </Link>

        <button
          type="button"
          onClick={() => setMobileMenuOpen((v) => !v)}
          aria-label="Toggle Menu"
          className="h-10 w-10 rounded-xl bg-[#17181F] border border-white/10 flex items-center justify-center text-gray-200 hover:border-[#E11D48]/50 transition-colors"
        >
          {mobileMenuOpen ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
        </button>
      </header>

      {/* Mobile Slide-down Drawer */}
      {mobileMenuOpen && (
        <div className="lg:hidden fixed inset-x-0 top-[61px] bottom-0 z-30 bg-[#090A0F] px-4 py-5 flex flex-col justify-between overflow-y-auto border-t border-white/8">
          <nav className="space-y-2" aria-label="Mobile Studio Navigation">
            {navItems.map((item) => {
              const Icon = item.icon;
              const active = isActive(item);
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  prefetch={false}
                  onClick={() => setMobileMenuOpen(false)}
                  className={`flex items-center gap-3.5 px-4 py-3.5 rounded-xl text-sm font-medium transition-colors ${
                    active
                      ? "bg-[#E11D48]/20 text-white border border-[#E11D48]/45"
                      : "text-gray-300 bg-[#17181F]/70 border border-white/5"
                  }`}
                >
                  <Icon className={`h-4 w-4 ${active ? "text-[#E11D48]" : "text-gray-400"}`} />
                  <span>{item.label}</span>
                </Link>
              );
            })}
          </nav>

          <div className="pt-6 space-y-3 border-t border-white/8">
            <div className="rounded-xl bg-[#17181F] border border-white/8 p-3.5">
              <p className="text-xs font-semibold text-white">{ownerDisplayName}</p>
              <p className="text-xs text-gray-400 truncate">{ownerEmail}</p>
            </div>
            <form action={signOutOwnerAction}>
              <button
                type="submit"
                className="w-full flex items-center justify-center gap-2 px-4 py-3 rounded-xl text-sm font-semibold text-white bg-[#E11D48]/20 border border-[#E11D48]/40"
              >
                <LogOut className="h-4 w-4" />
                <span>{nav.logout}</span>
              </button>
            </form>
          </div>
        </div>
      )}

      {/* Main Studio Content */}
      <main className="flex-1 min-w-0 pb-20 lg:pb-10">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-10 py-6 lg:py-9">
          {children}
        </div>
      </main>

      {/* Mobile Compact Bottom Bar (Quick Access to all 6 routes) */}
      <nav
        aria-label="Mobile Quick Navigation"
        className="lg:hidden fixed bottom-0 inset-x-0 z-30 border-t border-white/10 bg-[#0D0E15] px-1 py-1.5 grid grid-cols-6 gap-0.5"
      >
        {primaryNavItems.map((item) => {
          const Icon = item.icon;
          const active = isActive(item);
          return (
            <Link
              key={item.href}
              href={item.href}
              prefetch={false}
              className={`flex flex-col items-center justify-center py-1.5 px-1 rounded-lg text-[10px] font-medium transition-colors ${
                active ? "text-[#E11D48] bg-[#E11D48]/10" : "text-gray-400 hover:text-white"
              }`}
            >
              <Icon className="h-4 w-4 mb-0.5" />
              <span className="truncate max-w-full">
                {item.label.split(" ")[0]}
              </span>
            </Link>
          );
        })}
      </nav>
    </div>
  );
}
