import { useEffect, useRef } from 'react';

const LETTERS = [...'reflex'];
const REACH = 320;
const REST = { wdth: 125, wght: 760 };
const NEAR = { wdth: 78, wght: 300 };

/**
 * The name, whose letters tighten as the pointer comes near: the long thing made short, by
 * reflex. Uses the font's own width and weight axes.
 */
export function Wordmark() {
  const ref = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (!matchMedia('(hover: hover) and (pointer: fine)').matches) return;
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const letters = [...el.querySelectorAll<HTMLElement>('span')];
    const now = letters.map(() => 0);
    let pointer: { x: number; y: number } | null = null;
    let frame = 0;
    const draw = () => {
      // Read every position before writing any style, so a frame lays out once.
      const goals = letters.map((l) => {
        if (!pointer) return 0;
        const r = l.getBoundingClientRect();
        const d = Math.hypot(
          pointer.x - (r.left + r.width / 2),
          pointer.y - (r.top + r.height / 2),
        );
        return Math.max(0, 1 - d / REACH) ** 1.5;
      });
      let moving = false;
      letters.forEach((l, i) => {
        const next = now[i]! + (goals[i]! - now[i]!) * 0.18;
        if (Math.abs(goals[i]! - next) > 0.002) moving = true;
        now[i] = next;
        l.style.fontStretch = `${REST.wdth + (NEAR.wdth - REST.wdth) * next}%`;
        l.style.fontWeight = `${Math.round(REST.wght + (NEAR.wght - REST.wght) * next)}`;
      });
      frame = moving ? requestAnimationFrame(draw) : 0;
    };
    const wake = () => {
      if (!frame) frame = requestAnimationFrame(draw);
    };
    const move = (e: PointerEvent) => {
      pointer = { x: e.clientX, y: e.clientY };
      wake();
    };
    const leave = () => {
      pointer = null;
      wake();
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerleave', leave);
    return () => {
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerleave', leave);
      cancelAnimationFrame(frame);
    };
  }, []);
  return (
    <p className="wordmark" ref={ref} aria-hidden="true">
      {LETTERS.map((l, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: the letters never change order
        <span key={i}>{l}</span>
      ))}
    </p>
  );
}
