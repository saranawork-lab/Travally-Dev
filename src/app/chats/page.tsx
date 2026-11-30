"use client";

import React, { useState, useEffect, useRef, Suspense } from "react";
import Link from "next/link";
import { useSearchParams, useRouter } from "next/navigation";
import {
  MessageSquare,
  Users,
  Compass,
  ArrowRight,
  Search,
  ChevronRight,
  Inbox,
  Trash2,
  X,
  Check,
  Loader2,
} from "lucide-react";
import { formatTimeAgo } from "@/lib/utils";
import { useLanguage } from "@/context/LanguageContext";
import { useBadges } from "@/hooks/useBadges";
import { RequestsView } from "@/components/requests/RequestsView";
import { decryptChatMessage, isE2EEMessage } from "@/lib/crypto";
import { getTripImage, getActivityImage } from "@/lib/images";

const parseLastMessageSnippet = (content?: string): string => {
  if (!content) return "No messages yet";
  try {
    const parsed = JSON.parse(content);
    if (parsed.mediaType === "PHOTO") return parsed.text ? `📷 ${parsed.text}` : "📷 Photo";
    if (parsed.mediaType === "AUDIO") return "🎤 Voice message";
    if (parsed.mediaType === "LOCATION") return "📍 Meetup point";
    if (parsed.mediaType === "TRIP") return "🎒 Trip itinerary";
    if (parsed.text) return parsed.text;
    if (parsed.message) return parsed.message;
  } catch {
    // plain text
  }
  if (content.startsWith("{") && (content.includes('"e2ee"') || content.includes('"ciphertext"') || content.includes('"ct"'))) {
    return "New message";
  }
  return content;
};

// Module-level cache for instant 0ms inbox rendering
let cachedInboxConversations: any[] | null = null;

function ChatsContent() {
  const { t } = useLanguage();
  const searchParams = useSearchParams();
  const router = useRouter();
  const { pendingRequestsCount, totalUnreadMessages, unreadChatsCount } = useBadges();

  const initialTab = searchParams.get("tab") === "requests" ? "requests" : "chats";
  const [activeMainTab, setActiveMainTab] = useState<"chats" | "requests">(initialTab);

  const [conversations, setConversations] = useState<any[]>(() => {
    if (cachedInboxConversations && cachedInboxConversations.length > 0) {
      return cachedInboxConversations;
    }
    return [];
  });
  const [search, setSearch] = useState("");
  const [loading, setLoading] = useState<boolean>(() => {
    return !(cachedInboxConversations && cachedInboxConversations.length > 0);
  });
  const [selectedChatIds, setSelectedChatIds] = useState<Set<string>>(new Set());
  const [isDeletingSelected, setIsDeletingSelected] = useState(false);

  const longPressTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const didLongPressRef = useRef(false);
  const pointerStartRef = useRef<{ x: number; y: number } | null>(null);

  const isSelectionMode = selectedChatIds.size > 0;

  const clearLongPress = () => {
    if (longPressTimerRef.current) {
      clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
  };

  const toggleSelectChat = (id: string) => {
    setSelectedChatIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleDeleteSelected = async () => {
    const ids = Array.from(selectedChatIds);
    if (ids.length === 0) return;
    if (
      !confirm(
        `Delete ${ids.length} selected ${ids.length === 1 ? "chat" : "chats"}? This cannot be undone.`
      )
    ) {
      return;
    }

    setIsDeletingSelected(true);
    try {
      const results = await Promise.all(
        ids.map((id) =>
          fetch(`/api/chats/${id}?mode=delete`, { method: "DELETE" }).then((r) => ({
            id,
            ok: r.ok,
          }))
        )
      );
      const deletedIds = new Set(results.filter((r) => r.ok).map((r) => r.id));
      if (deletedIds.size > 0) {
        setConversations((prev) => {
          const updated = prev.filter((c) => !deletedIds.has(c.id));
          cachedInboxConversations = updated;
          try {
            sessionStorage.setItem("travally_chats_inbox_cache", JSON.stringify(updated));
          } catch {}
          return updated;
        });
      }
      setSelectedChatIds(new Set());
    } catch (err) {
      console.error("Error deleting selected chats:", err);
      alert("Failed to delete selected chats.");
    } finally {
      setIsDeletingSelected(false);
    }
  };

  // On mount, hydrate from sessionStorage if module cache is empty
  useEffect(() => {
    if (!cachedInboxConversations || cachedInboxConversations.length === 0) {
      try {
        const cached = sessionStorage.getItem("travally_chats_inbox_cache");
        if (cached) {
          const parsed = JSON.parse(cached);
          if (Array.isArray(parsed) && parsed.length > 0) {
            cachedInboxConversations = parsed;
            setConversations(parsed);
            setLoading(false);
          }
        }
      } catch {}
    }
  }, []);

  useEffect(() => {
    const tabParam = searchParams.get("tab");
    if (tabParam === "requests" && activeMainTab !== "requests") {
      setActiveMainTab("requests");
    } else if (!tabParam && activeMainTab === "requests") {
      // stay or sync
    }
  }, [searchParams]);

  const handleTabSwitch = (tab: "chats" | "requests") => {
    setActiveMainTab(tab);
    if (typeof window !== "undefined") {
      const url = tab === "requests" ? "/chats?tab=requests" : "/chats";
      window.history.replaceState(null, "", url);
    }
  };

  const fetchChats = async () => {
    try {
      const res = await fetch("/api/chats");
      if (res.ok) {
        const data = await res.json();
        const list = data.conversations || [];
        const decryptedList = await Promise.all(
          list.map(async (conv: any) => {
            if (conv.messages && conv.messages[0]?.content && isE2EEMessage(conv.messages[0].content)) {
              try {
                conv.messages[0].content = await decryptChatMessage(conv.messages[0].content, conv.id);
              } catch {}
            }
            return conv;
          })
        );
        setConversations(decryptedList);
        cachedInboxConversations = decryptedList;
        try {
          sessionStorage.setItem("travally_chats_inbox_cache", JSON.stringify(decryptedList));
        } catch {}
      }
    } catch (e) {
      console.error(e);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchChats();
    const interval = setInterval(() => {
      if (typeof document !== "undefined" && document.hidden) return;
      fetchChats();
    }, 15000);
    return () => clearInterval(interval);
  }, []);

  const filtered = conversations.filter((c) => {
    if (search.trim()) {
      const q = search.toLowerCase();
      const title = (c.title || "").toLowerCase();
      const targetTitle = (c.activity?.title || c.travelPlan?.destination || "").toLowerCase();
      return title.includes(q) || targetTitle.includes(q);
    }
    return true;
  });

  const chatBadge = totalUnreadMessages > 0 ? totalUnreadMessages : unreadChatsCount;

  return (
    <div className="min-h-screen bg-[#f8fafc] dark:bg-[#090d0b] text-slate-900 dark:text-slate-100 relative overflow-hidden pb-24 font-sans">
      {/* Background Ambient Glows */}
      <div className="absolute top-[-10%] right-[-10%] w-[50%] h-[50%] bg-emerald-500/10 dark:bg-emerald-500/5 blur-[120px] rounded-full pointer-events-none" />
      <div className="absolute top-[30%] left-[-10%] w-[40%] h-[40%] bg-orange-500/10 dark:bg-orange-500/5 blur-[120px] rounded-full pointer-events-none" />

      <div className="max-w-4xl mx-auto px-3 sm:px-6 lg:px-8 py-6 sm:py-8 relative z-10">
        {/* Main Segmented Switcher: Chats | Requests */}
        <div className="flex items-center justify-between flex-wrap gap-4 mb-6">
          <div className="inline-flex p-1 rounded-2xl bg-slate-200/70 dark:bg-[#141d18] border border-slate-300/60 dark:border-emerald-950/70 shadow-inner">
            <button
              onClick={() => handleTabSwitch("chats")}
              className={`flex items-center gap-2 px-4 sm:px-6 py-2 sm:py-2.5 rounded-xl font-bold text-xs sm:text-sm transition-all ${
                activeMainTab === "chats"
                  ? "bg-white dark:bg-[#0c1310] text-emerald-700 dark:text-emerald-400 shadow-sm border border-slate-200/80 dark:border-emerald-800/60"
                  : "text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white"
              }`}
            >
              <MessageSquare className="w-4 h-4" />
              <span>{t.chatsTitle || "Chats"}</span>
              {chatBadge > 0 && (
                <span className="ml-1 min-w-[18px] h-4.5 px-1.5 rounded-full bg-emerald-500 text-white text-[10px] font-black inline-flex items-center justify-center">
                  {chatBadge}
                </span>
              )}
            </button>

            <button
              onClick={() => handleTabSwitch("requests")}
              className={`flex items-center gap-2 px-4 sm:px-6 py-2 sm:py-2.5 rounded-xl font-bold text-xs sm:text-sm transition-all ${
                activeMainTab === "requests"
                  ? "bg-white dark:bg-[#0c1310] text-orange-600 dark:text-orange-400 shadow-sm border border-slate-200/80 dark:border-emerald-800/60"
                  : "text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white"
              }`}
            >
              <Inbox className="w-4 h-4" />
              <span>{t.requests || "Requests"}</span>
              {pendingRequestsCount > 0 && (
                <span className="ml-1 min-w-[18px] h-4.5 px-1.5 rounded-full bg-orange-500 text-white text-[10px] font-black inline-flex items-center justify-center animate-pulse">
                  {pendingRequestsCount}
                </span>
              )}
            </button>
          </div>

          {/* Search Bar only in Chats tab */}
          {activeMainTab === "chats" && (
            <div className="relative w-full md:w-72">
              <Search className="w-3.5 h-3.5 absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                placeholder={t.searchConversations || "Search conversations..."}
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                className="w-full pl-9 pr-3.5 py-2 rounded-xl bg-white dark:bg-[#16201b] border border-slate-200 dark:border-emerald-950/70 text-xs text-slate-900 dark:text-white placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-emerald-500/25 focus:border-emerald-500 shadow-sm transition"
              />
            </div>
          )}
        </div>

        {/* Content Panel */}
        <div className={activeMainTab === "requests" ? "block" : "hidden"}>
          <RequestsView />
        </div>

        <div className={activeMainTab === "chats" ? "block" : "hidden"}>
          {isSelectionMode && (
            <div className="mb-3 flex items-center justify-between gap-2 px-3.5 py-2.5 rounded-2xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800/60 shadow-xs">
              <div className="flex items-center gap-2.5">
                <button
                  type="button"
                  onClick={() => setSelectedChatIds(new Set())}
                  className="p-1 rounded-full hover:bg-emerald-100 dark:hover:bg-emerald-900/50 text-slate-600 dark:text-slate-300 transition cursor-pointer"
                  title="Cancel selection"
                >
                  <X className="w-4 h-4" />
                </button>
                <span className="text-xs sm:text-sm font-bold text-emerald-900 dark:text-emerald-200">
                  {selectedChatIds.size} selected
                </span>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    if (selectedChatIds.size === filtered.length) {
                      setSelectedChatIds(new Set());
                    } else {
                      setSelectedChatIds(new Set(filtered.map((c) => c.id)));
                    }
                  }}
                  className="px-2.5 py-1.5 rounded-xl text-xs font-semibold text-emerald-700 dark:text-emerald-300 hover:bg-emerald-100 dark:hover:bg-emerald-900/40 transition cursor-pointer"
                >
                  {selectedChatIds.size === filtered.length ? "Deselect all" : "Select all"}
                </button>
                <button
                  type="button"
                  disabled={isDeletingSelected}
                  onClick={handleDeleteSelected}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold bg-rose-600 hover:bg-rose-700 text-white shadow-xs transition disabled:opacity-50 cursor-pointer"
                >
                  {isDeletingSelected ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Trash2 className="w-3.5 h-3.5" />
                  )}
                  <span>Delete</span>
                </button>
              </div>
            </div>
          )}

          {loading && conversations.length === 0 ? (
            <div className="space-y-2">
              {[1, 2, 3].map((i) => (
                <div
                  key={i}
                  className="animate-pulse flex items-center gap-3 p-3.5 rounded-2xl bg-white dark:bg-[#111815] border border-slate-200/80 dark:border-emerald-950/60"
                >
                  <div className="w-10 h-10 bg-slate-200 dark:bg-slate-800 rounded-full shrink-0" />
                  <div className="flex-1 space-y-1.5 min-w-0">
                    <div className="h-3.5 bg-slate-200 dark:bg-slate-800 rounded w-1/3" />
                    <div className="h-3 bg-slate-200 dark:bg-slate-800 rounded w-1/2" />
                  </div>
                </div>
              ))}
            </div>
          ) : filtered.length === 0 ? (
            <div className="text-center py-16 px-4 bg-white dark:bg-[#111815] rounded-3xl border border-slate-200 dark:border-emerald-950/70 shadow-sm">
              <div className="w-12 h-12 bg-emerald-50 dark:bg-emerald-950/40 rounded-2xl flex items-center justify-center mx-auto mb-3">
                <MessageSquare className="w-6 h-6 text-emerald-600 dark:text-emerald-400" />
              </div>
              <h3 className="text-sm font-semibold text-slate-900 dark:text-white mb-1">
                {t.noConversations || "No conversations yet"}
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 max-w-sm mx-auto leading-relaxed mb-4">
                {t.noConversationsDesc || "Start exploring activities or travel plans to message hosts and join groups."}
              </p>
              <Link
                href="/discover"
                className="inline-flex items-center gap-1.5 px-5 py-2.5 rounded-full text-xs font-bold text-emerald-950 dark:text-emerald-200 bg-gradient-to-r from-emerald-100 via-teal-50 to-emerald-100 dark:from-emerald-950/80 dark:to-teal-950/70 hover:from-emerald-200 hover:to-teal-100 border border-emerald-300/80 dark:border-emerald-800/60 shadow-xs transition-all"
              >
                <span>{t.exploreDiscoverFeed || "Explore Feed"}</span>
                <ArrowRight className="w-3.5 h-3.5 text-emerald-700 dark:text-emerald-300" />
              </Link>
            </div>
          ) : (
            <div className="space-y-2">
              {filtered.map((conv) => {
                const isDirect = conv.type === "DIRECT" || Boolean(conv.otherUser);
                const isActivity = conv.type === "ACTIVITY";
                const lastMsg = conv.messages && conv.messages.length > 0 ? conv.messages[0] : null;
                const senderDisplayName = lastMsg?.sender?.profile?.displayName || lastMsg?.sender?.email?.split("@")[0];
                const snippet = parseLastMessageSnippet(lastMsg?.content);
                const timeDisplay = lastMsg ? formatTimeAgo(lastMsg.createdAt) : formatTimeAgo(conv.updatedAt);
                const displayTitle = conv.otherUser?.displayName || conv.title;
                const avatarUrl = conv.otherUser?.avatarUrl;
                const groupImageUrl =
                  conv.activity?.imageUrl ||
                  conv.travelPlan?.imageUrl ||
                  (conv.travelPlan ? getTripImage(conv.travelPlan) : conv.activity ? getActivityImage(conv.activity) : null);

                const unreadCount = typeof conv.unreadCount === "number" ? conv.unreadCount : 0;
                const hasUnread = unreadCount > 0;

                const cardBackground = isDirect
                  ? hasUnread
                    ? "bg-emerald-50/70 dark:bg-[#13221b] border-emerald-300/90 dark:border-emerald-800/80 hover:border-emerald-400 hover:bg-emerald-100/70 dark:hover:bg-[#172b22]"
                    : "bg-white dark:bg-[#111815] border-slate-200/80 dark:border-slate-800/70 hover:border-slate-300 dark:hover:border-slate-700 hover:bg-slate-50/80 dark:hover:bg-[#15201b]"
                  : isActivity
                  ? "bg-emerald-50/75 dark:bg-emerald-950/25 border-emerald-200/80 dark:border-emerald-900/50 hover:bg-emerald-100/70 dark:hover:bg-emerald-950/40 hover:border-emerald-300 dark:hover:border-emerald-800/70"
                  : "bg-orange-50/75 dark:bg-orange-950/25 border-orange-200/80 dark:border-orange-900/50 hover:bg-orange-100/70 dark:hover:bg-orange-950/40 hover:border-orange-300 dark:hover:border-orange-800/70";

                const titleHover = isDirect
                  ? "group-hover:text-slate-900 dark:group-hover:text-white"
                  : isActivity
                  ? "group-hover:text-emerald-700 dark:group-hover:text-emerald-300"
                  : "group-hover:text-orange-700 dark:group-hover:text-orange-300";

                const isSelected = selectedChatIds.has(conv.id);

                return (
                  <Link
                    key={conv.id}
                    href={`/chats/${conv.id}`}
                    onPointerDown={(e) => {
                      if (e.pointerType === "mouse" && e.button !== 0) return;
                      didLongPressRef.current = false;
                      pointerStartRef.current = { x: e.clientX, y: e.clientY };
                      clearLongPress();
                      longPressTimerRef.current = setTimeout(() => {
                        didLongPressRef.current = true;
                        setSelectedChatIds((prev) => {
                          const next = new Set(prev);
                          next.add(conv.id);
                          return next;
                        });
                        if (typeof navigator !== "undefined" && navigator.vibrate) {
                          navigator.vibrate(25);
                        }
                      }, 450);
                    }}
                    onPointerMove={(e) => {
                      if (!pointerStartRef.current) return;
                      const dx = Math.abs(e.clientX - pointerStartRef.current.x);
                      const dy = Math.abs(e.clientY - pointerStartRef.current.y);
                      if (dx > 10 || dy > 10) {
                        clearLongPress();
                      }
                    }}
                    onPointerUp={clearLongPress}
                    onPointerCancel={clearLongPress}
                    onPointerLeave={clearLongPress}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      clearLongPress();
                      setSelectedChatIds((prev) => {
                        const next = new Set(prev);
                        next.add(conv.id);
                        return next;
                      });
                    }}
                    onClick={(e) => {
                      if (didLongPressRef.current) {
                        e.preventDefault();
                        didLongPressRef.current = false;
                        return;
                      }
                      if (isSelectionMode) {
                        e.preventDefault();
                        toggleSelectChat(conv.id);
                      }
                    }}
                    className={`group flex items-center gap-3 px-3.5 py-2.5 rounded-2xl border transition-all shadow-xs select-none ${
                      isSelected
                        ? "bg-emerald-50 dark:bg-emerald-950/50 border-emerald-500 dark:border-emerald-500 ring-2 ring-emerald-500/20"
                        : cardBackground
                    }`}
                  >
                    {isSelectionMode && (
                      <div
                        className={`w-5 h-5 rounded-full flex items-center justify-center shrink-0 border transition-colors ${
                          isSelected
                            ? "bg-emerald-600 border-emerald-600 text-white"
                            : "border-slate-300 dark:border-slate-600 bg-white dark:bg-[#111815]"
                        }`}
                      >
                        {isSelected && <Check className="w-3 h-3 stroke-[3]" />}
                      </div>
                    )}
                    {/* Room Avatar */}
                    {isDirect ? (
                      avatarUrl ? (
                        <img
                          src={avatarUrl}
                          alt={displayTitle}
                          className="w-10 h-10 rounded-full object-cover shrink-0 border border-slate-200 dark:border-slate-700"
                        />
                      ) : (
                        <div className="w-10 h-10 rounded-full bg-gradient-to-tr from-emerald-600 to-teal-500 text-white font-bold text-xs sm:text-sm flex items-center justify-center shrink-0 shadow-xs">
                          {displayTitle.charAt(0).toUpperCase()}
                        </div>
                      )
                    ) : groupImageUrl ? (
                      <img
                        src={groupImageUrl}
                        alt={displayTitle}
                        className="w-10 h-10 rounded-full object-cover shrink-0 border border-slate-200 dark:border-slate-700 shadow-xs"
                      />
                    ) : (
                      <div
                        className={`w-10 h-10 rounded-full flex items-center justify-center shrink-0 text-white shadow-xs ${
                          isActivity ? "bg-emerald-500" : "bg-orange-500"
                        }`}
                      >
                        {isActivity ? <Users className="w-4.5 h-4.5" /> : <Compass className="w-4.5 h-4.5" />}
                      </div>
                    )}

                    {/* Content: Name on top, Snippet below */}
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center justify-between gap-2 mb-0.5">
                        <span className={`font-semibold text-xs sm:text-sm truncate transition-colors ${
                          hasUnread
                            ? "font-bold text-slate-900 dark:text-white"
                            : "text-slate-800 dark:text-slate-100"
                        } ${titleHover}`}>
                          {displayTitle}
                        </span>
                        <div className="flex items-center gap-1.5 shrink-0 text-[11px]">
                          <span className={`whitespace-nowrap ${
                            hasUnread
                              ? "text-emerald-600 dark:text-emerald-400 font-bold"
                              : "text-slate-400 dark:text-slate-500"
                          }`}>
                            {timeDisplay}
                          </span>
                          <ChevronRight className="w-3.5 h-3.5 text-slate-300 dark:text-slate-600 group-hover:text-slate-500 transition-colors" />
                        </div>
                      </div>

                      <div className="flex items-center justify-between gap-2 min-w-0">
                        <p className={`text-xs truncate text-slate-500 dark:text-slate-400 ${
                          hasUnread ? "font-medium" : ""
                        }`}>
                          {!isDirect && senderDisplayName ? `${senderDisplayName}: ` : ""}{snippet}
                        </p>
                        {hasUnread && (
                          <span className="px-1.5 py-0.2 rounded-full text-[10px] font-black bg-emerald-600 dark:bg-emerald-500 text-white min-w-[18px] h-4.5 inline-flex items-center justify-center shrink-0 shadow-xs animate-pulse">
                            {unreadCount > 99 ? "99+" : unreadCount}
                          </span>
                        )}
                      </div>
                    </div>
                  </Link>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

export default function ChatsInboxPage() {
  return (
    <Suspense fallback={<div className="p-8 text-center text-xs text-slate-400">Loading inbox...</div>}>
      <ChatsContent />
    </Suspense>
  );
}
