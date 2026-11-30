export default function ProfileLoading() {
  return (
    <div className="w-full min-h-[calc(100vh-56px)] relative animate-pulse bg-slate-200 dark:bg-slate-800/80">
      {/* Overlaid bottom name & key details skeleton */}
      <div className="absolute inset-x-0 bottom-0 h-44 bg-gradient-to-t from-black/45 to-transparent flex items-end">
        <div className="max-w-4xl w-full mx-auto px-4 sm:px-6 lg:px-8 pb-20 md:pb-8 space-y-2.5">
          <div className="h-6 bg-white/40 dark:bg-white/20 rounded w-48" />
          <div className="h-3.5 bg-white/30 dark:bg-white/15 rounded w-36" />
        </div>
      </div>
    </div>
  );
}
