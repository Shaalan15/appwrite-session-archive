export const EP = (import.meta.env.VITE_APPWRITE_ENDPOINT || "https://appwrite.example.com/v1").replace(/\/$/, "");
export const PROJ = import.meta.env.VITE_APPWRITE_PROJECT || "your-project";
export const AGENTS = {
  pi: { db: "pi", bucket: "pi-sessions", artBucket: "pi-artifacts", mediaTable: "", mediaBucket: "", label: "Pi" },
  hermes: { db: "hermes", bucket: "hermes-sessions", artBucket: "hermes-artifacts", mediaTable: "media", mediaBucket: "hermes-media", label: "Hermes" },
} as const;
export type Agent = keyof typeof AGENTS;
export const SHARE = { db: "shares", table: "shares", bucket: "share-snapshots", fn: "share-resolver" } as const;
