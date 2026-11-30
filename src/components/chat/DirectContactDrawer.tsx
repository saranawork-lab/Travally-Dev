"use client";

import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  X,
  ArrowLeft,
  ShieldCheck,
  PhoneCall,
  MessageCircle,
  CircleUserRound,
  MapPin,
  Lock,
  Ban,
  Flag,
  Trash2,
  Loader2,
} from "lucide-react";
import { formatLastSeen } from "@/lib/utils";
import {
  MorphingAvatarLayer,
  MorphVisualHandle,
  clamp,
  lerp,
  smoothStep,
} from "@/components/profile/MorphingAvatarLayer";

interface DirectContactDrawerProps {
  isOpen: boolean;
  onClose: () => void;
  conversationId: string;
  contact: {
    id: string;
    displayName: string;
    avatarUrl?: string | null;
    isVerified?: boolean;
    bio?: string | null;
    city?: string | null;
    interests?: string | string[] | null;
    membershipTier?: string | null;
    presence?: {
      isOnline: boolean;
      lastSeenAt: string | null;
    } | null;
  } | null;
  presence?: {
    isOnline: boolean;
    lastSeenAt: string | null;
  } | null;
  onStartVoiceCall?: () => void;
  onOpenReport?: (user: { id: string; name: string }) => void;
  onBlockUser?: (userId: string, name: string) => void;
  onClearChat?: () => void;
}

export const DirectContactDrawer: React.FC<DirectContactDrawerProps> = ({
  isOpen,
  onClose,
  conversationId,
  contact,
  presence,
  onStartVoiceCall,
  onOpenReport,
  onBlockUser,
  onClearChat,
}) => {
  const router = useRouter();
  const [isDeletingChat, setIsDeletingChat] = useState(false);
  const [isDeletingConversation, setIsDeletingConversation] = useState(false);
  const [isEnlargedPhotoOpen, setIsEnlargedPhotoOpen] = useState(false);
  const [drawerDims, setDrawerDims] = useState<{
    width: number;
    height: number;
    endAvatarSize: number;
  }>({
    width: 448,
    height: 760,
    endAvatarSize: 128,
  });

  const asideRef = useRef<HTMLElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const heroBoxRef = useRef<HTMLDivElement>(null);
  const morphMediaRef = useRef<MorphVisualHandle>(null);
  const rafRef = useRef<number | null>(null);

  const HEADER_H = 57;
  const endAvatarSize = drawerDims.endAvatarSize;
  const endAvatarTop = HEADER_H + 24;
  const endAvatarBottom = endAvatarTop + endAvatarSize;

  const startTop = HEADER_H + 12;
  const startWidth = Math.round(drawerDims.width * 0.78);
  const startHeight = Math.round(Math.min(drawerDims.height * 0.5, startWidth * 1.15));
  const startRadius = Math.round(startWidth * 0.34);
  const heroSpacerHeight = startTop + startHeight + 6;
  const morphDist = Math.max(100, heroSpacerHeight - endAvatarBottom);

  const applyMorph = useCallback(() => {
    const scroller = scrollRef.current;
    const heroBox = heroBoxRef.current;
    if (!scroller || !heroBox) return;

    const scrollTop = scroller.scrollTop;
    const t = clamp(scrollTop / morphDist, 0, 1);
    const extraScroll = Math.max(0, scrollTop - morphDist);

    const cardTop = heroSpacerHeight - scrollTop;
    const top = lerp(startTop, endAvatarTop, t) - extraScroll;
    const desiredBottom = lerp(startTop + startHeight, cardTop, smoothStep(t, 0, 0.55));
    const w = lerp(startWidth, endAvatarSize, smoothStep(t, 0, 0.9));
    const h = Math.max(endAvatarSize, desiredBottom - top);
    const left = (drawerDims.width - w) / 2;
    const maxRadius = Math.min(w, h) / 2;
    const radius = Math.round(lerp(startRadius, maxRadius, smoothStep(t, 0, 0.92)));

    heroBox.style.top = `${top}px`;
    heroBox.style.left = `${left}px`;
    heroBox.style.width = `${w}px`;
    heroBox.style.height = `${h}px`;
    heroBox.style.borderRadius = `${radius}px`;
    heroBox.style.boxShadow =
      t > 0.2
        ? `0 10px 25px -5px rgba(0, 0, 0, ${0.14 * smoothStep(t, 0.2, 1)})`
        : "0 4px 20px -4px rgba(0, 0, 0, 0.08)";

    morphMediaRef.current?.setProgress(t, startWidth / startHeight);
  }, [
    drawerDims.width,
    endAvatarSize,
    endAvatarTop,
    heroSpacerHeight,
    morphDist,
    startHeight,
    startRadius,
    startTop,
    startWidth,
  ]);

  // Measure drawer container (and scrollport clientWidth) and respond to resizes
  useLayoutEffect(() => {
    if (!isOpen) return;
    const el = asideRef.current;
    if (!el) return;

    const measure = () => {
      const rect = el.getBoundingClientRect();
      const scrollerW = scrollRef.current?.clientWidth || 0;
      const effectiveW = scrollerW > 0 ? scrollerW : rect.width;
      const avatarSize = window.innerWidth >= 640 ? 128 : 112;
      if (effectiveW > 0 && rect.height > 0) {
        setDrawerDims((prev) =>
          Math.abs(prev.width - effectiveW) < 1 &&
          Math.abs(prev.height - rect.height) < 1 &&
          prev.endAvatarSize === avatarSize
            ? prev
            : { width: effectiveW, height: rect.height, endAvatarSize: avatarSize }
        );
      }
    };

    measure();
    window.addEventListener("resize", measure);
    if (typeof ResizeObserver === "undefined") {
      return () => window.removeEventListener("resize", measure);
    }
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    if (scrollRef.current) ro.observe(scrollRef.current);
    return () => {
      ro.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [isOpen]);

  // Reset scroll ONLY when drawer opens or contact changes
  useEffect(() => {
    if (!isOpen) return;
    if (scrollRef.current) {
      scrollRef.current.scrollTop = 0;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, contact?.id]);

  useLayoutEffect(() => {
    if (!isOpen) return;
    applyMorph();
  }, [isOpen, applyMorph]);

  useEffect(() => {
    return () => {
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
    };
  }, []);

  const handleScroll = useCallback(() => {
    if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
    rafRef.current = requestAnimationFrame(() => {
      rafRef.current = null;
      applyMorph();
    });
  }, [applyMorph]);

  if (!isOpen || !contact) return null;

  const activePresence = presence || contact.presence;
  const isOnline = activePresence?.isOnline;
  const lastSeenText = formatLastSeen(activePresence?.lastSeenAt);

  // Parse interests if array or JSON string
  let interestTags: string[] = [];
  if (Array.isArray(contact.interests)) {
    interestTags = contact.interests;
  } else if (typeof contact.interests === "string") {
    try {
      const parsed = JSON.parse(contact.interests);
      if (Array.isArray(parsed)) interestTags = parsed;
    } catch {
      interestTags = contact.interests.split(",").map((s) => s.trim()).filter(Boolean);
    }
  }

  const handleClearChatConfirm = async () => {
    if (!confirm(`Are you sure you want to clear all messages with ${contact.displayName}? This action cannot be undone.`)) {
      return;
    }

    try {
      setIsDeletingChat(true);
      const res = await fetch(`/api/chats/${conversationId}`, {
        method: "DELETE",
      });

      if (res.ok) {
        if (onClearChat) {
          onClearChat();
        }
        onClose();
      } else {
        alert("Failed to clear chat. Please try again.");
      }
    } catch (err) {
      console.error("Error clearing chat:", err);
      alert("Error clearing chat.");
    } finally {
      setIsDeletingChat(false);
    }
  };

  const handleBlockConfirm = () => {
    if (onBlockUser) {
      onBlockUser(contact.id, contact.displayName);
    } else {
      if (confirm(`Are you sure you want to block ${contact.displayName}?`)) {
        fetch("/api/safety/block", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ blockedId: contact.id }),
        })
          .then((res) => {
            if (res.ok) {
              alert(`${contact.displayName} has been blocked.`);
              router.push("/chats");
            }
          })
          .catch(console.error);
      }
    }
  };

  const handleReportClick = () => {
    if (onOpenReport) {
      onOpenReport({ id: contact.id, name: contact.displayName });
    }
  };

  const handleDeleteChatConfirm = async () => {
    if (
      !confirm(
        `Are you sure you want to delete this chat with ${contact.displayName}? This will remove the chat and all its messages.`
      )
    ) {
      return;
    }

    try {
      setIsDeletingConversation(true);
      const res = await fetch(`/api/chats/${conversationId}?mode=delete`, {
        method: "DELETE",
      });

      if (res.ok) {
        try {
          const cached = sessionStorage.getItem("travally_chats_inbox_cache");
          if (cached) {
            const parsed = JSON.parse(cached);
            if (Array.isArray(parsed)) {
              sessionStorage.setItem(
                "travally_chats_inbox_cache",
                JSON.stringify(parsed.filter((c: any) => c.id !== conversationId))
              );
            }
          }
        } catch {}
        onClose();
        router.push("/chats");
      } else {
        alert("Failed to delete chat. Please try again.");
      }
    } catch (err) {
      console.error("Error deleting chat:", err);
      alert("Error deleting chat.");
    } finally {
      setIsDeletingConversation(false);
    }
  };

  return (
    <>
      <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex justify-end animate-fade-in select-none">
        {/* Backdrop click to dismiss */}
        <div className="absolute inset-0" onClick={onClose} />

        <aside
          ref={asideRef}
          className="relative z-10 w-full max-w-md h-full bg-white dark:bg-[#121c17] border-l border-slate-200 dark:border-emerald-950/70 shadow-2xl flex flex-col overflow-hidden animate-slide-left"
        >
          {/* Top Bar Header */}
          <div className="absolute top-0 left-0 right-0 h-[57px] z-30 px-4 flex items-center justify-between bg-white dark:bg-[#121c17] border-b border-slate-200/80 dark:border-emerald-950/70">
            <div className="relative z-10 flex items-center gap-2.5">
              <button
                type="button"
                onClick={onClose}
                className="p-1.5 -ml-1 rounded-full transition cursor-pointer text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-[#18241f]"
                title="Back"
              >
                <ArrowLeft className="w-5 h-5" />
              </button>
              <h2 className="text-base font-extrabold text-slate-900 dark:text-white tracking-tight">
                Contact info
              </h2>
            </div>
          </div>

          {/* Scrollable Body */}
          <div
            ref={scrollRef}
            onScroll={handleScroll}
            className="relative z-10 flex-1 overflow-y-auto overflow-x-hidden"
          >
            {/* Zero-height sticky anchor inside scroll container so photo shrinks on all 4 sides and still scrolls smoothly with finger/wheel */}
            <div className="sticky top-0 left-0 right-0 h-0 z-20 overflow-visible pointer-events-none">
              <div
                ref={heroBoxRef}
                onClick={() => {
                  if (contact.avatarUrl) setIsEnlargedPhotoOpen(true);
                }}
                style={{
                  position: "absolute",
                  top: `${startTop}px`,
                  left: `${(drawerDims.width - startWidth) / 2}px`,
                  width: `${startWidth}px`,
                  height: `${startHeight}px`,
                  borderRadius: `${startRadius}px`,
                }}
                className={`overflow-hidden pointer-events-auto ${
                  contact.avatarUrl ? "cursor-pointer" : ""
                }`}
                title={contact.avatarUrl ? "Click to view full photo" : ""}
              >
                <MorphingAvatarLayer
                  ref={morphMediaRef}
                  avatarUrl={contact.avatarUrl}
                  displayName={contact.displayName}
                  minFontPx={30}
                  maxFontPx={72}
                  ringClassName="border-4 border-emerald-500/20 dark:border-emerald-500/30"
                />
              </div>
            </div>

            {/* Static hero spacer */}
            <div
              style={{ height: `${heroSpacerHeight}px` }}
              className="w-full shrink-0 bg-white dark:bg-[#121c17]"
            />

            {/* Details flow below hero photo */}
            <div
              style={{
                minHeight: `${Math.max(0, drawerDims.height - endAvatarBottom + 16)}px`,
              }}
              className="relative z-[25]"
            >
              {/* ── SECTION 1: PROFILE HERO DETAILS & PRESENCE ── */}
              <div className="relative px-6 pt-3.5 pb-6 text-center flex flex-col items-center bg-white dark:bg-[#121c17] border-b border-slate-200/60 dark:border-emerald-950/50">
                <div className="relative z-10 w-full flex flex-col items-center">
                  {/* Contact Name & Verified Badge */}
                  <div className="flex items-center justify-center gap-1.5 min-w-0 max-w-full">
                    <h3 className="text-lg sm:text-xl font-black truncate text-slate-900 dark:text-white">
                      {contact.displayName}
                    </h3>
                    {contact.isVerified && (
                      <span title="Verified Member">
                        <ShieldCheck className="w-5 h-5 shrink-0 text-emerald-500" />
                      </span>
                    )}
                  </div>

                  {/* Online / Last Seen Status Pill */}
                  <div className="mt-1.5 flex items-center gap-2 text-xs">
                    {isOnline ? (
                      <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full font-bold bg-emerald-50 dark:bg-emerald-950/60 border border-emerald-300/80 dark:border-emerald-800/80 text-emerald-700 dark:text-emerald-300">
                        <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse" />
                        Active now
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full font-medium bg-slate-100 dark:bg-[#18241f] border border-slate-200 dark:border-emerald-950 text-slate-600 dark:text-slate-400">
                        <span className="w-2 h-2 rounded-full bg-slate-400 dark:bg-slate-600" />
                        {lastSeenText}
                      </span>
                    )}
                  </div>

                  {/* City / Location */}
                  {contact.city && (
                    <div className="flex items-center gap-1 text-xs mt-2 font-medium text-slate-500 dark:text-slate-400">
                      <MapPin className="w-3.5 h-3.5 shrink-0 text-emerald-500" />
                      <span>{contact.city}</span>
                    </div>
                  )}

                  {/* 3 Primary Action Buttons */}
                  <div className="w-full flex flex-col items-center">
                    {/* ── COMPACT CAPSULE ACTION BAR ── */}
                    <div className="grid grid-cols-3 gap-2 w-full mt-4 pt-4 border-t border-slate-100 dark:border-emerald-950/60">
                      {/* Call */}
                      <button
                        type="button"
                        onClick={() => {
                          onClose();
                          if (onStartVoiceCall) onStartVoiceCall();
                        }}
                        className="group flex items-center justify-center gap-1.5 py-2.5 px-3 rounded-full bg-emerald-500/10 dark:bg-emerald-500/15 hover:bg-emerald-500 text-emerald-700 dark:text-emerald-300 hover:text-white border border-emerald-500/25 hover:border-emerald-500 shadow-xs transition-all duration-200 active:scale-95 cursor-pointer"
                        title="Call"
                      >
                        <PhoneCall className="w-4 h-4 shrink-0 transition-transform duration-200 group-hover:scale-110" />
                        <span className="text-xs font-bold tracking-tight">Call</span>
                      </button>

                      {/* View Full Profile */}
                      <Link
                        href={`/profile/${contact.id}?from=/chats/${conversationId}`}
                        className="group flex items-center justify-center gap-1.5 py-2.5 px-3 rounded-full bg-sky-500/10 dark:bg-sky-500/15 hover:bg-sky-500 text-sky-700 dark:text-sky-300 hover:text-white border border-sky-500/25 hover:border-sky-500 shadow-xs transition-all duration-200 active:scale-95 cursor-pointer"
                        title="View Full Profile"
                      >
                        <CircleUserRound className="w-4 h-4 shrink-0 transition-transform duration-200 group-hover:scale-110" />
                        <span className="text-xs font-bold tracking-tight">Profile</span>
                      </Link>

                      {/* Return to Message */}
                      <button
                        type="button"
                        onClick={onClose}
                        className="group flex items-center justify-center gap-1.5 py-2.5 px-3 rounded-full bg-gradient-to-r from-emerald-500 to-teal-600 hover:from-emerald-600 hover:to-teal-700 text-white shadow-sm shadow-emerald-500/20 transition-all duration-200 active:scale-95 cursor-pointer"
                        title="Message"
                      >
                        <MessageCircle className="w-4 h-4 shrink-0 transition-transform duration-200 group-hover:scale-110" />
                        <span className="text-xs font-bold tracking-tight">Message</span>
                      </button>
                    </div>
                  </div>
                </div>
              </div>

              <div className="divide-y divide-slate-200/60 dark:divide-emerald-950/50 bg-[#f8fafc] dark:bg-[#0c1310]">

            {/* ── SECTION 2: ABOUT / BIO & INTERESTS ── */}
            <div className="p-4 sm:p-5 bg-white dark:bg-[#121c17] space-y-4">
              <div>
                <span className="text-[11px] font-black uppercase tracking-wider text-slate-400 dark:text-slate-500 block mb-1.5">
                  About
                </span>
                <p className="text-xs sm:text-sm text-slate-700 dark:text-slate-300 leading-relaxed whitespace-pre-wrap">
                  {contact.bio || "Explorer on Travally. Passionate about real-life connections, adventures and shared stories."}
                </p>
              </div>

              {interestTags.length > 0 && (
                <div>
                  <span className="text-[11px] font-black uppercase tracking-wider text-slate-400 dark:text-slate-500 block mb-2">
                    Interests & Passions
                  </span>
                  <div className="flex flex-wrap gap-1.5">
                    {interestTags.map((tag, idx) => (
                      <span
                        key={idx}
                        className="px-2.5 py-1 rounded-xl text-xs font-medium bg-slate-100 dark:bg-[#18241f] text-slate-700 dark:text-slate-300 border border-slate-200/70 dark:border-emerald-950/70"
                      >
                        {tag}
                      </span>
                    ))}
                  </div>
                </div>
              )}
            </div>

            {/* ── SECTION 3: ENCRYPTION & PRIVACY NOTICE ── */}
            <div className="p-4 sm:p-5 bg-white dark:bg-[#121c17] flex items-start gap-3">
              <div className="p-2 rounded-xl bg-emerald-50 dark:bg-emerald-950/50 text-emerald-600 dark:text-emerald-400 shrink-0">
                <Lock className="w-4 h-4" />
              </div>
              <div className="min-w-0 flex-1">
                <h4 className="text-xs font-bold text-slate-900 dark:text-white">
                  Encryption
                </h4>
                <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed mt-0.5">
                  Messages and calls are end-to-end encrypted. No one outside of this chat, not even Travally, can read or listen to them.
                </p>
              </div>
            </div>

            {/* ── SECTION 4: WHATSAPP-STYLE DANGER ZONE ACTIONS ── */}
            <div className="p-4 sm:p-5 bg-white dark:bg-[#121c17] space-y-2">
              {/* Block Contact */}
              <button
                type="button"
                onClick={handleBlockConfirm}
                className="w-full flex items-center gap-3 px-3.5 py-3 rounded-2xl text-left hover:bg-rose-50 dark:hover:bg-rose-950/40 text-rose-600 dark:text-rose-400 transition cursor-pointer group"
              >
                <div className="w-8 h-8 rounded-xl bg-rose-100 dark:bg-rose-950/60 text-rose-600 dark:text-rose-400 flex items-center justify-center shrink-0 group-hover:scale-105 transition-transform">
                  <Ban className="w-4 h-4" />
                </div>
                <div className="min-w-0 flex-1">
                  <span className="text-xs sm:text-sm font-bold block">
                    Block {contact.displayName}
                  </span>
                  <span className="text-[10px] text-slate-400 dark:text-slate-500 block">
                    Blocked contacts cannot call or message you
                  </span>
                </div>
              </button>

              {/* Report Contact */}
              <button
                type="button"
                onClick={handleReportClick}
                className="w-full flex items-center gap-3 px-3.5 py-3 rounded-2xl text-left hover:bg-amber-50 dark:hover:bg-amber-950/40 text-amber-600 dark:text-amber-400 transition cursor-pointer group"
              >
                <div className="w-8 h-8 rounded-xl bg-amber-100 dark:bg-amber-950/60 text-amber-600 dark:text-amber-400 flex items-center justify-center shrink-0 group-hover:scale-105 transition-transform">
                  <Flag className="w-4 h-4" />
                </div>
                <div className="min-w-0 flex-1">
                  <span className="text-xs sm:text-sm font-bold block">
                    Report {contact.displayName}
                  </span>
                  <span className="text-[10px] text-slate-400 dark:text-slate-500 block">
                    Submit report to Travally safety team
                  </span>
                </div>
              </button>

              {/* Clear Chat */}
              <button
                type="button"
                disabled={isDeletingChat || isDeletingConversation}
                onClick={handleClearChatConfirm}
                className="w-full flex items-center gap-3 px-3.5 py-3 rounded-2xl text-left hover:bg-rose-50 dark:hover:bg-rose-950/40 text-rose-600 dark:text-rose-400 transition cursor-pointer disabled:opacity-50 group"
              >
                <div className="w-8 h-8 rounded-xl bg-rose-100 dark:bg-rose-950/60 text-rose-600 dark:text-rose-400 flex items-center justify-center shrink-0 group-hover:scale-105 transition-transform">
                  {isDeletingChat ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <Trash2 className="w-4 h-4" />
                  )}
                </div>
                <div className="min-w-0 flex-1">
                  <span className="text-xs sm:text-sm font-bold block">
                    Clear chat
                  </span>
                  <span className="text-[10px] text-slate-400 dark:text-slate-500 block">
                    Delete messages from this chat
                  </span>
                </div>
              </button>

              {/* Delete Chat */}
              <button
                type="button"
                disabled={isDeletingChat || isDeletingConversation}
                onClick={handleDeleteChatConfirm}
                className="w-full flex items-center gap-3 px-3.5 py-3 rounded-2xl text-left hover:bg-rose-50 dark:hover:bg-rose-950/40 text-rose-600 dark:text-rose-400 transition cursor-pointer disabled:opacity-50 group"
              >
                <div className="w-8 h-8 rounded-xl bg-rose-100 dark:bg-rose-950/60 text-rose-600 dark:text-rose-400 flex items-center justify-center shrink-0 group-hover:scale-105 transition-transform">
                  {isDeletingConversation ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <Trash2 className="w-4 h-4" />
                  )}
                </div>
                <div className="min-w-0 flex-1">
                  <span className="text-xs sm:text-sm font-bold block">
                    Delete chat
                  </span>
                  <span className="text-[10px] text-slate-400 dark:text-slate-500 block">
                    Permanently delete this chat from your list
                  </span>
                </div>
              </button>
              </div>
              </div>
            </div>
          </div>
        </aside>
      </div>

      {/* Lightbox / Zoom view for contact profile photo */}
      {isEnlargedPhotoOpen && contact.avatarUrl && (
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
            src={contact.avatarUrl}
            alt={contact.displayName}
            className="max-w-full max-h-[90vh] object-contain rounded-2xl shadow-2xl"
          />
        </div>
      )}
    </>
  );
};
