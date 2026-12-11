/** Hash routes: #/watch?run=..., #/bench, #/rules, #/memory, #/lab, #/live. */
import { useEffect, useState } from "react";

export type Route = { view: string; params: URLSearchParams };

export function parseHash(hash: string): Route {
  const raw = hash.replace(/^#\/?/, "");
  const [view, query] = raw.split("?");
  return { view: view || "watch", params: new URLSearchParams(query ?? "") };
}

export function navigate(path: string): void {
  window.location.hash = `#/${path}`;
}

export function useRoute(): Route {
  const [route, setRoute] = useState(() => parseHash(window.location.hash));
  useEffect(() => {
    const onChange = () => setRoute(parseHash(window.location.hash));
    window.addEventListener("hashchange", onChange);
    return () => window.removeEventListener("hashchange", onChange);
  }, []);
  return route;
}
