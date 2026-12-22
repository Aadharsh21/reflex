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
    // Fonts change line breaks, which moves where the pinned scene starts.
    void document.fonts.ready.then(() => ScrollTrigger.refresh());
    return () => mm.revert();
  }, []);
}

/**
 * The page's one big moment: on a wide screen the scene holds still while the two recordings
 * close into one script, which is then checked and run. Elsewhere the four steps simply stack.
 */
export function useSceneMotion(ref: RefObject<HTMLElement | null>) {
  useGSAP(
    () => {
      const root = ref.current;
      if (!root) return;
      const mm = gsap.matchMedia();
      mm.add(`${MOVES} and (min-width: 1024px) and (min-height: 680px)`, () => {
        root.classList.add('pinned');
        const q = gsap.utils.selector(root);
        const beats = q('.beat');
        const [record, compile, verify, run] = q('.figure') as [
          HTMLElement,
          HTMLElement,
          HTMLElement,
          HTMLElement,
        ];
        const show = (i: number) => {
          beats.forEach((b, j) => {
            b.dataset.on = String(i === j);
          });
        };
        gsap.set([compile, verify, run], { autoAlpha: 0 });
        const tl = gsap.timeline({
          defaults: { ease: 'power2.inOut', duration: 1 },
          scrollTrigger: {
            trigger: root,
            start: 'top top',
            end: '+=2800',
            pin: true,
            scrub: 0.4,
            onUpdate: (st) => {
              const t = st.progress * tl.duration();
              show(t < 1.3 ? 0 : t < 3.8 ? 1 : t < 6.2 ? 2 : 3);
            },
          },
        });
        const [left, right] = q('.run');
        tl.to({}, { duration: 0.8 })
          // The two runs close on each other and the script opens from the seam.
          .to(left!, { xPercent: 52 }, 0.8)
          .to(right!, { xPercent: -52 }, 0.8)
          .to(record, { autoAlpha: 0, duration: 0.35, ease: 'power1.in' }, 1.4)
          .set(compile, { autoAlpha: 1 }, 1.45)
          .fromTo(
            compile,
            { clipPath: 'inset(0% 48% 0% 48%)' },
            { clipPath: 'inset(0% 0% 0% 0%)', duration: 0.9, ease: 'power3.out' },
            1.45,
          )
          // The script steps back while the verdict lands in front of it.
          .to(compile, { yPercent: -6, scale: 0.94, autoAlpha: 0, duration: 0.7 }, 3.6)
          .fromTo(
            verify,
            { y: 48, autoAlpha: 0 },
            { y: 0, autoAlpha: 1, duration: 0.7, ease: 'power3.out' },
            3.85,
          )
          .fromTo(
            q('.same'),
            { autoAlpha: 0, scale: 0.9 },
            { autoAlpha: 1, scale: 1, duration: 0.25, stagger: 0.12, ease: 'power3.out' },
            4.2,
          )
          .to(verify, { yPercent: -6, scale: 0.94, autoAlpha: 0, duration: 0.7 }, 6)
          .fromTo(
            run,
            { y: 48, autoAlpha: 0 },
            { y: 0, autoAlpha: 1, duration: 0.6, ease: 'power3.out' },
            6.25,
          )
          .to({}, { duration: 1.2 });
        return () => {
          root.classList.remove('pinned');
          show(0);
        };
      });
    },
    { scope: ref },
  );
}

/** The bars start at what Claude spends and collapse to what Reflex spends, once. */
export function useNumbersMotion(ref: RefObject<HTMLElement | null>, from: number, to: number) {
  useGSAP(
    () => {
      const mm = gsap.matchMedia();
      mm.add(MOVES, () => {
        const q = gsap.utils.selector(ref);
        const count = q('[data-count]')[0]!;
        const write = (v: number) => {
          count.textContent = Math.round(v).toLocaleString('en-US');
        };
        const value = { v: from };
        // Until it plays, the page shows the measured result, so nothing reads a wrong number.
        gsap
          .timeline({ scrollTrigger: { trigger: q('.totals')[0], start: 'top 88%', once: true } })
          .to(value, { v: to, duration: 1.2, ease: 'expo.out', onUpdate: () => write(value.v) })
          .fromTo(
            q('.fell'),
            { opacity: 1, scaleX: 1 },
            {
              scaleX: 0,
              duration: 0.8,
              ease: 'expo.inOut',
              stagger: { amount: 0.4, ease: 'power2.out' },
              immediateRender: false,
            },
            0,
          )
          .set(q('.fell'), { opacity: 0 });
        return () => write(to);
      });
    },
    { scope: ref },
  );
}
