import { lazy, Suspense, type ComponentProps } from "react";

const Panel = lazy(() => import("./DevTaskPanel").then(module => ({ default: module.DevTaskPanel })));

export function LazyDevTaskPanel(props: ComponentProps<typeof Panel>) {
  return <Suspense fallback={<p role="status">작업판을 여는 중…</p>}>
    <Panel {...props} />
  </Suspense>;
}
