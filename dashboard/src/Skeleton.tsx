import { h } from "preact";

export function Skeleton({ lines = 6 }: { lines?: number }) {
  return (
    <div class="space-y-2" aria-busy="true" aria-label="loading">
      {Array.from({ length: lines }, (_, i) => (
        <div key={i} class="skel h-4" style={{ width: `${88 - ((i * 13) % 55)}%` }} />
      ))}
    </div>
  );
}
