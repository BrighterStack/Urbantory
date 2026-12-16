"use client";

import { usePathname } from "next/navigation";
import { useEffect } from "react";
import { Icon } from "./icons";

// The BrighterStack support chat. The key below is public. The pass that says who is asking is
// minted by /api/support-token for the signed-in person. No pass, no chat.

const SRC = "https://portal.brighterstack.com/embed.js";
const KEY = "pk_998e68c4ef1cd513bc624b83edc92f89";
const TOKEN_URL = "/api/support-token";

declare global {
  interface Window {
    BrighterStackChat?: { open(): void; close(): void; setContext(page: { url: string; title: string }): void };
  }
}

/** Never on the sign-in page or on the pages suppliers open from a link. */
const allowed = (path: string) => path !== "/login" && !/^\/[op]\//.test(path);

/** The address without what follows the "?": searches and messages stay here. */
const tellPage = () => window.BrighterStackChat?.setContext({ url: location.origin + location.pathname, title: document.title });

export function SupportChat() {
  const path = usePathname();
  const show = allowed(path);

  useEffect(() => {
    if (!show) return;
    const root = document.documentElement;
    root.dataset.support = "on"; // globals.css shows the chat button only while this is set
    let stopped = false;
    if (!document.querySelector("script[data-support-chat]")) {
      (async () => {
        const res = await fetch(TOKEN_URL, { cache: "no-store" });
        const token = res.ok ? ((await res.json()) as { token: string | null }).token : null;
        if (stopped || !token || document.querySelector("script[data-support-chat]")) return;
        const s = document.createElement("script");
        s.src = SRC;
        s.dataset.supportChat = "";
        s.dataset.key = KEY;
        s.dataset.token = token;
        s.dataset.tokenUrl = TOKEN_URL;
        s.onload = () => {
          root.dataset.supportReady = "";
          tellPage();
        };
        document.body.appendChild(s);
      })().catch(() => {}); // offline in a walk-in: no chat, nothing else affected
    }
    return () => {
      stopped = true;
      delete root.dataset.support;
      window.BrighterStackChat?.close();
    };
  }, [show]);

  useEffect(() => {
    if (show) tellPage();
  }, [show, path]);

  return null;
}

/** "Support" in the account menu. Hidden by globals.css until the chat has loaded. */
export function SupportMenuItem({ onOpen }: { onOpen?: () => void }) {
  return (
    <button
      type="button"
      onClick={(e) => {
        e.currentTarget.closest("details")?.removeAttribute("open");
        onOpen?.();
        window.BrighterStackChat?.open();
      }}
      className="support-item w-full items-center gap-3 rounded-xl px-3 py-3 text-left hover:bg-black/5 dark:hover:bg-white/10"
    >
      <Icon name="alerts" className="h-5 w-5 text-muted" />
      Support
    </button>
  );
}
