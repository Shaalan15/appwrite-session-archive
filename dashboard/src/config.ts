export const EP = "https://appwrite.nokrit.com/v1";
export const PROJ = "pi-backup";
export const AGENTS = {
  pi: { db: "pi", bucket: "pi-sessions", artBucket: "pi-artifacts", label: "Pi" },
  hermes: { db: "hermes", bucket: "hermes-sessions", artBucket: "hermes-artifacts", label: "Hermes" },
} as const;
export type Agent = keyof typeof AGENTS;
