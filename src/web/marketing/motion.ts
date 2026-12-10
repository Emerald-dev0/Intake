import { useEffect, useRef, useState, type RefObject } from 'react';

type ViewState = 'before' | 'in' | 'after';

export function useViewState<T extends HTMLElement>(
  options: { rootMargin?: string; once?: boolean } = {},
): [RefObject<T | null>, ViewState] {
  const { rootMargin = '-12% 0px -12% 0px', once = false } = options;
  const ref = useRef<T | null>(null);
  const [state, setState] = useState<ViewState>('before');

  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    if (typeof IntersectionObserver === 'undefined') {
      setState('in');
      return;
    }

    let settled = false;
    const observer = new IntersectionObserver(entries => {
      for (const entry of entries) {
        if (entry.isIntersecting) {
          setState('in');
          settled = true;
          if (once) observer.unobserve(entry.target);
          continue;
        }
        if (once && settled) continue;
        const leavingUpwards = entry.boundingClientRect.top < (entry.rootBounds?.top ?? 0);
        setState(leavingUpwards ? 'after' : 'before');
      }
    }, { threshold: 0, rootMargin });

    observer.observe(element);
    return () => observer.disconnect();
  }, [once, rootMargin]);

  return [ref, state];
}
