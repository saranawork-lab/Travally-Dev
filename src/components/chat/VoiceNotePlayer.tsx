"use client";

import React, { useState, useEffect, useRef } from "react";
import { Play, Pause, Mic } from "lucide-react";

interface VoiceNotePlayerProps {
  audioUrl: string;
  duration?: number;
  waveform?: number[];
  isMe?: boolean;
  isTravel?: boolean;
  avatarUrl?: string | null;
  footerRight?: React.ReactNode;
}

export function VoiceNotePlayer({
  audioUrl,
  duration: initialDuration,
  waveform,
  isMe = false,
  isTravel = false,
  avatarUrl,
  footerRight,
}: VoiceNotePlayerProps) {
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [totalDuration, setTotalDuration] = useState(initialDuration || 0);
  const [playbackRate, setPlaybackRate] = useState<1 | 1.5 | 2>(1);
  const [hasError, setHasError] = useState(false);
  const audioRef = useRef<HTMLAudioElement | null>(null);

  // Default pleasant waveform if no sampled waveform was attached
  const defaultWaveform = [
    25, 45, 60, 35, 80, 65, 40, 90, 75, 50, 85, 95, 60, 45, 75, 55, 35, 65,
    80, 50, 30, 60, 45, 25,
  ];
  const rawBars = waveform && waveform.length >= 4 ? waveform : defaultWaveform;
  const bars =
    rawBars.length === 24
      ? rawBars
      : Array.from({ length: 24 }, (_, idx) => {
        const srcIdx = Math.min(
          rawBars.length - 1,
          Math.floor((idx / 24) * rawBars.length)
        );
        return rawBars[srcIdx];
      });

  useEffect(() => {
    if (!audioUrl) {
      setHasError(true);
      return;
    }

    setHasError(false);
    let audio: HTMLAudioElement;
    try {
      audio = new Audio(audioUrl);
    } catch {
      setHasError(true);
      return;
    }

    audio.preload = "metadata";
    audioRef.current = audio;

    audio.onloadedmetadata = () => {
      if (
        audio.duration &&
        !isNaN(audio.duration) &&
        isFinite(audio.duration)
      ) {
        setTotalDuration(audio.duration);
      }
      setHasError(false);
    };

    audio.ontimeupdate = () => {
      setCurrentTime(audio.currentTime);
    };

    audio.onended = () => {
      setIsPlaying(false);
      setCurrentTime(0);
    };

    audio.onerror = () => {
      setIsPlaying(false);
      setHasError(true);
    };

    return () => {
      audio.pause();
      audio.src = "";
    };
  }, [audioUrl]);

  const togglePlay = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (hasError || !audioRef.current) return;
    if (isPlaying) {
      audioRef.current.pause();
      setIsPlaying(false);
    } else {
      audioRef.current.playbackRate = playbackRate;
      if (audioRef.current.ended || audioRef.current.currentTime >= (totalDuration || 1)) {
        audioRef.current.currentTime = 0;
      }
      audioRef.current
        .play()
        .then(() => {
          setIsPlaying(true);
          setHasError(false);
        })
        .catch(() => {
          setIsPlaying(false);
          setHasError(true);
        });
    }
  };

  const handleSeek = (index: number) => {
    if (!audioRef.current || !totalDuration) return;
    const seekTime = (index / bars.length) * totalDuration;
    audioRef.current.currentTime = seekTime;
    setCurrentTime(seekTime);
  };

  const toggleSpeed = (e: React.MouseEvent) => {
    e.stopPropagation();
    const nextSpeed: 1 | 1.5 | 2 =
      playbackRate === 1 ? 1.5 : playbackRate === 1.5 ? 2 : 1;
    setPlaybackRate(nextSpeed);
    if (audioRef.current) {
      audioRef.current.playbackRate = nextSpeed;
    }
  };

  const formatTime = (secs: number) => {
    const valid = isNaN(secs) || !isFinite(secs) ? 0 : Math.max(0, secs);
    const m = Math.floor(valid / 60);
    const s = Math.floor(valid % 60);
    return `${m}:${s < 10 ? "0" : ""}${s}`;
  };

  const progressFraction =
    totalDuration > 0 ? Math.min(1, currentTime / totalDuration) : 0;

  return (
    <div className="flex items-center gap-2 py-0.5 px-0.5 w-[210px] sm:w-[225px] select-none">
      {/* Play/Pause Button */}
      <button
        type="button"
        onClick={togglePlay}
        disabled={hasError}
        className={`relative overflow-hidden w-8 h-8 rounded-full flex items-center justify-center shrink-0 shadow-sm active:scale-95 transition-all ${hasError
          ? "bg-slate-400 dark:bg-slate-600 text-white cursor-not-allowed opacity-60"
          : avatarUrl
            ? "text-white cursor-pointer border border-black/10 dark:border-white/15"
            : isMe
              ? isTravel
                ? "bg-orange-500 hover:bg-orange-600 text-white cursor-pointer"
                : "bg-emerald-600 hover:bg-emerald-700 text-white cursor-pointer"
              : "bg-emerald-600 hover:bg-emerald-700 text-white cursor-pointer"
          }`}
        title={hasError ? "Audio unavailable" : isPlaying ? "Pause" : "Play voice note"}
      >
        {avatarUrl && !hasError && (
          <>
            <img
              src={avatarUrl}
              alt=""
              className="absolute inset-0 w-full h-full object-cover"
            />
            <span className="absolute inset-0 bg-black/35 hover:bg-black/45 transition-colors" />
          </>
        )}
        <span className="relative z-10 flex items-center justify-center drop-shadow-xs">
          {isPlaying ? (
            <Pause className="w-3.5 h-3.5 fill-current" />
          ) : (
            <Play className="w-3.5 h-3.5 ml-0.5 fill-current" />
          )}
        </span>
      </button>

      {/* Waveform & Scrubber */}
      <div className="flex-1 min-w-0 flex flex-col justify-center">
        {/* Waveform Bars + Duration Secs beside rhythm */}
        <div className="flex items-center gap-1.5">
          <div
            className="flex-1 min-w-0 flex items-center justify-between gap-[2px] h-6 cursor-pointer py-0.5 overflow-hidden"
            title="Tap to seek"
          >
            {bars.map((heightPercent, idx) => {
              const barFraction = (idx + 1) / bars.length;
              const isPlayed = progressFraction >= barFraction;
              const heightPx = Math.max(
                3,
                Math.min(20, Math.round((heightPercent / 100) * 20))
              );

              return (
                <div
                  key={idx}
                  onClick={(e) => {
                    e.stopPropagation();
                    handleSeek(idx);
                  }}
                  style={{ height: `${heightPx}px` }}
                  className={`w-[3px] shrink-0 rounded-full transition-colors duration-100 ${isPlayed
                    ? isTravel
                      ? "bg-orange-600 dark:bg-orange-400"
                      : "bg-emerald-700 dark:bg-emerald-400"
                    : "bg-slate-300 dark:bg-slate-600/70 hover:bg-slate-400"
                    }`}
                />
              );
            })}
          </div>

          <span className="text-[10px] font-medium text-slate-500 dark:text-slate-400 tabular-nums shrink-0">
            {isPlaying ? formatTime(currentTime) : formatTime(totalDuration)}
          </span>
        </div>

        {/* Speed + Mic on left; Sent Time on right */}
        <div className="flex items-center justify-between gap-2 text-[10.5px] font-medium text-slate-500 dark:text-slate-400 mt-0.5">
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={toggleSpeed}
              className="px-1.5 py-0.5 rounded-full text-[9.5px] font-bold bg-black/5 dark:bg-white/10 hover:bg-black/10 dark:hover:bg-white/15 text-slate-700 dark:text-slate-200 transition cursor-pointer"
              title="Change playback speed"
            >
              {playbackRate}x
            </button>
            <Mic className="w-3 h-3 text-slate-400 opacity-60" />
          </div>

          {footerRight && <div className="shrink-0">{footerRight}</div>}
        </div>
      </div>
    </div>
  );
}
