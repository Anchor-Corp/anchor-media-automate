"use client";

import { useEffect, useState } from "react";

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
    fetch(url)
      .then((response) => (response.ok ? response.blob() : Promise.reject(new Error(`HTTP ${response.status}`))))
      .then(
        (blob) =>
          new Promise<string>((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(String(reader.result));
            reader.onerror = () => reject(reader.error);
            reader.readAsDataURL(blob);
          })
      )
      .then((data) => !cancelled && setLoaded({ url, data }))
      .catch(() => !cancelled && setLoaded(null));
    return () => {
      cancelled = true;
    };
  }, [url]);
  return url && loaded?.url === url ? loaded.data : null;
}
