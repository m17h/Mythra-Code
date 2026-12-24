// A part of the app whose code loads after the app has opened. It isn't the router's
// `lazyRouteComponent`: that one calls `use()` only until the code is there. React comes back to a part
// that waited expecting the same `use()`, and when the code arrived meanwhile it logged an error on
// every start. The router's own pages don't meet that, because it loads a page before showing it.
import { type ComponentType, createElement, use } from "react";

export function later<P extends object>(load: () => Promise<ComponentType<P>>) {
  let loading: Promise<ComponentType<P>> | undefined;
  const preload = () => {
    if (loading) return loading;
    const promise = load();
    // React marks a promise it was given this way once it settled. Marked here too, preloaded code then draws at once, without a moment of the fallback. A failure
    // is the part's to throw, when it's shown.
    promise.then(
      (value) => Object.assign(promise, { status: "fulfilled", value }),
      () => {},
    );
    loading = promise;
    return promise;
  };
  const part = (props: P) => createElement(use(preload()), props);
  return Object.assign(part, { preload });
}
