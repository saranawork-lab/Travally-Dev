"use client";

import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  Suspense,
} from "react";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import {
  MapPin,
  ArrowLeft,
  Flag,
  UserX,
  X,
} from "lucide-react";
import { VerificationBadge } from "@/components/common/VerificationBadge";
import { ReportModal } from "@/components/common/ReportModal";
import { UserProfileTabs } from "@/components/profile/UserProfileTabs";
import { LifestyleBadges } from "@/components/profile/LifestyleBadges";
import {
  MorphingAvatarLayer,
  MorphVisualHandle,
  clamp,
  lerp,
  smoothStep,
} from "@/components/profile/MorphingAvatarLayer";
import { safeJsonParse } from "@/lib/utils";

interface PublicProfileClientProps {
  initialUser?: any;
  initialInstants?: any[];
}

function PublicProfileContent({ initialUser, initialInstants }: PublicProfileClientProps) {
  const params = useParams();
  const router = useRouter();
  const searchParams = useSearchParams();
  const fromUrl = searchParams?.get("from");
  const id = params?.id as string;

  const [user, setUser] = useState<any>(initialUser ?? null);
  const [loading, setLoading] = useState(!initialUser);
  const [reportOpen, setReportOpen] = useState(false);
  const [isEnlargedPhotoOpen, setIsEnlargedPhotoOpen] = useState(false);
  const [isOverlayMode, setIsOverlayMode] = useState(true);

  const stageRef = useRef<HTMLDivElement>(null);
  const heroBoxRef = useRef<HTMLDivElement>(null);
  const morphMediaRef = useRef<MorphVisualHandle>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const cardSolidBgRef = useRef<HTMLDivElement>(null);
  const overlayScrimRef = useRef<HTMLDivElement>(null);
  const targetAvatarRef = useRef<HTMLDivElement>(null);
  const nameBlockRef = useRef<HTMLDivElement>(null);
  const actionsRef = useRef<HTMLDivElement>(null);
  const extraDetailsRef = useRef<HTMLDivElement>(null);
  const tabsRef = useRef<HTMLDivElement>(null);
  const floatingBackRef = useRef<HTMLButtonElement>(null);
  const inlineBackRef = useRef<HTMLDivElement>(null);
  const rafRef = useRef<number | null>(null);

  const [metrics, setMetrics] = useState<{
    stageLeft: number;
    stageWidth: number;
    navH: number;
    viewportH: number;
    viewportW: number;
  }>({
    stageLeft: 0,
    stageWidth: 400,
    navH: 56,
    viewportH: 800,
    viewportW: 400,
  });

  const BACK_ROW_H = 60;
  const overlayReserve = metrics.viewportW < 768 ? 168 : 116;
  const heroStartHeight = Math.max(360, Math.round(metrics.viewportH - metrics.navH));
  const spacerHeight = Math.max(0, heroStartHeight - overlayReserve - BACK_ROW_H);
  const morphDist = Math.max(120, heroStartHeight - overlayReserve - 76);

  const applyMorph = useCallback(() => {
    const heroBox = heroBoxRef.current;
    const card = cardRef.current;
    const targetAvatar = targetAvatarRef.current;
    if (!heroBox || !card || !targetAvatar) return;

    const scrollY = typeof window !== "undefined" ? window.scrollY : 0;
    const t = clamp(scrollY / morphDist, 0, 1);

    const targetRect = targetAvatar.getBoundingClientRect();

    const ease = smoothStep(t, 0, 1);
    const sizeEase = smoothStep(t, 0, 0.85);

    const targetW = targetRect.width > 0 ? targetRect.width : 64;
    const targetH = targetRect.height > 0 ? targetRect.height : 64;

    const w = lerp(metrics.stageWidth, targetW, sizeEase);
    const h = lerp(heroStartHeight, targetH, sizeEase);
    const left = lerp(metrics.stageLeft, targetRect.left, ease);
    const top = lerp(metrics.navH, targetRect.top, ease);

    const maxRadius = Math.min(w, h) / 2;
    const radius = Math.round(smoothStep(t, 0.05, 0.85) * maxRadius);

    heroBox.style.left = `${left}px`;
    heroBox.style.top = `${top}px`;
    heroBox.style.width = `${w}px`;
    heroBox.style.height = `${h}px`;
    heroBox.style.borderRadius = `${radius}px`;
    heroBox.style.boxShadow =
      t > 0.25
        ? `0 8px 24px -4px rgba(0, 0, 0, ${0.25 * smoothStep(t, 0.25, 1)})`
        : "none";

    const isMorphed = t >= 1;
    heroBox.style.zIndex = "30";
    heroBox.style.opacity = isMorphed ? "0" : "1";
    heroBox.style.pointerEvents = isMorphed ? "none" : "auto";
    targetAvatar.style.opacity = isMorphed ? "1" : "0";

    morphMediaRef.current?.setProgress(
      t,
      metrics.stageWidth / Math.max(1, heroStartHeight)
    );

    if (overlayScrimRef.current) {
      overlayScrimRef.current.style.opacity = String(1 - smoothStep(t, 0.05, 0.42));
    }
    if (cardSolidBgRef.current) {
      cardSolidBgRef.current.style.opacity = String(smoothStep(t, 0.14, 0.52));
    }

    if (nameBlockRef.current) {
      const shiftT = smoothStep(t, 0.25, 0.92);
      nameBlockRef.current.style.transform = `translateX(${-80 * (1 - shiftT)}px)`;
    }

    if (actionsRef.current) {
      actionsRef.current.style.opacity = String(smoothStep(t, 0.35, 0.9));
    }

    const detailsAlpha = smoothStep(t, 0.08, 0.55);
    if (extraDetailsRef.current) {
      extraDetailsRef.current.style.opacity = String(detailsAlpha);
    }
    if (tabsRef.current) {
      tabsRef.current.style.opacity = String(detailsAlpha);
    }

    if (floatingBackRef.current) {
      const floatAlpha = 1 - smoothStep(t, 0, 0.45);
      floatingBackRef.current.style.opacity = String(floatAlpha);
      floatingBackRef.current.style.pointerEvents = t > 0.45 ? "none" : "auto";
      floatingBackRef.current.style.left = `${metrics.stageLeft + 16}px`;
      floatingBackRef.current.style.top = `${metrics.navH + 14}px`;
    }

    if (inlineBackRef.current) {
      inlineBackRef.current.style.opacity = String(smoothStep(t, 0.52, 0.85));
    }

    const nextOverlay = t < 0.32;
    setIsOverlayMode((prev) => (prev === nextOverlay ? prev : nextOverlay));
  }, [heroStartHeight, metrics.navH, metrics.stageLeft, metrics.stageWidth, morphDist]);

  // Measure viewport & stage bounds so hero aligns beside sidebar cleanly
  useLayoutEffect(() => {
    if (loading || !user?.profile) return;

    const measure = () => {
      const stageRect = stageRef.current?.getBoundingClientRect();
      const headerEl = document.querySelector("header");
      const navH = headerEl ? Math.round(headerEl.getBoundingClientRect().height) : 56;
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const sl = stageRect ? Math.round(stageRect.left) : 0;
      const sw = stageRect && stageRect.width > 0 ? Math.round(stageRect.width) : vw;

      setMetrics((prev) =>
        prev.stageLeft === sl &&
        prev.stageWidth === sw &&
        prev.navH === navH &&
        prev.viewportH === vh &&
        prev.viewportW === vw
          ? prev
          : { stageLeft: sl, stageWidth: sw, navH, viewportH: vh, viewportW: vw }
      );
    };

    measure();
    window.addEventListener("resize", measure);
    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined" && stageRef.current) {
      ro = new ResizeObserver(measure);
      ro.observe(stageRef.current);
    }
    return () => {
      window.removeEventListener("resize", measure);
      ro?.disconnect();
    };
  }, [loading, user?.profile]);

  useEffect(() => {
    if (loading || !user?.profile) return;
    setIsOverlayMode(true);
    window.scrollTo(0, 0);
  }, [id, loading, user?.profile]);

  useLayoutEffect(() => {
    if (loading || !user?.profile) return;
    applyMorph();
  }, [loading, user?.profile, applyMorph]);

  useEffect(() => {
    if (loading || !user?.profile) return;

    const onScroll = () => {
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
      rafRef.current = requestAnimationFrame(() => {
        rafRef.current = null;
        applyMorph();
      });
    };

    window.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      window.removeEventListener("scroll", onScroll);
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
    };
  }, [loading, user?.profile, applyMorph]);

  const fetchProfile = async () => {
    try {
      const res = await fetch(`/api/profile/${id}`);
      if (res.ok) {
        const data = await res.json();
        setUser(data.user);
      }
    } catch (e) {
      console.error(e);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (id && !initialUser) fetchProfile();
  }, [id, initialUser]);

  const handleBack = () => {
    if (fromUrl) {
      router.push(fromUrl);
      return;
    }
    if (typeof window !== "undefined" && window.history.length > 1) {
      router.back();
      return;
    }
    router.push("/discover");
  };

  const backLabel = fromUrl
    ? fromUrl.startsWith("/chats")
      ? "Back to Chat"
      : fromUrl.startsWith("/travel")
      ? "Back to Trip"
      : fromUrl.startsWith("/activities")
      ? "Back to Activity"
      : fromUrl.startsWith("/requests")
      ? "Back to Requests"
      : "Back"
    : "Back to Discover";

  const handleBlockUser = async () => {
    if (!confirm(`Are you sure you want to block ${user?.profile?.displayName}? You will no longer see each other's content.`)) return;

    try {
      const res = await fetch("/api/safety/block", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ blockedId: user.id }),
      });
      if (res.ok) {
        alert("User blocked successfully.");
        router.push("/discover");
      }
    } catch (e) {
      console.error(e);
    }
  };

  if (loading) {
    return (
      <div className="w-full min-h-[calc(100vh-56px)] relative animate-pulse bg-slate-200 dark:bg-slate-800/80">
        <div className="absolute inset-x-0 bottom-0 h-44 bg-gradient-to-t from-black/45 to-transparent flex items-end">
          <div className="max-w-4xl w-full mx-auto px-4 sm:px-6 lg:px-8 pb-20 md:pb-8 space-y-2.5">
            <div className="h-6 bg-white/40 dark:bg-white/20 rounded w-48" />
            <div className="h-3.5 bg-white/30 dark:bg-white/15 rounded w-36" />
          </div>
        </div>
      </div>
    );
  }

  if (!user || !user.profile) {
    return (
      <div className="max-w-md mx-auto py-20 text-center space-y-4">
        <h2 className="text-xl font-bold text-slate-900 dark:text-white">Profile Unavailable</h2>
        <p className="text-xs text-slate-500">This member profile does not exist or has been restricted.</p>
        <button
          type="button"
          onClick={handleBack}
          className="inline-flex px-4 py-2 rounded-xl text-xs font-semibold text-white bg-brand-600 hover:bg-brand-500 transition shadow-sm cursor-pointer"
        >
          {backLabel}
        </button>
      </div>
    );
  }

  const p = user.profile;
  const connPrefs: any = safeJsonParse(p.connectionPreferences, {});
  const lifestyle = {
    smokingHabit: connPrefs.smokingHabit,
    drinkingHabit: connPrefs.drinkingHabit,
    dietaryPreference: connPrefs.dietaryPreference,
    lifestyleTags: connPrefs.lifestyleTags,
    showLifestylePublic: connPrefs.showLifestylePublic,
  };

  return (
    <div ref={stageRef} className="w-full min-h-screen pb-24 relative">
      {/* Floating Translucent Back Pill over the Hero Photo at t = 0 */}
      <button
        ref={floatingBackRef}
        type="button"
        onClick={handleBack}
        style={{
          left: `${metrics.stageLeft + 16}px`,
          top: `${metrics.navH + 14}px`,
        }}
        className="fixed z-40 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-black/35 hover:bg-black/50 backdrop-blur-md text-xs font-semibold text-white shadow-sm transition-colors cursor-pointer"
      >
        <ArrowLeft className="w-4 h-4" />
        <span>{backLabel}</span>
      </button>

      {/* Fixed Morphing Hero Photo (shrinks from all 4 sides directly into targetAvatarRef) */}
      <div
        ref={heroBoxRef}
        onClick={() => {
          if (p.avatarUrl) setIsEnlargedPhotoOpen(true);
        }}
        style={{
          position: "fixed",
          left: `${metrics.stageLeft}px`,
          top: `${metrics.navH}px`,
          width: `${metrics.stageWidth}px`,
          height: `${heroStartHeight}px`,
          borderRadius: "0px",
          zIndex: 30,
          touchAction: "pan-y",
        }}
        className={`overflow-hidden ${p.avatarUrl ? "cursor-pointer" : ""}`}
        title={p.avatarUrl ? "Click to view full photo" : ""}
      >
        <MorphingAvatarLayer
          ref={morphMediaRef}
          avatarUrl={p.avatarUrl}
          displayName={p.displayName || "Explorer"}
          minFontPx={24}
          maxFontPx={96}
          ringClassName="ring-4 ring-inset ring-emerald-500/25"
        />
      </div>

      {/* Static Hero Spacer (covers hero height minus inline back row above card) */}
      <div style={{ height: `${spacerHeight}px` }} className="w-full shrink-0" />

      {/* Main Content Container */}
      <div
        style={{
          minHeight: `${Math.max(0, metrics.viewportH - metrics.navH + 16)}px`,
        }}
        className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 space-y-6 relative z-[25]"
      >
        {/* Inline Back Row (fades smoothly in above the card once photo shrinks past it) */}
        <div ref={inlineBackRef} className="h-9 flex items-center" style={{ opacity: 0 }}>
          <button
            type="button"
            onClick={handleBack}
            className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-500 hover:text-slate-900 dark:hover:text-white transition cursor-pointer"
          >
            <ArrowLeft className="w-4 h-4" />
            <span>{backLabel}</span>
          </button>
        </div>

        {/* Main Profile Card */}
        <div
          ref={cardRef}
          className="relative rounded-3xl p-6 sm:p-8 space-y-6"
        >
          {/* Scrim spanning full width behind initial card top when bg is transparent */}
          <div
            ref={overlayScrimRef}
            style={{
              opacity: 1,
              left: "50%",
              transform: "translateX(-50%)",
              width: `${metrics.stageWidth}px`,
            }}
            className="absolute -top-12 h-52 bg-gradient-to-t from-black/80 via-black/45 to-transparent pointer-events-none z-0"
          />
          {/* Solid card surface fading in as photo shrinks out of the overlay */}
          <div
            ref={cardSolidBgRef}
            style={{ opacity: 0 }}
            className="absolute inset-0 bg-white dark:bg-dark-card rounded-3xl border border-slate-200 dark:border-dark-border shadow-sm pointer-events-none z-0"
          />

          <div
            className={`relative z-10 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 pb-6 border-b transition-colors duration-200 ${
              isOverlayMode ? "border-transparent" : "border-slate-100 dark:border-dark-border"
            }`}
          >
            <div className="flex items-center gap-4 min-w-0">
              {/* Target Circular Avatar Slot (takes over seamlessly at t >= 1) */}
              <div
                ref={targetAvatarRef}
                onClick={() => {
                  if (p.avatarUrl) setIsEnlargedPhotoOpen(true);
                }}
                style={{ opacity: 0 }}
                className={`w-16 h-16 rounded-full bg-gradient-to-br from-emerald-500 to-teal-700 text-white font-black text-2xl flex items-center justify-center ring-4 ring-emerald-500/20 shadow-md shrink-0 overflow-hidden ${
                  p.avatarUrl ? "cursor-pointer" : ""
                }`}
                title={p.avatarUrl ? "Click to view full photo" : ""}
              >
                {p.avatarUrl ? (
                  /* eslint-disable-next-line @next/next/no-img-element */
                  <img
                    src={p.avatarUrl}
                    alt={p.displayName || "Explorer"}
                    className="w-full h-full object-cover object-center"
                  />
                ) : (
                  (p.displayName || "U").charAt(0).toUpperCase()
                )}
              </div>

              <div ref={nameBlockRef} className="min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <h1
                    className={`font-bold text-xl transition-colors duration-200 ${
                      isOverlayMode
                        ? "text-white drop-shadow-[0_1px_4px_rgba(0,0,0,0.65)]"
                        : "text-slate-900 dark:text-white"
                    }`}
                  >
                    {p.displayName}
                  </h1>
                  <VerificationBadge
                    status={p.verificationStatus || "UNVERIFIED"}
                    isVerified={p.isVerified}
                    showLabel
                  />
                </div>
                <p
                  className={`text-xs mt-0.5 flex items-center gap-1 transition-colors duration-200 ${
                    isOverlayMode
                      ? "text-white/90 drop-shadow-[0_1px_3px_rgba(0,0,0,0.6)]"
                      : "text-slate-500"
                  }`}
                >
                  <MapPin
                    className={`w-3.5 h-3.5 shrink-0 ${
                      isOverlayMode ? "text-emerald-400" : "text-emerald-500"
                    }`}
                  />
                  <span>{p.city || "Explorer"}</span>
                  {p.age && <span>• {p.age} years old</span>}
                </p>
              </div>
            </div>

            {/* Block / Report Controls */}
            {!user.isSelf && (
              <div ref={actionsRef} className="flex items-center gap-2" style={{ opacity: 0 }}>
                <button
                  onClick={() => setReportOpen(true)}
                  className="p-2 rounded-xl text-slate-400 hover:text-rose-500 hover:bg-rose-50 dark:hover:bg-rose-950/30 transition"
                  title="Report user"
                >
                  <Flag className="w-4 h-4" />
                </button>
                <button
                  onClick={handleBlockUser}
                  className="p-2 rounded-xl text-slate-400 hover:text-rose-500 hover:bg-rose-50 dark:hover:bg-rose-950/30 transition"
                  title="Block user"
                >
                  <UserX className="w-4 h-4" />
                </button>
              </div>
            )}
          </div>

          {/* Bio & Lifestyle Badges (reveal smoothly as user starts scrolling up) */}
          <div ref={extraDetailsRef} className="relative z-10 space-y-6" style={{ opacity: 0 }}>
            {p.bio && (
              <div className="space-y-1.5">
                <h2 className="text-xs font-bold uppercase tracking-wider text-slate-400">About</h2>
                <p className="text-sm text-slate-700 dark:text-slate-300 leading-relaxed whitespace-pre-line italic">
                  &ldquo;{p.bio}&rdquo;
                </p>
              </div>
            )}

            {/* Lifestyle & Compatibility Badges (Smoker, Drinker, Diet) */}
            <div className="pt-2">
              <LifestyleBadges lifestyle={lifestyle} isOwn={user.isSelf} />
            </div>
          </div>
        </div>

        {/* Member Content Tabs (Instants, Grow, Travel — Companion, Find Me, Treasure are owner-only) */}
        <div
          ref={tabsRef}
          style={{ opacity: 0 }}
          className="bg-white/80 dark:bg-[#111815]/80 backdrop-blur-md rounded-3xl border border-slate-200/90 dark:border-emerald-950/70 p-4 sm:p-6 shadow-sm"
        >
          <UserProfileTabs
            userId={user.id}
            userName={p.displayName}
            isOwn={user.isSelf}
            initialInstants={initialInstants}
          />
        </div>
      </div>

      {/* Lightbox / Full Photo Viewer */}
      {isEnlargedPhotoOpen && p.avatarUrl && (
        <div
          onClick={() => setIsEnlargedPhotoOpen(false)}
          className="fixed inset-0 z-60 bg-black/90 backdrop-blur-md flex items-center justify-center p-4 animate-fade-in select-none cursor-pointer"
        >
          <button
            type="button"
            onClick={() => setIsEnlargedPhotoOpen(false)}
            className="absolute top-4 right-4 p-2 rounded-full bg-white/20 text-white hover:bg-white/30 transition cursor-pointer"
          >
            <X className="w-6 h-6" />
          </button>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={p.avatarUrl}
            alt={p.displayName || "Explorer"}
            className="max-w-full max-h-[90vh] object-contain rounded-2xl shadow-2xl"
          />
        </div>
      )}

      <ReportModal
        isOpen={reportOpen}
        onClose={() => setReportOpen(false)}
        targetId={user.id}
        targetName={p.displayName || "Explorer"}
        targetType="USER"
      />
    </div>
  );
}

export default function PublicProfileClient({ initialUser, initialInstants }: PublicProfileClientProps) {
  return (
    <Suspense fallback={<div className="py-20 text-center text-xs text-slate-400">Loading member profile...</div>}>
      <PublicProfileContent initialUser={initialUser} initialInstants={initialInstants} />
    </Suspense>
  );
}
