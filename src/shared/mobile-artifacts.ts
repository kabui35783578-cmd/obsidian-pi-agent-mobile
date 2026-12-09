import type { ArtifactKind, ArtifactVersion } from "./artifacts.ts";

export interface MobileArtifactBinary {
  size: number;
  mimeType: string;
  fileName?: string;
  source: "sandbox" | "local";
}
export type MobileArtifactRevision = Omit<ArtifactVersion, "summary" | "messageIndex" | "content"> & {
  binary?: MobileArtifactBinary;
};

export function allowsMobileArtifactEdit(revision: MobileArtifactRevision) {
  return !revision.binary;
}
export interface MobileArtifactActivity {
  type: "artifact.activity";
  conversationId: string;
  toolCallId: string;
  title?: string;
  kind?: ArtifactKind;
  ready?: { artifactId: string; version: number };
  done?: boolean;
}

export interface MobileArtifactSummary {
  id: string;
  kind: ArtifactKind;
  title: string;
  ext: string;
  versions: MobileArtifactRevision[];
}
export interface MobileArtifactResponse {
  artifacts: MobileArtifactSummary[];
  revision?: MobileArtifactRevision & { content: string };
  writable: boolean;
  folder?: string;
  canReveal?: boolean;
}
