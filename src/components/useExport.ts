"use client";

import { useState } from "react";
import { exportCardLink } from "@/app/actions";

// Downloads the card whole: a PDF of everything on it, zipped with every
// attachment from its emails (the same as an agent's export_card).
export function useExport(cardId: string) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const run = async () => {
    setBusy(true);
    setError("");
    const res = await exportCardLink(cardId).catch(() => ({ error: "Couldn't start the export. Try again.", url: undefined }));
    if (res.url) window.location.href = res.url; // a download: the page stays
    else setError(res.error ?? "Couldn't start the export.");
    // The zip is made as it downloads, which can take a while for big files.
    setTimeout(() => setBusy(false), 4000);
  };
  return { busy, error, run };
}
