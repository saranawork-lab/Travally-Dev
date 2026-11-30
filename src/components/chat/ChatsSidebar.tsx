"use client";

import React, { useState, useEffect, useRef } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  Users,
  Compass,
  Search,
  PanelLeftClose,
  MessageSquare,
  X,
  Trash2,
  Check,
  Loader2,
} from "lucide-react";
import { formatTimeAgo } from "@/lib/utils";
import { decryptChatMessage, isE2EEMessage } from "@/lib/crypto";
import { getTripImage, getActivityImage } from "@/lib/images";

interface ChatsSidebarProps {
  activeConversationId: string;
  isCollapsed: boolean;
  onToggleCollapse: () => void;
  isMobileDrawerOpen?: boolean;
  onCloseMobileDrawer?: () => void;
}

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

let cachedSidebarConversations: any[] | null = null;

export const ChatsSidebar: React.FC<ChatsSidebarProps> = ({
  activeConversationId,
  isCollapsed,
  onToggleCollapse,
  isMobileDrawerOpen = false,
  onCloseMobileDrawer,
}) => {
  const router = useRouter();
  const [conversations, setConversations] = useState<any[]>([]);
  const [filterType, setFilterType] = useState<"ALL" | "ACTIVITY" | "TRAVEL">("ALL");
  const [search, setSearch] = useState("");
  const [loading, setLoading] = useState<boolean>(true);
  const [mounted, setMounted] = useState<boolean>(false);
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
          cachedSidebarConversations = updated;
          try {
            sessionStorage.setItem("travally_chats_inbox_cache", JSON.stringify(updated));
          } catch {}
          return updated;
        });
        if (deletedIds.has(activeConversationId)) {
          router.push("/chats");
        }
      }
      setSelectedChatIds(new Set());
    } catch (err) {
      console.error("ChatsSidebar delete selected error:", err);
      alert("Failed to delete selected chats.");
    } finally {
      setIsDeletingSelected(false);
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
        cachedSidebarConversations = decryptedList;
        try {
          sessionStorage.setItem("travally_chats_inbox_cache", JSON.stringify(decryptedList));
        } catch {}
      }
    } catch (e) {
      console.error("ChatsSidebar fetch error:", e);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    setMounted(true);
    // Instant cache hydration on client mount
    if (cachedSidebarConversations && cachedSidebarConversations.length > 0) {
      setConversations(cachedSidebarConversations);
      setLoading(false);
    } else {
      try {
        const cached = sessionStorage.getItem("travally_chats_inbox_cache");
        if (cached) {
          const parsed = JSON.parse(cached);
          if (Array.isArray(parsed) && parsed.length > 0) {
            cachedSidebarConversations = parsed;
            setConversations(parsed);
            setLoading(false);
          }
        }
      } catch {}
    }

    fetchChats();
    const interval = setInterval(() => {
      if (typeof document !== "undefined" && document.hidden) return;
      fetchChats();
    }, 10000);
    return () => clearInterval(interval);
  }, []);

  const filtered = conversations.filter((c) => {
    if (filterType !== "ALL" && c.type !== filterType) return false;
    if (search.trim()) {
      const q = search.toLowerCase();
      const title = (c.title || "").toLowerCase();
      const targetTitle = (c.activity?.title || c.travelPlan?.destination || "").toLowerCase();
      return title.includes(q) || targetTitle.includes(q);
    }
    return true;
  });

  // Sidebar content component (used for both desktop sidebar and mobile overlay drawer)
  const sidebarContent = (
    <div className="flex flex-col h-full bg-white dark:bg-[#0e1511] border-r border-slate-200/80 dark:border-emerald-950/70 select-none">
      {/* Header */}
      <div className="p-3.5 border-b border-slate-200/70 dark:border-emerald-950/60 flex items-center justify-between shrink-0">
        <div className="flex items-center gap-2">
          <Link
            href="/chats"
            className="text-base font-extrabold text-slate-900 dark:text-white hover:text-emerald-600 transition tracking-tight"
          >
            Chats
          </Link>
          {mounted && conversations.length > 0 && (
            <span
              className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border border-emerald-500/20"
            >
              {conversations.length}
            </span>
          )}
        </div>

        <div className="flex items-center gap-1">
          {/* Collapse sidebar button (desktop/tablet) */}
          <button
            type="button"
            onClick={onToggleCollapse}
            className="w-8 h-8 rounded-full flex items-center justify-center text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-[#18241f] transition"
            title="Collapse sidebar"
            aria-label="Collapse sidebar"
          >
            <PanelLeftClose className="w-4 h-4" />
          </button>

          {/* Close mobile drawer button */}
          {onCloseMobileDrawer && (
            <button
              type="button"
              onClick={onCloseMobileDrawer}
              className="md:hidden w-8 h-8 rounded-full flex items-center justify-center text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-[#18241f] transition"
              aria-label="Close drawer"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>
      </div>

      {/* Search Input & Filter */}
      <div className="p-3 pb-2 shrink-0 flex items-center gap-2">
        <div className="relative flex-1">
          <Search className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
          <input
            type="text"
            placeholder="Search chats..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="w-full pl-8 pr-3 py-1.5 rounded-xl bg-slate-50 dark:bg-[#141d18] border border-slate-200 dark:border-emerald-950/70 text-xs text-slate-900 dark:text-white placeholder-slate-400 focus:outline-none focus:ring-1 focus:ring-emerald-500 shadow-2xs"
          />
        </div>
        <button
          type="button"
          onClick={() => setFilterType(filterType === "ALL" ? "ACTIVITY" : filterType === "ACTIVITY" ? "TRAVEL" : "ALL")}
          className="w-8 h-8 rounded-xl flex items-center justify-center bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 transition shrink-0"
          title={`Filter: ${filterType}`}
        >
          {filterType === "ALL" && <MessageSquare className="w-4 h-4 text-slate-500" />}
          {filterType === "ACTIVITY" && <Users className="w-4 h-4 text-emerald-500" />}
          {filterType === "TRAVEL" && <Compass className="w-4 h-4 text-amber-500" />}
        </button>
      </div>


      {/* Selection Action Bar */}
      {isSelectionMode && (
        <div className="px-3 py-2 bg-emerald-50 dark:bg-emerald-950/40 border-b border-emerald-200 dark:border-emerald-800/60 flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setSelectedChatIds(new Set())}
              className="p-1 rounded-full hover:bg-emerald-100 dark:hover:bg-emerald-900/50 text-slate-600 dark:text-slate-300 transition cursor-pointer"
              title="Cancel selection"
            >
              <X className="w-3.5 h-3.5" />
            </button>
            <span className="text-xs font-bold text-emerald-900 dark:text-emerald-200">
              {selectedChatIds.size} selected
            </span>
          </div>
          <button
            type="button"
            disabled={isDeletingSelected}
            onClick={handleDeleteSelected}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-bold bg-rose-600 hover:bg-rose-700 text-white transition disabled:opacity-50 cursor-pointer"
          >
            {isDeletingSelected ? (
              <Loader2 className="w-3 h-3 animate-spin" />
            ) : (
              <Trash2 className="w-3 h-3" />
            )}
            <span>Delete</span>
          </button>
        </div>
      )}

      {/* Conversations List */}
      <div className="flex-1 overflow-y-auto p-2 space-y-1 scrollbar-thin">
        {loading ? (
          <div className="space-y-1.5 p-1">
            {[1, 2, 3, 4].map((i) => (
              <div
                key={i}
                className="animate-pulse flex items-center gap-2.5 p-2 rounded-xl bg-slate-100 dark:bg-[#131c18]"
              >
                <div className="w-8 h-8 bg-slate-200 dark:bg-slate-800 rounded-full shrink-0" />
                <div className="flex-1 space-y-1.5">
                  <div className="h-3 bg-slate-200 dark:bg-slate-800 rounded w-2/3" />
                  <div className="h-2.5 bg-slate-200 dark:bg-slate-800 rounded w-1/2" />
                </div>
              </div>
            ))}
          </div>
        ) : filtered.length === 0 ? (
          <div className="py-12 text-center text-xs text-slate-400 px-4">
            <MessageSquare className="w-8 h-8 text-slate-300 dark:text-slate-700 mx-auto mb-2" />
            <p className="font-semibold text-slate-600 dark:text-slate-300">No chats found</p>
            <p className="text-[11px] mt-0.5">Explore activities or trips to join new groups.</p>
          </div>
        ) : (
          filtered.map((conv) => {
            const isActive = conv.id === activeConversationId;
            const isDirect = conv.type === "DIRECT" || Boolean(conv.otherUser);
            const isActivity = conv.type === "ACTIVITY";
            const displayTitle = conv.otherUser?.displayName || conv.title;
            const avatarUrl = conv.otherUser?.avatarUrl;
            const lastMsg = conv.messages && conv.messages.length > 0 ? conv.messages[0] : null;
            const senderDisplayName =
              lastMsg?.sender?.profile?.displayName || lastMsg?.sender?.email?.split("@")[0];
            const snippet = parseLastMessageSnippet(lastMsg?.content);
            const timeAgo = lastMsg ? formatTimeAgo(lastMsg.createdAt) : formatTimeAgo(conv.updatedAt);
            const groupImageUrl =
              conv.activity?.imageUrl ||
              conv.travelPlan?.imageUrl ||
              (conv.travelPlan ? getTripImage(conv.travelPlan) : conv.activity ? getActivityImage(conv.activity) : null);

            const cardBg = isDirect
              ? isActive
                ? "bg-slate-100 dark:bg-slate-800/80 border-slate-300 dark:border-slate-700 shadow-xs"
                : "bg-white dark:bg-[#111815] border-slate-200/70 dark:border-slate-800/50 hover:bg-slate-50 dark:hover:bg-[#15201b]"
              : isActivity
              ? isActive
                ? "bg-emerald-100/90 dark:bg-emerald-950/60 border-emerald-400 dark:border-emerald-700 shadow-xs"
                : "bg-emerald-50/75 dark:bg-emerald-950/25 border-emerald-200/70 dark:border-emerald-900/40 hover:bg-emerald-100/70 dark:hover:bg-emerald-950/40 hover:border-emerald-300"
              : isActive
              ? "bg-orange-100/90 dark:bg-orange-950/60 border-orange-400 dark:border-orange-700 shadow-xs"
              : "bg-orange-50/75 dark:bg-orange-950/25 border-orange-200/70 dark:border-orange-900/40 hover:bg-orange-100/70 dark:hover:bg-orange-950/40 hover:border-orange-300";

            const isSelected = selectedChatIds.has(conv.id);

            return (
              <button
                key={conv.id}
                type="button"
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
                onClick={() => {
                  if (didLongPressRef.current) {
                    didLongPressRef.current = false;
                    return;
                  }
                  if (isSelectionMode) {
                    toggleSelectChat(conv.id);
                    return;
                  }
                  if (conv.id !== activeConversationId) {
                    router.push(`/chats/${conv.id}`);
                  }
                  if (onCloseMobileDrawer) {
                    onCloseMobileDrawer();
                  }
                }}
                className={`w-full text-left p-2.5 rounded-2xl transition-all flex items-center gap-2.5 border select-none ${
                  isSelected
                    ? "bg-emerald-50 dark:bg-emerald-950/50 border-emerald-500 dark:border-emerald-500 ring-2 ring-emerald-500/20"
                    : cardBg
                }`}
              >
                {isSelectionMode && (
                  <div
                    className={`w-4 h-4 rounded-full flex items-center justify-center shrink-0 border transition-colors ${
                      isSelected
                        ? "bg-emerald-600 border-emerald-600 text-white"
                        : "border-slate-300 dark:border-slate-600 bg-white dark:bg-[#111815]"
                    }`}
                  >
                    {isSelected && <Check className="w-2.5 h-2.5 stroke-[3]" />}
                  </div>
                )}
                {/* Room Avatar */}
                {isDirect ? (
                  <div className="w-8 h-8 rounded-full overflow-hidden shrink-0 border border-slate-200 dark:border-slate-700 bg-gradient-to-tr from-emerald-500 to-teal-400 flex items-center justify-center text-white text-xs font-black shadow-xs">
                    {avatarUrl ? (
                      <img src={avatarUrl} alt={displayTitle} className="w-full h-full object-cover" />
                    ) : (
                      <span>{displayTitle.charAt(0).toUpperCase()}</span>
                    )}
                  </div>
                ) : groupImageUrl ? (
                  <img
                    src={groupImageUrl}
                    alt={displayTitle}
                    className="w-8 h-8 rounded-full object-cover shrink-0 border border-slate-200 dark:border-slate-700 shadow-xs"
                  />
                ) : (
                  <div
                    className={`w-8 h-8 rounded-full flex items-center justify-center shrink-0 border shadow-xs ${
                      isActivity
                        ? "bg-emerald-500 text-white border-emerald-400/60"
                        : "bg-orange-500 text-white border-orange-400/60"
                    }`}
                  >
                    {isActivity ? <Users className="w-3.5 h-3.5" /> : <Compass className="w-3.5 h-3.5" />}
                  </div>
                )}

                {/* Content */}
                <div className="flex-1 min-w-0 text-left">
                  <div className="flex items-center justify-between gap-1 mb-0.5">
                    <span
                      className={`text-xs font-bold truncate ${
                        isActive
                          ? isDirect
                            ? "text-slate-900 dark:text-white"
                            : isActivity
                            ? "text-emerald-800 dark:text-emerald-200"
                            : "text-orange-800 dark:text-orange-200"
                          : "text-slate-800 dark:text-slate-200"
                      }`}
                    >
                      {displayTitle}
                    </span>
                    <span className="text-[10px] text-slate-400 dark:text-slate-500 shrink-0">
                      {timeAgo}
                    </span>
                  </div>

                  <div className="flex items-center justify-between gap-1 text-[11px] text-slate-500 dark:text-slate-400 min-w-0">
                    <span className={`truncate ${conv.unreadCount > 0 ? "font-medium" : ""}`}>
                      {!isDirect && senderDisplayName ? `${senderDisplayName}: ` : ""}
                      {snippet}
                    </span>
                    {conv.unreadCount > 0 && (
                      <span className="px-1.5 py-0.2 rounded-full text-[9px] font-black bg-emerald-600 text-white min-w-[16px] h-4 inline-flex items-center justify-center shrink-0 shadow-xs">
                        {conv.unreadCount > 99 ? "99+" : conv.unreadCount}
                      </span>
                    )}
                  </div>
                </div>
              </button>
            );
          })
        )}
      </div>
    </div>
  );

  return (
    <>
      {/* Desktop / Laptop / Tablet Side-by-Side Sidebar */}
      <aside
        className={`hidden md:block h-full transition-all duration-300 ease-in-out shrink-0 overflow-hidden ${
          isCollapsed ? "w-0 border-none" : "w-72 lg:w-80"
        }`}
      >
        <div className="w-72 lg:w-80 h-full">{sidebarContent}</div>
      </aside>

      {/* Mobile Drawer (When toggled open on mobile) */}
      {isMobileDrawerOpen && (
        <div className="fixed inset-0 z-50 md:hidden flex">
          <div
            onClick={onCloseMobileDrawer}
            className="fixed inset-0 bg-slate-900/60 dark:bg-black/80 backdrop-blur-xs transition-opacity animate-fade-in"
          />
          <div className="relative w-4/5 max-w-sm h-full z-10 shadow-2xl animate-slide-right">
            {sidebarContent}
          </div>
        </div>
      )}
    </>
  );
};
