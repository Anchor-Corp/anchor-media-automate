"use client";

import { useEffect, useState } from "react";

/** The bytes behind `url` as a data URL. */
export async function fetchDataUrl(url: string): Promise<string> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const blob = await response.blob();
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

/**
 * The bytes behind `url` as a data URL, or null while loading or when it cannot be fetched. Sample
 * pages are drawn inside sandboxed frames, which load images from an opaque origin; inlining the
 * image makes the preview independent of that (and of cross-origin rules).
 */
export function useDataUrl(url: string | null): string | null {
  const [loaded, setLoaded] = useState<{ url: string; data: string } | null>(null);
  useEffect(() => {
    if (!url) return;
    let cancelled = false;
    fetchDataUrl(url)
      .then((data) => !cancelled && setLoaded({ url, data }))
      .catch(() => !cancelled && setLoaded(null));
    return () => {
      cancelled = true;
    };
  }, [url]);
  return url && loaded?.url === url ? loaded.data : null;
}
