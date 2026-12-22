import { useGSAP } from '@gsap/react';
import gsap from 'gsap';
import { ScrollTrigger } from 'gsap/ScrollTrigger';
import Lenis from 'lenis';
import { type RefObject, useEffect } from 'react';

gsap.registerPlugin(useGSAP, ScrollTrigger);

const MOVES = '(prefers-reduced-motion: no-preference)';

/** Light smoothing for mouse wheels. Touch screens and reduced motion keep the native scroll. */
export function useSmoothScroll() {
  useEffect(() => {
    const mm = gsap.matchMedia();
    mm.add(`${MOVES} and (pointer: fine)`, () => {
      const lenis = new Lenis({ lerp: 0.12, anchors: true });
      lenis.on('scroll', ScrollTrigger.update);
      const tick = (time: number) => lenis.raf(time * 1000);
      gsap.ticker.add(tick);
      gsap.ticker.lagSmoothing(0);
      return () => {
        gsap.ticker.remove(tick);
        lenis.destroy();
      };
    });
    // Fonts change line breaks, which moves where scroll effects start.
    void document.fonts.ready.then(() => ScrollTrigger.refresh());
    return () => mm.revert();
  }, []);
}

/** The wall's columns slide past each other as the hero scrolls away. */
export function useWallMotion(ref: RefObject<HTMLElement | null>) {
  useGSAP(
    () => {
      gsap.matchMedia().add(MOVES, () => {
        const q = gsap.utils.selector(ref);
        const scrollTrigger = {
          trigger: ref.current,
          start: 'top top',
          end: 'bottom top',
          scrub: true,
        };
        q('.wall-col').forEach((col, i) => {
          gsap.to(col, { yPercent: i % 2 ? 9 : -9, ease: 'none', scrollTrigger });
        });
        gsap.to(q('.spin'), { rotation: 70, svgOrigin: '0 0', ease: 'none', scrollTrigger });
      });
    },
    { scope: ref },
  );
}

/** The record turns while you scroll past it, like it is being played. */
export function useRecordMotion(ref: RefObject<HTMLElement | null>) {
  useGSAP(
    () => {
      gsap.matchMedia().add(MOVES, () => {
        gsap.to(gsap.utils.selector(ref)('.spin'), {
          rotation: 160,
          svgOrigin: '0 0',
          ease: 'none',
          scrollTrigger: {
            trigger: ref.current,
            start: 'top bottom',
            end: 'bottom top',
            scrub: 0.3,
          },
        });
      });
    },
    { scope: ref },
  );
}

/** Reflex's bar starts as long as Claude's and collapses to its measured size, once. */
export function useNumbersMotion(ref: RefObject<HTMLElement | null>, share: number) {
  useGSAP(
    () => {
      gsap.matchMedia().add(MOVES, () => {
        const q = gsap.utils.selector(ref);
        gsap.from(q('.bar-reflex'), {
          scaleX: 1 / share,
          duration: 0.9,
          ease: 'expo.inOut',
          scrollTrigger: { trigger: q('.bars')[0], start: 'top 80%', once: true },
        });
      });
    },
    { scope: ref },
  );
}
