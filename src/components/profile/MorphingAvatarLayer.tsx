"use client";

import React, {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
} from "react";

export function clamp(val: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, val));
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

export function smoothStep(t: number, edge0 = 0, edge1 = 1): number {
  const denom = edge1 - edge0;
  const x = clamp(denom === 0 ? 1 : (t - edge0) / denom, 0, 1);
  return x * x * (3 - 2 * x);
}

export interface MorphVisualHandle {
  setProgress: (t: number, stageAspect?: number) => void;
}

interface MorphingAvatarLayerProps {
  avatarUrl?: string | null;
  displayName: string;
  minFontPx?: number;
  maxFontPx?: number;
  ringClassName?: string;
}

/**
 * Renders the profile/contact photo layers inside the morphing container:
 * - At t = 0: shows the photo "as a whole" without unwanted clipping (ambient blur fill + contain when aspect ratios differ, or edge-to-edge cover when closely matched).
 * - As t -> 1: crossfades seamlessly to full-bleed cover and brings in the circular border ring.
 */
export const MorphingAvatarLayer = forwardRef<MorphVisualHandle, MorphingAvatarLayerProps>(
  function MorphingAvatarLayer(
    {
      avatarUrl,
      displayName,
      minFontPx = 28,
      maxFontPx = 88,
      ringClassName = "border-4 border-emerald-500/25 dark:border-emerald-500/35",
    },
    ref
  ) {
    const backdropRef = useRef<HTMLDivElement>(null);
    const blurImgRef = useRef<HTMLImageElement>(null);
    const containImgRef = useRef<HTMLImageElement>(null);
    const coverImgRef = useRef<HTMLImageElement>(null);
    const scrimRef = useRef<HTMLDivElement>(null);
    const ringRef = useRef<HTMLDivElement>(null);
    const monogramRef = useRef<HTMLSpanElement>(null);

    const imgAspectRef = useRef<number>(1);
    const lastTRef = useRef<number>(0);
    const lastStageAspectRef = useRef<number>(1);

    const applyProgress = useCallback(
      (rawT: number, stageAspect?: number) => {
        const t = clamp(rawT, 0, 1);
        lastTRef.current = t;
        if (stageAspect && stageAspect > 0) {
          lastStageAspectRef.current = stageAspect;
        }

        const currentStageAspect = lastStageAspectRef.current || 1;
        const imgAspect = imgAspectRef.current || 1;
        const cropLoss =
          1 - Math.min(imgAspect / currentStageAspect, currentStageAspect / imgAspect);
        const needsContain = cropLoss > 0.35;

        if (avatarUrl) {
          const coverBlend = needsContain ? smoothStep(t, 0.42, 0.88) : 1;
          const containAlpha = needsContain ? 1 - coverBlend : 0;
          const blurAlpha = needsContain ? Math.max(0, 1 - smoothStep(t, 0.35, 0.85)) : 0;

          if (backdropRef.current) {
            backdropRef.current.style.opacity = String(blurAlpha);
          }
          if (blurImgRef.current) {
            blurImgRef.current.style.opacity = String(blurAlpha);
          }
          if (containImgRef.current) {
            containImgRef.current.style.opacity = String(containAlpha);
          }
          if (coverImgRef.current) {
            coverImgRef.current.style.opacity = String(coverBlend);
          }
        } else if (monogramRef.current) {
          monogramRef.current.style.fontSize = `${Math.round(
            lerp(maxFontPx, minFontPx, smoothStep(t, 0, 0.9))
          )}px`;
        }

        if (scrimRef.current) {
          scrimRef.current.style.opacity = String(Math.max(0, 1 - t * 1.8));
        }
        if (ringRef.current) {
          ringRef.current.style.opacity = String(smoothStep(t, 0.55, 1));
        }
      },
      [avatarUrl, maxFontPx, minFontPx]
    );

    useImperativeHandle(
      ref,
      () => ({
        setProgress: applyProgress,
      }),
      [applyProgress]
    );

    const handleImageLoad = useCallback(
      (img: HTMLImageElement | null) => {
        if (img && img.naturalWidth > 0 && img.naturalHeight > 0) {
          imgAspectRef.current = img.naturalWidth / img.naturalHeight;
          applyProgress(lastTRef.current, lastStageAspectRef.current);
        }
      },
      [applyProgress]
    );

    useEffect(() => {
      imgAspectRef.current = 1;
      const img = coverImgRef.current || containImgRef.current;
      if (img && img.complete && img.naturalWidth > 0) {
        imgAspectRef.current = img.naturalWidth / img.naturalHeight;
      }
      applyProgress(lastTRef.current, lastStageAspectRef.current);
    }, [avatarUrl, applyProgress]);

    const initial = (displayName || "U").trim().charAt(0).toUpperCase() || "U";

    return (
      <div className="relative w-full h-full overflow-hidden flex items-center justify-center bg-gradient-to-tr from-emerald-500 to-teal-500 select-none">
        {avatarUrl ? (
          <>
            {/* Dark backdrop for ambient blur letterbox/pillarbox at t = 0 */}
            <div
              ref={backdropRef}
              className="absolute inset-0 bg-slate-950 pointer-events-none"
              style={{ opacity: 0 }}
            />
            {/* Ambient blurred full-bleed copy so hero fills whole screen */}
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              ref={blurImgRef}
              src={avatarUrl}
              alt=""
              aria-hidden="true"
              className="absolute inset-0 w-full h-full object-cover blur-2xl scale-125 brightness-95 dark:brightness-75 pointer-events-none"
              style={{ opacity: 0 }}
            />
            {/* Whole uncropped photo (active at t = 0 when aspect ratio differs) */}
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              ref={containImgRef}
              src={avatarUrl}
              alt={displayName}
              onLoad={(e) => handleImageLoad(e.currentTarget)}
              className="relative z-10 w-full h-full object-contain pointer-events-none"
              style={{ opacity: 0 }}
            />
            {/* Edge-to-edge cover photo (always crisp for circle target & matched aspect) */}
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              ref={coverImgRef}
              src={avatarUrl}
              alt={displayName}
              onLoad={(e) => handleImageLoad(e.currentTarget)}
              className="absolute inset-0 z-10 w-full h-full object-cover object-center pointer-events-none"
              style={{ opacity: 1 }}
            />
          </>
        ) : (
          <div className="w-full h-full bg-gradient-to-br from-emerald-500 via-teal-600 to-emerald-700 flex items-center justify-center text-white font-black">
            <span ref={monogramRef} style={{ fontSize: `${maxFontPx}px`, lineHeight: 1 }}>
              {initial}
            </span>
          </div>
        )}

        {/* Bottom edge gradient scrim visible only while expanded */}
        <div
          ref={scrimRef}
          className="absolute inset-x-0 bottom-0 h-20 z-20 bg-gradient-to-t from-black/30 via-black/10 to-transparent pointer-events-none"
          style={{ opacity: 1 }}
        />

        {/* Circular emerald frame border that fades in as shape settles into a circle */}
        <div
          ref={ringRef}
          className={`absolute inset-0 z-30 rounded-full pointer-events-none ${ringClassName}`}
          style={{ opacity: 0 }}
        />
      </div>
    );
  }
);
