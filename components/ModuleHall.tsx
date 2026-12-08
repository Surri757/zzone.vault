"use client";

import { useEffect, useRef } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { siteModules } from "@/lib/site-modules";
import HallLight, { HALL_BOARD_EVENT } from "@/components/HallLight";

/** 进入灌光的时长：与 HallLight 的 flood（460ms）对齐 */
const BOARD_MS = 460;
/** 客户端路由没接住时的兜底等待：超过仍停在原地，就改用整页跳转 */
const FALLBACK_MS = 1500;

/**
 * 模块大厅 —— 封面的九行续写（B 方案：同构封面目录）。
 * 一行一门：静止 35% 银，hover/聚焦点火到 92% + 金色序号 + 共享光层扫光；
 * 进入时该行被光灌满（hall-board 事件 → HallLight flood）后路由。
 */
export default function ModuleHall() {
  const router = useRouter();
  const boardingRef = useRef(false);
  const timersRef = useRef<number[]>([]);
  const lineRef = useRef<HTMLElement | null>(null);

  function clearTimers() {
    for (const timer of timersRef.current) window.clearTimeout(timer);
    timersRef.current = [];
  }

  /** 解除「登机」锁：还原被点亮的那一行，允许再次点击 */
  function release() {
    boardingRef.current = false;
    clearTimers();
    lineRef.current?.classList.remove("is-boarding");
    lineRef.current = null;
  }

  useEffect(() => {
    const root = document.documentElement;
    root.classList.add("laser-hall");
    return () => {
      root.classList.remove("laser-hall");
      /* 离开前撤掉待触发的跳转：否则 460ms 后会在别的页面上凭空跳进某个模块 */
      clearTimers();
    };
  }, []);

  /* 从往返缓存（bfcache）恢复回来的页面，会带着上一次点击留下的锁与 is-boarding：
     不清掉的话，此后每一行都点不动。 */
  useEffect(() => {
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) release();
    };
    window.addEventListener("pageshow", onPageShow);
    return () => window.removeEventListener("pageshow", onPageShow);
  }, []);

  function board(e: React.MouseEvent<HTMLAnchorElement>, path: string) {
    /* 新标签页 / 下载 / 修饰键点击交给浏览器与 Link 自己处理 */
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    if (boardingRef.current) return;
    boardingRef.current = true;

    const line = e.currentTarget;
    line.classList.add("is-boarding");
    lineRef.current = line;
    window.dispatchEvent(
      new CustomEvent(HALL_BOARD_EVENT, { detail: { rect: line.getBoundingClientRect() } })
    );

    const from = window.location.pathname;
    const push = () => {
      let pushed = false;
      try {
        router.push(path);
        pushed = true;
      } catch {
        /* 客户端路由本身抛错：交给下面的整页跳转 */
      }
      /* 兜底：客户端路由没接住（chunk 404、RSC 请求失败、被缓存恢复打断）就整页跳转，
         绝不让一次失败的点击把整座大厅锁死 */
      timersRef.current.push(
        window.setTimeout(
          () => {
            if (window.location.pathname !== from) return;
            release();
            window.location.assign(path);
          },
          pushed ? FALLBACK_MS : 0
        )
      );
    };

    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      push();
      return;
    }
    timersRef.current.push(window.setTimeout(push, BOARD_MS));
  }

  return (
    <div className="laser-hall">
      <HallLight />
      <div className="hall-inner">
        <Link href="/" className="hall-back">
          <span>←</span>
          <span>返回封面</span>
        </Link>

        <p className="hall-kicker">Ninglo · Vault of Ink</p>
        <h1 className="hall-title">观墨宝阁</h1>
        <p className="hall-sub">一行一门。已点亮的可以进入，其余正待被写。</p>

        <nav className="hall-index" aria-label="模块目录">
          {siteModules.map((m, i) => {
            const live = m.status === "live";
            const delay = { "--d": `${240 + i * 80}ms` } as React.CSSProperties;
            const inner = (
              <>
                <span className="hl-no">BAY {String(i + 1).padStart(2, "0")}</span>
                <span className="hl-name">{m.title}</span>
                <span className="hl-en">{m.subtitle}</span>
                <span className="hl-state" aria-label={live ? "已点亮" : "待点亮"}>
                  {live ? (
                    <>
                      <i>STANDBY</i>
                      <b>LINKED</b>
                    </>
                  ) : (
                    <i>SEALED</i>
                  )}
                </span>
              </>
            );
            return live ? (
              <Link
                key={m.id}
                href={m.path}
                className="hall-line"
                style={delay}
                aria-label={`进入 ${m.title}`}
                onClick={(e) => board(e, m.path)}
              >
                {inner}
              </Link>
            ) : (
              <div key={m.id} className="hall-line is-sealed" style={delay} aria-disabled="true">
                {inner}
              </div>
            );
          })}
        </nav>
      </div>
    </div>
  );
}
